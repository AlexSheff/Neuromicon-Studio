import { Dispatch, MutableRefObject, SetStateAction, useCallback } from 'react';
import { tFor } from '../i18n';
import {
  AudioTrackState,
  InspectorTab,
  Language,
  SlideTransitionType,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import {
  TrackBeatGrid,
  clampManualClipMove,
  closeAllManualGapsAndFitBeats,
  closeManualTimelineGap,
  computeClipTimelineSegments,
  findManualInsertionSlot,
  getNormalizedManualClipIntervals,
  getTimelineSpanSec,
  moveManualClipGroup,
  resizeManualClipDuration,
} from '../utils/audioAnalyzer';
import { compareMediaByCreatedDate } from '../utils/mediaDate';
import { DEFAULT_CLIP_TRANSFORM } from '../utils/presets';

interface EffectiveTimelineBounds {
  trimBase: number;
  trimEnd: number;
  clipDuration: number;
  maxSeek: number;
}

export function snapshotSegmentDurations(
  items: VisualMediaState[],
  clipDuration: number,
  cfg: StudioConfig,
  beatCuts: number[],
  preserveStartSec = false
): VisualMediaState[] {
  if (items.length === 0) return items;
  if (cfg.slideshowMode === 'manual') {
    const intervals = getNormalizedManualClipIntervals(items);
    const startMap = new Map(intervals.map((iv) => [iv.id, iv.startSec]));
    return items.map((item) => ({
      ...item,
      startSec: Number((startMap.get(item.id) ?? 0).toFixed(2)),
    }));
  }
  if (cfg.slideshowMode === 'custom_durations' && !preserveStartSec) return items;
  const segs = computeClipTimelineSegments(items, clipDuration, cfg, beatCuts);
  return items.map((item, idx) => {
    const seg = segs.find((s) => s.clipIndex === idx && !s.isLoopRepeat);
    if (!seg) return item;
    return {
      ...item,
      startSec: Number(seg.startSec.toFixed(2)),
      durationSec: Math.max(0.5, Number((seg.endSec - seg.startSec).toFixed(2))),
      transitionOut: cfg.transitionType,
    };
  });
}

function cloneClipVideoElement(clip: VisualMediaState): HTMLVideoElement | undefined {
  if (clip.kind !== 'video' || !clip.url) return undefined;
  const vid = document.createElement('video');
  vid.muted = true;
  vid.loop = true;
  vid.playsInline = true;
  vid.preload = 'metadata';
  vid.src = clip.url;
  return vid;
}

function packManualClipsSequentially(
  ordered: VisualMediaState[],
  startCursor: number,
  hasAud: boolean,
  maxTimeline: number
): VisualMediaState[] {
  let cursor = startCursor;
  const out: VisualMediaState[] = [];
  for (const m of ordered) {
    if (hasAud && cursor >= maxTimeline - 0.4) break;
    const dur = Math.max(0.4, m.durationSec || 4);
    const start = Number(cursor.toFixed(2));
    const clampedDur = hasAud
      ? Number(Math.max(0.4, Math.min(dur, maxTimeline - start)).toFixed(2))
      : dur;
    cursor += clampedDur;
    out.push({ ...m, startSec: start, durationSec: clampedDur });
  }
  return out;
}

function resolveManualPackStartCursor(
  prev: VisualMediaState[],
  hasAud: boolean,
  maxTimeline: number
): number {
  const intervals = getNormalizedManualClipIntervals(prev);
  const totalDur = intervals.reduce((s, iv) => s + iv.durationSec, 0);
  if (intervals.length === 0) return 0;
  return hasAud && intervals[0].startSec + totalDur > maxTimeline ? 0 : intervals[0].startSec;
}

interface UseTimelineEditingParams {
  langRef: MutableRefObject<Language>;
  configRef: MutableRefObject<StudioConfig>;
  mediaItemsRef: MutableRefObject<VisualMediaState[]>;
  audioRef: MutableRefObject<AudioTrackState | null>;
  isPlayingRef: MutableRefObject<boolean>;
  currentTimeRef: MutableRefObject<number>;
  selectedClipIdRef: MutableRefObject<string | null>;
  selectedClipIdsRef: MutableRefObject<string[]>;
  selectedFxIdRef: MutableRefObject<string | null>;
  trimStart: number;
  trimEnd: number;
  beatCutTimestamps: number[];
  trackBeatGrid: TrackBeatGrid;
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => EffectiveTimelineBounds;
  createItemId: () => string;
  detachClipVideoElement: (video?: HTMLVideoElement) => void;
  handleRemoveFxOverlay: (id: string) => void;
  pushImmediateHistory: () => void;
  queueDebouncedHistory: () => void;
  showUndoToast: (msg: string) => void;
  setConfig: Dispatch<SetStateAction<StudioConfig>>;
  setMediaItems: Dispatch<SetStateAction<VisualMediaState[]>>;
  setSelectedClipId: Dispatch<SetStateAction<string | null>>;
  setSelectedClipIds: Dispatch<SetStateAction<string[]>>;
  setSelectedFxId: Dispatch<SetStateAction<string | null>>;
  setActiveTab: Dispatch<SetStateAction<InspectorTab>>;
  setCurrentTime: Dispatch<SetStateAction<number>>;
}

export function useTimelineEditing({
  langRef,
  configRef,
  mediaItemsRef,
  audioRef,
  isPlayingRef,
  currentTimeRef,
  selectedClipIdRef,
  selectedClipIdsRef,
  selectedFxIdRef,
  trimStart,
  trimEnd,
  beatCutTimestamps,
  trackBeatGrid,
  getEffectiveTimelineBounds,
  createItemId,
  detachClipVideoElement,
  handleRemoveFxOverlay,
  pushImmediateHistory,
  queueDebouncedHistory,
  showUndoToast,
  setConfig,
  setMediaItems,
  setSelectedClipId,
  setSelectedClipIds,
  setSelectedFxId,
  setActiveTab,
  setCurrentTime,
}: UseTimelineEditingParams) {
  const handleUpdateClip = useCallback(
    (id: string, patch: Partial<VisualMediaState>) => {
      queueDebouncedHistory();
      const cfg = configRef.current;
      const needsModeSwitch =
        (patch.durationSec !== undefined ||
          ((patch.transitionOut !== undefined || patch.transitionDurationSec !== undefined) &&
            mediaItemsRef.current.length > 1)) &&
        cfg.slideshowMode !== 'custom_durations' &&
        cfg.slideshowMode !== 'manual';

      const bounds = needsModeSwitch
        ? getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current)
        : null;

      setMediaItems((prev) => {
        const base =
          needsModeSwitch && bounds
            ? snapshotSegmentDurations(prev, bounds.clipDuration, cfg, beatCutTimestamps)
            : prev;

        if (cfg.slideshowMode === 'manual' && patch.durationSec !== undefined) {
          const { durationSec, ...restPatch } = patch;
          const withExtra =
            Object.keys(restPatch).length > 0
              ? base.map((item) => (item.id === id ? { ...item, ...restPatch } : item))
              : base;
          const maxTimeline = audioRef.current
            ? getEffectiveTimelineBounds(cfg, withExtra, audioRef.current).clipDuration
            : 3600;
          return resizeManualClipDuration(
            withExtra,
            id,
            durationSec,
            maxTimeline,
            cfg.timelineStretchMode ?? 'push'
          );
        }
        return base.map((item) => (item.id === id ? { ...item, ...patch } : item));
      });
      if (needsModeSwitch) {
        setConfig((prev) => ({ ...prev, slideshowMode: 'custom_durations' }));
      }
      if (!isPlayingRef.current && patch.sourceStartSec !== undefined) {
        const curBounds = getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current);
        const segs = computeClipTimelineSegments(
          mediaItemsRef.current,
          curBounds.clipDuration,
          cfg,
          beatCutTimestamps
        );
        const clipIdx = mediaItemsRef.current.findIndex((m) => m.id === id);
        const seg = segs.find((s) => s.clipIndex === clipIdx);
        const curLocal = Math.max(0, currentTimeRef.current - curBounds.trimBase);
        if (seg && (curLocal < seg.startSec || curLocal >= seg.endSec)) {
          const nextAbs =
            curBounds.trimBase + seg.startSec + Math.min(0.02, (seg.endSec - seg.startSec) * 0.1);
          currentTimeRef.current = nextAbs;
          setCurrentTime(nextAbs);
        }
      }
    },
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      currentTimeRef,
      getEffectiveTimelineBounds,
      isPlayingRef,
      mediaItemsRef,
      queueDebouncedHistory,
      setConfig,
      setCurrentTime,
      setMediaItems,
    ]
  );

  const handleMoveClipPosition = useCallback(
    (clipId: string, rawStartSec: number, disableSnap = false) => {
      const cfg = configRef.current;
      const items = mediaItemsRef.current;
      if (cfg.slideshowMode !== 'manual') return;
      queueDebouncedHistory();
      const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
      const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
      const beats = trackBeatGrid.beats.length > 0 ? [0, ...trackBeatGrid.beats] : [];
      const clampedStart = clampManualClipMove(
        items,
        clipId,
        rawStartSec,
        maxTimeline,
        beats,
        disableSnap ? false : cfg.snapToBeats,
        !disableSnap
      );
      setMediaItems((prev) =>
        prev
          .map((m) => (m.id === clipId ? { ...m, startSec: clampedStart } : m))
          .sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0))
      );
    },
    [
      audioRef,
      configRef,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      queueDebouncedHistory,
      setMediaItems,
      trackBeatGrid.beats,
    ]
  );

  const handleMoveClipGroup = useCallback(
    (clipIds: string[], rawTargetStartSec: number) => {
      const cfg = configRef.current;
      const items = mediaItemsRef.current;
      if (cfg.slideshowMode !== 'manual' || clipIds.length === 0) return;
      queueDebouncedHistory();
      const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
      const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
      const beats = trackBeatGrid.beats.length > 0 ? [0, ...trackBeatGrid.beats] : [];
      setMediaItems((prev) =>
        moveManualClipGroup(prev, clipIds, rawTargetStartSec, maxTimeline, beats, cfg.snapToBeats)
      );
    },
    [
      audioRef,
      configRef,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      queueDebouncedHistory,
      setMediaItems,
      trackBeatGrid.beats,
    ]
  );

  const handleCloseTimelineGap = useCallback(
    (gapStartSec: number, gapEndSec: number) => {
      const cfg = configRef.current;
      const items = mediaItemsRef.current;
      if (items.length === 0) return;
      pushImmediateHistory();
      const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
      const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
      const beats = trackBeatGrid.beats.length > 0 ? [0, ...trackBeatGrid.beats] : [];
      setMediaItems((prev) =>
        closeManualTimelineGap(
          prev,
          gapStartSec,
          gapEndSec,
          beats,
          Boolean(cfg.snapToBeats),
          audioRef.current ? maxTimeline : undefined
        )
      );
      if (cfg.slideshowMode !== 'manual') {
        setConfig((prev) => ({ ...prev, slideshowMode: 'manual' }));
      }
    },
    [
      audioRef,
      configRef,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      setConfig,
      setMediaItems,
      trackBeatGrid.beats,
    ]
  );

  const handleCloseAllGaps = useCallback(
    (fitBeatsAndMusic = true) => {
      const cfg = configRef.current;
      const items = mediaItemsRef.current;
      if (items.length === 0) return;
      pushImmediateHistory();
      const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
      const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
      const beats = trackBeatGrid.beats.length > 0 ? [0, ...trackBeatGrid.beats] : [];
      setMediaItems((prev) =>
        closeAllManualGapsAndFitBeats(
          prev,
          beats,
          maxTimeline,
          fitBeatsAndMusic && Boolean(audioRef.current)
        )
      );
      if (cfg.slideshowMode !== 'manual') {
        setConfig((prev) => ({ ...prev, slideshowMode: 'manual' }));
      }
    },
    [
      audioRef,
      configRef,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      setConfig,
      setMediaItems,
      trackBeatGrid.beats,
    ]
  );

  const handleTrimClipLeftEdge = useCallback(
    (
      clipId: string,
      nextStartSec: number,
      nextDurSec: number,
      nextSourceStartSec?: number
    ) => {
      const cfg = configRef.current;
      if (cfg.slideshowMode !== 'manual') return;
      queueDebouncedHistory();
      const hasAud = Boolean(audioRef.current);
      const maxTimeline = hasAud
        ? getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current).clipDuration
        : 3600;
      const stretchMode = cfg.timelineStretchMode ?? 'push';
      setMediaItems((prev) => {
        const intervals = getNormalizedManualClipIntervals(prev);
        const targetIdx = intervals.findIndex((iv) => iv.id === clipId);
        const prevClipEnd =
          stretchMode !== 'overlap' && targetIdx > 0 ? intervals[targetIdx - 1].endSec : 0;
        const rawStart = Number(nextStartSec.toFixed(2));
        const clampedStart = Math.max(
          prevClipEnd,
          0,
          Math.min(hasAud ? Math.max(0, maxTimeline - 0.4) : 3600, rawStart)
        );
        const fixedEnd =
          targetIdx >= 0 ? intervals[targetIdx].endSec : clampedStart + Number(nextDurSec.toFixed(2));
        const clampedDur = Math.max(
          0.4,
          Math.min(
            hasAud ? Math.max(0.4, maxTimeline - clampedStart) : 600,
            stretchMode !== 'overlap' && targetIdx >= 0
              ? Number((fixedEnd - clampedStart).toFixed(2))
              : Number(nextDurSec.toFixed(2))
          )
        );
        const targetEnd = Number((clampedStart + clampedDur).toFixed(2));
        const byId = new Map(intervals.map((iv) => [iv.id, iv]));
        return prev
          .map((m) => {
            if (m.id === clipId) {
              return {
                ...m,
                startSec: clampedStart,
                durationSec: clampedDur,
                sourceStartSec:
                  nextSourceStartSec !== undefined
                    ? Math.max(0, Number(nextSourceStartSec.toFixed(2)))
                    : m.sourceStartSec,
              };
            }
            if (stretchMode === 'overlap') {
              const iv = byId.get(m.id);
              const mStart = iv ? iv.startSec : Math.max(0, m.startSec ?? 0);
              const mEnd = iv ? iv.endSec : mStart + Math.max(0.4, m.durationSec || 4);
              if (mStart >= clampedStart - 0.005 && mEnd <= targetEnd + 0.01) {
                return null;
              }
              if (mStart < clampedStart && mEnd > clampedStart + 0.01) {
                const remDur = Number((clampedStart - mStart).toFixed(2));
                if (remDur < 0.4) return null;
                return { ...m, durationSec: remDur };
              }
              if (mStart >= clampedStart && mStart < targetEnd - 0.01 && mEnd > targetEnd + 0.01) {
                const remDur = Number((mEnd - targetEnd).toFixed(2));
                if (remDur < 0.4) return null;
                const sourceShift = targetEnd - mStart;
                return {
                  ...m,
                  startSec: targetEnd,
                  durationSec: remDur,
                  sourceStartSec:
                    m.kind === 'video'
                      ? Number(
                          Math.max(
                            0,
                            (m.sourceStartSec || 0) + sourceShift * Math.max(0.25, m.playbackRate || 1)
                          ).toFixed(2)
                        )
                      : m.sourceStartSec,
                };
              }
            }
            return m;
          })
          .filter((m): m is VisualMediaState => m !== null);
      });
    },
    [audioRef, configRef, getEffectiveTimelineBounds, mediaItemsRef, queueDebouncedHistory, setMediaItems]
  );

  const handleSelectClip = useCallback(
    (id: string, modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => {
      setSelectedFxId(null);
      if (modifiers?.metaKey || modifiers?.ctrlKey) {
        const prev =
          selectedClipIdsRef.current.length > 0
            ? selectedClipIdsRef.current
            : selectedClipIdRef.current
              ? [selectedClipIdRef.current]
              : [];
        const exists = prev.includes(id);
        const next = exists ? prev.filter((x) => x !== id) : [...prev, id];
        if (next.length === 0) {
          setSelectedClipIds([id]);
          setSelectedClipId(id);
        } else {
          setSelectedClipIds(next);
          setSelectedClipId(exists ? next[next.length - 1] : id);
        }
        return;
      }
      if (modifiers?.shiftKey && selectedClipIdRef.current) {
        const ordered =
          configRef.current.slideshowMode === 'manual'
            ? getNormalizedManualClipIntervals(mediaItemsRef.current).map(
                (iv) => mediaItemsRef.current[iv.clipIndex]
              )
            : mediaItemsRef.current;
        const idxA = ordered.findIndex((c) => c.id === selectedClipIdRef.current);
        const idxB = ordered.findIndex((c) => c.id === id);
        if (idxA >= 0 && idxB >= 0) {
          const lo = Math.min(idxA, idxB);
          const hi = Math.max(idxA, idxB);
          setSelectedClipIds(ordered.slice(lo, hi + 1).map((c) => c.id));
          setSelectedClipId(id);
          return;
        }
      }
      setSelectedClipId(id);
      setSelectedClipIds([id]);
    },
    [
      configRef,
      mediaItemsRef,
      selectedClipIdRef,
      selectedClipIdsRef,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
    ]
  );

  const handleSelectFx = useCallback(
    (id: string | null) => {
      setSelectedFxId(id);
    },
    [setSelectedFxId]
  );

  const handleInspectClip = useCallback(
    (id: string) => {
      setSelectedClipId(id);
      setSelectedClipIds([id]);
      setSelectedFxId(null);
      setActiveTab('clip');
    },
    [setActiveTab, setSelectedClipId, setSelectedClipIds, setSelectedFxId]
  );

  const handleInspectFx = useCallback(
    (id: string) => {
      setSelectedFxId(id);
      setActiveTab('generator');
    },
    [setActiveTab, setSelectedFxId]
  );

  const handleDuplicateClip = useCallback(
    (id: string) => {
      const prev = mediaItemsRef.current;
      const idx = prev.findIndex((item) => item.id === id);
      if (idx === -1) return;
      pushImmediateHistory();
      const orig = prev[idx];
      const newId = createItemId();
      const clonedVideo = cloneClipVideoElement(orig);

      let dupStart = orig.startSec;
      let dupDur = orig.durationSec;
      if (configRef.current.slideshowMode === 'manual') {
        const bounds = getEffectiveTimelineBounds(configRef.current, prev, audioRef.current);
        const origInterval = getNormalizedManualClipIntervals(prev).find((iv) => iv.id === orig.id);
        const desiredStart = origInterval ? origInterval.endSec : 0;
        const slot = findManualInsertionSlot(
          prev,
          desiredStart,
          orig.durationSec,
          audioRef.current ? bounds.clipDuration : 3600
        );
        dupStart = slot.startSec;
        dupDur = slot.durationSec;
      }

      const copyItem: VisualMediaState = {
        ...orig,
        id: newId,
        startSec: dupStart,
        durationSec: dupDur,
        transform: { ...(orig.transform || DEFAULT_CLIP_TRANSFORM) },
        generatorParams: orig.generatorParams ? { ...orig.generatorParams } : undefined,
        overlayEffect: orig.overlayEffect
          ? {
              ...orig.overlayEffect,
              params: orig.overlayEffect.params ? { ...orig.overlayEffect.params } : undefined,
            }
          : undefined,
        videoElement: orig.kind === 'video' ? clonedVideo : undefined,
      };

      const next = [...prev];
      if (configRef.current.slideshowMode === 'manual') {
        next.push(copyItem);
        next.sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));
      } else {
        next.splice(idx + 1, 0, copyItem);
      }
      setMediaItems(next);
      setSelectedClipId(newId);
      setSelectedClipIds([newId]);
      setSelectedFxId(null);
    },
    [
      audioRef,
      configRef,
      createItemId,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
    ]
  );

  const handleFitClipsToAudio = useCallback(() => {
    if (!audioRef.current || mediaItemsRef.current.length === 0) return;
    pushImmediateHistory();
    const clipDuration = Math.max(0.5, trimEnd - trimStart);
    const perClip = Number(Math.max(0.5, clipDuration / mediaItemsRef.current.length).toFixed(3));
    setMediaItems((prev) =>
      prev.map((item, idx) => ({
        ...item,
        startSec: Number((idx * perClip).toFixed(3)),
        durationSec: perClip,
      }))
    );
    if (configRef.current.slideshowMode !== 'manual') {
      setConfig((prev) => ({ ...prev, slideshowMode: 'custom_durations' }));
    }
  }, [audioRef, configRef, mediaItemsRef, pushImmediateHistory, setConfig, setMediaItems, trimEnd, trimStart]);

  const handleFitTrimToClips = useCallback(() => {
    const aud = audioRef.current;
    const items = mediaItemsRef.current;
    if (!aud || items.length === 0) return;
    pushImmediateHistory();
    const totalClips = getTimelineSpanSec(items, configRef.current);
    setConfig((prev) => {
      const nextEnd = Math.min(aud.duration, prev.trimStart + Math.max(0.5, totalClips));
      return {
        ...prev,
        trimPreset: 'custom',
        trimEnd: Number(nextEnd.toFixed(2)),
        slideshowMode: prev.slideshowMode === 'manual' ? 'manual' : 'custom_durations',
      };
    });
  }, [audioRef, configRef, mediaItemsRef, pushImmediateHistory, setConfig]);

  const handleReverseClips = useCallback(() => {
    if (mediaItemsRef.current.length < 2) return;
    pushImmediateHistory();
    setMediaItems((prev) => {
      if (configRef.current.slideshowMode !== 'manual') {
        return [...prev].reverse();
      }
      const hasAud = Boolean(audioRef.current);
      const maxTimeline = hasAud
        ? getEffectiveTimelineBounds(configRef.current, prev, audioRef.current).clipDuration
        : 3600;
      const intervals = getNormalizedManualClipIntervals(prev);
      const cursor = resolveManualPackStartCursor(prev, hasAud, maxTimeline);
      const byId = new Map(prev.map((m) => [m.id, m]));
      const ordered = [...intervals].reverse().map((iv) => byId.get(iv.id)!).filter(Boolean);
      return packManualClipsSequentially(ordered, cursor, hasAud, maxTimeline);
    });
  }, [audioRef, configRef, getEffectiveTimelineBounds, mediaItemsRef, pushImmediateHistory, setMediaItems]);

  const handleSortClipsByDate = useCallback(
    (direction: 'asc' | 'desc') => {
      if (mediaItemsRef.current.length < 2) return;
      pushImmediateHistory();
      setMediaItems((prev) => {
        const sorted = [...prev].sort((a, b) => compareMediaByCreatedDate(a, b, direction));
        if (configRef.current.slideshowMode !== 'manual') {
          return sorted;
        }
        const hasAud = Boolean(audioRef.current);
        const maxTimeline = hasAud
          ? getEffectiveTimelineBounds(configRef.current, prev, audioRef.current).clipDuration
          : 3600;
        const cursor = resolveManualPackStartCursor(prev, hasAud, maxTimeline);
        return packManualClipsSequentially(sorted, cursor, hasAud, maxTimeline);
      });
      showUndoToast(tFor(langRef.current).toastSortedByDate);
    },
    [
      audioRef,
      configRef,
      getEffectiveTimelineBounds,
      langRef,
      mediaItemsRef,
      pushImmediateHistory,
      setMediaItems,
      showUndoToast,
    ]
  );

  const handleSetClipTransition = useCallback(
    (id: string, transitionOut: SlideTransitionType, applyAll = false) => {
      pushImmediateHistory();
      if (applyAll) {
        setConfig((prev) => ({ ...prev, transitionType: transitionOut }));
        setMediaItems((prev) => prev.map((m) => ({ ...m, transitionOut })));
      } else {
        const cfg = configRef.current;
        const needsModeSwitch =
          mediaItemsRef.current.length > 1 &&
          cfg.slideshowMode !== 'custom_durations' &&
          cfg.slideshowMode !== 'manual';
        const bounds = needsModeSwitch
          ? getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current)
          : null;
        setMediaItems((prev) => {
          const base =
            needsModeSwitch && bounds
              ? snapshotSegmentDurations(prev, bounds.clipDuration, cfg, beatCutTimestamps)
              : prev;
          return base.map((m) => (m.id === id ? { ...m, transitionOut } : m));
        });
        if (needsModeSwitch) {
          setConfig((prev) => ({ ...prev, slideshowMode: 'custom_durations' }));
        }
      }
    },
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      setConfig,
      setMediaItems,
    ]
  );

  const handleMaterializeLoopSegment = useCallback(
    (upToStepIndex: number) => {
      const items = mediaItemsRef.current;
      const cfg = configRef.current;
      if (items.length === 0) return;
      const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
      const segments = computeClipTimelineSegments(
        items,
        bounds.clipDuration,
        cfg,
        beatCutTimestamps
      );
      if (upToStepIndex < items.length || upToStepIndex >= segments.length) return;

      pushImmediateHistory();
      const baseList = snapshotSegmentDurations(items, bounds.clipDuration, cfg, beatCutTimestamps);
      const additions: VisualMediaState[] = [];
      for (let i = items.length; i <= upToStepIndex; i++) {
        const seg = segments[i];
        const orig = items[seg.clipIndex];
        if (!orig) continue;
        const newId = createItemId();
        const clonedVideo = cloneClipVideoElement(orig);
        additions.push({
          ...orig,
          id: newId,
          durationSec: Math.max(0.5, Number((seg.endSec - seg.startSec).toFixed(2))),
          transform: { ...(orig.transform || DEFAULT_CLIP_TRANSFORM) },
          generatorParams: orig.generatorParams ? { ...orig.generatorParams } : undefined,
          overlayEffect: orig.overlayEffect
            ? {
                ...orig.overlayEffect,
                params: orig.overlayEffect.params ? { ...orig.overlayEffect.params } : undefined,
              }
            : undefined,
          videoElement: orig.kind === 'video' ? clonedVideo : undefined,
        });
      }
      const next = [...baseList, ...additions];
      setMediaItems(next);
      if (additions.length > 0) {
        const lastNewId = additions[additions.length - 1].id;
        setSelectedClipId(lastNewId);
        setSelectedClipIds([lastNewId]);
      }
      if (cfg.slideshowMode !== 'custom_durations') {
        setConfig((prev) => ({ ...prev, slideshowMode: 'custom_durations' }));
      }
    },
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      createItemId,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      setConfig,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
    ]
  );

  const handleCycleClipTransition = useCallback(
    (id: string) => {
      const order: SlideTransitionType[] = [
        'crossfade',
        'zoom_cross',
        'wipe_right',
        'dip_black',
        'slide',
        'cut',
      ];
      pushImmediateHistory();
      if (
        configRef.current.slideshowMode !== 'custom_durations' &&
        configRef.current.slideshowMode !== 'manual'
      ) {
        setConfig((prev) => {
          const idx = order.indexOf(prev.transitionType);
          return { ...prev, transitionType: order[(idx + 1) % order.length] };
        });
        return;
      }
      setMediaItems((prev) =>
        prev.map((m) => {
          if (m.id !== id) return m;
          const idx = order.indexOf(m.transitionOut);
          return { ...m, transitionOut: order[(idx + 1) % order.length] };
        })
      );
    },
    [configRef, pushImmediateHistory, setConfig, setMediaItems]
  );

  const handleReorderClip = useCallback(
    (fromIdx: number, toIdx: number) => {
      if (fromIdx === toIdx) return;
      pushImmediateHistory();
      setMediaItems((prev) => {
        if (fromIdx < 0 || toIdx < 0 || fromIdx >= prev.length || toIdx >= prev.length) {
          return prev;
        }
        if (configRef.current.slideshowMode !== 'manual') {
          const copy = [...prev];
          const [moved] = copy.splice(fromIdx, 1);
          copy.splice(toIdx, 0, moved);
          return copy;
        }
        const hasAud = Boolean(audioRef.current);
        const maxTimeline = hasAud
          ? getEffectiveTimelineBounds(configRef.current, prev, audioRef.current).clipDuration
          : 3600;
        const movedItem = prev[fromIdx];
        const targetItem = prev[toIdx];
        const intervals = getNormalizedManualClipIntervals(prev);
        const cursor = resolveManualPackStartCursor(prev, hasAud, maxTimeline);
        const byId = new Map(prev.map((m) => [m.id, m]));
        const ordered = intervals.map((iv) => byId.get(iv.id)!).filter(Boolean);
        const oFrom = ordered.findIndex((m) => m.id === movedItem.id);
        const oTo = ordered.findIndex((m) => m.id === targetItem.id);
        if (oFrom >= 0 && oTo >= 0) {
          const [moved] = ordered.splice(oFrom, 1);
          ordered.splice(oTo, 0, moved);
        }
        return packManualClipsSequentially(ordered, cursor, hasAud, maxTimeline);
      });
    },
    [audioRef, configRef, getEffectiveTimelineBounds, pushImmediateHistory, setMediaItems]
  );

  const handleSplitClipAtPlayhead = useCallback(() => {
    const items = mediaItemsRef.current;
    if (items.length === 0) return;
    const cfg = configRef.current;
    const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
    const clipDuration = bounds.clipDuration;
    const localTime = Math.max(0, Math.min(clipDuration, currentTimeRef.current - bounds.trimBase));
    const segments = computeClipTimelineSegments(
      items,
      clipDuration,
      cfg,
      beatCutTimestamps
    );
    if (segments.length === 0) return;

    const segIndex = segments.findIndex((s) => localTime >= s.startSec && localTime < s.endSec);
    if (segIndex === -1) return;
    const seg = segments[segIndex];
    const targetClip = items[seg.clipIndex];
    if (!targetClip) return;

    const segDur = seg.endSec - seg.startSec;
    const offsetInSeg = localTime - seg.startSec;
    if (segDur < 1.0 || offsetInSeg < 0.35 || segDur - offsetInSeg < 0.35) return;

    pushImmediateHistory();
    const firstDur = Number(offsetInSeg.toFixed(2));
    const secondDur = Number((segDur - offsetInSeg).toFixed(2));

    const baseItems = snapshotSegmentDurations(items, clipDuration, cfg, beatCutTimestamps);
    const workingItems = [...baseItems];
    let targetReplaceIndex = seg.clipIndex;

    if (seg.isLoopRepeat) {
      // Playhead is inside a loop repeat: materialize repeated segments up to segIndex first
      for (let i = items.length; i <= segIndex; i++) {
        const repSeg = segments[i];
        const orig = items[repSeg.clipIndex];
        if (!orig) continue;
        workingItems.push({
          ...orig,
          id: createItemId(),
          durationSec: Math.max(0.5, Number((repSeg.endSec - repSeg.startSec).toFixed(2))),
          videoElement: cloneClipVideoElement(orig),
          transform: { ...(orig.transform || DEFAULT_CLIP_TRANSFORM) },
          generatorParams: orig.generatorParams ? { ...orig.generatorParams } : undefined,
          overlayEffect: orig.overlayEffect
            ? {
                ...orig.overlayEffect,
                params: orig.overlayEffect.params ? { ...orig.overlayEffect.params } : undefined,
              }
            : undefined,
        });
      }
      targetReplaceIndex = workingItems.length - 1;
    }

    const sourceForSplit = workingItems[targetReplaceIndex];
    if (!sourceForSplit) return;

    const newId = createItemId();
    const secondVideo = cloneClipVideoElement(sourceForSplit);

    // Split Ken Burns keyframes smoothly at the splice ratio so motion stays continuous across the cut
    const baseTransform = sourceForSplit.transform || DEFAULT_CLIP_TRANSFORM;
    const splitRatio = Math.max(0, Math.min(1, firstDur / Math.max(0.1, segDur)));
    const lerpVal = (start: number, end: number) =>
      Number((start + (end - start) * splitRatio).toFixed(3));
    const endScale = baseTransform.endScale ?? baseTransform.scale;
    const endOffsetX = baseTransform.endOffsetX ?? baseTransform.offsetX;
    const endOffsetY = baseTransform.endOffsetY ?? baseTransform.offsetY;
    const midScale = lerpVal(baseTransform.scale, endScale);
    const midOffsetX = lerpVal(baseTransform.offsetX, endOffsetX);
    const midOffsetY = lerpVal(baseTransform.offsetY, endOffsetY);

    let secondSourceStart = sourceForSplit.sourceStartSec;
    if (sourceForSplit.kind === 'video') {
      const rate = Math.max(0.25, sourceForSplit.playbackRate || 1);
      const rawNextStart = (sourceForSplit.sourceStartSec || 0) + firstDur * rate;
      const vDur = sourceForSplit.videoDuration || 0;
      secondSourceStart = Number(
        (vDur > 0.2 ? rawNextStart % vDur : rawNextStart).toFixed(2)
      );
    }

    const firstClip: VisualMediaState = {
      ...sourceForSplit,
      startSec: Number(seg.startSec.toFixed(2)),
      durationSec: firstDur,
      // Splitting a continuous shot must place a hard cut at the seam rather than duplicating its outgoing fade
      transitionOut: 'cut',
      transitionDurationSec: 0,
      transform: {
        ...baseTransform,
        endScale: midScale,
        endOffsetX: midOffsetX,
        endOffsetY: midOffsetY,
      },
      generatorParams: sourceForSplit.generatorParams ? { ...sourceForSplit.generatorParams } : undefined,
      overlayEffect: sourceForSplit.overlayEffect
        ? {
            ...sourceForSplit.overlayEffect,
            params: sourceForSplit.overlayEffect.params ? { ...sourceForSplit.overlayEffect.params } : undefined,
          }
        : undefined,
    };
    const secondClip: VisualMediaState = {
      ...sourceForSplit,
      id: newId,
      startSec: Number((seg.startSec + firstDur).toFixed(2)),
      durationSec: secondDur,
      sourceStartSec: secondSourceStart,
      videoElement: secondVideo,
      transform: {
        ...baseTransform,
        scale: midScale,
        offsetX: midOffsetX,
        offsetY: midOffsetY,
        endScale,
        endOffsetX,
        endOffsetY,
      },
      generatorParams: sourceForSplit.generatorParams ? { ...sourceForSplit.generatorParams } : undefined,
      overlayEffect: sourceForSplit.overlayEffect
        ? {
            ...sourceForSplit.overlayEffect,
            params: sourceForSplit.overlayEffect.params ? { ...sourceForSplit.overlayEffect.params } : undefined,
          }
        : undefined,
    };

    workingItems.splice(targetReplaceIndex, 1, firstClip, secondClip);
    setMediaItems(workingItems);
    setSelectedClipId(newId);
    setSelectedClipIds([newId]);
    setSelectedFxId(null);
    if (cfg.slideshowMode !== 'custom_durations' && cfg.slideshowMode !== 'manual') {
      setConfig((prev) => ({ ...prev, slideshowMode: 'custom_durations' }));
    }
  }, [
    audioRef,
    beatCutTimestamps,
    configRef,
    createItemId,
    currentTimeRef,
    getEffectiveTimelineBounds,
    mediaItemsRef,
    pushImmediateHistory,
    setConfig,
    setMediaItems,
    setSelectedClipId,
    setSelectedClipIds,
    setSelectedFxId,
  ]);

  const removeClipsByIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const prev = mediaItemsRef.current;
      const idSet = new Set(ids);
      const targets = prev.filter((item) => idSet.has(item.id));
      if (targets.length === 0) return;
      pushImmediateHistory();
      for (const target of targets) {
        if (target.kind === 'video') {
          detachClipVideoElement(target.videoElement);
        }
      }
      const cfg = configRef.current;
      let remaining = prev.filter((item) => !idSet.has(item.id));
      if (cfg.slideshowMode === 'manual' && cfg.autoRippleOnDelete && remaining.length > 0) {
        const bounds = getEffectiveTimelineBounds(cfg, prev, audioRef.current);
        const maxTimeline = audioRef.current ? bounds.clipDuration : 3600;
        const beats = trackBeatGrid.beats.length > 0 ? [0, ...trackBeatGrid.beats] : [];
        remaining = closeAllManualGapsAndFitBeats(
          remaining,
          beats,
          maxTimeline,
          Boolean(audioRef.current)
        );
      }
      setMediaItems(remaining);
      const nextIds = selectedClipIdsRef.current.filter((cid) => !idSet.has(cid));
      const fallback = remaining[0]?.id ?? null;
      setSelectedClipIds(nextIds.length > 0 ? nextIds : fallback ? [fallback] : []);
      if (!selectedClipIdRef.current || idSet.has(selectedClipIdRef.current)) {
        setSelectedClipId(nextIds[0] ?? fallback);
      }
      showUndoToast(tFor(langRef.current).toastClipDeleted);
    },
    [
      audioRef,
      configRef,
      detachClipVideoElement,
      getEffectiveTimelineBounds,
      langRef,
      mediaItemsRef,
      pushImmediateHistory,
      selectedClipIdRef,
      selectedClipIdsRef,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      showUndoToast,
      trackBeatGrid.beats,
    ]
  );

  const handleRemoveVisual = useCallback(
    (id: string) => {
      removeClipsByIds([id]);
    },
    [removeClipsByIds]
  );

  const handleRippleDeleteSelected = useCallback(() => {
    if (selectedFxIdRef.current) {
      handleRemoveFxOverlay(selectedFxIdRef.current);
      return;
    }
    const items = mediaItemsRef.current;
    if (items.length === 0) return;
    const validSet = new Set(items.map((m) => m.id));
    const multi = selectedClipIdsRef.current.filter((cid) => validSet.has(cid));
    if (multi.length > 0) {
      removeClipsByIds(multi);
    } else {
      const targetId = selectedClipIdRef.current || items[0].id;
      removeClipsByIds([targetId]);
    }
  }, [handleRemoveFxOverlay, mediaItemsRef, removeClipsByIds, selectedClipIdRef, selectedClipIdsRef, selectedFxIdRef]);

  const handleClearVisuals = useCallback(() => {
    if (mediaItemsRef.current.length === 0) return;
    pushImmediateHistory();
    for (const item of mediaItemsRef.current) {
      if (item.kind === 'video') {
        detachClipVideoElement(item.videoElement);
      }
    }
    setMediaItems([]);
    setSelectedClipId(null);
    setSelectedClipIds([]);
  }, [detachClipVideoElement, mediaItemsRef, pushImmediateHistory, setMediaItems, setSelectedClipId, setSelectedClipIds]);

  return {
    handleUpdateClip,
    handleMoveClipPosition,
    handleMoveClipGroup,
    handleCloseTimelineGap,
    handleCloseAllGaps,
    handleTrimClipLeftEdge,
    handleSelectClip,
    handleSelectFx,
    handleInspectClip,
    handleInspectFx,
    handleDuplicateClip,
    handleFitClipsToAudio,
    handleFitTrimToClips,
    handleReverseClips,
    handleSortClipsByDate,
    handleSetClipTransition,
    handleMaterializeLoopSegment,
    handleCycleClipTransition,
    handleReorderClip,
    handleSplitClipAtPlayhead,
    removeClipsByIds,
    handleRemoveVisual,
    handleRippleDeleteSelected,
    handleClearVisuals,
  };
}
