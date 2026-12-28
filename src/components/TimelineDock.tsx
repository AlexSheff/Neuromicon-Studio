import {
  GripHorizontal,
  Plus,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { tFor } from '../i18n';
import { TimelinePortals } from './timeline/TimelinePortals';
import { TimelineSecondaryTracks } from './timeline/TimelineSecondaryTracks';
import { TimelineClipsTrack } from './timeline/TimelineClipsTrack';
import { TimelineToolbar } from './timeline/TimelineToolbar';
import {
  DOCK_COLLAPSED_STORAGE,
  DOCK_HEIGHT_STORAGE,
  drawWaveformCanvas,
  formatRulerTick,
  readStoredBool,
  readStoredHeight,
  safeReleasePointerCapture,
  safeSetPointerCapture,
} from './timeline/timelineUtils';
import {
  AudioTrackState,
  BeatSyncMode,
  GeneratorEffectId,
  Language,
  OverlayBlendMode,
  OverlayLayer,
  SlideTransitionType,
  SlideshowMode,
  StudioConfig,
  SyncAnalysisMode,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../types/studio';
import {
  computeClipTimelineSegments,
  getTimelineSpanSec,
  packTimelineLanes,
  snapTimeToBeat,
  TrackStructureAnalysis,
} from '../utils/audioAnalyzer';

interface TimelineDockProps {
  lang: Language;
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  selectedClipId: string | null;
  selectedClipIds?: string[];
  selectedFxId: string | null;
  beatCutTimestamps: number[];
  config: StudioConfig;
  currentTime: number;
  onSeekAbsolute: (sec: number) => void;
  onSelectClip: (
    id: string,
    modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }
  ) => void;
  onSelectFx: (id: string | null) => void;
  onInspectClip: (id: string) => void;
  onInspectFx: (id: string) => void;
  onUpdateClip: (id: string, patch: Partial<VisualMediaState>) => void;
  onMoveClipPosition?: (clipId: string, rawStartSec: number, disableSnap?: boolean) => void;
  onMoveClipGroup?: (clipIds: string[], rawTargetStartSec: number) => void;
  onCloseTimelineGap?: (gapStartSec: number, gapEndSec: number) => void;
  onCloseAllGaps?: (fitBeatsAndMusic?: boolean) => void;
  onTrimClipLeftEdge?: (
    clipId: string,
    nextStartSec: number,
    nextDurSec: number,
    nextSourceStartSec?: number
  ) => void;
  onDropBinItemToTimeline?: (binItemId: string, atTimeSec: number) => void;
  onDropFilesToTimeline?: (files: File[], atTimeSec: number) => void;
  onApplyClipOverlay: (
    clipId: string,
    effect: GeneratorEffectId,
    blend?: OverlayBlendMode,
    opacity?: number,
    snapshotGlobalParams?: boolean
  ) => void;
  onVisualFiles: (files: File[]) => void;
  onDuplicateClip: (id: string) => void;
  onAutoReplaceClip?: (id: string) => void;
  onReorderClip: (fromIdx: number, toIdx: number) => void;
  onReverseClips: () => void;
  onSortClipsByDate?: (direction: 'asc' | 'desc') => void;
  onCycleClipTransition: (id: string) => void;
  onSetClipTransition: (id: string, tr: SlideTransitionType, applyAll?: boolean) => void;
  onAddGeneratorScene: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    snapshotGlobalParams?: boolean
  ) => void;
  onAddFxOverlay: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    target?: 'clip' | 'playhead',
    snapshotGlobalParams?: boolean
  ) => void;
  onUpdateFxOverlay: (id: string, patch: Partial<TimelineGeneratorOverlay>) => void;
  onDuplicateFxOverlay: (id: string) => void;
  onRemoveFxOverlay: (id: string) => void;
  onFitFxToSelectedClip: (fxId: string) => void;
  onSnapFxOverlaysToBeats: () => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayLayer>) => void;
  onMaterializeLoopSegment?: (upToStepIndex: number) => void;
  onSplitClipAtPlayhead: () => void;
  onRippleDeleteSelected: () => void;
  onToggleSnapToBeats: () => void;
  onToggleStretchMode?: () => void;
  onToggleAutoRipple?: () => void;
  onAddBeatMarker: () => void;
  onToggleBeatMarkerAt: (absSec: number) => void;
  onClearBeatMarkers: () => void;
  onAutoBeatSyncClips: (
    mode?: BeatSyncMode,
    applyMotionAndTrans?: boolean,
    analysisModeOverride?: SyncAnalysisMode
  ) => void;
  trackBpm: number;
  beatGridPoints: number[];
  beatDownbeatOffset?: number;
  beatMetronomeEnabled?: boolean;
  onToggleMetronome?: () => void;
  songStructure?: TrackStructureAnalysis | null;
  onRegenerateSection?: (startSec: number, endSec: number) => void;
  onUpdateConfig?: (patch: Partial<StudioConfig>) => void;
  onSetTrimStart: (sec: number) => void;
  onSetTrimEnd: (sec: number) => void;
  onChangeSlideshowMode?: (mode: SlideshowMode) => void;
  onMuteAllClipAudio?: (muted: boolean) => void;
  onToggleBottomAudioTrack?: (show: boolean) => void;
  autoZoomSignal?: { nonce: number; targetZoom: number; focusStartSec?: number } | null;
}

type GenAddTarget = 'fx_track' | 'clip_overlay' | 'clip_scene';

interface TimelineTrackDesc {
  id: 'ruler' | 'clips' | 'fx' | 'overlays' | 'audio' | 'subtitles';
  heightPx: number;
}

interface PopoverCoords {
  left: number;
  bottom: number;
}

export function TimelineDock({
  lang,
  audio,
  mediaItems,
  selectedClipId,
  selectedClipIds,
  selectedFxId,
  beatCutTimestamps,
  config,
  currentTime,
  onSeekAbsolute,
  onSelectClip,
  onSelectFx,
  onInspectClip,
  onInspectFx,
  onUpdateClip,
  onMoveClipPosition,
  onMoveClipGroup,
  onCloseTimelineGap,
  onCloseAllGaps,
  onTrimClipLeftEdge,
  onDropBinItemToTimeline,
  onDropFilesToTimeline,
  onApplyClipOverlay,
  onVisualFiles,
  onDuplicateClip,
  onAutoReplaceClip,
  onReorderClip,
  onReverseClips,
  onSortClipsByDate,
  onSetClipTransition,
  onAddGeneratorScene,
  onAddFxOverlay,
  onUpdateFxOverlay,
  onDuplicateFxOverlay,
  onRemoveFxOverlay,
  onFitFxToSelectedClip,
  onSnapFxOverlaysToBeats,
  onUpdateOverlay,
  onMaterializeLoopSegment,
  onSplitClipAtPlayhead,
  onRippleDeleteSelected,
  onToggleSnapToBeats,
  onToggleStretchMode,
  onToggleAutoRipple,
  onAddBeatMarker,
  onToggleBeatMarkerAt,
  onClearBeatMarkers,
  onAutoBeatSyncClips,
  trackBpm,
  beatGridPoints,
  beatDownbeatOffset = 0,
  beatMetronomeEnabled = false,
  onToggleMetronome,
  songStructure = null,
  onRegenerateSection,
  onUpdateConfig,
  onSetTrimStart,
  onSetTrimEnd,
  onChangeSlideshowMode,
  onMuteAllClipAudio,
  onToggleBottomAudioTrack,
  autoZoomSignal,
}: TimelineDockProps) {
  const t = tFor(lang);

  const [collapsed, setCollapsed] = useState(() => readStoredBool(DOCK_COLLAPSED_STORAGE, false));
  const [dockHeightPx, setDockHeightPx] = useState(() => readStoredHeight(DOCK_HEIGHT_STORAGE, 210));
  const [followPlayhead, setFollowPlayhead] = useState(true);
  const [selectedLoopSegIdx, setSelectedLoopSegIdx] = useState<number | null>(null);

  const [genMenuOpen, setGenMenuOpen] = useState(false);
  const [genCoords, setGenCoords] = useState<PopoverCoords | null>(null);
  const [genTarget, setGenTarget] = useState<GenAddTarget>('fx_track');

  const [beatSyncOpen, setBeatSyncOpen] = useState(false);
  const [beatSyncCoords, setBeatSyncCoords] = useState<PopoverCoords | null>(null);
  const [beatSyncMotion, setBeatSyncMotion] = useState(true);

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [moreCoords, setMoreCoords] = useState<PopoverCoords | null>(null);

  const [transMenu, setTransMenu] = useState<{
    clipId: string;
    coords: PopoverCoords;
  } | null>(null);

  const [timelineZoom, setTimelineZoom] = useState(1);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [clipDropPreview, setClipDropPreview] = useState<{
    pct: number;
    anchoredToPlayhead: boolean;
    gapStartPct?: number;
    gapWidthPct?: number;
    gapDurSec?: number;
  } | null>(null);
  const [clipDragHud, setClipDragHud] = useState<{
    clipId: string;
    mode: 'move' | 'left' | 'right';
    startSec: number;
    endSec: number;
    durSec: number;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const masterTimelineRef = useRef<HTMLDivElement>(null);
  const masterCanvasRef = useRef<HTMLCanvasElement>(null);
  const seqScrollRef = useRef<HTMLDivElement>(null);
  const seqInnerRef = useRef<HTMLDivElement>(null);
  const seqAudioCanvasRef = useRef<HTMLCanvasElement>(null);
  const [seqViewport, setSeqViewport] = useState<{ scrollLeft: number; viewWidth: number }>({
    scrollLeft: 0,
    viewWidth: 1200,
  });
  const masterWaveRafRef = useRef<number | null>(null);
  const seqWaveRafRef = useRef<number | null>(null);
  const masterWaveTimerRef = useRef<number | null>(null);
  const seqWaveTimerRef = useRef<number | null>(null);
  const masterWaveForceRef = useRef(false);
  const seqWaveForceRef = useRef(false);
  const masterWaveLastDrawRef = useRef(0);
  const seqWaveLastDrawRef = useRef(0);
  const masterWaveOptsRef = useRef<{
    peaks: ArrayLike<number>;
    duration: number;
    playedSec: number;
    trimStartSec: number;
    trimEndSec: number;
  } | null>(null);
  const seqWaveOptsRef = useRef<{
    peaks: ArrayLike<number>;
    duration: number;
    playedSec: number;
    zoom: number;
  }>({ peaks: [], duration: 1, playedSec: 0, zoom: 1 });
  const seqScrollRafRef = useRef<number | null>(null);

  const genBtnRef = useRef<HTMLButtonElement>(null);
  const beatSyncBtnRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);

  const genPortalRef = useRef<HTMLDivElement>(null);
  const beatSyncPortalRef = useRef<HTMLDivElement>(null);
  const morePortalRef = useRef<HTMLDivElement>(null);
  const transPortalRef = useRef<HTMLDivElement>(null);

  const trimDragModeRef = useRef<'in' | 'out' | null>(null);
  const dockResizeRef = useRef<{ startY: number; startH: number } | null>(null);
  const lastDragMovedRef = useRef(false);
  const clipResizeRef = useRef<{
    clipId: string;
    mode: 'move' | 'left' | 'right';
    kind: VisualMediaState['kind'];
    segStartSec: number;
    groupClipIds?: string[];
    groupStartSec?: number;
    groupTotalDurSec?: number;
    origSourceStartSec: number;
    playbackRate: number;
    startX: number;
    startDur: number;
    prevLimitSec: number;
    nextLimitSec: number;
    trackScaleSec: number;
    hasMoved: boolean;
  } | null>(null);
  const fxDragRef = useRef<{
    fxId: string;
    mode: 'move' | 'left' | 'right';
    startX: number;
    origStart: number;
    origDur: number;
    trackScaleSec: number;
  } | null>(null);
  const ovDragRef = useRef<{
    ovId: string;
    mode: 'move' | 'left' | 'right';
    startX: number;
    origStart: number;
    origDur: number;
    trackScaleSec: number;
  } | null>(null);

  const closeAllPopovers = useCallback(() => {
    setGenMenuOpen(false);
    setBeatSyncOpen(false);
    setMoreMenuOpen(false);
    setTransMenu(null);
  }, []);

  // Persist dock collapsed state & height
  useEffect(() => {
    try {
      window.localStorage.setItem(DOCK_COLLAPSED_STORAGE, collapsed ? '1' : '0');
    } catch {
      // ignore
    }
  }, [collapsed]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DOCK_HEIGHT_STORAGE, String(Math.round(dockHeightPx)));
    } catch {
      // ignore
    }
  }, [dockHeightPx]);

  // Global outside pointerdown & Escape/Resize handlers for portal popovers
  useEffect(() => {
    const hasOpen = genMenuOpen || beatSyncOpen || moreMenuOpen || Boolean(transMenu);
    if (!hasOpen) return;

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        genBtnRef.current?.contains(target) ||
        genPortalRef.current?.contains(target) ||
        beatSyncBtnRef.current?.contains(target) ||
        beatSyncPortalRef.current?.contains(target) ||
        moreBtnRef.current?.contains(target) ||
        morePortalRef.current?.contains(target) ||
        transPortalRef.current?.contains(target)
      ) {
        return;
      }
      closeAllPopovers();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeAllPopovers();
      }
    };

    const onViewportChange = () => {
      closeAllPopovers();
    };

    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [beatSyncOpen, closeAllPopovers, genMenuOpen, moreMenuOpen, transMenu]);

  // Dock vertical resize drag
  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (!dockResizeRef.current) return;
      const delta = dockResizeRef.current.startY - e.clientY;
      const nextH = Math.max(148, Math.min(360, dockResizeRef.current.startH + delta));
      setDockHeightPx(nextH);
    };
    const onPointerUp = () => {
      dockResizeRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  const contentSpanSec = audio
    ? Math.max(0.5, config.trimEnd - config.trimStart)
    : getTimelineSpanSec(mediaItems, config);

  const clipDuration = audio
    ? contentSpanSec
    : Math.max(24, Math.ceil((contentSpanSec + Math.max(12, contentSpanSec * 0.35)) / 4) * 4);

  const trimBase = audio ? config.trimStart : 0;
  const localTime = Math.max(0, Math.min(clipDuration, currentTime - trimBase));

  const clipSegments = computeClipTimelineSegments(
    mediaItems,
    contentSpanSec,
    config,
    beatCutTimestamps
  );

  const selectedIndex = useMemo(() => {
    if (mediaItems.length === 0) return -1;
    const idx = mediaItems.findIndex((m) => m.id === selectedClipId);
    return idx >= 0 ? idx : 0;
  }, [mediaItems, selectedClipId]);

  const selectedClip = selectedIndex >= 0 ? mediaItems[selectedIndex] : null;
  const effectiveSelectedIds = useMemo(() => {
    const valid = new Set(mediaItems.map((m) => m.id));
    const filtered = (selectedClipIds || []).filter((id) => valid.has(id));
    if (filtered.length > 0) return filtered;
    return selectedClip ? [selectedClip.id] : [];
  }, [mediaItems, selectedClip, selectedClipIds]);

  const manualGaps = useMemo(() => {
    if (config.slideshowMode !== 'manual' || clipSegments.length === 0) return [];
    const sorted = [...clipSegments]
      .filter((s) => !s.isLoopRepeat)
      .sort((a, b) => a.startSec - b.startSec);
    const gaps: Array<{ startSec: number; endSec: number; durSec: number }> = [];
    let cursor = 0;
    for (const seg of sorted) {
      if (seg.startSec - cursor >= 0.25) {
        gaps.push({
          startSec: Number(cursor.toFixed(2)),
          endSec: Number(seg.startSec.toFixed(2)),
          durSec: Number((seg.startSec - cursor).toFixed(2)),
        });
      }
      cursor = Math.max(cursor, seg.endSec);
    }
    return gaps;
  }, [clipSegments, config.slideshowMode]);

  const fxOverlays = config.fxOverlays || [];
  const selectedFx = useMemo(
    () => (selectedFxId ? fxOverlays.find((fx) => fx.id === selectedFxId) || null : null),
    [fxOverlays, selectedFxId]
  );

  // Clear loop-segment notice when switching away from a loop segment
  useEffect(() => {
    if (selectedLoopSegIdx === null) return;
    const seg = clipSegments[selectedLoopSegIdx];
    if (!seg || !seg.isLoopRepeat || mediaItems[seg.clipIndex]?.id !== selectedClipId) {
      setSelectedLoopSegIdx(null);
    }
  }, [clipSegments, mediaItems, selectedClipId, selectedLoopSegIdx]);

  // Multi-lane packing for FX Overlays & Overlay Layers
  const packedFx = useMemo(() => packTimelineLanes(fxOverlays), [fxOverlays]);

  const overlaySpans = useMemo(
    () =>
      config.overlays.map((ov) => {
        const startSec = Math.max(0, ov.startSec ?? 0);
        const rawDur =
          ov.durationSec && ov.durationSec > 0
            ? ov.durationSec
            : Math.max(0.4, contentSpanSec - startSec);
        return {
          ov,
          startSec,
          durationSec: Math.max(0.4, Math.min(clipDuration - startSec, rawDur)),
        };
      }),
    [clipDuration, config.overlays, contentSpanSec]
  );

  const packedOverlays = useMemo(() => packTimelineLanes(overlaySpans), [overlaySpans]);

  // Unified track height descriptor (keeps left labels & right tracks strictly aligned)
  const timelineTracks = useMemo<TimelineTrackDesc[]>(() => {
    const fxHeight = Math.max(32, packedFx.laneCount * 24 + 4);
    const tracks: TimelineTrackDesc[] = [
      { id: 'ruler', heightPx: 18 },
      { id: 'clips', heightPx: 44 },
      { id: 'fx', heightPx: fxHeight },
    ];
    if (config.overlays.length > 0) {
      tracks.push({
        id: 'overlays',
        heightPx: Math.max(28, packedOverlays.laneCount * 22 + 4),
      });
    }
    if (config.showBottomAudioTrack !== false) {
      tracks.push({ id: 'audio', heightPx: 32 });
    }
    if (config.subtitles.length > 0) {
      tracks.push({ id: 'subtitles', heightPx: 22 });
    }
    return tracks;
  }, [
    config.overlays.length,
    config.showBottomAudioTrack,
    config.subtitles.length,
    packedFx.laneCount,
    packedOverlays.laneCount,
  ]);

  const absBeatPoints = useMemo(() => {
    const autoAbs = beatCutTimestamps.map((b) => trimBase + b);
    const gridAbs = beatGridPoints.map((b) => trimBase + b);
    return Array.from(new Set([...autoAbs, ...gridAbs, ...config.manualBeatMarkers])).sort(
      (a, b) => a - b
    );
  }, [beatCutTimestamps, beatGridPoints, config.manualBeatMarkers, trimBase]);

  const relSnapPoints = useMemo(() => {
    const manRel = config.manualBeatMarkers
      .map((m) => Number((m - trimBase).toFixed(3)))
      .filter((r) => r >= 0 && r <= clipDuration);
    const cutBounds = clipSegments.flatMap((s) => [s.startSec, s.endSec]);
    return Array.from(
      new Set([0, clipDuration, ...beatGridPoints, ...beatCutTimestamps, ...manRel, ...cutBounds])
    ).sort((a, b) => a - b);
  }, [beatCutTimestamps, beatGridPoints, clipDuration, clipSegments, config.manualBeatMarkers, trimBase]);

  const rulerTicks = useMemo(() => {
    const visibleSec = clipDuration / timelineZoom;
    const step =
      visibleSec <= 3
        ? 0.25
        : visibleSec <= 6
          ? 0.5
          : visibleSec <= 15
            ? 1
            : visibleSec <= 35
              ? 2
              : visibleSec <= 80
                ? 5
                : 10;
    const ticks: number[] = [];
    for (let s = 0; s <= clipDuration + 0.001; s += step) {
      ticks.push(Number(s.toFixed(2)));
    }
    return ticks;
  }, [clipDuration, timelineZoom]);

  const trimmedWaveformSlice = useMemo(() => {
    if (!audio || audio.duration <= 0) return new Float32Array(0);
    const peaks = audio.waveformPeaks;
    const startIdx = Math.max(0, Math.floor((config.trimStart / audio.duration) * peaks.length));
    const endIdx = Math.min(
      peaks.length,
      Math.max(startIdx + 12, Math.ceil((config.trimEnd / audio.duration) * peaks.length))
    );
    return peaks.subarray(startIdx, endIdx);
  }, [audio, config.trimEnd, config.trimStart]);

  const playheadPct = Math.max(0, Math.min(100, (localTime / clipDuration) * 100));

  const scheduleMasterWaveformDraw = useCallback((forceImmediate = false) => {
    if (forceImmediate) {
      masterWaveForceRef.current = true;
      if (masterWaveTimerRef.current !== null) {
        window.clearTimeout(masterWaveTimerRef.current);
        masterWaveTimerRef.current = null;
      }
    }
    if (masterWaveRafRef.current !== null) return;
    masterWaveRafRef.current = window.requestAnimationFrame(() => {
      masterWaveRafRef.current = null;
      const opts = masterWaveOptsRef.current;
      if (!opts) {
        masterWaveForceRef.current = false;
        return;
      }
      const force = masterWaveForceRef.current;
      const now = performance.now();
      const elapsed = now - masterWaveLastDrawRef.current;
      if (!force && elapsed < 32) {
        // Schedule trailing repaint so the final scrub/stop position is never dropped
        if (masterWaveTimerRef.current === null) {
          masterWaveTimerRef.current = window.setTimeout(() => {
            masterWaveTimerRef.current = null;
            scheduleMasterWaveformDraw(true);
          }, Math.max(8, 34 - elapsed));
        }
        return;
      }
      masterWaveForceRef.current = false;
      masterWaveLastDrawRef.current = now;
      drawWaveformCanvas(masterCanvasRef.current, opts.peaks, {
        duration: opts.duration,
        playedSec: opts.playedSec,
        trimStartSec: opts.trimStartSec,
        trimEndSec: opts.trimEndSec,
        showTrimHighlight: true,
      });
    });
  }, []);

  const scheduleSeqWaveformDraw = useCallback((forceImmediate = false) => {
    if (forceImmediate) {
      seqWaveForceRef.current = true;
      if (seqWaveTimerRef.current !== null) {
        window.clearTimeout(seqWaveTimerRef.current);
        seqWaveTimerRef.current = null;
      }
    }
    if (seqWaveRafRef.current !== null) return;
    seqWaveRafRef.current = window.requestAnimationFrame(() => {
      seqWaveRafRef.current = null;
      const opts = seqWaveOptsRef.current;
      const force = seqWaveForceRef.current;
      const now = performance.now();
      const elapsed = now - seqWaveLastDrawRef.current;
      if (!force && elapsed < 32) {
        // Schedule trailing repaint so the final scrub/stop position is never dropped
        if (seqWaveTimerRef.current === null) {
          seqWaveTimerRef.current = window.setTimeout(() => {
            seqWaveTimerRef.current = null;
            scheduleSeqWaveformDraw(true);
          }, Math.max(8, 34 - elapsed));
        }
        return;
      }
      seqWaveForceRef.current = false;
      seqWaveLastDrawRef.current = now;
      drawWaveformCanvas(seqAudioCanvasRef.current, opts.peaks, {
        duration: opts.duration,
        playedSec: opts.playedSec,
        showTrimHighlight: false,
      });
    });
  }, []);

  // Cancel any pending RAF redraws and trailing timers on unmount
  useEffect(() => {
    return () => {
      if (masterWaveRafRef.current !== null) window.cancelAnimationFrame(masterWaveRafRef.current);
      if (seqWaveRafRef.current !== null) window.cancelAnimationFrame(seqWaveRafRef.current);
      if (masterWaveTimerRef.current !== null) window.clearTimeout(masterWaveTimerRef.current);
      if (seqWaveTimerRef.current !== null) window.clearTimeout(seqWaveTimerRef.current);
      if (seqScrollRafRef.current !== null) window.cancelAnimationFrame(seqScrollRafRef.current);
    };
  }, []);

  // Render crisp Master Waveform canvas (zero-copy + RAF-throttled)
  useEffect(() => {
    if (collapsed || !audio || audio.duration <= 0) {
      masterWaveOptsRef.current = null;
      return;
    }
    const prev = masterWaveOptsRef.current;
    const structuralChange =
      !prev ||
      prev.peaks !== audio.waveformPeaks ||
      prev.trimStartSec !== config.trimStart ||
      prev.trimEndSec !== config.trimEnd;
    masterWaveOptsRef.current = {
      peaks: audio.waveformPeaks,
      duration: audio.duration,
      playedSec: currentTime,
      trimStartSec: config.trimStart,
      trimEndSec: config.trimEnd,
    };
    scheduleMasterWaveformDraw(structuralChange);
  }, [audio, collapsed, config.trimEnd, config.trimStart, currentTime, scheduleMasterWaveformDraw]);

  // Render crisp Sequence Audio Slice Waveform canvas (zero-copy + RAF-throttled)
  useEffect(() => {
    if (collapsed) {
      seqWaveLastDrawRef.current = 0;
      return;
    }
    const prev = seqWaveOptsRef.current;
    const structuralChange =
      prev.peaks !== trimmedWaveformSlice ||
      prev.duration !== clipDuration ||
      prev.zoom !== timelineZoom;
    seqWaveOptsRef.current = {
      peaks: trimmedWaveformSlice,
      duration: clipDuration,
      playedSec: localTime,
      zoom: timelineZoom,
    };
    scheduleSeqWaveformDraw(structuralChange);
  }, [clipDuration, collapsed, localTime, scheduleSeqWaveformDraw, timelineZoom, trimmedWaveformSlice]);

  // Track horizontal viewport dimensions & repaint canvases on resize (RAF-coalesced)
  useEffect(() => {
    if (collapsed) return;
    const observers: ResizeObserver[] = [];
    const masterEl = masterTimelineRef.current;
    const seqEl = seqScrollRef.current;
    const innerEl = seqInnerRef.current;

    const syncViewport = () => {
      if (!seqEl) return;
      if (seqScrollRafRef.current !== null) return;
      seqScrollRafRef.current = window.requestAnimationFrame(() => {
        seqScrollRafRef.current = null;
        const nextLeft = seqEl.scrollLeft;
        const nextW = Math.max(120, seqEl.clientWidth);
        setSeqViewport((prev) =>
          Math.abs(prev.scrollLeft - nextLeft) < 2 && Math.abs(prev.viewWidth - nextW) < 2
            ? prev
            : { scrollLeft: nextLeft, viewWidth: nextW }
        );
      });
    };

    if (masterEl && typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        scheduleMasterWaveformDraw(true);
      });
      ro.observe(masterEl);
      observers.push(ro);
    }

    if ((seqEl || innerEl) && typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        syncViewport();
        scheduleSeqWaveformDraw(true);
      });
      if (seqEl) ro.observe(seqEl);
      if (innerEl) ro.observe(innerEl);
      observers.push(ro);
    }
    syncViewport();

    return () => {
      observers.forEach((ro) => ro.disconnect());
    };
  }, [collapsed, scheduleMasterWaveformDraw, scheduleSeqWaveformDraw]);

  // Virtualize clip segments for large timelines (> 80 clips) with generous overscan
  const visibleClipEntries = useMemo(() => {
    if (clipSegments.length <= 80 || clipDuration <= 0) {
      return clipSegments.map((seg, idx) => ({ seg, idx }));
    }
    const viewW = Math.max(120, seqViewport.viewWidth);
    const totalW = Math.max(viewW, viewW * timelineZoom);
    const overscanPx = Math.max(180, viewW * 0.25);
    const visStartSec = Math.max(0, ((seqViewport.scrollLeft - overscanPx) / totalW) * clipDuration);
    const visEndSec = Math.min(
      clipDuration,
      ((seqViewport.scrollLeft + viewW + overscanPx) / totalW) * clipDuration
    );
    const pinnedIds = new Set(effectiveSelectedIds);
    if (clipDragHud?.clipId) pinnedIds.add(clipDragHud.clipId);

    const out: { seg: (typeof clipSegments)[number]; idx: number }[] = [];
    for (let idx = 0; idx < clipSegments.length; idx++) {
      const seg = clipSegments[idx];
      const clipId = mediaItems[seg.clipIndex]?.id;
      const inView = seg.endSec >= visStartSec && seg.startSec <= visEndSec;
      if (inView || (clipId && pinnedIds.has(clipId))) {
        out.push({ seg, idx });
      }
    }
    return out;
  }, [
    clipDragHud?.clipId,
    clipDuration,
    clipSegments,
    effectiveSelectedIds,
    mediaItems,
    seqViewport.scrollLeft,
    seqViewport.viewWidth,
    timelineZoom,
  ]);

  // Anchored zoom: preserve timeline second at anchor screen X when zoom changes
  const applyAnchoredZoom = useCallback(
    (rawNextZoom: number, viewportClientX?: number) => {
      const nextZoom = Math.max(1, Math.min(16, Number(rawNextZoom.toFixed(1))));
      const scrollEl = seqScrollRef.current;
      if (!scrollEl) {
        setTimelineZoom(nextZoom);
        return;
      }

      const rect = scrollEl.getBoundingClientRect();
      const viewW = Math.max(1, scrollEl.clientWidth);
      const oldContentW = Math.max(viewW, scrollEl.scrollWidth);
      const anchorViewX =
        viewportClientX !== undefined
          ? Math.max(0, Math.min(viewW, viewportClientX - rect.left))
          : Math.max(0, Math.min(viewW, (playheadPct / 100) * oldContentW - scrollEl.scrollLeft));

      const ratioInTimeline = Math.max(
        0,
        Math.min(1, (scrollEl.scrollLeft + anchorViewX) / oldContentW)
      );

      setTimelineZoom(nextZoom);
      requestAnimationFrame(() => {
        const el = seqScrollRef.current;
        if (!el) return;
        const newContentW = el.clientWidth * nextZoom;
        el.scrollLeft = Math.max(0, ratioInTimeline * newContentW - anchorViewX);
      });
    },
    [playheadPct]
  );

  // Auto-zoom cleanly when auto-clip generates dense or appended segments so clips stay readable
  useEffect(() => {
    if (!autoZoomSignal) return;
    const nextZoom = Math.max(1, Math.min(16, Number(autoZoomSignal.targetZoom.toFixed(1))));
    setTimelineZoom(nextZoom);
    const focusSec = autoZoomSignal.focusStartSec ?? 0;
    requestAnimationFrame(() => {
      const el = seqScrollRef.current;
      if (!el) return;
      const contentW = el.clientWidth * nextZoom;
      const targetX = clipDuration > 0 ? (focusSec / clipDuration) * contentW : 0;
      el.scrollLeft = Math.max(0, Math.min(contentW - el.clientWidth, targetX - el.clientWidth * 0.15));
    });
  }, [autoZoomSignal, clipDuration]);

  // Auto-follow playhead when zoomed in
  useEffect(() => {
    if (!followPlayhead || timelineZoom <= 1 || collapsed) return;
    const el = seqScrollRef.current;
    if (!el) return;
    const viewW = el.clientWidth;
    const contentW = viewW * timelineZoom;
    if (contentW <= viewW + 2) return;

    const playheadX = (playheadPct / 100) * contentW;
    if (playheadX < el.scrollLeft + viewW * 0.12 || playheadX > el.scrollLeft + viewW * 0.85) {
      el.scrollLeft = Math.max(0, Math.min(contentW - viewW, playheadX - viewW * 0.35));
    }
  }, [collapsed, followPlayhead, playheadPct, timelineZoom]);

  const jumpScrollToPlayhead = useCallback(() => {
    const el = seqScrollRef.current;
    if (!el) return;
    const viewW = el.clientWidth;
    const contentW = viewW * timelineZoom;
    const playheadX = (playheadPct / 100) * contentW;
    el.scrollLeft = Math.max(0, Math.min(contentW - viewW, playheadX - viewW * 0.4));
  }, [playheadPct, timelineZoom]);

  const scrubMasterAtClientX = (clientX: number) => {
    if (!audio || !masterTimelineRef.current) return;
    const rect = masterTimelineRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    let targetSec = ratio * audio.duration;
    if (config.snapToBeats && absBeatPoints.length > 0) {
      targetSec = snapTimeToBeat(targetSec, absBeatPoints, 0.25);
    }
    onSeekAbsolute(targetSec);
  };

  const scrubSequenceAtClientX = (clientX: number) => {
    if (!seqInnerRef.current) return;
    const rect = seqInnerRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    let targetSec = trimBase + ratio * clipDuration;
    if (config.snapToBeats && absBeatPoints.length > 0) {
      targetSec = snapTimeToBeat(targetSec, absBeatPoints, 0.22);
    }
    onSeekAbsolute(targetSec);
  };

  const handleMasterPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !audio || trimDragModeRef.current) return;
    safeSetPointerCapture(e.currentTarget as HTMLElement, e.pointerId);
    scrubMasterAtClientX(e.clientX);
  };

  const handleMasterPointerMove = (e: React.PointerEvent) => {
    if (!audio || !masterTimelineRef.current || (e.buttons & 1) === 0) return;
    if (trimDragModeRef.current) {
      const rect = masterTimelineRef.current.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const sec = Number((ratio * audio.duration).toFixed(2));
      if (trimDragModeRef.current === 'in') {
        onSetTrimStart(sec);
      } else {
        onSetTrimEnd(sec);
      }
      return;
    }
    scrubMasterAtClientX(e.clientX);
  };

  const handleMasterPointerUp = (e?: React.PointerEvent) => {
    if (e) {
      safeReleasePointerCapture(e.currentTarget as HTMLElement, e.pointerId);
    }
    trimDragModeRef.current = null;
  };

  const handleSeqScrubPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || clipResizeRef.current || fxDragRef.current || ovDragRef.current) return;
    safeSetPointerCapture(e.currentTarget as HTMLElement, e.pointerId);
    scrubSequenceAtClientX(e.clientX);
  };

  const handleSeqScrubPointerMove = (e: React.PointerEvent) => {
    if ((e.buttons & 1) === 0 || clipResizeRef.current || fxDragRef.current || ovDragRef.current) return;
    scrubSequenceAtClientX(e.clientX);
  };

  const setClipDuration = (clipId: string, rawDur: number) => {
    const clamped = Math.max(0.5, Math.min(120, Number(rawDur.toFixed(2))));
    onUpdateClip(clipId, { durationSec: clamped });
  };

  const jumpToClipStart = (clipId: string) => {
    const seg = clipSegments.find((s) => mediaItems[s.clipIndex]?.id === clipId);
    if (seg) {
      onSeekAbsolute(trimBase + seg.startSec);
    }
  };

  const handlePickGenerator = (
    effect: Exclude<GeneratorEffectId, 'none'>,
    snapshotGlobal = false
  ) => {
    if (genTarget === 'fx_track') {
      onAddFxOverlay(effect, selectedClip ? 'clip' : 'playhead', snapshotGlobal);
    } else if (genTarget === 'clip_overlay' && selectedClip) {
      onApplyClipOverlay(selectedClip.id, effect, 'screen', 0.68, snapshotGlobal);
    } else {
      onAddGeneratorScene(effect, snapshotGlobal);
    }
    setGenMenuOpen(false);
  };

  const openAnchoredPopover = (el: HTMLElement | null, widthPx: number): PopoverCoords => {
    if (!el) return { left: 16, bottom: 180 };
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - widthPx - 8, r.left));
    const bottom = Math.max(12, window.innerHeight - r.top + 6);
    return { left, bottom };
  };

  const transitionOptions: { id: SlideTransitionType; label: string }[] = [
    { id: 'crossfade', label: t.transitionCrossfade },
    { id: 'zoom_cross', label: t.transitionZoomCross },
    { id: 'wipe_right', label: t.transitionWipeRight },
    { id: 'dip_black', label: t.transitionDipBlack },
    { id: 'slide', label: t.transitionSlide },
    { id: 'cut', label: t.transitionCut },
  ];

  const transMenuClip = transMenu
    ? mediaItems.find((m) => m.id === transMenu.clipId) || null
    : null;

  const activeLoopSeg =
    selectedLoopSegIdx !== null && clipSegments[selectedLoopSegIdx]?.isLoopRepeat
      ? clipSegments[selectedLoopSegIdx]
      : null;

  const handleTrimKeyDown = (side: 'in' | 'out', e: React.KeyboardEvent) => {
    if (!audio) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 1.0 : 0.25;
    const delta = e.key === 'ArrowRight' ? step : -step;
    if (side === 'in') {
      onSetTrimStart(Number(Math.max(0, Math.min(config.trimEnd - 0.5, config.trimStart + delta)).toFixed(2)));
    } else {
      onSetTrimEnd(
        Number(Math.min(audio.duration, Math.max(config.trimStart + 0.5, config.trimEnd + delta)).toFixed(2))
      );
    }
  };

  return (
    <section
      aria-label="Timeline"
      className="w-full max-w-full min-w-0 overflow-x-hidden shrink-0 border-t border-[#262B38] bg-[#0E1016] px-3 lg:px-4 pb-2 pt-0.5 space-y-1.5 relative z-20"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm,.m4v"
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          if (files.length > 0) onVisualFiles(files);
          e.target.value = '';
        }}
      />

      {/* Top Vertical Resize Grip Handle */}
      {!collapsed && (
        <div
          onPointerDown={(e) => {
            dockResizeRef.current = { startY: e.clientY, startH: dockHeightPx };
          }}
          title={t.timelineCollapseBtn}
          className="h-2 -mt-0.5 flex items-center justify-center cursor-ns-resize group select-none"
        >
          <GripHorizontal className="w-4 h-2.5 text-[#323849] group-hover:text-amber-400 transition-colors" />
        </div>
      )}

      {/* Row 1: Compact Single-Bar Timeline Tools + Selected Item + Beat Sync + Zoom */}
      <TimelineToolbar
        t={t}
        audio={audio}
        mediaItems={mediaItems}
        config={config}
        clipDuration={clipDuration}
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        followPlayhead={followPlayhead}
        setFollowPlayhead={setFollowPlayhead}
        timelineZoom={timelineZoom}
        manualGaps={manualGaps}
        selectedClip={selectedClip}
        selectedClipId={selectedClipId}
        effectiveSelectedIds={effectiveSelectedIds}
        selectedFx={selectedFx}
        selectedIndex={selectedIndex}
        selectedLoopSegIdx={selectedLoopSegIdx}
        setSelectedLoopSegIdx={setSelectedLoopSegIdx}
        activeLoopSeg={activeLoopSeg}
        beatSyncMotion={beatSyncMotion}
        beatSyncOpen={beatSyncOpen}
        setBeatSyncOpen={setBeatSyncOpen}
        setBeatSyncCoords={setBeatSyncCoords}
        genMenuOpen={genMenuOpen}
        setGenMenuOpen={setGenMenuOpen}
        setGenCoords={setGenCoords}
        moreMenuOpen={moreMenuOpen}
        setMoreMenuOpen={setMoreMenuOpen}
        setMoreCoords={setMoreCoords}
        fileInputRef={fileInputRef}
        genBtnRef={genBtnRef}
        beatSyncBtnRef={beatSyncBtnRef}
        moreBtnRef={moreBtnRef}
        trackBpm={trackBpm}
        transitionOptions={transitionOptions}
        openAnchoredPopover={openAnchoredPopover}
        closeAllPopovers={closeAllPopovers}
        applyAnchoredZoom={applyAnchoredZoom}
        jumpScrollToPlayhead={jumpScrollToPlayhead}
        setClipDuration={setClipDuration}
        onSelectClip={onSelectClip}
        onInspectClip={onInspectClip}
        onInspectFx={onInspectFx}
        onUpdateClip={onUpdateClip}
        onCloseAllGaps={onCloseAllGaps}
        onSplitClipAtPlayhead={onSplitClipAtPlayhead}
        onDuplicateClip={onDuplicateClip}
        onAutoReplaceClip={onAutoReplaceClip}
        onRippleDeleteSelected={onRippleDeleteSelected}
        onSetClipTransition={onSetClipTransition}
        onMaterializeLoopSegment={onMaterializeLoopSegment}
        onAutoBeatSyncClips={onAutoBeatSyncClips}
        onUpdateFxOverlay={onUpdateFxOverlay}
        onDuplicateFxOverlay={onDuplicateFxOverlay}
        onFitFxToSelectedClip={onFitFxToSelectedClip}
        onToggleSnapToBeats={onToggleSnapToBeats}
        onToggleAutoRipple={onToggleAutoRipple}
        onToggleStretchMode={onToggleStretchMode}
        onChangeSlideshowMode={onChangeSlideshowMode}
      />

      {/* Expanded Timeline Rows (Master Overview + Multi-Track Sequence) */}
      {!collapsed && (
        <div
          className="space-y-1.5 overflow-y-auto pr-0.5"
          style={{ maxHeight: `${dockHeightPx}px` }}
        >
          {/* Row 2: Master Full-Track Overview & Accessible Trim Brackets */}
          {audio && audio.duration > 0 && (
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-medium text-gray-500 w-20 shrink-0 truncate">
                {t.timelineMasterAudioLabel}
              </span>
              <div
                ref={masterTimelineRef}
                onPointerDown={handleMasterPointerDown}
                onPointerMove={handleMasterPointerMove}
                onPointerUp={handleMasterPointerUp}
                onPointerCancel={handleMasterPointerUp}
                className="flex-1 relative h-6 rounded border border-[#262B38] bg-[#0B0D11] overflow-hidden select-none cursor-ew-resize"
              >
                <canvas
                  ref={masterCanvasRef}
                  className="absolute inset-0 w-full h-full pointer-events-none"
                />

                {/* Active Trim Bracket Highlight & Expanded Accessible Handles */}
                <div
                  className="absolute top-0 bottom-0 bg-amber-500/12 border-y border-amber-500/45 pointer-events-none"
                  style={{
                    left: `${(config.trimStart / audio.duration) * 100}%`,
                    width: `${Math.max(1, ((config.trimEnd - config.trimStart) / audio.duration) * 100)}%`,
                  }}
                >
                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label={t.trimStartHandleAria}
                    aria-valuemin={0}
                    aria-valuemax={Number(Math.max(0, config.trimEnd - 0.5).toFixed(2))}
                    aria-valuenow={Number(config.trimStart.toFixed(2))}
                    onKeyDown={(e) => handleTrimKeyDown('in', e)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      trimDragModeRef.current = 'in';
                      safeSetPointerCapture(masterTimelineRef.current, e.pointerId);
                    }}
                    title={`${t.trimStartLabel}: ${config.trimStart.toFixed(1)}s`}
                    className="pointer-events-auto absolute top-0 bottom-0 left-0 w-6 -ml-3 flex items-center justify-center cursor-ew-resize z-20 focus:outline-none group"
                  >
                    <div className="w-1.5 h-full bg-amber-500 group-hover:bg-amber-400 group-focus:ring-2 group-focus:ring-cyan-400 rounded-xs" />
                  </div>
                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label={t.trimEndHandleAria}
                    aria-valuemin={Number(Math.min(audio.duration, config.trimStart + 0.5).toFixed(2))}
                    aria-valuemax={Number(audio.duration.toFixed(2))}
                    aria-valuenow={Number(config.trimEnd.toFixed(2))}
                    onKeyDown={(e) => handleTrimKeyDown('out', e)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      trimDragModeRef.current = 'out';
                      safeSetPointerCapture(masterTimelineRef.current, e.pointerId);
                    }}
                    title={`${t.trimEndLabel}: ${config.trimEnd.toFixed(1)}s`}
                    className="pointer-events-auto absolute top-0 bottom-0 right-0 w-6 -mr-3 flex items-center justify-center cursor-ew-resize z-20 focus:outline-none group"
                  >
                    <div className="w-1.5 h-full bg-amber-500 group-hover:bg-amber-400 group-focus:ring-2 group-focus:ring-cyan-400 rounded-xs" />
                  </div>
                </div>

                {/* Master Playhead */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-white pointer-events-none z-30"
                  style={{
                    left: `${Math.max(0, Math.min(100, (currentTime / audio.duration) * 100))}%`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Row 3: Synchronized Zoomable Multi-Track NLE Sequence */}
          <div className="flex gap-2 items-start">
            {/* Synchronized Left Track Label Column (heights strictly match TimelineTrackDesc[]) */}
            <div className="w-20 shrink-0 flex flex-col select-none">
              {timelineTracks.map((tr) => {
                if (tr.id === 'ruler') {
                  return (
                    <div
                      key={tr.id}
                      style={{ height: `${tr.heightPx}px` }}
                      className="flex items-center text-[9px] font-mono text-gray-500 border-b border-[#1E2330]"
                    >
                      0:00
                    </div>
                  );
                }
                if (tr.id === 'clips') {
                  return (
                    <div
                      key={tr.id}
                      style={{ height: `${tr.heightPx}px` }}
                      className="flex items-center text-[10px] font-medium text-gray-400 truncate"
                    >
                      {t.timelineClipsTrackLabel}
                    </div>
                  );
                }
                if (tr.id === 'fx') {
                  return (
                    <div
                      key={tr.id}
                      style={{ height: `${tr.heightPx}px` }}
                      className="flex items-center justify-between gap-1 text-[10px] font-medium text-cyan-300/90 border-t border-[#1E2330]"
                    >
                      <span className="truncate">{t.timelineFxTrackLabel}</span>
                      <button
                        type="button"
                        onClick={() =>
                          onAddFxOverlay(
                            config.generatorEffect !== 'none'
                              ? (config.generatorEffect as Exclude<GeneratorEffectId, 'none'>)
                              : 'cosmic_particles',
                            selectedClip ? 'clip' : 'playhead',
                            config.generatorEffect !== 'none'
                          )
                        }
                        title={t.timelineAddFxEmptyHint}
                        aria-label={t.timelineAddFxEmptyHint}
                        className="p-0.5 rounded bg-[#141821] border border-[#262B38] hover:border-cyan-400 text-cyan-300 cursor-pointer shrink-0"
                      >
                        <Plus className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  );
                }
                if (tr.id === 'overlays') {
                  return (
                    <div
                      key={tr.id}
                      style={{ height: `${tr.heightPx}px` }}
                      className="flex items-center text-[10px] font-medium text-emerald-300/90 truncate border-t border-[#1E2330]"
                    >
                      {t.timelineOverlaysTrackLabel}
                    </div>
                  );
                }
                if (tr.id === 'audio') {
                  const hasVideoClips = mediaItems.some((m) => m.kind === 'video');
                  const allVideoMuted =
                    hasVideoClips && mediaItems.every((m) => m.kind !== 'video' || m.clipAudioMuted);
                  return (
                    <div
                      key={tr.id}
                      style={{ height: `${tr.heightPx}px` }}
                      className="flex items-center justify-between gap-1 text-[10px] font-medium text-gray-400 border-t border-[#1E2330] pr-0.5"
                    >
                      <span className="truncate">{t.timelineAudioTrackLabel}</span>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {hasVideoClips && onMuteAllClipAudio && (
                          <button
                            type="button"
                            onClick={() => onMuteAllClipAudio(!allVideoMuted)}
                            title={allVideoMuted ? t.unmuteAllClipAudioBtn : t.muteAllClipAudioBtn}
                            aria-label={allVideoMuted ? t.unmuteAllClipAudioBtn : t.muteAllClipAudioBtn}
                            className={`p-0.5 rounded border cursor-pointer ${
                              allVideoMuted
                                ? 'border-[#262B38] bg-[#141821] text-gray-400 hover:text-amber-300'
                                : 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {allVideoMuted ? (
                              <VolumeX className="w-2.5 h-2.5" />
                            ) : (
                              <Volume2 className="w-2.5 h-2.5" />
                            )}
                          </button>
                        )}
                        {onToggleBottomAudioTrack && (
                          <button
                            type="button"
                            onClick={() => onToggleBottomAudioTrack(false)}
                            title={t.hideBottomAudioTrackBtn}
                            aria-label={t.hideBottomAudioTrackBtn}
                            className="p-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-rose-500/60 text-gray-400 hover:text-rose-300 cursor-pointer"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }
                return (
                  <div
                    key={tr.id}
                    style={{ height: `${tr.heightPx}px` }}
                    className="flex items-center text-[9px] font-medium text-amber-300/80 truncate border-t border-[#1E2330]"
                  >
                    {t.timelineSubtitlesTrackLabel}
                  </div>
                );
              })}
            </div>

            {/* Right Horizontal Scrollable Timeline Tracks Container */}
            <div
              ref={seqScrollRef}
              className="flex-1 min-w-0 overflow-x-auto rounded-md border border-[#262B38] bg-[#0B0D11] relative"
              onScroll={(e) => {
                if (clipSegments.length <= 80) return;
                const el = e.currentTarget;
                if (seqScrollRafRef.current !== null) return;
                seqScrollRafRef.current = window.requestAnimationFrame(() => {
                  seqScrollRafRef.current = null;
                  const nextLeft = el.scrollLeft;
                  const nextW = Math.max(120, el.clientWidth);
                  setSeqViewport((prev) =>
                    Math.abs(prev.scrollLeft - nextLeft) < 2 && Math.abs(prev.viewWidth - nextW) < 2
                      ? prev
                      : { scrollLeft: nextLeft, viewWidth: nextW }
                  );
                });
              }}
              onWheel={(e) => {
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                  applyAnchoredZoom(timelineZoom + (e.deltaY < 0 ? 0.5 : -0.5), e.clientX);
                  return;
                }
                const el = seqScrollRef.current;
                if (el && timelineZoom > 1 && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  el.scrollLeft += e.deltaY;
                }
              }}
            >
              <div
                ref={seqInnerRef}
                onDragOver={(e) => {
                  const hasBin = e.dataTransfer.types.includes('application/x-neuromicon-bin-id');
                  const hasFiles = e.dataTransfer.types.includes('Files');
                  if (!hasBin && !hasFiles) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                  const rect = seqInnerRef.current?.getBoundingClientRect();
                  if (!rect || rect.width <= 0) return;
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                  const rawSec = Math.max(0, Number((ratio * clipDuration).toFixed(2)));
                  const isManual = config.slideshowMode === 'manual';
                  const gapHit = isManual
                    ? manualGaps.find(
                        (g) => rawSec >= g.startSec - 0.06 && rawSec <= g.endSec + 0.06
                      )
                    : undefined;
                  if (gapHit) {
                    setClipDropPreview({
                      pct: Math.max(0, Math.min(100, (gapHit.startSec / clipDuration) * 100)),
                      anchoredToPlayhead: false,
                      gapStartPct: (gapHit.startSec / clipDuration) * 100,
                      gapWidthPct: (gapHit.durSec / clipDuration) * 100,
                      gapDurSec: gapHit.durSec,
                    });
                    return;
                  }
                  const overExisting =
                    isManual &&
                    clipSegments.some(
                      (s) => rawSec > s.startSec + 0.04 && rawSec < s.endSec - 0.04
                    );
                  if (overExisting) {
                    setClipDropPreview({ pct: playheadPct, anchoredToPlayhead: true });
                    return;
                  }
                  let snappedSec = rawSec;
                  if (config.snapToBeats && relSnapPoints.length > 0) {
                    snappedSec = snapTimeToBeat(rawSec, relSnapPoints, 0.22);
                  }
                  setClipDropPreview({
                    pct: Math.max(0, Math.min(100, (snappedSec / clipDuration) * 100)),
                    anchoredToPlayhead: false,
                  });
                }}
                onDragLeave={(e) => {
                  if (
                    e.currentTarget === e.target ||
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setClipDropPreview(null);
                  }
                }}
                onDrop={(e) => {
                  const binId = e.dataTransfer.getData('application/x-neuromicon-bin-id');
                  const files = Array.from(e.dataTransfer.files || []);
                  if (!binId && files.length === 0) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setClipDropPreview(null);
                  const rect = seqInnerRef.current?.getBoundingClientRect();
                  let finalSec = localTime;
                  if (rect && rect.width > 0) {
                    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    const rawSec = Math.max(0, Number((ratio * clipDuration).toFixed(2)));
                    const isManual = config.slideshowMode === 'manual';
                    const gapHit = isManual
                      ? manualGaps.find(
                          (g) => rawSec >= g.startSec - 0.06 && rawSec <= g.endSec + 0.06
                        )
                      : undefined;
                    if (gapHit) {
                      finalSec = Math.max(
                        gapHit.startSec,
                        Math.min(Math.max(gapHit.startSec, gapHit.endSec - 0.02), rawSec)
                      );
                    } else {
                      const overExisting =
                        isManual &&
                        clipSegments.some(
                          (s) => rawSec > s.startSec + 0.04 && rawSec < s.endSec - 0.04
                        );
                      if (overExisting) {
                        finalSec = rawSec;
                      } else {
                        finalSec =
                          config.snapToBeats && relSnapPoints.length > 0
                            ? Math.max(0, Number(snapTimeToBeat(rawSec, relSnapPoints, 0.22).toFixed(2)))
                            : rawSec;
                      }
                    }
                  }
                  if (binId && onDropBinItemToTimeline) {
                    onDropBinItemToTimeline(binId, finalSec);
                  } else if (files.length > 0) {
                    if (onDropFilesToTimeline) {
                      onDropFilesToTimeline(files, finalSec);
                    } else {
                      onVisualFiles(files);
                    }
                  }
                }}
                className="relative flex flex-col select-none"
                style={{ width: `${timelineZoom * 100}%`, minWidth: '100%' }}
              >
                {timelineTracks.map((tr) => {
                  if (tr.id === 'ruler') {
                    return (
                      <div
                        key={tr.id}
                        style={{ height: `${tr.heightPx}px` }}
                        onPointerDown={handleSeqScrubPointerDown}
                        onPointerMove={handleSeqScrubPointerMove}
                        className="relative border-b border-[#1E2330] bg-[#10131A] cursor-ew-resize"
                      >
                        {rulerTicks.map((tickSec) => {
                          const pct = (tickSec / clipDuration) * 100;
                          if (pct > 99.5) return null;
                          return (
                            <div
                              key={tickSec}
                              className="absolute top-0 bottom-0 border-l border-[#323849] pl-1 flex items-center pointer-events-none"
                              style={{ left: `${pct}%` }}
                            >
                              <span className="text-[9px] font-mono tabular-nums text-gray-400">
                                {formatRulerTick(tickSec)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  }

                  if (tr.id === 'clips') {
                    return (
                      <TimelineClipsTrack
                        key={tr.id}
                        heightPx={tr.heightPx}
                        t={t}
                        audio={audio}
                        mediaItems={mediaItems}
                        config={config}
                        clipDuration={clipDuration}
                        trimBase={trimBase}
                        localTime={localTime}
                        playheadPct={playheadPct}
                        timelineZoom={timelineZoom}
                        seqViewport={seqViewport}
                        manualGaps={manualGaps}
                        clipSegments={clipSegments}
                        visibleClipEntries={visibleClipEntries}
                        relSnapPoints={relSnapPoints}
                        beatGridPoints={beatGridPoints}
                        beatCutTimestamps={beatCutTimestamps}
                        effectiveSelectedIds={effectiveSelectedIds}
                        selectedFx={selectedFx}
                        transMenu={transMenu}
                        setTransMenu={setTransMenu}
                        dragIndex={dragIndex}
                        setDragIndex={setDragIndex}
                        dragOverIndex={dragOverIndex}
                        setDragOverIndex={setDragOverIndex}
                        clipDropPreview={clipDropPreview}
                        setClipDropPreview={setClipDropPreview}
                        clipDragHud={clipDragHud}
                        setClipDragHud={setClipDragHud}
                        setSelectedLoopSegIdx={setSelectedLoopSegIdx}
                        seqInnerRef={seqInnerRef}
                        clipResizeRef={clipResizeRef}
                        lastDragMovedRef={lastDragMovedRef}
                        openAnchoredPopover={openAnchoredPopover}
                        closeAllPopovers={closeAllPopovers}
                        onSeqScrubPointerDown={handleSeqScrubPointerDown}
                        jumpToClipStart={jumpToClipStart}
                        onSelectClip={onSelectClip}
                        onUpdateClip={onUpdateClip}
                        onMoveClipPosition={onMoveClipPosition}
                        onMoveClipGroup={onMoveClipGroup}
                        onCloseTimelineGap={onCloseTimelineGap}
                        onTrimClipLeftEdge={onTrimClipLeftEdge}
                        onDropBinItemToTimeline={onDropBinItemToTimeline}
                        onDropFilesToTimeline={onDropFilesToTimeline}
                        onVisualFiles={onVisualFiles}
                        onReorderClip={onReorderClip}
                      />
                    );
                  }

                  return (
                    <TimelineSecondaryTracks
                      key={tr.id}
                      trackId={tr.id}
                      heightPx={tr.heightPx}
                      t={t}
                      config={config}
                      audio={audio}
                      clipDuration={clipDuration}
                      trimBase={trimBase}
                      fxOverlays={fxOverlays}
                      packedFx={packedFx}
                      selectedClip={selectedClip}
                      selectedFx={selectedFx}
                      overlaySpans={overlaySpans}
                      packedOverlays={packedOverlays}
                      relSnapPoints={relSnapPoints}
                      songStructure={songStructure}
                      beatGridPoints={beatGridPoints}
                      beatDownbeatOffset={beatDownbeatOffset}
                      beatCutTimestamps={beatCutTimestamps}
                      seqInnerRef={seqInnerRef}
                      seqAudioCanvasRef={seqAudioCanvasRef}
                      fxDragRef={fxDragRef}
                      ovDragRef={ovDragRef}
                      onAddFxOverlay={onAddFxOverlay}
                      onSelectFx={onSelectFx}
                      onInspectFx={onInspectFx}
                      onUpdateFxOverlay={onUpdateFxOverlay}
                      onUpdateOverlay={onUpdateOverlay}
                      onSeekAbsolute={onSeekAbsolute}
                      onToggleBeatMarkerAt={onToggleBeatMarkerAt}
                      onRegenerateSection={onRegenerateSection}
                      onSeqScrubPointerDown={handleSeqScrubPointerDown}
                      onSeqScrubPointerMove={handleSeqScrubPointerMove}
                    />
                  );
                })}

                {/* End-of-Project Boundary Marker (when no audio gives free workspace headroom) */}
                {!audio && mediaItems.length > 0 && contentSpanSec < clipDuration - 0.05 && (
                  <div
                    className="absolute top-0 bottom-0 border-l border-dashed border-amber-500/45 pointer-events-none z-10"
                    style={{ left: `${(contentSpanSec / clipDuration) * 100}%` }}
                  />
                )}

                {/* Unified Continuous Vertical Playhead */}
                <div
                  className="absolute top-0 bottom-0 w-0.5 bg-white pointer-events-none z-40"
                  style={{ left: `${playheadPct}%` }}
                >
                  <div className="w-2 h-2 -ml-[3px] bg-amber-400 rotate-45 mt-0" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <TimelinePortals
        lang={lang}
        t={t}
        config={config}
        audio={audio}
        mediaItems={mediaItems}
        fxOverlays={fxOverlays}
        selectedClip={selectedClip}
        selectedIndex={selectedIndex}
        currentTime={currentTime}
        trackBpm={trackBpm}
        beatSyncMotion={beatSyncMotion}
        setBeatSyncMotion={setBeatSyncMotion}
        beatMetronomeEnabled={beatMetronomeEnabled}
        transitionOptions={transitionOptions}
        genMenuOpen={genMenuOpen}
        genCoords={genCoords}
        genPortalRef={genPortalRef}
        genTarget={genTarget}
        setGenTarget={setGenTarget}
        onPickGenerator={handlePickGenerator}
        beatSyncOpen={beatSyncOpen}
        beatSyncCoords={beatSyncCoords}
        beatSyncPortalRef={beatSyncPortalRef}
        setBeatSyncOpen={setBeatSyncOpen}
        transMenu={transMenu}
        transMenuClip={transMenuClip}
        transPortalRef={transPortalRef}
        setTransMenu={setTransMenu}
        moreMenuOpen={moreMenuOpen}
        moreCoords={moreCoords}
        morePortalRef={morePortalRef}
        setMoreMenuOpen={setMoreMenuOpen}
        onAutoBeatSyncClips={onAutoBeatSyncClips}
        onUpdateConfig={onUpdateConfig}
        onToggleMetronome={onToggleMetronome}
        onSnapFxOverlaysToBeats={onSnapFxOverlaysToBeats}
        onSetClipTransition={onSetClipTransition}
        onUpdateClip={onUpdateClip}
        onAddBeatMarker={onAddBeatMarker}
        onClearBeatMarkers={onClearBeatMarkers}
        onSetTrimStart={onSetTrimStart}
        onSetTrimEnd={onSetTrimEnd}
        onReverseClips={onReverseClips}
        onSortClipsByDate={onSortClipsByDate}
        onReorderClip={onReorderClip}
        onToggleBottomAudioTrack={onToggleBottomAudioTrack}
        onMuteAllClipAudio={onMuteAllClipAudio}
      />
    </section>
  );
}
