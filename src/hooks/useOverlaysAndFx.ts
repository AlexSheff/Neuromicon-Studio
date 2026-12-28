import { Dispatch, MutableRefObject, SetStateAction, useCallback } from 'react';
import { tFor } from '../i18n';
import {
  AudioTrackState,
  ClipOverlayGenerator,
  GeneratorEffectId,
  InspectorTab,
  Language,
  OverlayBlendMode,
  OverlayLayer,
  StudioConfig,
  SubtitleCue,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../types/studio';
import {
  TrackBeatGrid,
  computeClipTimelineSegments,
  snapFxOverlayToBeats,
  snapTimeToBeat,
} from '../utils/audioAnalyzer';
import { GENERATOR_EFFECTS } from '../utils/presets';
import { saveBlobToIDB } from '../utils/projectStorage';
import { parseSubtitles } from '../utils/subtitleParser';
import { MAX_UPLOAD_BYTES } from './useMediaImport';

interface EffectiveTimelineBounds {
  trimBase: number;
  trimEnd: number;
  clipDuration: number;
  maxSeek: number;
}

interface UseOverlaysAndFxParams {
  lang: Language;
  langRef: MutableRefObject<Language>;
  configRef: MutableRefObject<StudioConfig>;
  mediaItemsRef: MutableRefObject<VisualMediaState[]>;
  audioRef: MutableRefObject<AudioTrackState | null>;
  currentTimeRef: MutableRefObject<number>;
  selectedClipIdRef: MutableRefObject<string | null>;
  selectedFxIdRef: MutableRefObject<string | null>;
  blobKeyMapRef: MutableRefObject<Map<string, string>>;
  beatCutTimestamps: number[];
  trackBeatGrid: TrackBeatGrid;
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => EffectiveTimelineBounds;
  createItemId: () => string;
  pushImmediateHistory: () => void;
  queueDebouncedHistory: () => void;
  showError: (msg: string) => void;
  showUndoToast: (msg: string) => void;
  setConfig: Dispatch<SetStateAction<StudioConfig>>;
  setMediaItems: Dispatch<SetStateAction<VisualMediaState[]>>;
  setSelectedFxId: Dispatch<SetStateAction<string | null>>;
  setActiveTab: Dispatch<SetStateAction<InspectorTab>>;
  setSaveStatus: Dispatch<SetStateAction<'saved' | 'saving' | 'error'>>;
}

export function useOverlaysAndFx({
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
}: UseOverlaysAndFxParams) {
  const handleAddFxOverlay = useCallback(
    (
      effect: Exclude<GeneratorEffectId, 'none'>,
      target: 'clip' | 'playhead' = 'clip',
      snapshotGlobalParams = false,
      explicitSpan?: { startSec: number; durationSec: number }
    ) => {
      const cfg = configRef.current;
      const items = mediaItemsRef.current;
      const bounds = getEffectiveTimelineBounds(cfg, items, audioRef.current);
      const segments = computeClipTimelineSegments(
        items,
        bounds.clipDuration,
        cfg,
        beatCutTimestamps
      );

      let startSec = 0;
      let durationSec = Math.min(4.0, bounds.clipDuration);

      if (explicitSpan) {
        startSec = Math.max(0, Math.min(bounds.clipDuration - 0.4, explicitSpan.startSec));
        durationSec = Math.max(
          0.4,
          Math.min(bounds.clipDuration - startSec, explicitSpan.durationSec)
        );
      } else if (target === 'clip' && items.length > 0) {
        const targetClipIdx = items.findIndex(
          (m) => m.id === (selectedClipIdRef.current || items[0].id)
        );
        const seg = segments.find((s) => s.clipIndex === targetClipIdx);
        if (seg) {
          startSec = seg.startSec;
          durationSec = Math.max(0.4, seg.endSec - seg.startSec);
        }
      } else {
        const relPlayhead = Math.max(
          0,
          Math.min(bounds.clipDuration - 0.5, currentTimeRef.current - bounds.trimBase)
        );
        startSec = relPlayhead;
        if (cfg.snapToBeats && trackBeatGrid.beats.length > 1) {
          startSec = snapTimeToBeat(startSec, [0, ...trackBeatGrid.beats], 0.35);
        }
        durationSec = Math.max(0.5, Math.min(4.0, bounds.clipDuration - startSec));
      }

      const meta = GENERATOR_EFFECTS.find((g) => g.id === effect);
      const name = meta ? (lang === 'ru' ? meta.nameRu : meta.nameEn) : effect;
      const id = `fx-${createItemId()}`;
      const newFx: TimelineGeneratorOverlay = {
        id,
        generatorId: effect,
        name,
        startSec: Number(startSec.toFixed(2)),
        durationSec: Number(durationSec.toFixed(2)),
        blend: 'screen',
        opacity: 0.72,
        fadeSec: 0.35,
        params: snapshotGlobalParams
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
          : undefined,
      };

      pushImmediateHistory();
      setConfig((prev) => ({
        ...prev,
        fxOverlays: [...(prev.fxOverlays || []), newFx],
      }));
      setSelectedFxId(id);
    },
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      createItemId,
      currentTimeRef,
      getEffectiveTimelineBounds,
      lang,
      mediaItemsRef,
      pushImmediateHistory,
      selectedClipIdRef,
      setConfig,
      setSelectedFxId,
      trackBeatGrid.beats,
    ]
  );

  const handleUpdateFxOverlay = useCallback(
    (id: string, patch: Partial<TimelineGeneratorOverlay>) => {
      queueDebouncedHistory();
      setConfig((prev) => ({
        ...prev,
        fxOverlays: (prev.fxOverlays || []).map((fx) =>
          fx.id === id ? { ...fx, ...patch } : fx
        ),
      }));
    },
    [queueDebouncedHistory, setConfig]
  );

  const handleDuplicateFxOverlay = useCallback(
    (id: string) => {
      const list = configRef.current.fxOverlays || [];
      const idx = list.findIndex((fx) => fx.id === id);
      if (idx === -1) return;
      const orig = list[idx];
      const bounds = getEffectiveTimelineBounds(
        configRef.current,
        mediaItemsRef.current,
        audioRef.current
      );
      const newId = `fx-${createItemId()}`;
      const nextStart = Math.min(
        Math.max(0, bounds.clipDuration - orig.durationSec),
        orig.startSec + Math.min(orig.durationSec, 1.5)
      );
      const copy: TimelineGeneratorOverlay = {
        ...orig,
        id: newId,
        startSec: Number(nextStart.toFixed(2)),
        params: orig.params ? { ...orig.params } : undefined,
      };
      pushImmediateHistory();
      const nextList = [...list];
      nextList.splice(idx + 1, 0, copy);
      setConfig((prev) => ({ ...prev, fxOverlays: nextList }));
      setSelectedFxId(newId);
    },
    [
      audioRef,
      configRef,
      createItemId,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      setConfig,
      setSelectedFxId,
    ]
  );

  const handleRemoveFxOverlay = useCallback(
    (id: string) => {
      const list = configRef.current.fxOverlays || [];
      if (!list.some((fx) => fx.id === id)) return;
      pushImmediateHistory();
      setConfig((prev) => ({
        ...prev,
        fxOverlays: (prev.fxOverlays || []).filter((fx) => fx.id !== id),
      }));
      if (selectedFxIdRef.current === id) {
        setSelectedFxId(null);
      }
      showUndoToast(tFor(langRef.current).toastFxDeleted);
    },
    [configRef, langRef, pushImmediateHistory, selectedFxIdRef, setConfig, setSelectedFxId, showUndoToast]
  );

  const handleFitFxToSelectedClip = useCallback(
    (fxId: string) => {
      const items = mediaItemsRef.current;
      if (items.length === 0) return;
      const bounds = getEffectiveTimelineBounds(configRef.current, items, audioRef.current);
      const segments = computeClipTimelineSegments(
        items,
        bounds.clipDuration,
        configRef.current,
        beatCutTimestamps
      );
      const targetIdx = items.findIndex(
        (m) => m.id === (selectedClipIdRef.current || items[0].id)
      );
      const seg = segments.find((s) => s.clipIndex === targetIdx);
      if (!seg) return;
      pushImmediateHistory();
      setConfig((prev) => ({
        ...prev,
        fxOverlays: (prev.fxOverlays || []).map((fx) =>
          fx.id === fxId
            ? {
                ...fx,
                startSec: Number(seg.startSec.toFixed(2)),
                durationSec: Number(Math.max(0.4, seg.endSec - seg.startSec).toFixed(2)),
              }
            : fx
        ),
      }));
    },
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      getEffectiveTimelineBounds,
      mediaItemsRef,
      pushImmediateHistory,
      selectedClipIdRef,
      setConfig,
    ]
  );

  const handleSnapFxOverlaysToBeats = useCallback(() => {
    const list = configRef.current.fxOverlays || [];
    if (list.length === 0) return;
    const bounds = getEffectiveTimelineBounds(
      configRef.current,
      mediaItemsRef.current,
      audioRef.current
    );
    pushImmediateHistory();
    setConfig((prev) => ({
      ...prev,
      fxOverlays: (prev.fxOverlays || []).map((fx) => {
        const snapped = snapFxOverlayToBeats(
          fx.startSec,
          fx.durationSec,
          trackBeatGrid,
          bounds.clipDuration
        );
        return { ...fx, startSec: snapped.startSec, durationSec: snapped.durationSec };
      }),
    }));
  }, [audioRef, configRef, getEffectiveTimelineBounds, mediaItemsRef, pushImmediateHistory, setConfig, trackBeatGrid]);

  const handleApplyClipOverlay = useCallback(
    (
      clipId: string,
      effect: GeneratorEffectId,
      blend: OverlayBlendMode = 'screen',
      opacity = 0.68,
      snapshotGlobalParams = false
    ) => {
      pushImmediateHistory();
      if (effect === 'none') {
        setMediaItems((prev) =>
          prev.map((m) => (m.id === clipId ? { ...m, overlayEffect: undefined } : m))
        );
        return;
      }
      const cfg = configRef.current;
      const overlay: ClipOverlayGenerator = {
        effect,
        blend,
        opacity,
        params: snapshotGlobalParams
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
          : undefined,
      };
      setMediaItems((prev) =>
        prev.map((m) => (m.id === clipId ? { ...m, overlayEffect: overlay } : m))
      );
    },
    [configRef, pushImmediateHistory, setMediaItems]
  );

  const handleMoveClipOverlayToFxTrack = useCallback(
    (clipId: string) => {
      const items = mediaItemsRef.current;
      const clipIdx = items.findIndex((m) => m.id === clipId);
      if (clipIdx === -1) return;
      const clip = items[clipIdx];
      if (!clip.overlayEffect) return;

      const bounds = getEffectiveTimelineBounds(configRef.current, items, audioRef.current);
      const segments = computeClipTimelineSegments(
        items,
        bounds.clipDuration,
        configRef.current,
        beatCutTimestamps
      );
      const seg = segments.find((s) => s.clipIndex === clipIdx);
      const span = seg
        ? { startSec: seg.startSec, durationSec: Math.max(0.4, seg.endSec - seg.startSec) }
        : { startSec: 0, durationSec: Math.max(0.5, clip.durationSec) };

      const ov = clip.overlayEffect;
      const meta = GENERATOR_EFFECTS.find((g) => g.id === ov.effect);
      const name = meta ? (lang === 'ru' ? meta.nameRu : meta.nameEn) : ov.effect;
      const fxId = `fx-${createItemId()}`;
      const newFx: TimelineGeneratorOverlay = {
        id: fxId,
        generatorId: ov.effect,
        name,
        startSec: Number(span.startSec.toFixed(2)),
        durationSec: Number(span.durationSec.toFixed(2)),
        blend: ov.blend,
        opacity: ov.opacity,
        fadeSec: 0.35,
        params: ov.params ? { ...ov.params } : undefined,
      };

      pushImmediateHistory();
      setMediaItems((prev) =>
        prev.map((m) => (m.id === clipId ? { ...m, overlayEffect: undefined } : m))
      );
      setConfig((prev) => ({
        ...prev,
        fxOverlays: [...(prev.fxOverlays || []), newFx],
      }));
      setSelectedFxId(fxId);
      setActiveTab('generator');
    },
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      createItemId,
      getEffectiveTimelineBounds,
      lang,
      mediaItemsRef,
      pushImmediateHistory,
      setActiveTab,
      setConfig,
      setMediaItems,
      setSelectedFxId,
    ]
  );

  const handleImportSubtitlesText = useCallback(
    (raw: string) => {
      const parsed = parseSubtitles(raw);
      if (parsed.length === 0) {
        showError(tFor(langRef.current).errEmptySubtitles);
        return;
      }
      pushImmediateHistory();
      setConfig((prev) => ({ ...prev, subtitles: parsed, showSubtitles: true }));
    },
    [langRef, pushImmediateHistory, setConfig, showError]
  );

  const handleAddCueAtPlayhead = useCallback(() => {
    pushImmediateHistory();
    const startSec = Number(currentTimeRef.current.toFixed(2));
    const endSec = Number((startSec + 2.5).toFixed(2));
    const cue: SubtitleCue = {
      id: `sub-${createItemId()}`,
      startSec,
      endSec,
      text: lang === 'ru' ? 'Новый субтитр' : 'New subtitle line',
    };
    setConfig((prev) => ({
      ...prev,
      showSubtitles: true,
      subtitles: [...prev.subtitles, cue].sort((a, b) => a.startSec - b.startSec),
    }));
  }, [createItemId, currentTimeRef, lang, pushImmediateHistory, setConfig]);

  const handleUpdateSubtitleCue = useCallback(
    (id: string, patch: Partial<SubtitleCue>) => {
      queueDebouncedHistory();
      setConfig((prev) => ({
        ...prev,
        subtitles: prev.subtitles.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      }));
    },
    [queueDebouncedHistory, setConfig]
  );

  const handleRemoveSubtitleCue = useCallback(
    (id: string) => {
      pushImmediateHistory();
      setConfig((prev) => ({
        ...prev,
        subtitles: prev.subtitles.filter((c) => c.id !== id),
      }));
    },
    [pushImmediateHistory, setConfig]
  );

  const handleAddTextOverlay = useCallback(() => {
    pushImmediateHistory();
    const layer: OverlayLayer = {
      id: `ov-${createItemId()}`,
      kind: 'text',
      label: 'Badge',
      text: 'NEW RELEASE',
      xPct: 0.5,
      yPct: 0.14,
      scale: 1.0,
      opacity: 0.92,
      color: configRef.current.customTextColor || '#F9FAFB',
    };
    setConfig((prev) => ({ ...prev, overlays: [...prev.overlays, layer] }));
  }, [configRef, createItemId, pushImmediateHistory, setConfig]);

  const handleAddImageOverlay = useCallback(
    (file: File) => {
      if (!file || file.size === 0 || file.size > MAX_UPLOAD_BYTES) return;
      const ovId = `ov-${createItemId()}`;
      const url = URL.createObjectURL(file);
      saveBlobToIDB(`overlay-${ovId}`, file).then((res) => {
        if (!res.ok) {
          setSaveStatus('error');
          showError(res.error || tFor(langRef.current).saveStatusError);
        }
      });
      blobKeyMapRef.current.set(url, `overlay-${ovId}`);

      const img = new Image();
      img.onload = () => {
        pushImmediateHistory();
        const layer: OverlayLayer = {
          id: ovId,
          kind: 'image',
          label: file.name,
          imageUrl: url,
          imageBlobKey: `overlay-${ovId}`,
          imageElement: img,
          xPct: 0.86,
          yPct: 0.12,
          scale: 0.9,
          opacity: 0.9,
        };
        setConfig((prev) => ({ ...prev, overlays: [...prev.overlays, layer] }));
      };
      img.onerror = () => {
        blobKeyMapRef.current.delete(url);
        URL.revokeObjectURL(url);
        showError(`${tFor(langRef.current).errInvalidVisual}: ${file.name}`);
      };
      img.src = url;
    },
    [blobKeyMapRef, createItemId, langRef, pushImmediateHistory, setConfig, setSaveStatus, showError]
  );

  const handleUpdateOverlay = useCallback(
    (id: string, patch: Partial<OverlayLayer>) => {
      queueDebouncedHistory();
      setConfig((prev) => ({
        ...prev,
        overlays: prev.overlays.map((o) => (o.id === id ? { ...o, ...patch } : o)),
      }));
    },
    [queueDebouncedHistory, setConfig]
  );

  const handleRemoveOverlay = useCallback(
    (id: string) => {
      pushImmediateHistory();
      setConfig((prev) => ({
        ...prev,
        overlays: prev.overlays.filter((o) => o.id !== id),
      }));
    },
    [pushImmediateHistory, setConfig]
  );

  return {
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
  };
}
