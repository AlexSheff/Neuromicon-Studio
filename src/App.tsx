import { AlertTriangle, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InspectorPanel } from './components/InspectorPanel';
import { MediaInputPanel } from './components/MediaInputPanel';
import { PreviewStage } from './components/PreviewStage';
import { TimelineDock } from './components/TimelineDock';
import { TopBar } from './components/TopBar';
import { useAudioAnalysisWorker } from './hooks/useAudioAnalysisWorker';
import { useAutoEditing } from './hooks/useAutoEditing';
import { useBeatCalibrationAndTrim } from './hooks/useBeatCalibrationAndTrim';
import { useExportJob } from './hooks/useExportJob';
import { useMediaBin } from './hooks/useMediaBin';
import { useMediaImport } from './hooks/useMediaImport';
import { useMediaVisualAnalysis } from './hooks/useMediaVisualAnalysis';
import { useOverlaysAndFx } from './hooks/useOverlaysAndFx';
import { usePlaybackClock } from './hooks/usePlaybackClock';
import { useProjectAutosave } from './hooks/useProjectAutosave';
import { useProjectFileIO } from './hooks/useProjectFileIO';
import { collectSnapshotBlobUrls, useStudioHistory } from './hooks/useStudioHistory';
import { snapshotSegmentDurations, useTimelineEditing } from './hooks/useTimelineEditing';
import { tFor } from './i18n';
import {
  AudioTrackState,
  BeatPresetId,
  ExportAspectMode,
  InspectorTab,
  Language,
  MediaBinItem,
  MediaVisualAnalysis,
  StudioConfig,
  VisualMediaState,
} from './types/studio';
import {
  analyzeAudioAtTime,
  buildMonoAudioData,
  computeClipTimelineSegments,
  computeFadeEnvelope,
  createSmoothState,
  getTimelineSpanSec,
  resolveActiveSlideshowSlice,
  resolveSlideshowBeatCuts,
} from './utils/audioAnalyzer';
import {
  computeBufferRmsGain,
  computeNormalizedPreviewClipVolume,
} from './utils/clipAudioMix';
import { renderStudioFrame } from './utils/canvasRenderer';
import { DEFAULT_STUDIO_CONFIG } from './utils/presets';
import { proceduralShaderEngine } from './utils/proceduralShaders';
import { formatSrtTime } from './utils/subtitleParser';
import {
  buildSocialMetadataText,
  resolveExportDimensions,
} from './utils/videoExporter';

const ExportModal = lazy(() =>
  import('./components/ExportModal').then((m) => ({ default: m.ExportModal }))
);

const clipMonoCache = new WeakMap<AudioBuffer, Float32Array>();

function getCachedClipMono(buffer: AudioBuffer): Float32Array {
  let cached = clipMonoCache.get(buffer);
  if (!cached) {
    cached = buildMonoAudioData(buffer);
    clipMonoCache.set(buffer, cached);
  }
  return cached;
}

function createItemId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function detachClipVideoElement(video?: HTMLVideoElement): void {
  if (!video) return;
  try {
    video.pause();
    video.muted = true;
    if (video.hasAttribute('src') || video.src) {
      video.removeAttribute('src');
      video.load();
    }
  } catch {
    // ignore cleanup error on detached media element
  }
}

function readStoredPanelBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // ignore
  }
  return fallback;
}

function readStoredPanelWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const num = Number(window.localStorage.getItem(key));
    if (Number.isFinite(num) && num >= min && num <= max) return num;
  } catch {
    // ignore
  }
  return fallback;
}

export default function App() {
  const [lang, setLang] = useState<Language>('en');
  const [activeTab, setActiveTab] = useState<InspectorTab>('effects');
  const [config, setConfig] = useState<StudioConfig>(DEFAULT_STUDIO_CONFIG);

  const [audio, setAudio] = useState<AudioTrackState | null>(null);
  const [mediaBin, setMediaBin] = useState<MediaBinItem[]>([]);
  const [mediaItems, setMediaItems] = useState<VisualMediaState[]>([]);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [selectedFxId, setSelectedFxId] = useState<string | null>(null);
  const [noticeError, setNoticeError] = useState<string | null>(null);
  const [glslError, setGlslError] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLooping, setIsLooping] = useState(false);
  const [previewVolume, setPreviewVolume] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem('neuromicon_preview_volume_v1');
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) return Math.max(0, Math.min(1, parsed));
      }
    } catch {
      // ignore storage errors
    }
    return 1;
  });
  const [previewMuted, setPreviewMuted] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('neuromicon_preview_muted_v1') === '1';
    } catch {
      return false;
    }
  });
  const [currentTime, setCurrentTime] = useState(0);
  const [undoToast, setUndoToast] = useState<string | null>(null);
  const [autoTimelineZoomSignal, setAutoTimelineZoomSignal] = useState<{
    nonce: number;
    targetZoom: number;
    focusStartSec?: number;
  } | null>(null);

  const [leftOpen, setLeftOpen] = useState(() =>
    readStoredPanelBool('neuromicon_left_panel_open_v1', true)
  );
  const [rightOpen, setRightOpen] = useState(() =>
    readStoredPanelBool('neuromicon_right_panel_open_v1', true)
  );
  const [leftWidth, setLeftWidth] = useState(() =>
    readStoredPanelWidth('neuromicon_left_panel_w_v1', 310, 260, 420)
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readStoredPanelWidth('neuromicon_right_panel_w_v1', 340, 280, 440)
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const monoDataRef = useRef<Float32Array>(new Float32Array(0));
  const smoothStateRef = useRef(createSmoothState());
  const playStartCtxTimeRef = useRef(0);
  const playStartPerfMsRef = useRef(0);
  const playStartAudioRef = useRef(0);
  const playSessionRef = useRef(0);
  const lastMetronomeBeatRef = useRef(-1);
  const currentTimeRef = useRef(0);
  const isLoopingRef = useRef(false);
  const startPlaybackAtRef = useRef<(sec: number) => void>(() => {});
  const reducedMotionRef = useRef(false);
  const pendingVideoSeekRef = useRef<WeakMap<HTMLVideoElement, number>>(new WeakMap());
  const pendingSeekHookedRef = useRef<WeakSet<HTMLVideoElement>>(new WeakSet());
  const seekRedrawHookedRef = useRef<WeakSet<HTMLVideoElement>>(new WeakSet());
  const drawOnceRef = useRef<() => void>(() => {});
  const isPlayingRef = useRef(false);
  const previewVolumeRef = useRef(previewVolume);
  const previewMutedRef = useRef(previewMuted);
  const exportGainNodeRef = useRef<GainNode | null>(null);
  const monitorGainNodeRef = useRef<GainNode | null>(null);

  const configRef = useRef<StudioConfig>(config);
  const mediaBinRef = useRef<MediaBinItem[]>(mediaBin);
  const mediaItemsRef = useRef<VisualMediaState[]>(mediaItems);
  const selectedClipIdRef = useRef<string | null>(selectedClipId);
  const selectedClipIdsRef = useRef<string[]>(selectedClipIds);
  const selectedFxIdRef = useRef<string | null>(selectedFxId);
  const audioRef = useRef<AudioTrackState | null>(audio);
  const langRef = useRef<Language>(lang);
  const errorTimerRef = useRef<number | null>(null);
  const undoToastTimerRef = useRef<number | null>(null);
  const panelDragRef = useRef<{
    side: 'left' | 'right';
    startX: number;
    startW: number;
  } | null>(null);

  // Persistence & History Refs
  const hydratedRef = useRef(false);
  const blobKeyMapRef = useRef<Map<string, string>>(new Map());
  const audioBlobKeyRef = useRef<string | undefined>(undefined);
  const priorGenAvoidUrlsRef = useRef<Set<string>>(new Set());
  const priorGenAvoidRangesRef = useRef<Map<string, Array<[number, number]>>>(new Map());
  const autoReplaceHistoryRef = useRef<Map<string, string[]>>(new Map());
  const autoReplaceSlicesRef = useRef<Map<string, Map<string, Array<[number, number]>>>>(new Map());

  configRef.current = config;
  mediaBinRef.current = mediaBin;
  mediaItemsRef.current = mediaItems;
  selectedClipIdRef.current = selectedClipId;
  previewVolumeRef.current = previewVolume;
  previewMutedRef.current = previewMuted;
  selectedClipIdsRef.current = selectedClipIds;
  selectedFxIdRef.current = selectedFxId;
  audioRef.current = audio;
  langRef.current = lang;
  isLoopingRef.current = isLooping;

  const t = tFor(lang);

  const showError = useCallback((msg: string) => {
    setNoticeError(msg);
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = window.setTimeout(() => {
      setNoticeError(null);
      errorTimerRef.current = null;
    }, 6500);
  }, []);

  const showUndoToast = useCallback((msg: string) => {
    setUndoToast(msg);
    if (undoToastTimerRef.current !== null) {
      window.clearTimeout(undoToastTimerRef.current);
    }
    undoToastTimerRef.current = window.setTimeout(() => {
      setUndoToast(null);
      undoToastTimerRef.current = null;
    }, 5000);
  }, []);

  const {
    historyFlags,
    pastRef,
    futureRef,
    pendingBaseSnapshotRef,
    syncHistoryFlags,
    pushImmediateHistory,
    queueDebouncedHistory,
    handleUndo,
    handleRedo,
    revokeOrphanBlobUrls,
  } = useStudioHistory({
    configRef,
    mediaBinRef,
    mediaItemsRef,
    selectedClipIdRef,
    selectedClipIdsRef,
    selectedFxIdRef,
    audioRef,
    blobKeyMapRef,
    setConfig,
    setMediaBin,
    setMediaItems,
    setSelectedClipId,
    setSelectedClipIds,
    setSelectedFxId,
  });

  const { saveStatus, setSaveStatus } = useProjectAutosave({
    hydratedRef,
    blobKeyMapRef,
    audioBlobKeyRef,
    langRef,
    audio,
    config,
    mediaBin,
    mediaItems,
    showError,
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('neuromicon_left_panel_open_v1', leftOpen ? '1' : '0');
    } catch {
      // ignore
    }
  }, [leftOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem('neuromicon_right_panel_open_v1', rightOpen ? '1' : '0');
    } catch {
      // ignore
    }
  }, [rightOpen]);

  useEffect(() => {
    try {
      window.localStorage.setItem('neuromicon_left_panel_w_v1', String(Math.round(leftWidth)));
    } catch {
      // ignore
    }
  }, [leftWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem('neuromicon_right_panel_w_v1', String(Math.round(rightWidth)));
    } catch {
      // ignore
    }
  }, [rightWidth]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (!panelDragRef.current) return;
      const { side, startX, startW } = panelDragRef.current;
      if (side === 'left') {
        setLeftWidth(Math.max(260, Math.min(420, startW + (e.clientX - startX))));
      } else {
        setRightWidth(Math.max(280, Math.min(440, startW - (e.clientX - startX))));
      }
    };
    const onPointerUp = () => {
      panelDragRef.current = null;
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

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    reducedMotionRef.current = mq.matches;
    const onChange = (e: MediaQueryListEvent) => {
      reducedMotionRef.current = e.matches;
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // Clean up object URLs, timers, AudioContext, and WebGL resources on unmount
  useEffect(() => {
    return () => {
      if (errorTimerRef.current !== null) window.clearTimeout(errorTimerRef.current);
      if (undoToastTimerRef.current !== null) window.clearTimeout(undoToastTimerRef.current);
      if (sourceNodeRef.current) {
        try {
          sourceNodeRef.current.stop();
          sourceNodeRef.current.disconnect();
        } catch {
          // ignore
        }
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
      }
      const seen = new Set<string>();
      const allUrls = new Set<string>();
      for (const b of mediaBinRef.current) {
        if (b.url.startsWith('blob:')) allUrls.add(b.url);
      }
      for (const item of mediaItemsRef.current) {
        if (item.kind === 'video' && item.videoElement) item.videoElement.pause();
        if (item.url.startsWith('blob:')) allUrls.add(item.url);
      }
      for (const ov of configRef.current.overlays) {
        if (ov.imageUrl?.startsWith('blob:')) allUrls.add(ov.imageUrl);
      }
      const coverUrl = audioRef.current?.metadata.embeddedCoverUrl;
      if (coverUrl && coverUrl.startsWith('blob:')) allUrls.add(coverUrl);
      collectSnapshotBlobUrls(pendingBaseSnapshotRef.current, allUrls);
      for (const s of pastRef.current) collectSnapshotBlobUrls(s, allUrls);
      for (const s of futureRef.current) collectSnapshotBlobUrls(s, allUrls);
      for (const url of allUrls) {
        if (!seen.has(url)) {
          seen.add(url);
          URL.revokeObjectURL(url);
        }
      }
      proceduralShaderEngine.dispose();
    };
  }, []);

  const getAudioContext = useCallback(() => {
    if (!audioCtxRef.current) {
      try {
        audioCtxRef.current = new AudioContext({ sampleRate: 48000 });
      } catch {
        audioCtxRef.current = new AudioContext();
      }
    }
    return audioCtxRef.current;
  }, []);


  const getEffectiveTimelineBounds = useCallback(
    (cfg: StudioConfig, items: VisualMediaState[], aud: AudioTrackState | null) => {
      if (aud) {
        const start = cfg.trimStart;
        const end = cfg.trimEnd;
        return {
          trimBase: start,
          trimEnd: end,
          clipDuration: Math.max(0.5, end - start),
          maxSeek: aud.duration,
        };
      }
      const clipDuration = getTimelineSpanSec(items, cfg);
      const workspaceSpan = Math.max(
        24,
        Math.ceil((clipDuration + Math.max(12, clipDuration * 0.35)) / 4) * 4
      );
      return {
        trimBase: 0,
        trimEnd: clipDuration,
        clipDuration,
        maxSeek: workspaceSpan,
      };
    },
    []
  );

  const { rawTrackBeatGrid, trackBeatGrid, songStructure } = useAudioAnalysisWorker({
    audio,
    monoDataRef,
    trimStart: config.trimStart,
    trimEnd: config.trimEnd,
    beatSensitivity: config.beatSensitivity,
    beatGridMode: config.beatGridMode ?? 'auto',
    manualBpm: config.manualBpm ?? 120,
    beatOffsetSec: config.beatOffsetSec ?? 0,
    beatDownbeatShift: config.beatDownbeatShift ?? 0,
  });

  const trackBeatGridRef = useRef(trackBeatGrid);
  trackBeatGridRef.current = trackBeatGrid;
  const clipRmsGainCacheRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    lastMetronomeBeatRef.current = -1;
  }, [trackBeatGrid]);

  // Precompute deterministic beat-cut timestamps (merging manual beat markers when present)
  const beatCutTimestamps = useMemo(() => {
    const bounds = getEffectiveTimelineBounds(config, mediaItems, audio);
    return resolveSlideshowBeatCuts({
      hasAudio: Boolean(audio),
      mediaCount: mediaItems.length,
      slideshowMode: config.slideshowMode,
      beatGrid: trackBeatGrid,
      monoData: monoDataRef.current,
      sampleRate: audio?.sampleRate || 48000,
      trimStart: config.trimStart,
      trimEnd: config.trimEnd,
      trimBase: bounds.trimBase,
      clipDuration: bounds.clipDuration,
      minBeatCutSec: config.minBeatCutSec,
      beatSensitivity: config.beatSensitivity,
      beatGridMode: config.beatGridMode,
      beatOffsetSec: config.beatOffsetSec,
      beatDownbeatShift: config.beatDownbeatShift,
      manualBeatMarkers: config.manualBeatMarkers,
    });
  }, [
    audio,
    config,
    getEffectiveTimelineBounds,
    mediaItems,
    trackBeatGrid,
  ]);

  const stopPlayback = useCallback(() => {
    playSessionRef.current++;
    lastMetronomeBeatRef.current = -1;
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore if already stopped
      }
      sourceNodeRef.current = null;
    }
    for (const item of mediaItemsRef.current) {
      if (item.kind === 'video' && item.videoElement) {
        item.videoElement.pause();
        item.videoElement.muted = true;
      }
    }
    smoothStateRef.current = createSmoothState();
    setIsPlaying(false);
  }, []);

  const syncVideosAtLocalTime = useCallback(
    (localTime: number, shouldPlay: boolean) => {
      const items = mediaItemsRef.current;
      if (items.length === 0) return;
      const bounds = getEffectiveTimelineBounds(config, items, audioRef.current);
      const segments = computeClipTimelineSegments(
        items,
        bounds.clipDuration,
        config,
        beatCutTimestamps
      );
      const slice = resolveActiveSlideshowSlice(
        items,
        localTime,
        bounds.clipDuration,
        config,
        beatCutTimestamps
      );
      const activeIds = new Set<string>();
      const activeItem = slice.activeIndex !== null ? items[slice.activeIndex] : undefined;
      if (activeItem) activeIds.add(activeItem.id);
      if (slice.prevIndex !== null && items[slice.prevIndex]) {
        activeIds.add(items[slice.prevIndex].id);
      }

      // Rolling lookahead window: strictly prioritize active/transitioning + upcoming clips first
      // so fast beat cuts never get starved by past clips holding WebMediaPlayer slots.
      const preloadWindowIds = new Set<string>(activeIds);
      const keepAttachedIds = new Set<string>(activeIds);
      const prewarmTargets = new Map<string, number>();
      const urgentPreseekIds = new Set<string>();
      let upcomingVideoCount = 0;

      for (const s of segments) {
        const dt = s.startSec - localTime;
        if (dt <= 0) continue;
        const upcoming = items[s.clipIndex];
        if (!upcoming || upcoming.kind !== 'video') continue;
        if (dt <= 8.5 || upcomingVideoCount < 10) {
          preloadWindowIds.add(upcoming.id);
          keepAttachedIds.add(upcoming.id);
          if (!activeIds.has(upcoming.id) && prewarmTargets.size < 10 && dt <= 8.5) {
            const vDur = upcoming.videoDuration || 1;
            const maxSafe = Math.max(0, vDur - 0.04);
            prewarmTargets.set(
              upcoming.id,
              Math.min(maxSafe, Math.max(0, upcoming.sourceStartSec % vDur))
            );
            // Critical 0.75–1.35s lookahead before clip switch (covers beatCenteredTransitions pre-half): decode exact sourceStartSec frame beforehand
            if (dt <= 1.35) {
              urgentPreseekIds.add(upcoming.id);
            }
          }
          upcomingVideoCount++;
        } else if (dt <= 18 && keepAttachedIds.size < 22) {
          keepAttachedIds.add(upcoming.id);
        }
        if (keepAttachedIds.size >= 22 && dt > 18) break;
      }

      // Reserve up to 2 immediate past clips only after upcoming slots are allocated (and cap total at 26)
      let recentPastCount = 0;
      for (let idx = segments.length - 1; idx >= 0; idx--) {
        if (keepAttachedIds.size >= 26 || recentPastCount >= 2) break;
        const s = segments[idx];
        if (s.endSec <= localTime && localTime - s.endSec <= 1.2) {
          const recent = items[s.clipIndex];
          if (recent?.kind === 'video' && !keepAttachedIds.has(recent.id)) {
            keepAttachedIds.add(recent.id);
            recentPastCount++;
          }
        }
      }

      const totalVideoCount = items.reduce((acc, it) => acc + (it.kind === 'video' ? 1 : 0), 0);
      const enforceDecoderBudget = totalVideoCount > 28;

      items.forEach((item) => {
        if (item.kind !== 'video' || !item.videoElement) return;
        const v = item.videoElement;
        const shouldAttach = !enforceDecoderBudget || keepAttachedIds.has(item.id);

        if (!shouldAttach) {
          detachClipVideoElement(v);
          return;
        }

        if (!v.getAttribute('src') && !v.src && item.url) {
          v.src = item.url;
        }

        const vDur = item.videoDuration || 1;
        const maxSafe = Math.max(0, vDur - 0.04);
        const rate = item.playbackRate || 1;
        const isActive = item.id === activeItem?.id;
        const clipOffset = isActive ? slice.slideLocalTime : slice.prevSlideLocalTime;
        const targetSec = Math.min(maxSafe, Math.max(0, (item.sourceStartSec + clipOffset * rate) % vDur));

        if (preloadWindowIds.has(item.id)) {
          if (v.preload !== 'auto') v.preload = 'auto';
        } else {
          if (v.preload !== 'metadata') v.preload = 'metadata';
        }

        if (Math.abs(v.playbackRate - rate) > 0.01) {
          v.playbackRate = rate;
        }

        if (!seekRedrawHookedRef.current.has(v)) {
          seekRedrawHookedRef.current.add(v);
          const triggerPausedRedraw = () => {
            const pending = pendingVideoSeekRef.current.get(v);
            if (pending !== undefined) {
              pendingVideoSeekRef.current.delete(v);
              const safeDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : vDur;
              const clamped = Math.min(Math.max(0, safeDur - 0.04), Math.max(0, pending));
              if (Math.abs(v.currentTime - clamped) > 0.04) {
                try {
                  v.currentTime = clamped;
                  return;
                } catch {
                  // fall through to redraw
                }
              }
            }
            if (!isPlayingRef.current) {
              drawOnceRef.current();
            }
          };
          v.addEventListener('seeked', triggerPausedRedraw);
          v.addEventListener('loadeddata', triggerPausedRedraw);
        }

        const applySafeSeek = (sec: number) => {
          if (v.readyState >= 1) {
            if (!v.seeking) {
              pendingVideoSeekRef.current.delete(v);
              v.currentTime = sec;
            } else {
              pendingVideoSeekRef.current.set(v, sec);
            }
          } else {
            pendingVideoSeekRef.current.set(v, sec);
            if (!pendingSeekHookedRef.current.has(v)) {
              pendingSeekHookedRef.current.add(v);
              v.addEventListener(
                'loadedmetadata',
                () => {
                  pendingSeekHookedRef.current.delete(v);
                  const pending = pendingVideoSeekRef.current.get(v);
                  if (pending !== undefined) {
                    pendingVideoSeekRef.current.delete(v);
                    const safeDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : vDur;
                    const clamped = Math.min(Math.max(0, safeDur - 0.04), Math.max(0, pending));
                    try {
                      v.currentTime = clamped;
                    } catch {
                      // ignore seek error on unready source
                    }
                  }
                },
                { once: true }
              );
            }
          }
        };

        const prewarmSec = prewarmTargets.get(item.id);
        if (activeIds.has(item.id)) {
          if (shouldPlay) {
            const monitorLevel = previewMutedRef.current ? 0 : previewVolumeRef.current;
            let normGain = 1;
            const activeSeg = isActive
              ? segments.find(
                  (s) =>
                    s.clipIndex === slice.activeIndex &&
                    localTime >= s.startSec - 0.02 &&
                    localTime <= s.endSec + 0.02
                )
              : undefined;
            const segDurSec = activeSeg
              ? Math.max(0.05, activeSeg.endSec - activeSeg.startSec)
              : Math.max(0.5, item.durationSec || 4);
            const localOffsetSec = activeSeg
              ? Math.max(0, localTime - activeSeg.startSec)
              : Math.max(0, clipOffset);
            if (isActive && item.decodedAudioBuffer && !item.clipAudioMuted && item.clipAudioVolume > 0.01) {
              const cacheKey = `${item.id}:${item.sourceStartSec.toFixed(2)}:${segDurSec.toFixed(2)}:${item.decodedAudioBuffer.length}`;
              const cached = clipRmsGainCacheRef.current.get(cacheKey);
              if (cached !== undefined) {
                normGain = cached;
              } else {
                normGain = computeBufferRmsGain(
                  item.decodedAudioBuffer,
                  item.sourceStartSec % (item.decodedAudioBuffer.duration || 1),
                  segDurSec * rate
                );
                if (clipRmsGainCacheRef.current.size > 240) {
                  clipRmsGainCacheRef.current.clear();
                }
                clipRmsGainCacheRef.current.set(cacheKey, normGain);
              }
            }
            const targetVol = isActive
              ? computeNormalizedPreviewClipVolume({
                  clipVolume: item.clipAudioVolume,
                  monitorLevel,
                  localOffsetSec,
                  segDurSec,
                  normGain,
                })
              : 0;
            v.muted =
              !isActive ||
              item.clipAudioMuted ||
              item.clipAudioVolume <= 0.01 ||
              monitorLevel <= 0.001 ||
              targetVol <= 0.0005;
            v.volume = targetVol;
            if (v.paused) {
              if (v.readyState < 1) {
                applySafeSeek(targetSec);
              } else if (Math.abs(v.currentTime - targetSec) > 0.10 && !v.seeking) {
                v.currentTime = targetSec;
              }
              v.play().catch(() => {});
            } else {
              const rawDiff = Math.abs(v.currentTime - targetSec);
              const modDiff = Math.min(rawDiff, Math.max(0, vDur - rawDiff));
              // Only seek on large drift so playback never stutters or flashes seeking frames right after cuts
              if (modDiff > 0.75 && !v.seeking) {
                applySafeSeek(targetSec);
              }
            }
          } else {
            v.muted = true;
            if (!v.paused) v.pause();
            if (v.readyState < 1 || (!v.seeking && Math.abs(v.currentTime - targetSec) > 0.04)) {
              applySafeSeek(targetSec);
            }
          }
        } else if (prewarmSec !== undefined) {
          v.muted = true;
          if (!v.paused) v.pause();
          const isUrgent = urgentPreseekIds.has(item.id);
          const preseekTol = isUrgent ? 0.025 : 0.05;
          if (v.readyState < (isUrgent ? 2 : 1) || (!v.seeking && Math.abs(v.currentTime - prewarmSec) > preseekTol)) {
            applySafeSeek(prewarmSec);
          }
        } else {
          v.muted = true;
          if (!v.paused) v.pause();
        }
      });
    },
    [beatCutTimestamps, config, getEffectiveTimelineBounds]
  );

  const startPlaybackAt = useCallback(
    async (startAbsSec: number) => {
      const currentAudio = audioRef.current;
      stopPlayback();

      if (!currentAudio) {
        const bounds = getEffectiveTimelineBounds(
          configRef.current,
          mediaItemsRef.current,
          null
        );
        const clampedStart = Math.max(0, Math.min(bounds.clipDuration - 0.1, startAbsSec));
        playStartPerfMsRef.current = performance.now();
        playStartAudioRef.current = clampedStart;
        currentTimeRef.current = clampedStart;
        setCurrentTime(clampedStart);
        setIsPlaying(true);
        syncVideosAtLocalTime(clampedStart, true);
        return;
      }

      const session = playSessionRef.current;
      const ctx = getAudioContext();
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          // continue best-effort
        }
      }
      if (session !== playSessionRef.current) return;

      const cfg = configRef.current;
      const clampedStart = Math.max(
        cfg.trimStart,
        Math.min(cfg.trimEnd - 0.1, startAbsSec)
      );
      const remainingDur = Math.max(0.1, cfg.trimEnd - clampedStart);
      const clipDuration = Math.max(0.5, cfg.trimEnd - cfg.trimStart);

      const segments = computeClipTimelineSegments(
        mediaItemsRef.current,
        clipDuration,
        cfg,
        beatCutTimestamps
      );
      const duckGain = Math.max(0.08, 1 - (cfg.audioDucking ?? 0.45));

      const src = ctx.createBufferSource();
      src.buffer = currentAudio.buffer;

      const gainNode = ctx.createGain();
      const curveSteps = 96;
      const curve = new Float32Array(curveSteps);
      for (let i = 0; i < curveSteps; i++) {
        const localT =
          clampedStart - cfg.trimStart + (i / (curveSteps - 1)) * remainingDur;
        let duckMult = 1;
        if (cfg.audioDucking > 0.02 && segments.length > 0) {
          const seg = segments.find((s) => localT >= s.startSec && localT <= s.endSec);
          const clip = seg ? mediaItemsRef.current[seg.clipIndex] : undefined;
          if (clip && clip.kind === 'video' && !clip.clipAudioMuted && clip.clipAudioVolume > 0.02) {
            duckMult = duckGain;
          }
        }
        curve[i] =
          computeFadeEnvelope(localT, clipDuration, cfg.fadeInSec, cfg.fadeOutSec) *
          duckMult;
      }

      const startCtxTime = ctx.currentTime;
      gainNode.gain.setValueCurveAtTime(curve, startCtxTime, remainingDur);

      let exportGainNode = exportGainNodeRef.current;
      if (!exportGainNode || exportGainNode.context !== ctx) {
        exportGainNode = ctx.createGain();
        exportGainNodeRef.current = exportGainNode;
      }
      exportGainNode.gain.setValueAtTime(Math.max(0, Math.min(2, cfg.audioGain ?? 1)), startCtxTime);

      let monitorGainNode = monitorGainNodeRef.current;
      if (!monitorGainNode || monitorGainNode.context !== ctx) {
        monitorGainNode = ctx.createGain();
        monitorGainNode.connect(ctx.destination);
        monitorGainNodeRef.current = monitorGainNode;
      }
      const monitorTarget = previewMutedRef.current ? 0 : previewVolumeRef.current;
      monitorGainNode.gain.setValueAtTime(monitorTarget, startCtxTime);

      src.connect(gainNode);
      gainNode.connect(exportGainNode);
      exportGainNode.connect(monitorGainNode);

      src.onended = () => {
        if (sourceNodeRef.current === src) {
          sourceNodeRef.current = null;
          if (isLoopingRef.current && audioRef.current) {
            startPlaybackAtRef.current(configRef.current.trimStart);
          } else {
            setIsPlaying(false);
            currentTimeRef.current = configRef.current.trimStart;
            setCurrentTime(configRef.current.trimStart);
          }
        }
      };

      sourceNodeRef.current = src;
      playStartCtxTimeRef.current = startCtxTime;
      playStartPerfMsRef.current = performance.now();
      playStartAudioRef.current = clampedStart;
      lastMetronomeBeatRef.current = clampedStart - cfg.trimStart - 0.02;
      currentTimeRef.current = clampedStart;
      setCurrentTime(clampedStart);
      setIsPlaying(true);

      src.start(startCtxTime, clampedStart, remainingDur);
      syncVideosAtLocalTime(clampedStart - cfg.trimStart, true);
    },
    [
      beatCutTimestamps,
      getAudioContext,
      getEffectiveTimelineBounds,
      stopPlayback,
      syncVideosAtLocalTime,
    ]
  );

  startPlaybackAtRef.current = startPlaybackAt;

  const {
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
  } = useMediaBin({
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
  });

  const {
    isLoadingAudio,
    ingestVisualAssetFromUrl,
    applyAudioBuffer,
    applyAudioBufferRef,
    handleRemoveAudio,
    handleAudioFile,
    handleUseClipAudioAsMaster,
    handleLoadDemoBeat,
    handleVisualFiles,
    handleDropFilesToTimeline,
  } = useMediaImport({
    lang,
    langRef,
    configRef,
    audioRef,
    audioBlobKeyRef,
    blobKeyMapRef,
    mediaBinRef,
    mediaItemsRef,
    monoDataRef,
    currentTimeRef,
    getAudioContext,
    createItemId,
    stopPlayback,
    pushImmediateHistory,
    queueDebouncedHistory,
    placeBinItemOnTimeline,
    showError,
    showUndoToast,
    setAudio,
    setConfig,
    setMediaBin,
    setMediaItems,
    setCurrentTime,
    setSaveStatus,
  });

  const {
    handleCreateRandomBeatAutoClip,
    handleAutoReplaceClip,
    handleAutoBeatSyncClips,
    handleRegenerateSection,
  } = useAutoEditing({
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
  });

  const {
    handleAddFxOverlay,
    handleUpdateFxOverlay,
    handleDuplicateFxOverlay,
    handleRemoveFxOverlay,
    handleFitFxToSelectedClip,
    handleSnapFxOverlaysToBeats,
    handleApplyClipOverlay,
    handleMoveClipOverlayToFxTrack,
    handleImportSubtitlesText,
    handleAddCueAtPlayhead,
    handleUpdateSubtitleCue,
    handleRemoveSubtitleCue,
    handleAddTextOverlay,
    handleAddImageOverlay,
    handleUpdateOverlay,
    handleRemoveOverlay,
  } = useOverlaysAndFx({
    lang,
    langRef,
    configRef,
    mediaItemsRef,
    audioRef,
    currentTimeRef,
    selectedClipIdRef,
    selectedFxIdRef,
    blobKeyMapRef,
    beatCutTimestamps,
    trackBeatGrid,
    getEffectiveTimelineBounds,
    createItemId,
    pushImmediateHistory,
    queueDebouncedHistory,
    showError,
    showUndoToast,
    setConfig,
    setMediaItems,
    setSelectedFxId,
    setActiveTab,
    setSaveStatus,
  });

  const {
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
    handleRemoveVisual,
    handleRippleDeleteSelected,
    handleClearVisuals,
  } = useTimelineEditing({
    langRef,
    configRef,
    mediaItemsRef,
    audioRef,
    isPlayingRef,
    currentTimeRef,
    selectedClipIdRef,
    selectedClipIdsRef,
    selectedFxIdRef,
    trimStart: config.trimStart,
    trimEnd: config.trimEnd,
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
  });

  const handleChangePreviewVolume = useCallback((nextVal: number) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(nextVal) ? nextVal : 1));
    setPreviewVolume(clamped);
    if (clamped > 0.001 && previewMutedRef.current) {
      setPreviewMuted(false);
    }
  }, []);

  const handleTogglePreviewMute = useCallback(() => {
    setPreviewMuted((prev) => !prev);
  }, []);

  const handleSaveBinVisualAnalysis = useCallback(
    (binItemId: string, analysis: MediaVisualAnalysis) => {
      setMediaBin((prev) => {
        const idx = prev.findIndex((b) => b.id === binItemId);
        if (idx < 0) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], visualAnalysis: analysis };
        mediaBinRef.current = next;
        return next;
      });
    },
    []
  );

  const {
    analysisProgress: videoAnalysisProgress,
    analyzePendingVideos,
    stopAnalysis: stopVideoAnalysis,
  } = useMediaVisualAnalysis(mediaBin, handleSaveBinVisualAnalysis);

  const handleAnalyzeBinVideos = useCallback(() => {
    void analyzePendingVideos(mediaBinRef.current);
  }, [analyzePendingVideos]);



  const handleUseEmbeddedCover = useCallback(() => {
    const currentAudio = audioRef.current;
    const coverUrl = currentAudio?.metadata.embeddedCoverUrl;
    if (!coverUrl) return;
    const existing = mediaBinRef.current.find((b) => b.url === coverUrl);
    if (existing) {
      placeBinItemOnTimeline(existing, { mode: 'playhead' });
    } else {
      ingestVisualAssetFromUrl(
        coverUrl,
        `${currentAudio.fileName} (Cover)`,
        'image',
        undefined,
        true
      );
    }
  }, [ingestVisualAssetFromUrl, placeBinItemOnTimeline]);

  const handleUpdateConfig = useCallback(
    (patch: Partial<StudioConfig>) => {
      queueDebouncedHistory();
      if (
        patch.slideshowMode === 'manual' &&
        configRef.current.slideshowMode !== 'manual' &&
        mediaItemsRef.current.length > 0
      ) {
        const bounds = getEffectiveTimelineBounds(
          configRef.current,
          mediaItemsRef.current,
          audioRef.current
        );
        setMediaItems((prev) =>
          snapshotSegmentDurations(
            prev,
            bounds.clipDuration,
            configRef.current,
            beatCutTimestamps,
            true
          )
        );
      }
      setConfig((prev) => ({ ...prev, ...patch }));
    },
    [beatCutTimestamps, getEffectiveTimelineBounds, queueDebouncedHistory]
  );

  const handleCompileCustomGlsl = useCallback(() => {
    const res = proceduralShaderEngine.updateCustomShader(configRef.current.customGlslCode);
    setGlslError(res.error);
  }, []);

  const handleApplyMoodPreset = useCallback(
    (patch: Partial<StudioConfig>) => {
      pushImmediateHistory();
      setConfig((prev) => ({ ...prev, ...patch }));
    },
    [pushImmediateHistory]
  );

  const handleResetGenerator = useCallback(() => {
    pushImmediateHistory();
    setConfig((prev) => ({
      ...prev,
      generatorBlend: DEFAULT_STUDIO_CONFIG.generatorBlend,
      generatorOpacity: DEFAULT_STUDIO_CONFIG.generatorOpacity,
      generatorSpeed: DEFAULT_STUDIO_CONFIG.generatorSpeed,
      generatorScale: DEFAULT_STUDIO_CONFIG.generatorScale,
      generatorBeatReact: DEFAULT_STUDIO_CONFIG.generatorBeatReact,
      generatorComplexity: DEFAULT_STUDIO_CONFIG.generatorComplexity,
      generatorWarp: DEFAULT_STUDIO_CONFIG.generatorWarp,
      generatorSymmetry: DEFAULT_STUDIO_CONFIG.generatorSymmetry,
      generatorRotationSpeed: DEFAULT_STUDIO_CONFIG.generatorRotationSpeed,
      generatorHueShift: DEFAULT_STUDIO_CONFIG.generatorHueShift,
      generatorGlow: DEFAULT_STUDIO_CONFIG.generatorGlow,
    }));
  }, [pushImmediateHistory]);

  const {
    handleAddBeatMarker,
    handleToggleBeatMarkerAt,
    handleClearBeatMarkers,
    handleSetBeat1AtPlayhead,
    handleReextractAudioBeats,
    handleResetBeatCalibration,
    handleToggleMetronome,
    handleSelectTrimPreset,
    handlePreviewFadeOut,
    handleSetTrimStart,
    handleSetTrimEnd,
  } = useBeatCalibrationAndTrim({
    langRef,
    configRef,
    audioRef,
    monoDataRef,
    currentTimeRef,
    lastMetronomeBeatRef,
    rawTrackBeatGrid,
    trimStart: config.trimStart,
    trimEnd: config.trimEnd,
    fadeOutSec: config.fadeOutSec,
    startPlaybackAt,
    pushImmediateHistory,
    queueDebouncedHistory,
    showUndoToast,
    setConfig,
    setMediaItems,
  });


  const { handleExportProjectJson, handleImportProjectJson, handleResetAutosave } =
    useProjectFileIO({
      hydratedRef,
      configRef,
      mediaItemsRef,
      mediaBinRef,
      audioRef,
      audioBlobKeyRef,
      blobKeyMapRef,
      monoDataRef,
      currentTimeRef,
      langRef,
      pendingBaseSnapshotRef,
      pastRef,
      futureRef,
      priorGenAvoidUrlsRef,
      priorGenAvoidRangesRef,
      autoReplaceHistoryRef,
      autoReplaceSlicesRef,
      applyAudioBufferRef,
      applyAudioBuffer,
      getAudioContext,
      createItemId,
      pushImmediateHistory,
      syncHistoryFlags,
      revokeOrphanBlobUrls,
      stopPlayback,
      showError,
      setConfig,
      setMediaBin,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
      setAudio,
      setGlslError,
      setUndoToast,
      setCurrentTime,
      setSaveStatus,
    });

  const handleSeekAbsolute = useCallback(
    (sec: number) => {
      const bounds = getEffectiveTimelineBounds(
        configRef.current,
        mediaItemsRef.current,
        audioRef.current
      );
      const clamped = Math.max(0, Math.min(bounds.maxSeek, sec));
      currentTimeRef.current = clamped;
      smoothStateRef.current = createSmoothState();
      setCurrentTime(clamped);
      if (isPlaying) {
        startPlaybackAt(clamped);
      } else {
        syncVideosAtLocalTime(Math.max(0, clamped - bounds.trimBase), false);
      }
    },
    [getEffectiveTimelineBounds, isPlaying, startPlaybackAt, syncVideosAtLocalTime]
  );

  const handleTogglePlay = useCallback(() => {
    if (isPlaying) {
      stopPlayback();
    } else {
      const bounds = getEffectiveTimelineBounds(
        configRef.current,
        mediaItemsRef.current,
        audioRef.current
      );
      const startAt =
        currentTimeRef.current >= bounds.trimBase &&
        currentTimeRef.current < bounds.trimEnd - 0.15
          ? currentTimeRef.current
          : bounds.trimBase;
      startPlaybackAt(startAt);
    }
  }, [getEffectiveTimelineBounds, isPlaying, startPlaybackAt, stopPlayback]);

  const handleResetToTrimStart = useCallback(() => {
    stopPlayback();
    const bounds = getEffectiveTimelineBounds(
      configRef.current,
      mediaItemsRef.current,
      audioRef.current
    );
    currentTimeRef.current = bounds.trimBase;
    setCurrentTime(bounds.trimBase);
    syncVideosAtLocalTime(0, false);
  }, [getEffectiveTimelineBounds, stopPlayback, syncVideosAtLocalTime]);

  const handleStepFrame = useCallback(
    (deltaFrames: -1 | 1) => {
      if (isPlaying) stopPlayback();
      const fps = Math.max(1, configRef.current.fps || 30);
      handleSeekAbsolute(currentTimeRef.current + deltaFrames * (1 / fps));
    },
    [handleSeekAbsolute, isPlaying, stopPlayback]
  );

  const handleJumpCut = useCallback(
    (direction: -1 | 1) => {
      const bounds = getEffectiveTimelineBounds(
        configRef.current,
        mediaItemsRef.current,
        audioRef.current
      );
      const segments = computeClipTimelineSegments(
        mediaItemsRef.current,
        bounds.clipDuration,
        configRef.current,
        beatCutTimestamps
      );
      const points = new Set<number>([bounds.trimBase, bounds.trimEnd]);
      for (const seg of segments) {
        points.add(Number((bounds.trimBase + seg.startSec).toFixed(3)));
        points.add(Number((bounds.trimBase + seg.endSec).toFixed(3)));
      }
      const sorted = Array.from(points).sort((a, b) => a - b);
      const cur = currentTimeRef.current;
      if (direction < 0) {
        const prev = [...sorted].reverse().find((p) => p < cur - 0.05);
        handleSeekAbsolute(prev ?? bounds.trimBase);
      } else {
        const next = sorted.find((p) => p > cur + 0.05);
        handleSeekAbsolute(next ?? bounds.trimEnd);
      }
    },
    [beatCutTimestamps, getEffectiveTimelineBounds, handleSeekAbsolute]
  );

  const drawOnce = useCallback(
    (dtSec = 1 / 60) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dims = resolveExportDimensions(
        config.aspectMode,
        mediaItems,
        config.customWidth,
        config.customHeight
      );
      const previewBase = 960;
      const targetW =
        dims.width >= dims.height
          ? previewBase
          : Math.round((previewBase * dims.width) / dims.height);
      const targetH =
        dims.width >= dims.height
          ? Math.round((previewBase * dims.height) / dims.width)
          : previewBase;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const bounds = getEffectiveTimelineBounds(config, mediaItems, audio);
      const clipDuration = bounds.clipDuration;
      const absTime = currentTimeRef.current;
      const localTime = Math.max(0, Math.min(clipDuration, absTime - bounds.trimBase));

      let analysisMono = monoDataRef.current;
      let analysisSampleRate = audio?.sampleRate || 48000;
      let analysisTime = absTime;

      if (!audio && analysisMono.length === 0 && mediaItems.length > 0) {
        const slice = resolveActiveSlideshowSlice(
          mediaItems,
          localTime,
          clipDuration,
          config,
          beatCutTimestamps
        );
        const activeClip = slice.activeIndex !== null ? mediaItems[slice.activeIndex] : undefined;
        if (
          activeClip?.decodedAudioBuffer &&
          !activeClip.clipAudioMuted &&
          activeClip.clipAudioVolume > 0.01
        ) {
          analysisMono = getCachedClipMono(activeClip.decodedAudioBuffer);
          analysisSampleRate = activeClip.decodedAudioBuffer.sampleRate;
          const vDur = activeClip.videoDuration || activeClip.decodedAudioBuffer.duration || 1;
          analysisTime =
            (activeClip.sourceStartSec + slice.slideLocalTime * (activeClip.playbackRate || 1)) %
            Math.max(0.1, vDur);
        }
      }

      const metrics = analyzeAudioAtTime(
        analysisMono,
        analysisSampleRate,
        analysisTime,
        config.beatSensitivity,
        isPlaying ? smoothStateRef.current : undefined,
        config.visualizerSmoothing,
        dtSec
      );

      renderStudioFrame({
        ctx,
        width: canvas.width,
        height: canvas.height,
        localTime,
        absTime,
        clipDuration,
        metrics,
        config,
        mediaItems,
        beatCutTimestamps,
        reducedMotion: reducedMotionRef.current,
        isExport: false,
      });
    },
    [audio, beatCutTimestamps, config, getEffectiveTimelineBounds, isPlaying, mediaItems]
  );

  drawOnceRef.current = drawOnce;
  isPlayingRef.current = isPlaying;

  useEffect(() => {
    document.fonts
      .load(`${config.fontWeight} 48px "${config.fontFamily}"`)
      .then(() => drawOnce())
      .catch(() => drawOnce());
  }, [config.fontFamily, config.fontWeight, drawOnce]);

  usePlaybackClock({
    isPlaying,
    setIsPlaying,
    currentTime,
    setCurrentTime,
    currentTimeRef,
    audio,
    config,
    mediaItems,
    audioRef,
    configRef,
    mediaItemsRef,
    audioCtxRef,
    sourceNodeRef,
    monitorGainNodeRef,
    trackBeatGridRef,
    lastMetronomeBeatRef,
    playStartCtxTimeRef,
    playStartPerfMsRef,
    playStartAudioRef,
    isLoopingRef,
    startPlaybackAtRef,
    getEffectiveTimelineBounds,
    syncVideosAtLocalTime,
    drawOnce,
  });

  // Persist monitor volume/mute and apply live gain updates without interrupting playback
  useEffect(() => {
    try {
      window.localStorage.setItem('neuromicon_preview_volume_v1', String(previewVolume));
      window.localStorage.setItem('neuromicon_preview_muted_v1', previewMuted ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    const level = previewMuted ? 0 : previewVolume;
    const node = monitorGainNodeRef.current;
    if (node) {
      node.gain.setTargetAtTime(level, node.context.currentTime, 0.015);
    }
    if (isPlayingRef.current) {
      for (const item of mediaItemsRef.current) {
        if (item.kind !== 'video' || !item.videoElement) continue;
        const v = item.videoElement;
        if (!v.paused) {
          const cachedKey = Array.from(clipRmsGainCacheRef.current.keys()).find((k) =>
            k.startsWith(`${item.id}:`)
          );
          const normGain = cachedKey ? clipRmsGainCacheRef.current.get(cachedKey) ?? 1 : 1;
          v.volume = Math.max(0, Math.min(1, item.clipAudioVolume * normGain * level));
          v.muted = item.clipAudioMuted || item.clipAudioVolume <= 0.01 || level <= 0.001;
        }
      }
    }
  }, [previewVolume, previewMuted]);

  useEffect(() => {
    const node = exportGainNodeRef.current;
    if (node) {
      node.gain.setTargetAtTime(
        Math.max(0, Math.min(2, config.audioGain ?? 1)),
        node.context.currentTime,
        0.02
      );
    }
  }, [config.audioGain]);

  // Global Keyboard Shortcuts (ignoring text inputs & interactive controls)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const isInteractiveControl = Boolean(
        target?.closest('button, a, [role="slider"], [role="button"], [role="menuitem"], [role="option"]')
      );

      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') {
        e.preventDefault();
        if (selectedFxIdRef.current) {
          handleDuplicateFxOverlay(selectedFxIdRef.current);
        } else if (selectedClipIdRef.current) {
          handleDuplicateClip(selectedClipIdRef.current);
        }
        return;
      }
      if (e.code === 'Space') {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (e.code === 'KeyS' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleSplitClipAtPlayhead();
        return;
      }
      if (e.code === 'KeyI' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleSetTrimStart(currentTimeRef.current);
        return;
      }
      if (e.code === 'KeyO' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleSetTrimEnd(currentTimeRef.current);
        return;
      }
      if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        if (e.shiftKey) {
          handleTogglePreviewMute();
        } else {
          handleAddBeatMarker();
        }
        return;
      }
      if (e.code === 'Comma' && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleStepFrame(-1);
        return;
      }
      if (e.code === 'Period' && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleStepFrame(1);
        return;
      }
      if ((e.code === 'Delete' || e.code === 'Backspace') && !isInteractiveControl) {
        e.preventDefault();
        handleRippleDeleteSelected();
        return;
      }
      if (e.code === 'ArrowLeft') {
        if (target?.closest('[role="slider"]')) return;
        e.preventDefault();
        handleSeekAbsolute(currentTimeRef.current - (e.shiftKey ? 2.0 : 0.5));
        return;
      }
      if (e.code === 'ArrowRight') {
        if (target?.closest('[role="slider"]')) return;
        e.preventDefault();
        handleSeekAbsolute(currentTimeRef.current + (e.shiftKey ? 2.0 : 0.5));
        return;
      }
      if (e.code === 'ArrowUp' && !isInteractiveControl) {
        e.preventDefault();
        handleChangePreviewVolume(Number((previewVolumeRef.current + 0.05).toFixed(2)));
        return;
      }
      if (e.code === 'ArrowDown' && !isInteractiveControl) {
        e.preventDefault();
        handleChangePreviewVolume(Number((previewVolumeRef.current - 0.05).toFixed(2)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleAddBeatMarker,
    handleChangePreviewVolume,
    handleDuplicateClip,
    handleDuplicateFxOverlay,
    handleRedo,
    handleRippleDeleteSelected,
    handleSeekAbsolute,
    handleSetTrimEnd,
    handleSetTrimStart,
    handleSplitClipAtPlayhead,
    handleStepFrame,
    handleTogglePlay,
    handleTogglePreviewMute,
    handleUndo,
  ]);

  const resyncPreviewAfterExport = useCallback(() => {
    const items = mediaItemsRef.current;
    if (items.length === 0) return;
    const cfg = configRef.current;
    const aud = audioRef.current;
    const bounds = getEffectiveTimelineBounds(cfg, items, aud);
    const localTime = Math.max(
      0,
      Math.min(bounds.clipDuration, currentTimeRef.current - bounds.trimBase)
    );
    syncVideosAtLocalTime(localTime, isPlayingRef.current);
    drawOnceRef.current();
  }, [getEffectiveTimelineBounds, syncVideosAtLocalTime]);

  const {
    exportState,
    handleStartExport,
    handleStartStreamExport,
    handleStartBatchExport,
    handleCancelExport,
    handleCloseExportModal,
  } = useExportJob({
    audio,
    mediaItems,
    config,
    stopPlayback,
    resyncPreviewAfterExport,
  });

  const handleDownloadMetadataTxt = useCallback(() => {
    if (!audio && mediaItems.length === 0) return;
    const dims = resolveExportDimensions(
      config.aspectMode,
      mediaItems,
      config.customWidth,
      config.customHeight
    );
    const clipDurationOverride = audio
      ? undefined
      : getEffectiveTimelineBounds(config, mediaItems, null).clipDuration;
    const content = buildSocialMetadataText(config, audio, dims, clipDurationOverride);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(config.titleText || 'track').replace(/[<>:"/\\|?*]/g, '')}_description.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [audio, config, getEffectiveTimelineBounds, mediaItems]);

  const handleSnapshotPng = useCallback(() => {
    const cfg = configRef.current;
    const dims = resolveExportDimensions(
      cfg.aspectMode,
      mediaItemsRef.current,
      cfg.customWidth,
      cfg.customHeight
    );
    const snapCanvas = document.createElement('canvas');
    snapCanvas.width = dims.width;
    snapCanvas.height = dims.height;
    const ctx = snapCanvas.getContext('2d');
    if (!ctx) return;

    const bounds = getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current);
    const clipDuration = bounds.clipDuration;
    const absTime = currentTimeRef.current;
    const localTime = Math.max(0, Math.min(clipDuration, absTime - bounds.trimBase));

    let analysisMono = monoDataRef.current;
    let analysisSampleRate = audioRef.current?.sampleRate || 48000;
    let analysisTime = absTime;
    if (!audioRef.current && analysisMono.length === 0 && mediaItemsRef.current.length > 0) {
      const slice = resolveActiveSlideshowSlice(
        mediaItemsRef.current,
        localTime,
        clipDuration,
        cfg,
        beatCutTimestamps
      );
      const activeClip =
        slice.activeIndex !== null ? mediaItemsRef.current[slice.activeIndex] : undefined;
      if (
        activeClip?.decodedAudioBuffer &&
        !activeClip.clipAudioMuted &&
        activeClip.clipAudioVolume > 0.01
      ) {
        analysisMono = getCachedClipMono(activeClip.decodedAudioBuffer);
        analysisSampleRate = activeClip.decodedAudioBuffer.sampleRate;
        const vDur = activeClip.videoDuration || activeClip.decodedAudioBuffer.duration || 1;
        analysisTime =
          (activeClip.sourceStartSec + slice.slideLocalTime * (activeClip.playbackRate || 1)) %
          Math.max(0.1, vDur);
      }
    }

    const metrics = analyzeAudioAtTime(
      analysisMono,
      analysisSampleRate,
      analysisTime,
      cfg.beatSensitivity,
      undefined,
      cfg.visualizerSmoothing,
      1 / 30
    );

    renderStudioFrame({
      ctx,
      width: dims.width,
      height: dims.height,
      localTime,
      absTime,
      clipDuration,
      metrics,
      config: cfg,
      mediaItems: mediaItemsRef.current,
      beatCutTimestamps,
      reducedMotion: reducedMotionRef.current,
      isExport: true,
    });

    snapCanvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeTitle =
        (cfg.titleText || 'neuromicon-frame').replace(/[<>:"/\\|?*]/g, '').trim() ||
        'neuromicon-frame';
      a.download = `${safeTitle}_${dims.width}x${dims.height}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showUndoToast(`${tFor(langRef.current).snapshotSavedNotice} (${dims.width}×${dims.height})`);
    }, 'image/png');
  }, [beatCutTimestamps, getEffectiveTimelineBounds, showUndoToast]);

  const handleExportSrt = useCallback(() => {
    const subs = configRef.current.subtitles;
    if (subs.length === 0) return;
    const srtBody = subs
      .map(
        (cue, idx) =>
          `${idx + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${cue.text}\n`
      )
      .join('\n');
    const blob = new Blob([srtBody], { type: 'application/x-subrip;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle =
      (configRef.current.titleText || 'subtitles').replace(/[<>:"/\\|?*]/g, '').trim() ||
      'subtitles';
    a.download = `${safeTitle}.srt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const handleSelectSection = useCallback((section: 'media' | InspectorTab) => {
    if (section === 'media') {
      setLeftOpen(true);
      requestAnimationFrame(() => {
        document.getElementById('media-panel')?.scrollIntoView({ behavior: 'smooth' });
      });
    } else {
      setRightOpen(true);
      setActiveTab(section);
      requestAnimationFrame(() => {
        document.getElementById('inspector-panel')?.scrollIntoView({ behavior: 'smooth' });
      });
    }
  }, []);

  const stageDims = resolveExportDimensions(
    config.aspectMode,
    mediaItems,
    config.customWidth,
    config.customHeight
  );

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#0B0D11] text-gray-100 lg:overflow-hidden relative">
      <TopBar
        lang={lang}
        activeTab={activeTab}
        canExport={Boolean(audio) || mediaItems.length > 0}
        canUndo={historyFlags.canUndo}
        canRedo={historyFlags.canRedo}
        dimsLabel={`${stageDims.width}×${stageDims.height} · ${stageDims.aspectLabel} · ${config.fps}fps`}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        saveStatus={saveStatus}
        onToggleLeftPanel={() => setLeftOpen((v) => !v)}
        onToggleRightPanel={() => setRightOpen((v) => !v)}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onToggleLanguage={() => setLang((l) => (l === 'ru' ? 'en' : 'ru'))}
        onExportProjectJson={handleExportProjectJson}
        onImportProjectJson={handleImportProjectJson}
        onResetWorkspace={handleResetAutosave}
        onSelectSection={handleSelectSection}
        onStartExport={handleStartExport}
      />

      {noticeError && (
        <div
          role="alert"
          className="fixed bottom-4 right-4 z-50 max-w-sm rounded-md border border-rose-500/60 bg-[#1B1216] px-3.5 py-2.5 shadow-xl flex items-start gap-2.5 text-xs text-rose-200"
        >
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span className="flex-1 leading-snug">{noticeError}</span>
          <button
            type="button"
            onClick={() => setNoticeError(null)}
            aria-label={t.closeLabel}
            className="text-rose-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {undoToast && (
        <div
          role="status"
          className="fixed bottom-4 left-4 z-50 rounded-md border border-amber-500/50 bg-[#141822] px-3 py-2 shadow-xl flex items-center gap-3 text-xs text-gray-200"
        >
          <span>{undoToast}</span>
          <button
            type="button"
            onClick={() => {
              handleUndo();
              setUndoToast(null);
            }}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/50 text-amber-300 font-semibold cursor-pointer"
          >
            {t.undoActionBtn}
          </button>
          <button
            type="button"
            onClick={() => setUndoToast(null)}
            aria-label={t.closeLabel}
            className="text-gray-400 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row lg:overflow-hidden">
        {leftOpen && (
          <>
            <MediaInputPanel
              lang={lang}
              audio={audio}
              mediaBin={mediaBin}
              mediaItems={mediaItems}
              selectedClipId={selectedClipId}
              config={config}
              isLoadingAudio={isLoadingAudio}
              widthPx={leftWidth}
              onAudioFile={handleAudioFile}
              onRemoveAudio={handleRemoveAudio}
              onLoadDemoBeat={handleLoadDemoBeat}
              onVisualFiles={handleVisualFiles}
              onAddBinItemToTimeline={handleAddBinItemToTimeline}
              onAddAllBinToTimeline={handleAddAllBinToTimeline}
              onUpdateBinItem={handleUpdateBinItem}
              onCreateRandomBeatAutoClip={handleCreateRandomBeatAutoClip}
              onMoveBinItem={handleMoveBinItem}
              onReorderBinItem={handleReorderBinItem}
              onSortBin={handleSortBin}
              onAnalyzeVideos={handleAnalyzeBinVideos}
              onStopVideoAnalysis={stopVideoAnalysis}
              videoAnalysisProgress={videoAnalysisProgress}
              onRemoveBinItem={handleRemoveBinItem}
              onClearBin={handleClearBin}
              onAddGeneratorScene={handleAddGeneratorScene}
              onSelectClip={handleSelectClip}
              onInspectClip={handleInspectClip}
              onDuplicateClip={handleDuplicateClip}
              onReverseClips={handleReverseClips}
              onSortClipsByDate={handleSortClipsByDate}
              onRemoveVisual={handleRemoveVisual}
              onClearVisuals={handleClearVisuals}
              onFitClipsToAudio={handleFitClipsToAudio}
              onFitTrimToClips={handleFitTrimToClips}
              onAutoBeatSyncClips={handleAutoBeatSyncClips}
              trackBpm={trackBeatGrid.bpm}
              trackBeatGrid={trackBeatGrid}
              songStructure={songStructure}
              rawTrackBpm={rawTrackBeatGrid.exactBpm || rawTrackBeatGrid.bpm}
              currentTime={currentTime}
              onSetBeat1AtPlayhead={handleSetBeat1AtPlayhead}
              onReextractAudioBeats={handleReextractAudioBeats}
              onResetBeatCalibration={handleResetBeatCalibration}
              onToggleMetronome={handleToggleMetronome}
              onUseEmbeddedCover={handleUseEmbeddedCover}
              onUpdateConfig={handleUpdateConfig}
              onSelectTrimPreset={handleSelectTrimPreset}
              onPreviewFadeOut={handlePreviewFadeOut}
              onImportSubtitlesText={handleImportSubtitlesText}
              onExportSrt={handleExportSrt}
              onAddCueAtPlayhead={handleAddCueAtPlayhead}
              onUpdateSubtitleCue={handleUpdateSubtitleCue}
              onRemoveSubtitleCue={handleRemoveSubtitleCue}
              onAddTextOverlay={handleAddTextOverlay}
              onAddImageOverlay={handleAddImageOverlay}
              onUpdateOverlay={handleUpdateOverlay}
              onRemoveOverlay={handleRemoveOverlay}
              onResetAutosave={handleResetAutosave}
              onSeekAbsolute={handleSeekAbsolute}
            />
            <div
              onPointerDown={(e) => {
                panelDragRef.current = { side: 'left', startX: e.clientX, startW: leftWidth };
              }}
              className="hidden lg:block w-1 shrink-0 cursor-col-resize bg-[#1B202C] hover:bg-amber-500/60 transition-colors"
              aria-hidden="true"
            />
          </>
        )}

        <PreviewStage
          lang={lang}
          canvasRef={canvasRef}
          audio={audio}
          mediaItems={mediaItems}
          config={config}
          isPlaying={isPlaying}
          isLooping={isLooping}
          previewVolume={previewVolume}
          previewMuted={previewMuted}
          currentTime={currentTime}
          onTogglePlay={handleTogglePlay}
          onToggleLoop={() => setIsLooping((v) => !v)}
          onChangePreviewVolume={handleChangePreviewVolume}
          onTogglePreviewMute={handleTogglePreviewMute}
          onResetToTrimStart={handleResetToTrimStart}
          onSnapshotPng={handleSnapshotPng}
          onStepFrame={handleStepFrame}
          onJumpCut={handleJumpCut}
          onSelectBeatPreset={(preset: BeatPresetId) =>
            handleUpdateConfig({
              beatPreset: preset,
              ...(preset !== 'none' ? { showVisualizer: true } : {}),
              ...(preset === 'beat_zoom' &&
              (configRef.current.backgroundPulse ?? 0) <= 0.05 &&
              !configRef.current.disableBeatPulse
                ? { backgroundPulse: 0.45 }
                : {}),
            })
          }
          onSelectAspectMode={(mode: ExportAspectMode) => handleUpdateConfig({ aspectMode: mode })}
          onToggleSafeZones={() => handleUpdateConfig({ showSafeZones: !config.showSafeZones })}
          onLoadDemoBeat={handleLoadDemoBeat}
        />

        {rightOpen && (
          <>
            <div
              onPointerDown={(e) => {
                panelDragRef.current = { side: 'right', startX: e.clientX, startW: rightWidth };
              }}
              className="hidden lg:block w-1 shrink-0 cursor-col-resize bg-[#1B202C] hover:bg-amber-500/60 transition-colors"
              aria-hidden="true"
            />
            <InspectorPanel
              lang={lang}
              activeTab={activeTab}
              audio={audio}
              mediaBin={mediaBin}
              mediaItems={mediaItems}
              selectedClipId={selectedClipId}
              selectedFxId={selectedFxId}
              config={config}
              glslError={glslError}
              widthPx={rightWidth}
              onChangeTab={setActiveTab}
              onSelectClip={handleSelectClip}
              onSelectFx={handleSelectFx}
              onUpdateClip={handleUpdateClip}
              onMoveClipPosition={handleMoveClipPosition}
              onApplyClipOverlay={handleApplyClipOverlay}
              onMoveClipOverlayToFxTrack={handleMoveClipOverlayToFxTrack}
              onDuplicateClip={handleDuplicateClip}
              onAutoReplaceClip={handleAutoReplaceClip}
              onRemoveVisual={handleRemoveVisual}
              onSetClipTransition={handleSetClipTransition}
              onUpdateConfig={handleUpdateConfig}
              onAddFxOverlay={handleAddFxOverlay}
              onUpdateFxOverlay={handleUpdateFxOverlay}
              onDuplicateFxOverlay={handleDuplicateFxOverlay}
              onRemoveFxOverlay={handleRemoveFxOverlay}
              onFitFxToSelectedClip={handleFitFxToSelectedClip}
              onApplyMoodPreset={handleApplyMoodPreset}
              onResetGenerator={handleResetGenerator}
              onCompileCustomGlsl={handleCompileCustomGlsl}
              onStartExport={handleStartExport}
              onStartStreamExport={handleStartStreamExport}
              onStartBatchExport={handleStartBatchExport}
              onDownloadMetadataTxt={handleDownloadMetadataTxt}
              onUseClipAudioAsMaster={handleUseClipAudioAsMaster}
              onMuteAllClipAudio={handleMuteAllClipAudio}
            />
          </>
        )}
      </div>

      <TimelineDock
        lang={lang}
        audio={audio}
        mediaItems={mediaItems}
        selectedClipId={selectedClipId}
        selectedClipIds={selectedClipIds}
        selectedFxId={selectedFxId}
        beatCutTimestamps={beatCutTimestamps}
        config={config}
        currentTime={currentTime}
        onSeekAbsolute={handleSeekAbsolute}
        onSelectClip={handleSelectClip}
        onSelectFx={handleSelectFx}
        onInspectClip={handleInspectClip}
        onInspectFx={handleInspectFx}
        onUpdateClip={handleUpdateClip}
        onMoveClipPosition={handleMoveClipPosition}
        onMoveClipGroup={handleMoveClipGroup}
        onCloseTimelineGap={handleCloseTimelineGap}
        onCloseAllGaps={handleCloseAllGaps}
        onTrimClipLeftEdge={handleTrimClipLeftEdge}
        onDropBinItemToTimeline={handleDropBinItemToTimeline}
        onDropFilesToTimeline={handleDropFilesToTimeline}
        onApplyClipOverlay={handleApplyClipOverlay}
        onVisualFiles={handleVisualFiles}
        onDuplicateClip={handleDuplicateClip}
        onAutoReplaceClip={handleAutoReplaceClip}
        onReorderClip={handleReorderClip}
        onReverseClips={handleReverseClips}
        onSortClipsByDate={handleSortClipsByDate}
        onCycleClipTransition={handleCycleClipTransition}
        onSetClipTransition={handleSetClipTransition}
        onAddGeneratorScene={handleAddGeneratorScene}
        onAddFxOverlay={handleAddFxOverlay}
        onUpdateFxOverlay={handleUpdateFxOverlay}
        onDuplicateFxOverlay={handleDuplicateFxOverlay}
        onRemoveFxOverlay={handleRemoveFxOverlay}
        onFitFxToSelectedClip={handleFitFxToSelectedClip}
        onSnapFxOverlaysToBeats={handleSnapFxOverlaysToBeats}
        onUpdateOverlay={handleUpdateOverlay}
        onMaterializeLoopSegment={handleMaterializeLoopSegment}
        onSplitClipAtPlayhead={handleSplitClipAtPlayhead}
        onRippleDeleteSelected={handleRippleDeleteSelected}
        onToggleSnapToBeats={() => handleUpdateConfig({ snapToBeats: !config.snapToBeats })}
        onToggleStretchMode={() =>
          handleUpdateConfig({
            timelineStretchMode: config.timelineStretchMode === 'overlap' ? 'push' : 'overlap',
          })
        }
        onToggleAutoRipple={() =>
          handleUpdateConfig({
            autoRippleOnDelete: !config.autoRippleOnDelete,
          })
        }
        onAddBeatMarker={handleAddBeatMarker}
        onToggleBeatMarkerAt={handleToggleBeatMarkerAt}
        onClearBeatMarkers={handleClearBeatMarkers}
        onAutoBeatSyncClips={handleAutoBeatSyncClips}
        trackBpm={trackBeatGrid.bpm}
        beatGridPoints={trackBeatGrid.beats}
        beatDownbeatOffset={trackBeatGrid.downbeatOffset ?? 0}
        beatMetronomeEnabled={Boolean(config.beatMetronomeEnabled)}
        onToggleMetronome={handleToggleMetronome}
        songStructure={songStructure}
        onRegenerateSection={handleRegenerateSection}
        onUpdateConfig={handleUpdateConfig}
        onSetTrimStart={handleSetTrimStart}
        onSetTrimEnd={handleSetTrimEnd}
        onChangeSlideshowMode={(mode) => handleUpdateConfig({ slideshowMode: mode })}
        onMuteAllClipAudio={handleMuteAllClipAudio}
        onToggleBottomAudioTrack={(show) => handleUpdateConfig({ showBottomAudioTrack: show })}
        autoZoomSignal={autoTimelineZoomSignal}
      />

      {exportState.phase !== 'idle' && (
        <Suspense fallback={null}>
          <ExportModal
            lang={lang}
            state={exportState}
            onCancel={handleCancelExport}
            onClose={handleCloseExportModal}
            onDownloadMetadataTxt={handleDownloadMetadataTxt}
          />
        </Suspense>
      )}
    </div>
  );
}
