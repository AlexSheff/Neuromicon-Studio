import { Dispatch, MutableRefObject, SetStateAction, useCallback } from 'react';
import { tFor } from '../i18n';
import {
  AudioTrackState,
  GeneratorEffectId,
  Language,
  MediaBinItem,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import {
  TrackBeatGrid,
  dropBinItemIntoManualGap,
  findManualInsertionSlot,
  getNormalizedManualClipIntervals,
  insertManualClipAtAnchor,
  resizeManualClipDuration,
  resolveSafeVideoSourceRange,
  snapTimeToBeat,
} from '../utils/audioAnalyzer';
import { compareMediaByCreatedDate, compareMediaByName } from '../utils/mediaDate';
import { DEFAULT_CLIP_TRANSFORM, GENERATOR_EFFECTS } from '../utils/presets';

interface EffectiveTimelineBounds {
  trimBase: number;
  trimEnd: number;
  clipDuration: number;
  maxSeek: number;
}

function insertClipAfterSelection(
  prev: VisualMediaState[],
  newClip: VisualMediaState,
  selectedClipId: string | null
): VisualMediaState[] {
  if (!selectedClipId) return [...prev, newClip];
  const idx = prev.findIndex((m) => m.id === selectedClipId);
  if (idx < 0 || idx === prev.length - 1) return [...prev, newClip];
  const copy = [...prev];
  copy.splice(idx + 1, 0, newClip);
  return copy;
}

interface UseMediaBinParams {
  lang: Language;
  langRef: MutableRefObject<Language>;
  configRef: MutableRefObject<StudioConfig>;
  audioRef: MutableRefObject<AudioTrackState | null>;
  mediaBinRef: MutableRefObject<MediaBinItem[]>;
  mediaItemsRef: MutableRefObject<VisualMediaState[]>;
  currentTimeRef: MutableRefObject<number>;
  selectedClipIdRef: MutableRefObject<string | null>;
  trackBeatGridRef: MutableRefObject<TrackBeatGrid>;
  priorGenAvoidUrlsRef: MutableRefObject<Set<string>>;
  priorGenAvoidRangesRef: MutableRefObject<Map<string, Array<[number, number]>>>;
  autoReplaceHistoryRef: MutableRefObject<Map<string, string[]>>;
  autoReplaceSlicesRef: MutableRefObject<Map<string, Map<string, [number, number][]>>>;
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => EffectiveTimelineBounds;
  createItemId: () => string;
  pushImmediateHistory: () => void;
  showUndoToast: (msg: string) => void;
  setMediaBin: Dispatch<SetStateAction<MediaBinItem[]>>;
  setMediaItems: Dispatch<SetStateAction<VisualMediaState[]>>;
  setSelectedClipId: Dispatch<SetStateAction<string | null>>;
  setSelectedClipIds: Dispatch<SetStateAction<string[]>>;
  setSelectedFxId: Dispatch<SetStateAction<string | null>>;
}

export function useMediaBin({
  lang,
  langRef,
  configRef,
  audioRef,
  mediaBinRef,
  mediaItemsRef,
  currentTimeRef,
  selectedClipIdRef,
  trackBeatGridRef,
  priorGenAvoidUrlsRef,
  priorGenAvoidRangesRef,
  autoReplaceHistoryRef,
  autoReplaceSlicesRef,
  getEffectiveTimelineBounds,
  createItemId,
  pushImmediateHistory,
  showUndoToast,
  setMediaBin,
  setMediaItems,
  setSelectedClipId,
  setSelectedClipIds,
  setSelectedFxId,
}: UseMediaBinParams) {
  const buildClipFromBinItem = useCallback(
    (
      binItem: MediaBinItem,
      placement: {
        startSec?: number;
        durationSec?: number;
        sourceStartSec?: number;
        playbackRate?: number;
        clipAudioMuted?: boolean;
      }
    ): VisualMediaState => {
      const id = createItemId();
      const defaultTrans = binItem.defaultTransitionOut ?? 'crossfade';
      if (binItem.kind === 'image') {
        const img =
          binItem.imageElement ||
          (() => {
            const el = new Image();
            el.src = binItem.url;
            return el;
          })();
        return {
          id,
          kind: 'image',
          fileName: binItem.fileName,
          fileSize: binItem.fileSize,
          createdAtMs: binItem.createdAtMs,
          url: binItem.url,
          width: binItem.width,
          height: binItem.height,
          imageElement: img,
          startSec: placement.startSec,
          durationSec:
            placement.durationSec ??
            Number(Math.max(0.4, Math.min(600, binItem.defaultDurationSec || 4.0)).toFixed(3)),
          sourceStartSec: 0,
          playbackRate: 1.0,
          transitionOut: defaultTrans,
          transitionDurationSec: defaultTrans === 'cut' ? 0 : 0.28,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          clipAudioVolume: 0,
          clipAudioMuted: true,
        };
      }
      const video = document.createElement('video');
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'none';
      // Attach src immediately only for manual single placements or early clips;
      // syncVideosAtLocalTime hydrates rolling window decoders on demand so bulk generations stay light.
      if (placement.startSec === undefined || placement.startSec <= 6) {
        video.preload = 'metadata';
        video.src = binItem.url;
      }
      const vDur = binItem.videoDuration || 10;
      const safeRange = resolveSafeVideoSourceRange(binItem, 0);
      const defaultDur = binItem.defaultDurationSec || safeRange.usableSpanSec || vDur;
      const cappedDur =
        binItem.defaultSourceEndSec !== undefined
          ? Math.min(defaultDur, safeRange.usableSpanSec)
          : defaultDur;
      const resolvedMuted =
        placement.clipAudioMuted ?? binItem.defaultClipAudioMuted ?? Boolean(audioRef.current);
      return {
        id,
        kind: 'video',
        fileName: binItem.fileName,
        fileSize: binItem.fileSize,
        createdAtMs: binItem.createdAtMs,
        url: binItem.url,
        width: binItem.width || 1080,
        height: binItem.height || 1920,
        videoElement: video,
        videoDuration: vDur,
        decodedAudioBuffer: binItem.decodedAudioBuffer,
        startSec: placement.startSec,
        durationSec:
          placement.durationSec ??
          Number(Math.max(0.5, Math.min(600, cappedDur)).toFixed(3)),
        sourceStartSec: placement.sourceStartSec ?? safeRange.sourceStartSec,
        playbackRate: placement.playbackRate ?? binItem.defaultPlaybackRate ?? 1.0,
        transitionOut: defaultTrans,
        transitionDurationSec: defaultTrans === 'cut' ? 0 : 0.28,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        clipAudioVolume: resolvedMuted ? 0 : 0.8,
        clipAudioMuted: resolvedMuted,
      };
    },
    [audioRef, createItemId]
  );

  const placeBinItemOnTimeline = useCallback(
    (
      binItem: MediaBinItem,
      options?: { atTimeSec?: number; mode?: 'playhead' | 'end' | 'exact' }
    ) => {
      const cfg = configRef.current;
      const items = mediaItemsRef.current;
      const safeRange = resolveSafeVideoSourceRange(binItem, 0);
      const rawDefaultDur =
        binItem.kind === 'video'
          ? binItem.defaultDurationSec || safeRange.usableSpanSec || binItem.videoDuration || 10
          : binItem.defaultDurationSec || 4.0;
      const boundedVideoDur =
        binItem.kind === 'video' && binItem.defaultSourceEndSec !== undefined
          ? Math.min(rawDefaultDur, safeRange.usableSpanSec)
          : rawDefaultDur;
      const defaultDur = Number(
        Math.max(binItem.kind === 'video' ? 0.5 : 0.4, Math.min(600, boundedVideoDur)).toFixed(1)
      );

      if (cfg.slideshowMode === 'manual') {
        const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
        const hasAud = Boolean(audioRef.current);
        const maxTimeline = hasAud ? bounds.clipDuration : 3600;
        const playheadLocalSec = Math.max(
          0,
          Number((currentTimeRef.current - bounds.trimBase).toFixed(2))
        );
        const intervals = getNormalizedManualClipIntervals(items);

        if (options?.mode === 'end') {
          const endCursor = intervals.length > 0 ? intervals[intervals.length - 1].endSec : 0;
          if (hasAud && endCursor >= maxTimeline - 0.45) {
            showUndoToast(tFor(langRef.current).errTimelineFullMusic);
            return null;
          }
          const clippedDur = hasAud
            ? Number(Math.max(0.4, Math.min(defaultDur, maxTimeline - endCursor)).toFixed(2))
            : defaultDur;
          const newClip = buildClipFromBinItem(binItem, {
            startSec: Number(endCursor.toFixed(2)),
            durationSec: clippedDur,
          });
          pushImmediateHistory();
          setMediaItems((prev) => [...prev, newClip]);
          setSelectedClipId(newClip.id);
          setSelectedClipIds([newClip.id]);
          setSelectedFxId(null);
          return newClip.id;
        }

        if (options?.atTimeSec !== undefined && options?.mode !== 'playhead') {
          const dropSec = Math.max(0, Math.min(Math.max(0, maxTimeline - 0.25), options.atTimeSec));
          const gapCheck = dropBinItemIntoManualGap(items, dropSec, defaultDur, maxTimeline);
          // Prioritize bounded empty gaps first so dropping anywhere inside/near a gap fills & trims cleanly
          if (!gapCheck.filledGap) {
            const overlapsExisting = intervals.some(
              (iv) => dropSec > iv.startSec + 0.04 && dropSec < iv.endSec - 0.04
            );
            if (overlapsExisting) {
              const newClip = buildClipFromBinItem(binItem, {
                startSec: dropSec,
                durationSec: defaultDur,
              });
              pushImmediateHistory();
              setMediaItems((prev) =>
                insertManualClipAtAnchor(prev, newClip, dropSec, maxTimeline)
              );
              setSelectedClipId(newClip.id);
              setSelectedClipIds([newClip.id]);
              setSelectedFxId(null);
              return newClip.id;
            }
          }

          const beatPoints = trackBeatGridRef.current.beats;
          let placement = gapCheck;
          if (!gapCheck.filledGap && cfg.snapToBeats && beatPoints.length > 1) {
            const snappedStart = snapTimeToBeat(dropSec, [0, ...beatPoints], 0.25);
            placement = dropBinItemIntoManualGap(items, snappedStart, defaultDur, maxTimeline);
          }

          const minAllowed = placement.filledGap ? 0.25 : 0.4;
          if (
            hasAud &&
            (placement.durationSec < minAllowed || placement.startSec >= maxTimeline - minAllowed)
          ) {
            showUndoToast(tFor(langRef.current).errTimelineFullMusic);
            return null;
          }
          const newClip = buildClipFromBinItem(binItem, {
            startSec: placement.startSec,
            durationSec: placement.durationSec,
          });
          pushImmediateHistory();
          setMediaItems((prev) =>
            [...prev, newClip].sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0))
          );
          setSelectedClipId(newClip.id);
          setSelectedClipIds([newClip.id]);
          setSelectedFxId(null);
          return newClip.id;
        }

        const anchorStart = hasAud
          ? Math.max(0, Math.min(Math.max(0, maxTimeline - 0.45), playheadLocalSec))
          : playheadLocalSec;
        const newClip = buildClipFromBinItem(binItem, {
          startSec: anchorStart,
          durationSec: defaultDur,
        });
        pushImmediateHistory();
        setMediaItems((prev) => insertManualClipAtAnchor(prev, newClip, anchorStart, maxTimeline));
        setSelectedClipId(newClip.id);
        setSelectedClipIds([newClip.id]);
        setSelectedFxId(null);
        return newClip.id;
      }

      let resolvedNonManualDur = defaultDur;
      if (options?.atTimeSec !== undefined && options?.mode !== 'playhead' && audioRef.current) {
        const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
        const usedTotal = items.reduce((acc, m) => acc + Math.max(0.4, m.durationSec || 4), 0);
        if (usedTotal < bounds.clipDuration - 0.35) {
          resolvedNonManualDur = Number(
            Math.max(0.25, Math.min(defaultDur, bounds.clipDuration - usedTotal)).toFixed(2)
          );
        }
      }
      const newClip = buildClipFromBinItem(binItem, { durationSec: resolvedNonManualDur });
      pushImmediateHistory();
      setMediaItems((prev) =>
        options?.mode === 'end'
          ? [...prev, newClip]
          : insertClipAfterSelection(prev, newClip, selectedClipIdRef.current)
      );
      setSelectedClipId(newClip.id);
      setSelectedClipIds([newClip.id]);
      setSelectedFxId(null);
      return newClip.id;
    },
    [
      audioRef,
      buildClipFromBinItem,
      configRef,
      currentTimeRef,
      getEffectiveTimelineBounds,
      langRef,
      mediaItemsRef,
      pushImmediateHistory,
      selectedClipIdRef,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
      showUndoToast,
      trackBeatGridRef,
    ]
  );

  const handleAddBinItemToTimeline = useCallback(
    (binItemId: string, options?: { atTimeSec?: number; mode?: 'playhead' | 'end' | 'exact' }) => {
      const binItem = mediaBinRef.current.find((b) => b.id === binItemId);
      if (!binItem) return;
      placeBinItemOnTimeline(binItem, options);
    },
    [mediaBinRef, placeBinItemOnTimeline]
  );

  const handleDropBinItemToTimeline = useCallback(
    (binItemId: string, atTimeSec: number) => {
      handleAddBinItemToTimeline(binItemId, { atTimeSec, mode: 'exact' });
    },
    [handleAddBinItemToTimeline]
  );

  const handleAddAllBinToTimeline = useCallback(() => {
    const binList = mediaBinRef.current;
    if (binList.length === 0) return;
    pushImmediateHistory();
    const cfg = configRef.current;
    const existing = [...mediaItemsRef.current];
    const hasAud = Boolean(audioRef.current);
    const bounds = getEffectiveTimelineBounds(cfg, existing, audioRef.current);
    const maxTimeline = hasAud ? bounds.clipDuration : 3600;
    const created: VisualMediaState[] = [];

    const simulated = [...existing];
    for (const b of binList) {
      const dur =
        b.kind === 'video'
          ? Number(
              Math.max(0.5, Math.min(600, b.defaultDurationSec || b.videoDuration || 10)).toFixed(1)
            )
          : Number(Math.max(0.4, Math.min(600, b.defaultDurationSec || 4.0)).toFixed(1));
      if (cfg.slideshowMode === 'manual') {
        const intervals = getNormalizedManualClipIntervals(simulated);
        const endCursor = intervals.length > 0 ? intervals[intervals.length - 1].endSec : 0;
        if (hasAud && endCursor >= maxTimeline - 0.45) break;
        const slot = findManualInsertionSlot(simulated, endCursor, dur, maxTimeline);
        if (hasAud && (slot.durationSec < 0.4 || slot.startSec >= maxTimeline - 0.4)) break;
        const clip = buildClipFromBinItem(b, {
          startSec: slot.startSec,
          durationSec: Math.min(dur, slot.durationSec),
        });
        created.push(clip);
        simulated.push(clip);
      } else {
        const clip = buildClipFromBinItem(b, { durationSec: dur });
        created.push(clip);
        simulated.push(clip);
      }
    }

    if (created.length > 0) {
      setMediaItems((prev) => [...prev, ...created]);
      setSelectedClipId(created[0].id);
      setSelectedClipIds([created[0].id]);
      setSelectedFxId(null);
    } else if (hasAud) {
      showUndoToast(tFor(langRef.current).errTimelineFullMusic);
    }
  }, [
    audioRef,
    buildClipFromBinItem,
    configRef,
    getEffectiveTimelineBounds,
    langRef,
    mediaBinRef,
    mediaItemsRef,
    pushImmediateHistory,
    setMediaItems,
    setSelectedClipId,
    setSelectedClipIds,
    setSelectedFxId,
    showUndoToast,
  ]);

  const handleUpdateBinItem = useCallback(
    (binItemId: string, patch: Partial<MediaBinItem>, syncPlacedClips = false) => {
      const target = mediaBinRef.current.find((b) => b.id === binItemId);
      if (!target) return;
      pushImmediateHistory();
      const updatedAsset: MediaBinItem = { ...target, ...patch };
      const nextBin = mediaBinRef.current.map((b) => (b.id === binItemId ? updatedAsset : b));
      mediaBinRef.current = nextBin;
      setMediaBin(nextBin);
      if (syncPlacedClips) {
        const cfg = configRef.current;
        const bounds = getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current);
        const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
        const safeRange = resolveSafeVideoSourceRange(updatedAsset, 0);
        const requestedDur =
          patch.defaultDurationSec !== undefined
            ? target.kind === 'video' && updatedAsset.defaultSourceEndSec !== undefined
              ? Math.min(patch.defaultDurationSec, safeRange.usableSpanSec)
              : patch.defaultDurationSec
            : undefined;
        setMediaItems((prev) => {
          let next = prev.map((clip) => {
            if (clip.url !== target.url) return clip;
            const cappedClipDur =
              target.kind === 'video' && updatedAsset.defaultSourceEndSec !== undefined
                ? Math.min(requestedDur ?? clip.durationSec, safeRange.usableSpanSec)
                : requestedDur ?? clip.durationSec;
            return {
              ...clip,
              sourceStartSec:
                target.kind === 'video' && patch.defaultSourceStartSec !== undefined
                  ? patch.defaultSourceStartSec
                  : clip.sourceStartSec,
              playbackRate:
                target.kind === 'video' && patch.defaultPlaybackRate !== undefined
                  ? patch.defaultPlaybackRate
                  : clip.playbackRate,
              transitionOut: patch.defaultTransitionOut ?? clip.transitionOut,
              clipAudioMuted:
                target.kind === 'video' && patch.defaultClipAudioMuted !== undefined
                  ? patch.defaultClipAudioMuted
                  : clip.clipAudioMuted,
              durationSec:
                cfg.slideshowMode !== 'manual'
                  ? Number(Math.max(0.4, cappedClipDur).toFixed(1))
                  : clip.durationSec,
            };
          });
          if (
            cfg.slideshowMode === 'manual' &&
            (requestedDur !== undefined ||
              (target.kind === 'video' &&
                (patch.defaultSourceStartSec !== undefined ||
                  patch.defaultSourceEndSec !== undefined)))
          ) {
            const matchingClips = next.filter((c) => c.url === target.url);
            for (const c of matchingClips) {
              const targetClipDur =
                requestedDur !== undefined
                  ? requestedDur
                  : target.kind === 'video' && updatedAsset.defaultSourceEndSec !== undefined
                    ? Math.min(c.durationSec, safeRange.usableSpanSec)
                    : c.durationSec;
              if (Math.abs(targetClipDur - c.durationSec) >= 0.05) {
                next = resizeManualClipDuration(
                  next,
                  c.id,
                  targetClipDur,
                  maxTimeline,
                  cfg.timelineStretchMode ?? 'push'
                );
              }
            }
          }
          return next;
        });
      }
    },
    [
      audioRef,
      configRef,
      getEffectiveTimelineBounds,
      mediaBinRef,
      mediaItemsRef,
      pushImmediateHistory,
      setMediaBin,
      setMediaItems,
    ]
  );

  const handleMoveBinItem = useCallback(
    (binItemId: string, direction: -1 | 1) => {
      const list = mediaBinRef.current;
      const idx = list.findIndex((b) => b.id === binItemId);
      if (idx < 0) return;
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= list.length) return;
      pushImmediateHistory();
      const next = [...list];
      const [moved] = next.splice(idx, 1);
      next.splice(targetIdx, 0, moved);
      setMediaBin(next);
    },
    [mediaBinRef, pushImmediateHistory, setMediaBin]
  );

  const handleReorderBinItem = useCallback(
    (sourceId: string, targetId: string, position: 'before' | 'after') => {
      if (sourceId === targetId) return;
      const list = mediaBinRef.current;
      const srcIdx = list.findIndex((b) => b.id === sourceId);
      const tgtIdx = list.findIndex((b) => b.id === targetId);
      if (srcIdx < 0 || tgtIdx < 0) return;
      pushImmediateHistory();
      const next = [...list];
      const [moved] = next.splice(srcIdx, 1);
      const updatedTgtIdx = next.findIndex((b) => b.id === targetId);
      const insertAt = position === 'after' ? updatedTgtIdx + 1 : updatedTgtIdx;
      next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, moved);
      setMediaBin(next);
    },
    [mediaBinRef, pushImmediateHistory, setMediaBin]
  );

  const handleRemoveBinItem = useCallback(
    (binItemId: string) => {
      const target = mediaBinRef.current.find((b) => b.id === binItemId);
      if (!target) return;
      // Keep target.url alive while Undo snapshot remains in pastRef;
      // revokeOrphanBlobUrls reclaims it once evicted from history.
      pushImmediateHistory();
      priorGenAvoidUrlsRef.current.delete(target.url);
      priorGenAvoidRangesRef.current.delete(target.url);
      setMediaBin((prev) => prev.filter((b) => b.id !== binItemId));
    },
    [mediaBinRef, priorGenAvoidRangesRef, priorGenAvoidUrlsRef, pushImmediateHistory, setMediaBin]
  );

  const handleClearBin = useCallback(() => {
    if (mediaBinRef.current.length === 0) return;
    pushImmediateHistory();
    priorGenAvoidUrlsRef.current.clear();
    priorGenAvoidRangesRef.current.clear();
    autoReplaceHistoryRef.current.clear();
    autoReplaceSlicesRef.current.clear();
    setMediaBin([]);
  }, [
    autoReplaceHistoryRef,
    autoReplaceSlicesRef,
    mediaBinRef,
    priorGenAvoidRangesRef,
    priorGenAvoidUrlsRef,
    pushImmediateHistory,
    setMediaBin,
  ]);

  const handleSortBin = useCallback(
    (mode: 'date_asc' | 'date_desc' | 'name') => {
      if (mediaBinRef.current.length < 2) return;
      pushImmediateHistory();
      setMediaBin((prev) => {
        const next = [...prev];
        if (mode === 'name') {
          next.sort(compareMediaByName);
        } else {
          const dir = mode === 'date_asc' ? 'asc' : 'desc';
          next.sort((a, b) => compareMediaByCreatedDate(a, b, dir));
        }
        mediaBinRef.current = next;
        return next;
      });
    },
    [mediaBinRef, pushImmediateHistory, setMediaBin]
  );

  const handleMuteAllClipAudio = useCallback(
    (muted = true) => {
      if (mediaItemsRef.current.length === 0 && mediaBinRef.current.length === 0) return;
      pushImmediateHistory();
      setMediaItems((prev) =>
        prev.map((m) =>
          m.kind === 'video'
            ? {
                ...m,
                clipAudioMuted: muted,
                clipAudioVolume: muted ? 0 : m.clipAudioVolume > 0.05 ? m.clipAudioVolume : 0.8,
              }
            : m
        )
      );
      setMediaBin((prev) =>
        prev.map((b) => (b.kind === 'video' ? { ...b, defaultClipAudioMuted: muted } : b))
      );
      showUndoToast(
        muted ? tFor(langRef.current).allClipsMutedToast : tFor(langRef.current).allClipsUnmutedToast
      );
    },
    [langRef, mediaBinRef, mediaItemsRef, pushImmediateHistory, setMediaBin, setMediaItems, showUndoToast]
  );

  const handleAddGeneratorScene = useCallback(
    (effect: Exclude<GeneratorEffectId, 'none'>, snapshotGlobalParams = false) => {
      pushImmediateHistory();
      const id = createItemId();
      const meta = GENERATOR_EFFECTS.find((g) => g.id === effect);
      const fileName = meta ? (lang === 'ru' ? meta.nameRu : meta.nameEn) : effect;
      const cfg = configRef.current;
      const generatorParams = snapshotGlobalParams
        ? {
            speed: cfg.generatorSpeed,
            scale: cfg.generatorScale,
            beatReact: cfg.generatorBeatReact,
            complexity: cfg.generatorComplexity,
            warp: cfg.generatorWarp,
            symmetry: cfg.generatorSymmetry,
            rotationSpeed: cfg.generatorRotationSpeed,
            hueShift: cfg.generatorHueShift,
            glow: cfg.generatorGlow,
          }
        : undefined;

      const bounds = getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current);
      const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
      const playheadLocalSec = Math.max(
        0,
        Number((currentTimeRef.current - bounds.trimBase).toFixed(2))
      );

      const newScene: VisualMediaState = {
        id,
        kind: 'generator',
        fileName,
        url: '',
        width: 1920,
        height: 1080,
        startSec: cfg.slideshowMode === 'manual' ? playheadLocalSec : undefined,
        durationSec: 5.0,
        sourceStartSec: 0,
        playbackRate: 1.0,
        transitionOut: 'crossfade',
        transitionDurationSec: 0.65,
        generatorId: effect,
        generatorParams,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        clipAudioVolume: 0,
        clipAudioMuted: true,
      };

      setMediaItems((prev) =>
        cfg.slideshowMode === 'manual'
          ? insertManualClipAtAnchor(prev, newScene, playheadLocalSec, maxTimeline)
          : insertClipAfterSelection(prev, newScene, selectedClipIdRef.current)
      );
      setSelectedClipId(id);
      setSelectedClipIds([id]);
      setSelectedFxId(null);
    },
    [
      audioRef,
      configRef,
      createItemId,
      currentTimeRef,
      getEffectiveTimelineBounds,
      lang,
      mediaItemsRef,
      pushImmediateHistory,
      selectedClipIdRef,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
    ]
  );

  return {
    buildClipFromBinItem,
    placeBinItemOnTimeline,
    handleAddBinItemToTimeline,
    handleDropBinItemToTimeline,
    handleAddAllBinToTimeline,
    handleUpdateBinItem,
    handleMoveBinItem,
    handleReorderBinItem,
    handleRemoveBinItem,
    handleClearBin,
    handleSortBin,
    handleMuteAllClipAudio,
    handleAddGeneratorScene,
  };
}
