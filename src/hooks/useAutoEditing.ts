import { useCallback } from 'react';
import { tFor } from '../i18n';
import type {
  AudioTrackState,
  BeatSyncMode,
  Language,
  MediaBinItem,
  StudioConfig,
  SyncAnalysisMode,
  VisualMediaState,
} from '../types/studio';
import {
  type AutoClipGenerateConfig,
  computeAutoBeatAlignedClips,
  generateAutoClipPlan,
  getMediaContentSignature,
  getNormalizedManualClipIntervals,
  pickAutoReplacementForTimelineClip,
  planAutoClipsAroundLocked,
  planSectionRegeneration,
  type TrackBeatGrid,
} from '../utils/audioAnalyzer';
import { mergeRangeIntervals } from '../utils/autoClipPool';
import { resolveSafeVideoSourceRange } from '../utils/timelineGeometry';
import { DEFAULT_CLIP_TRANSFORM } from '../utils/presets';

export interface TimelineZoomSignal {
  nonce: number;
  targetZoom: number;
  focusStartSec?: number;
}

export interface EffectiveTimelineBounds {
  trimBase: number;
  trimEnd: number;
  clipDuration: number;
  maxSeek: number;
}

export interface UseAutoEditingParams {
  configRef: React.MutableRefObject<StudioConfig>;
  audioRef: React.MutableRefObject<AudioTrackState | null>;
  mediaBinRef: React.MutableRefObject<MediaBinItem[]>;
  mediaItemsRef: React.MutableRefObject<VisualMediaState[]>;
  monoDataRef: React.MutableRefObject<Float32Array>;
  currentTimeRef: React.MutableRefObject<number>;
  langRef: React.MutableRefObject<Language>;
  selectedClipIdRef: React.MutableRefObject<string | null>;
  selectedClipIdsRef: React.MutableRefObject<string[]>;
  priorGenAvoidUrlsRef: React.MutableRefObject<Set<string>>;
  priorGenAvoidRangesRef: React.MutableRefObject<Map<string, Array<[number, number]>>>;
  autoReplaceHistoryRef: React.MutableRefObject<Map<string, string[]>>;
  autoReplaceSlicesRef: React.MutableRefObject<
    Map<string, Map<string, Array<[number, number]>>>
  >;
  trackBeatGrid: TrackBeatGrid;
  beatCutTimestamps: number[];
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => EffectiveTimelineBounds;
  snapshotSegmentDurations: (
    items: VisualMediaState[],
    clipDuration: number,
    cfg: StudioConfig,
    beatCuts: number[]
  ) => VisualMediaState[];
  buildClipFromBinItem: (
    binItem: MediaBinItem,
    placement: {
      startSec?: number;
      durationSec?: number;
      sourceStartSec?: number;
      playbackRate?: number;
      clipAudioMuted?: boolean;
    }
  ) => VisualMediaState;
  detachClipVideoElement: (video?: HTMLVideoElement) => void;
  stopPlayback: () => void;
  pushImmediateHistory: () => void;
  showError: (msg: string) => void;
  showUndoToast: (msg: string) => void;
  setMediaItems: React.Dispatch<React.SetStateAction<VisualMediaState[]>>;
  setSelectedClipId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedClipIds: React.Dispatch<React.SetStateAction<string[]>>;
  setSelectedFxId: React.Dispatch<React.SetStateAction<string | null>>;
  setConfig: React.Dispatch<React.SetStateAction<StudioConfig>>;
  setCurrentTime: React.Dispatch<React.SetStateAction<number>>;
  setAutoTimelineZoomSignal: React.Dispatch<React.SetStateAction<TimelineZoomSignal | null>>;
  onPriorAvoidUpdated?: () => void;
}

/**
 * Orchestrates auto-montage generation, locked-clip-aware re-rolls,
 * single-clip smart replacement, beat-sync alignment, and section regeneration.
 */
export function useAutoEditing({
  configRef,
  audioRef,
  mediaBinRef,
  mediaItemsRef,
  monoDataRef,
  currentTimeRef,
  langRef,
  selectedClipIdRef,
  selectedClipIdsRef,
  priorGenAvoidUrlsRef,
  priorGenAvoidRangesRef,
  autoReplaceHistoryRef,
  autoReplaceSlicesRef,
  trackBeatGrid,
  beatCutTimestamps,
  getEffectiveTimelineBounds,
  snapshotSegmentDurations,
  buildClipFromBinItem,
  detachClipVideoElement,
  stopPlayback,
  pushImmediateHistory,
  showError,
  showUndoToast,
  setMediaItems,
  setSelectedClipId,
  setSelectedClipIds,
  setSelectedFxId,
  setConfig,
  setCurrentTime,
  setAutoTimelineZoomSignal,
  onPriorAvoidUpdated,
}: UseAutoEditingParams) {
  const handleCreateRandomBeatAutoClip = useCallback(
    (autoCfg: AutoClipGenerateConfig) => {
      const binList = mediaBinRef.current;
      if (binList.length === 0) return;
      stopPlayback();

      const cfg = configRef.current;
      const aud = audioRef.current;
      const prevItems = mediaItemsRef.current;
      const bounds = getEffectiveTimelineBounds(cfg, prevItems, aud);

      const isAppend = autoCfg.targetMode === 'append' && prevItems.length > 0;
      let startOffsetSec = 0;
      let normalizedPrev =
        isAppend && cfg.slideshowMode !== 'manual'
          ? snapshotSegmentDurations(prevItems, bounds.clipDuration, cfg, beatCutTimestamps)
          : isAppend
            ? (() => {
                const ivs = getNormalizedManualClipIntervals(prevItems);
                const startById = new Map(ivs.map((iv) => [iv.id, iv.startSec]));
                return prevItems.map((c) => ({
                  ...c,
                  startSec: Number((startById.get(c.id) ?? 0).toFixed(2)),
                }));
              })()
            : prevItems;

      if (isAppend && aud) {
        normalizedPrev = normalizedPrev
          .filter((c) => (c.startSec ?? 0) < bounds.clipDuration - 0.4)
          .map((c) => {
            const st = c.startSec ?? 0;
            const dur = Math.min(c.durationSec || 4, Math.max(0.4, bounds.clipDuration - st));
            return { ...c, durationSec: Number(dur.toFixed(2)) };
          });
      }

      const excludeUsedUrls = new Set<string>();
      const excludeUsedContentKeys = new Set<string>();
      const excludeVideoRangesByUrl = new Map<string, Array<[number, number]>>();
      const preferAvoidUrls = new Set<string>();
      const preferAvoidVideoRangesByUrl = new Map<string, Array<[number, number]>>();
      const validBinUrls = new Set(binList.map((b) => b.url).filter(Boolean));

      if (isAppend) {
        const prevIntervals = getNormalizedManualClipIntervals(normalizedPrev);
        startOffsetSec =
          prevIntervals.length > 0
            ? Math.max(...prevIntervals.map((iv) => iv.endSec))
            : 0;
        if (aud && startOffsetSec >= bounds.clipDuration - 0.45) {
          showError(tFor(langRef.current).errTimelineFullMusic);
          return;
        }
        for (const c of normalizedPrev) {
          excludeUsedContentKeys.add(getMediaContentSignature(c));
          if (!c.url) continue;
          if (c.kind === 'image') {
            excludeUsedUrls.add(c.url);
          } else if (c.kind === 'video') {
            const list = excludeVideoRangesByUrl.get(c.url) || [];
            const srcStart = Math.max(0, c.sourceStartSec || 0);
            const srcEnd =
              srcStart + Math.max(0.4, c.durationSec) * Math.max(0.25, c.playbackRate || 1);
            list.push([Number(srcStart.toFixed(2)), Number(srcEnd.toFixed(2))]);
            excludeVideoRangesByUrl.set(c.url, list);
          }
        }
      } else {
        for (const u of priorGenAvoidUrlsRef.current) {
          if (validBinUrls.has(u)) preferAvoidUrls.add(u);
        }
        for (const [u, ranges] of priorGenAvoidRangesRef.current.entries()) {
          if (validBinUrls.has(u) && ranges.length > 0) {
            preferAvoidVideoRangesByUrl.set(
              u,
              ranges.map(([s, e]) => [s, e] as [number, number])
            );
          }
        }
        for (const c of prevItems) {
          if (c.locked || !c.url || !validBinUrls.has(c.url)) continue;
          if (c.kind === 'image') {
            preferAvoidUrls.add(c.url);
          } else if (c.kind === 'video') {
            const list = preferAvoidVideoRangesByUrl.get(c.url) || [];
            const srcStart = Math.max(0, c.sourceStartSec || 0);
            const srcEnd =
              srcStart + Math.max(0.4, c.durationSec) * Math.max(0.25, c.playbackRate || 1);
            list.push([Number(srcStart.toFixed(2)), Number(srcEnd.toFixed(2))]);
            preferAvoidVideoRangesByUrl.set(c.url, list);
          }
        }
      }

      const maxLimit = aud ? bounds.clipDuration : 3600;
      const hasLockedInReplace = !isAppend && prevItems.some((c) => Boolean(c.locked));

      let preservedLockedClips: VisualMediaState[] = [];
      let placements = [] as ReturnType<typeof generateAutoClipPlan>;

      const effectiveSyncCfg: AutoClipGenerateConfig = {
        ...autoCfg,
        syncAnalysisMode: autoCfg.syncAnalysisMode ?? cfg.syncAnalysisMode ?? 'energy_arrangement',
        arrangementDynamics: autoCfg.arrangementDynamics ?? cfg.arrangementDynamics ?? 0.7,
      };

      if (hasLockedInReplace) {
        const lockSourceItems =
          cfg.slideshowMode !== 'manual'
            ? snapshotSegmentDurations(prevItems, bounds.clipDuration, cfg, beatCutTimestamps)
            : prevItems;
        const lockedPlan = planAutoClipsAroundLocked(
          lockSourceItems,
          binList,
          trackBeatGrid,
          cfg.manualBeatMarkers,
          bounds.trimBase,
          maxLimit,
          effectiveSyncCfg,
          {
            hasAudio: Boolean(aud),
            monoData: monoDataRef.current,
            sampleRate: aud?.sampleRate,
            preferAvoidUrls,
            preferAvoidVideoRangesByUrl,
          }
        );
        preservedLockedClips = lockedPlan.lockedClips;
        placements = lockedPlan.placements;
      } else {
        placements = generateAutoClipPlan(
          binList,
          trackBeatGrid,
          cfg.manualBeatMarkers,
          bounds.trimBase,
          maxLimit,
          {
            mode: effectiveSyncCfg.mode,
            rhythm: effectiveSyncCfg.rhythm,
            editorialProfile: effectiveSyncCfg.editorialProfile,
            transitionStyle: effectiveSyncCfg.transitionStyle,
            motionLevel: effectiveSyncCfg.motionLevel,
            mediaPriority: effectiveSyncCfg.mediaPriority,
            minClipSec: effectiveSyncCfg.minClipSec,
            maxClipSec: effectiveSyncCfg.maxClipSec,
            maxPhotoSec: effectiveSyncCfg.maxPhotoSec,
            targetDurationSec: effectiveSyncCfg.targetDurationSec,
            startOffsetSec,
            avoidAdjacentRepeat: effectiveSyncCfg.avoidAdjacentRepeat,
            shuffleOrder: effectiveSyncCfg.shuffleOrder,
            sourceOrder: effectiveSyncCfg.sourceOrder,
            excludeEdgeSec: effectiveSyncCfg.excludeEdgeSec ?? 5,
            excludeUsedUrls: isAppend ? excludeUsedUrls : undefined,
            excludeUsedContentKeys:
              isAppend &&
              !effectiveSyncCfg.allowReuseWhenExhausted &&
              !effectiveSyncCfg.allowVideoSliceOnce
                ? excludeUsedContentKeys
                : undefined,
            excludeVideoRangesByUrl: isAppend ? excludeVideoRangesByUrl : undefined,
            preferAvoidUrls: !isAppend ? preferAvoidUrls : undefined,
            preferAvoidVideoRangesByUrl: !isAppend ? preferAvoidVideoRangesByUrl : undefined,
            fillToTargetEnd: Boolean(aud),
            strictSingleUse: !effectiveSyncCfg.allowReuseWhenExhausted,
            allowVideoSliceOnce: Boolean(effectiveSyncCfg.allowVideoSliceOnce),
            hasAudio: Boolean(aud),
            monoData: monoDataRef.current,
            sampleRate: aud?.sampleRate,
            syncAnalysisMode: effectiveSyncCfg.syncAnalysisMode,
            arrangementDynamics: effectiveSyncCfg.arrangementDynamics,
            variationSeed: effectiveSyncCfg.variationSeed,
          }
        );
      }

      if (placements.length === 0 && preservedLockedClips.length === 0) {
        showError(tFor(langRef.current).errAutoClipEmpty);
        return;
      }

      pushImmediateHistory();
      if (!isAppend) {
        for (const prevClip of prevItems) {
          if (prevClip.locked) continue;
          if (prevClip.kind === 'video') {
            detachClipVideoElement(prevClip.videoElement);
          }
        }
      }

      const binById = new Map(binList.map((b) => [b.id, b]));
      const builtClips: VisualMediaState[] = [];
      for (const p of placements) {
        const asset = binById.get(p.binItemId);
        if (!asset) continue;
        if (aud && p.startSec >= maxLimit - 0.1) continue;
        const clampedDur = aud
          ? Number(Math.max(0.4, Math.min(p.durationSec, maxLimit - p.startSec)).toFixed(3))
          : p.durationSec;
        const clip = buildClipFromBinItem(asset, {
          startSec: p.startSec,
          durationSec: clampedDur,
          sourceStartSec: p.sourceStartSec,
          playbackRate: p.playbackRate,
          // Always silence auto-generated video slices when master music is active so no leftover audio tracks collide
          clipAudioMuted: aud ? true : undefined,
        });
        builtClips.push({
          ...clip,
          clipAudioMuted: aud ? true : clip.clipAudioMuted,
          clipAudioVolume: aud ? 0 : clip.clipAudioVolume,
          transitionOut: p.transitionOut,
          transitionDurationSec: p.transitionDurationSec,
          cutImpact: p.cutImpact,
          transform: {
            ...clip.transform,
            scale: p.scaleStart,
            endScale: p.scaleEnd,
            offsetX: p.panStartX ?? 0,
            endOffsetX: p.panEndX ?? 0,
            offsetY: p.panStartY ?? 0,
            endOffsetY: p.panEndY ?? 0,
            easing: p.easing ?? 'ease_in_out',
          },
        });
      }

      if (builtClips.length === 0 && preservedLockedClips.length === 0) {
        showError(tFor(langRef.current).errAutoClipEmpty);
        return;
      }

      if (!isAppend) {
        autoReplaceHistoryRef.current.clear();
        autoReplaceSlicesRef.current.clear();
        // Track used footage across consecutive Replace generations so clicks stay fresh,
        // resetting cycled history cleanly to the latest take once most usable photos/ranges
        // have rotated (prevents multi-take fragmentation against raw duration thresholds).
        const uniqueBinImgUrls = new Set(
          binList.filter((b) => b.kind === 'image' && b.url).map((b) => b.url)
        );
        const newlyPlacedImgUrls = new Set<string>();
        const newlyPlacedVideoRanges = new Map<string, Array<[number, number]>>();
        for (const c of builtClips) {
          if (!c.url) continue;
          if (c.kind === 'image') {
            newlyPlacedImgUrls.add(c.url);
          } else if (c.kind === 'video') {
            const srcStart = Math.max(0, c.sourceStartSec || 0);
            const srcEnd =
              srcStart + Math.max(0.4, c.durationSec) * Math.max(0.25, c.playbackRate || 1);
            const range: [number, number] = [
              Number(srcStart.toFixed(2)),
              Number(srcEnd.toFixed(2)),
            ];
            const newList = newlyPlacedVideoRanges.get(c.url) || [];
            newList.push(range);
            newlyPlacedVideoRanges.set(c.url, newList);
          }
        }
        const currentAvoidImgCount = Array.from(priorGenAvoidUrlsRef.current).filter((u) =>
          uniqueBinImgUrls.has(u)
        ).length;
        const hadFreshImgs = Math.max(0, uniqueBinImgUrls.size - currentAvoidImgCount);
        const reusedPriorImg = Array.from(newlyPlacedImgUrls).some((u) =>
          priorGenAvoidUrlsRef.current.has(u)
        );
        const unionImgCount = new Set([
          ...Array.from(priorGenAvoidUrlsRef.current).filter((u) => uniqueBinImgUrls.has(u)),
          ...newlyPlacedImgUrls,
        ]).size;
        const remainingFreshAfter = Math.max(0, uniqueBinImgUrls.size - unionImgCount);
        if (
          uniqueBinImgUrls.size > 0 &&
          (remainingFreshAfter === 0 || (reusedPriorImg && hadFreshImgs < newlyPlacedImgUrls.size))
        ) {
          priorGenAvoidUrlsRef.current.clear();
          for (const u of newlyPlacedImgUrls) priorGenAvoidUrlsRef.current.add(u);
        } else {
          for (const u of newlyPlacedImgUrls) priorGenAvoidUrlsRef.current.add(u);
        }

        const cfgEdge = effectiveSyncCfg.excludeEdgeSec ?? 5;
        const binUsableSpanByUrl = new Map<string, number>();
        for (const b of binList) {
          if (b.kind === 'video' && b.url) {
            const rawDur = Math.max(0.5, b.videoDuration ?? b.defaultDurationSec ?? 10);
            const effEdge =
              cfgEdge <= 0 || b.defaultSourceStartSec !== undefined || b.defaultSourceEndSec !== undefined
                ? cfgEdge
                : rawDur < cfgEdge * 2 + 4
                  ? 0
                  : rawDur >= 28
                    ? cfgEdge
                    : rawDur >= 18
                      ? Math.min(cfgEdge, Number((rawDur * 0.14).toFixed(2)))
                      : Math.min(cfgEdge, Number((rawDur * 0.085).toFixed(2)));
            const safe = resolveSafeVideoSourceRange(b, effEdge);
            binUsableSpanByUrl.set(b.url, Math.max(0.5, safe.usableSpanSec));
          }
        }
        for (const [u, newList] of newlyPlacedVideoRanges.entries()) {
          const prevList = priorGenAvoidRangesRef.current.get(u) || [];
          priorGenAvoidRangesRef.current.set(u, mergeRangeIntervals([...prevList, ...newList]));
        }
        const minHealthyRemain = Math.max(1.5, effectiveSyncCfg.minClipSec * 1.15);
        for (const [u, ranges] of Array.from(priorGenAvoidRangesRef.current.entries())) {
          if (!validBinUrls.has(u)) {
            priorGenAvoidRangesRef.current.delete(u);
            continue;
          }
          const usableSpan = binUsableSpanByUrl.get(u) || 0;
          if (usableSpan > 0) {
            const merged = mergeRangeIntervals(ranges);
            const covered = merged.reduce((s, [a, b]) => s + Math.max(0, b - a), 0);
            const remainingUsable = Math.max(0, usableSpan - covered);
            if (remainingUsable < minHealthyRemain) {
              const latest = newlyPlacedVideoRanges.get(u);
              if (latest && latest.length > 0) {
                priorGenAvoidRangesRef.current.set(u, mergeRangeIntervals(latest));
              } else {
                priorGenAvoidRangesRef.current.delete(u);
              }
            } else {
              priorGenAvoidRangesRef.current.set(u, merged);
            }
          }
        }
        onPriorAvoidUpdated?.();
      }

      const nextItems = isAppend
        ? [...normalizedPrev, ...builtClips]
        : hasLockedInReplace
          ? [...preservedLockedClips, ...builtClips].sort(
              (a, b) => (a.startSec ?? 0) - (b.startSec ?? 0)
            )
          : builtClips;

      setMediaItems(nextItems);
      const firstSelected = builtClips[0] ?? preservedLockedClips[0];
      if (firstSelected) {
        setSelectedClipId(firstSelected.id);
        setSelectedClipIds([firstSelected.id]);
      }
      setSelectedFxId(null);

      const desiredCentered = autoCfg.beatCenteredTransitions ?? true;
      setConfig((prev) => ({
        ...prev,
        slideshowMode: 'manual',
        beatCenteredTransitions: desiredCentered,
      }));

      const lastPlacedEnd = nextItems.reduce(
        (maxEnd, item) => Math.max(maxEnd, (item.startSec ?? 0) + item.durationSec),
        0
      );
      if (hasLockedInReplace && preservedLockedClips.length > 0) {
        showUndoToast(tFor(langRef.current).lockedPreservedToast);
      } else if (
        aud &&
        !autoCfg.allowReuseWhenExhausted &&
        !autoCfg.targetDurationSec &&
        lastPlacedEnd < maxLimit - 1.25
      ) {
        showUndoToast(tFor(langRef.current).autoClipExhaustedToast);
      }

      const focusLocal = isAppend ? startOffsetSec : 0;
      const focusAbs = (aud ? bounds.trimBase : 0) + focusLocal;
      currentTimeRef.current = focusAbs;
      setCurrentTime(focusAbs);

      // Pre-warm only the first slice of the new auto-clip block
      const warmCandidate = builtClips[0] ?? preservedLockedClips[0];
      if (warmCandidate && warmCandidate.kind === 'video' && warmCandidate.videoElement) {
        if (!warmCandidate.videoElement.getAttribute('src') && warmCandidate.url) {
          warmCandidate.videoElement.src = warmCandidate.url;
        }
        warmCandidate.videoElement.preload = 'auto';
      }

      // Keep timeline fitted cleanly to the viewport at 1× zoom so clips never extend past screen edge
      setAutoTimelineZoomSignal({
        nonce: Date.now(),
        targetZoom: 1,
        focusStartSec: focusLocal,
      });
    },
    [
      audioRef,
      autoReplaceHistoryRef,
      autoReplaceSlicesRef,
      beatCutTimestamps,
      buildClipFromBinItem,
      configRef,
      currentTimeRef,
      detachClipVideoElement,
      getEffectiveTimelineBounds,
      langRef,
      mediaBinRef,
      mediaItemsRef,
      monoDataRef,
      onPriorAvoidUpdated,
      priorGenAvoidRangesRef,
      priorGenAvoidUrlsRef,
      pushImmediateHistory,
      setAutoTimelineZoomSignal,
      setConfig,
      setCurrentTime,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
      showError,
      showUndoToast,
      snapshotSegmentDurations,
      stopPlayback,
      trackBeatGrid,
    ]
  );

  const handleAutoReplaceClip = useCallback(
    (id: string) => {
      const prev = mediaItemsRef.current;
      const idx = prev.findIndex((item) => item.id === id);
      if (idx === -1) return;

      const binList = mediaBinRef.current;
      if (binList.length === 0) {
        showUndoToast(tFor(langRef.current).autoReplaceNoAltToast);
        return;
      }

      const orig = prev[idx];
      const timelineOrdered =
        configRef.current.slideshowMode === 'manual'
          ? [...prev].sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0))
          : prev;

      const origSig = getMediaContentSignature(orig);
      const prevHist = autoReplaceHistoryRef.current.get(id) ?? [];
      const historyWithOrig =
        prevHist[prevHist.length - 1] === origSig ? prevHist : [...prevHist, origSig];
      const sliceMap =
        autoReplaceSlicesRef.current.get(id) ?? new Map<string, Array<[number, number]>>();
      if (orig.kind === 'video') {
        const s0 = Math.max(0, orig.sourceStartSec || 0);
        const e0 =
          s0 + Math.max(0.4, orig.durationSec || 4) * Math.max(0.25, orig.playbackRate || 1);
        const list = sliceMap.get(origSig) ?? [];
        list.push([Number(s0.toFixed(2)), Number(e0.toFixed(2))]);
        if (list.length > 24) list.shift();
        sliceMap.set(origSig, list);
      }

      const picked = pickAutoReplacementForTimelineClip(
        orig,
        timelineOrdered,
        binList,
        5,
        Math.random,
        {
          recentRejectedSignatures: historyWithOrig,
          recentVideoSlicesBySignature: sliceMap,
        }
      );
      if (!picked) {
        showUndoToast(tFor(langRef.current).autoReplaceNoAltToast);
        return;
      }

      pushImmediateHistory();
      if (orig.kind === 'video') {
        detachClipVideoElement(orig.videoElement);
      }

      const hasMasterAudio = Boolean(audioRef.current);
      const built = buildClipFromBinItem(picked.binItem, {
        startSec: orig.startSec,
        durationSec: orig.durationSec,
        sourceStartSec: picked.sourceStartSec,
        playbackRate: picked.playbackRate,
        clipAudioMuted: hasMasterAudio ? true : orig.clipAudioMuted,
      });

      if (built.kind === 'video' && built.videoElement && built.url) {
        if (!built.videoElement.getAttribute('src')) {
          built.videoElement.src = built.url;
        }
        built.videoElement.preload = 'auto';
      }

      const replacement: VisualMediaState = {
        ...built,
        locked: orig.locked,
        transitionOut: orig.transitionOut,
        transitionDurationSec: orig.transitionDurationSec,
        overlayEffect: orig.overlayEffect
          ? {
              ...orig.overlayEffect,
              params: orig.overlayEffect.params ? { ...orig.overlayEffect.params } : undefined,
            }
          : undefined,
      };

      const maxHistCap = Math.max(
        12,
        new Set(binList.map((b) => getMediaContentSignature(b))).size * 2
      );
      const nextHist =
        historyWithOrig.length > maxHistCap ? historyWithOrig.slice(-maxHistCap) : historyWithOrig;
      autoReplaceHistoryRef.current.delete(id);
      autoReplaceHistoryRef.current.set(replacement.id, nextHist);
      autoReplaceSlicesRef.current.delete(id);
      autoReplaceSlicesRef.current.set(replacement.id, sliceMap);

      const next = prev.map((c) => (c.id === id ? replacement : c));
      setMediaItems(next);
      setSelectedClipId(replacement.id);
      setSelectedClipIds([replacement.id]);
      setSelectedFxId(null);
      showUndoToast(`${tFor(langRef.current).autoReplaceClipToast}: ${replacement.fileName}`);
    },
    [
      audioRef,
      autoReplaceHistoryRef,
      autoReplaceSlicesRef,
      buildClipFromBinItem,
      configRef,
      detachClipVideoElement,
      langRef,
      mediaBinRef,
      mediaItemsRef,
      pushImmediateHistory,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
      showUndoToast,
    ]
  );

  const handleAutoBeatSyncClips = useCallback(
    (
      mode: BeatSyncMode = 'fit_track',
      applyMotionAndTrans = false,
      analysisModeOverride?: SyncAnalysisMode
    ) => {
      const items = mediaItemsRef.current;
      const aud = audioRef.current;
      if (!aud || items.length === 0) return;
      pushImmediateHistory();
      const cfg = configRef.current;
      const bounds = getEffectiveTimelineBounds(cfg, items, aud);
      const plan = computeAutoBeatAlignedClips(
        items.length,
        bounds.clipDuration,
        trackBeatGrid,
        cfg.manualBeatMarkers,
        bounds.trimBase,
        mode,
        monoDataRef.current,
        aud.sampleRate,
        {
          syncAnalysisMode: analysisModeOverride ?? cfg.syncAnalysisMode ?? 'energy_arrangement',
          arrangementDynamics: cfg.arrangementDynamics ?? 0.7,
        }
      );
      let cursor = 0;
      const updated: VisualMediaState[] = [];
      let droppedCount = 0;
      for (let i = 0; i < items.length; i++) {
        const clip = items[i];
        const p = plan[i];
        const remaining = bounds.clipDuration - cursor;
        if (!p || remaining < 0.4) {
          droppedCount++;
          if (clip.kind === 'video') {
            detachClipVideoElement(clip.videoElement);
          }
          continue;
        }
        const clippedDur = Number(Math.min(p.durationSec, remaining).toFixed(3));
        const baseTransform = clip.transform || DEFAULT_CLIP_TRANSFORM;
        const clipStart = Number(cursor.toFixed(3));
        cursor += clippedDur;
        const nextTransitionOut = applyMotionAndTrans
          ? p.suggestedTransition
          : clip.transitionOut;
        const nextTransitionDur = applyMotionAndTrans
          ? p.transitionDurationSec
          : nextTransitionOut === 'cut'
            ? 0
            : Number(
                Math.max(
                  0.08,
                  Math.min(clip.transitionDurationSec || 0.25, Math.max(0.08, clippedDur * 0.85))
                ).toFixed(3)
              );
        updated.push({
          ...clip,
          startSec: clipStart,
          durationSec: clippedDur,
          transitionDurationSec: nextTransitionDur,
          transitionOut: nextTransitionOut,
          cutImpact: p.cutImpact,
          clipAudioMuted: true,
          clipAudioVolume: 0,
          transform: applyMotionAndTrans
            ? {
                ...baseTransform,
                scale: p.suggestedScaleStart,
                endScale: p.suggestedScaleEnd,
                easing: 'ease_in_out',
              }
            : clip.transform,
        });
      }
      setMediaItems(updated);
      if (droppedCount > 0) {
        const validSet = new Set(updated.map((u) => u.id));
        const nextSelIds = selectedClipIdsRef.current.filter((cid) => validSet.has(cid));
        const fallbackSel = updated[0]?.id ?? null;
        setSelectedClipIds(nextSelIds.length > 0 ? nextSelIds : fallbackSel ? [fallbackSel] : []);
        if (selectedClipIdRef.current && !validSet.has(selectedClipIdRef.current)) {
          setSelectedClipId(nextSelIds[0] ?? fallbackSel);
        }
        showUndoToast(
          tFor(langRef.current).toastBeatSyncTrimmed.replace('{count}', String(droppedCount))
        );
      }
      if (configRef.current.slideshowMode !== 'manual' || applyMotionAndTrans) {
        setConfig((prev) => ({
          ...prev,
          slideshowMode: prev.slideshowMode === 'manual' ? 'manual' : 'custom_durations',
          ...(applyMotionAndTrans ? { beatCenteredTransitions: true } : {}),
        }));
      }
      setAutoTimelineZoomSignal({
        nonce: Date.now(),
        targetZoom: 1,
        focusStartSec: 0,
      });
    },
    [
      audioRef,
      configRef,
      detachClipVideoElement,
      getEffectiveTimelineBounds,
      langRef,
      mediaItemsRef,
      monoDataRef,
      pushImmediateHistory,
      selectedClipIdRef,
      selectedClipIdsRef,
      setAutoTimelineZoomSignal,
      setConfig,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      showUndoToast,
      trackBeatGrid,
    ]
  );

  const handleRegenerateSection = useCallback(
    (startSec: number, endSec: number) => {
      const aud = audioRef.current;
      const binList = mediaBinRef.current;
      if (!aud || binList.length === 0) return;
      const cfg = configRef.current;
      const prevItems = mediaItemsRef.current;
      const bounds = getEffectiveTimelineBounds(cfg, prevItems, aud);
      const sourceItems =
        cfg.slideshowMode !== 'manual'
          ? snapshotSegmentDurations(prevItems, bounds.clipDuration, cfg, beatCutTimestamps)
          : prevItems;
      const res = planSectionRegeneration(
        sourceItems,
        binList,
        trackBeatGrid,
        cfg.manualBeatMarkers,
        bounds.trimBase,
        startSec,
        endSec,
        {
          mode: 'auto_rhythm',
          rhythm: 'auto',
          transitionStyle: 'musical',
          motionLevel: 'gentle',
          targetMode: 'replace',
          minClipSec: 1.5,
          maxClipSec: 8,
          targetDurationSec: null,
          avoidAdjacentRepeat: true,
          shuffleOrder: true,
          excludeEdgeSec: 5,
          syncAnalysisMode: cfg.syncAnalysisMode ?? 'energy_arrangement',
          arrangementDynamics: cfg.arrangementDynamics ?? 0.7,
        },
        {
          hasAudio: true,
          monoData: monoDataRef.current,
          sampleRate: aud.sampleRate,
        }
      );
      if (res.placements.length === 0) {
        showError(tFor(langRef.current).errAutoClipEmpty);
        return;
      }

      const binById = new Map(binList.map((b) => [b.id, b]));
      const built: VisualMediaState[] = [];
      for (const p of res.placements) {
        const asset = binById.get(p.binItemId);
        if (!asset) continue;
        const clip = buildClipFromBinItem(asset, {
          startSec: p.startSec,
          durationSec: p.durationSec,
          sourceStartSec: p.sourceStartSec,
          playbackRate: p.playbackRate,
          clipAudioMuted: true,
        });
        built.push({
          ...clip,
          clipAudioMuted: true,
          clipAudioVolume: 0,
          transitionOut: p.transitionOut,
          transitionDurationSec: p.transitionDurationSec,
          cutImpact: p.cutImpact,
          transform: {
            ...clip.transform,
            scale: p.scaleStart,
            endScale: p.scaleEnd,
            offsetX: p.panStartX ?? 0,
            endOffsetX: p.panEndX ?? 0,
            offsetY: p.panStartY ?? 0,
            endOffsetY: p.panEndY ?? 0,
            easing: p.easing ?? 'ease_in_out',
          },
        });
      }
      if (built.length === 0) {
        showError(tFor(langRef.current).errAutoClipEmpty);
        return;
      }

      pushImmediateHistory();
      const preservedIds = new Set(res.preservedClips.map((c) => c.id));
      for (const prevClip of prevItems) {
        if (prevClip.kind === 'video' && !preservedIds.has(prevClip.id)) {
          detachClipVideoElement(prevClip.videoElement);
        }
      }

      const hydratedPreserved = res.preservedClips.map((clip) => {
        if (clip.kind === 'video' && !clip.videoElement && clip.url) {
          const vid = document.createElement('video');
          vid.muted = true;
          vid.loop = true;
          vid.playsInline = true;
          vid.preload = 'metadata';
          vid.src = clip.url;
          return { ...clip, videoElement: vid };
        }
        return clip;
      });
      const merged: VisualMediaState[] = [...hydratedPreserved, ...built].sort(
        (a, b) => (a.startSec ?? 0) - (b.startSec ?? 0)
      );
      mediaItemsRef.current = merged;
      setMediaItems(merged);
      setConfig((prev) => ({ ...prev, slideshowMode: 'manual' }));
      showUndoToast(tFor(langRef.current).toastSectionRegenerated);
    },
    [
      audioRef,
      beatCutTimestamps,
      buildClipFromBinItem,
      configRef,
      detachClipVideoElement,
      getEffectiveTimelineBounds,
      langRef,
      mediaBinRef,
      mediaItemsRef,
      monoDataRef,
      pushImmediateHistory,
      setConfig,
      setMediaItems,
      showError,
      showUndoToast,
      snapshotSegmentDurations,
      trackBeatGrid,
    ]
  );

  return {
    handleCreateRandomBeatAutoClip,
    handleAutoReplaceClip,
    handleAutoBeatSyncClips,
    handleRegenerateSection,
  };
}
