import { Dispatch, MutableRefObject, SetStateAction, useCallback } from 'react';
import { tFor } from '../i18n';
import {
  AudioTrackState,
  Language,
  StudioConfig,
  TrimPresetId,
  VisualMediaState,
} from '../types/studio';
import { alignBeatGridToTime, TrackBeatGrid } from '../utils/audioAnalyzer';
import { DEFAULT_STUDIO_CONFIG } from '../utils/presets';

interface UseBeatCalibrationAndTrimParams {
  langRef: MutableRefObject<Language>;
  configRef: MutableRefObject<StudioConfig>;
  audioRef: MutableRefObject<AudioTrackState | null>;
  monoDataRef: MutableRefObject<Float32Array>;
  currentTimeRef: MutableRefObject<number>;
  lastMetronomeBeatRef: MutableRefObject<number>;
  rawTrackBeatGrid: TrackBeatGrid;
  trimStart: number;
  trimEnd: number;
  fadeOutSec: number;
  startPlaybackAt: (sec: number) => void;
  pushImmediateHistory: () => void;
  queueDebouncedHistory: () => void;
  showUndoToast: (msg: string) => void;
  setConfig: Dispatch<SetStateAction<StudioConfig>>;
  setMediaItems: Dispatch<SetStateAction<VisualMediaState[]>>;
}

export function useBeatCalibrationAndTrim({
  langRef,
  configRef,
  audioRef,
  monoDataRef,
  currentTimeRef,
  lastMetronomeBeatRef,
  rawTrackBeatGrid,
  trimStart,
  trimEnd,
  fadeOutSec,
  startPlaybackAt,
  pushImmediateHistory,
  queueDebouncedHistory,
  showUndoToast,
  setConfig,
  setMediaItems,
}: UseBeatCalibrationAndTrimParams) {
  const handleAddBeatMarker = useCallback(() => {
    pushImmediateHistory();
    const markerSec = Number(currentTimeRef.current.toFixed(2));
    setConfig((prev) => {
      const existsClose = prev.manualBeatMarkers.some((m) => Math.abs(m - markerSec) < 0.08);
      if (existsClose) return prev;
      return {
        ...prev,
        manualBeatMarkers: [...prev.manualBeatMarkers, markerSec].sort((a, b) => a - b),
      };
    });
  }, [currentTimeRef, pushImmediateHistory, setConfig]);

  const handleToggleBeatMarkerAt = useCallback(
    (absSec: number) => {
      pushImmediateHistory();
      const targetSec = Number(Math.max(0, absSec).toFixed(2));
      setConfig((prev) => {
        const nearIdx = prev.manualBeatMarkers.findIndex((m) => Math.abs(m - targetSec) < 0.22);
        if (nearIdx !== -1) {
          const next = [...prev.manualBeatMarkers];
          next.splice(nearIdx, 1);
          return { ...prev, manualBeatMarkers: next };
        }
        return {
          ...prev,
          manualBeatMarkers: [...prev.manualBeatMarkers, targetSec].sort((a, b) => a - b),
        };
      });
    },
    [pushImmediateHistory, setConfig]
  );

  const handleClearBeatMarkers = useCallback(() => {
    if (configRef.current.manualBeatMarkers.length === 0) return;
    pushImmediateHistory();
    setConfig((prev) => ({ ...prev, manualBeatMarkers: [] }));
  }, [configRef, pushImmediateHistory, setConfig]);

  const handleSetBeat1AtPlayhead = useCallback(() => {
    if (!audioRef.current) return;
    const cfg = configRef.current;
    const clipDuration = Math.max(0.5, cfg.trimEnd - cfg.trimStart);
    const localPlayhead = Math.max(
      0.02,
      Math.min(clipDuration - 0.02, currentTimeRef.current - cfg.trimStart)
    );
    const activeMode = cfg.beatGridMode ?? 'auto';
    const nextMode = activeMode === 'auto' ? 'strict_bpm' : activeMode;
    const aligned = alignBeatGridToTime(
      rawTrackBeatGrid,
      clipDuration,
      localPlayhead,
      nextMode,
      cfg.manualBpm,
      {
        monoData: monoDataRef.current,
        sampleRate: audioRef.current.sampleRate,
        trimStart: cfg.trimStart,
        sensitivity: cfg.beatSensitivity,
      }
    );
    pushImmediateHistory();
    setConfig((prev) => ({
      ...prev,
      beatGridMode: nextMode,
      beatOffsetSec: aligned.offsetSec,
      beatDownbeatShift: aligned.downbeatShift,
    }));
    showUndoToast(tFor(langRef.current).beatCalibAlignedToast);
  }, [
    audioRef,
    configRef,
    currentTimeRef,
    langRef,
    monoDataRef,
    pushImmediateHistory,
    rawTrackBeatGrid,
    setConfig,
    showUndoToast,
  ]);

  const handleReextractAudioBeats = useCallback(() => {
    if (!audioRef.current) return;
    pushImmediateHistory();
    setConfig((prev) => ({
      ...prev,
      beatGridMode: 'auto',
      manualBpm: 0,
      beatOffsetSec: 0,
      beatDownbeatShift: 0,
    }));
    showUndoToast(tFor(langRef.current).beatCalibExtractedToast);
  }, [audioRef, pushImmediateHistory, setConfig, showUndoToast]);

  const handleResetBeatCalibration = useCallback(() => {
    pushImmediateHistory();
    setConfig((prev) => ({
      ...prev,
      beatGridMode: 'auto',
      manualBpm: 0,
      beatOffsetSec: 0,
      beatDownbeatShift: 0,
      beatSensitivity: DEFAULT_STUDIO_CONFIG.beatSensitivity,
    }));
  }, [pushImmediateHistory, setConfig]);

  const handleToggleMetronome = useCallback(() => {
    lastMetronomeBeatRef.current = -1;
    setConfig((prev) => ({
      ...prev,
      beatMetronomeEnabled: !prev.beatMetronomeEnabled,
    }));
  }, [lastMetronomeBeatRef, setConfig]);

  const clampManualClipsToSpan = useCallback(
    (maxSpan: number) => {
      if (configRef.current.slideshowMode !== 'manual') return;
      setMediaItems((prev) =>
        prev
          .filter((m) => (m.startSec ?? 0) < maxSpan - 0.35)
          .map((m) => ({
            ...m,
            durationSec: Number(
              Math.max(0.4, Math.min(m.durationSec || 4, maxSpan - (m.startSec ?? 0))).toFixed(2)
            ),
          }))
      );
    },
    [configRef, setMediaItems]
  );

  const handleSelectTrimPreset = useCallback(
    (preset: TrimPresetId) => {
      pushImmediateHistory();
      const dur = audioRef.current ? audioRef.current.duration : 60;
      let nextSpan = dur;
      setConfig((prev) => {
        if (preset === 'full') {
          nextSpan = Number(dur.toFixed(2));
          return { ...prev, trimPreset: preset, trimStart: 0, trimEnd: nextSpan };
        }
        if (preset === 'reels_60' || preset === 'tiktok_60') {
          nextSpan = Number(Math.min(dur, 60).toFixed(2));
          return {
            ...prev,
            trimPreset: preset,
            trimStart: 0,
            trimEnd: nextSpan,
            fadeOutSec: 3.0,
          };
        }
        if (preset === 'shorts_57') {
          nextSpan = Number(Math.min(dur, 57).toFixed(2));
          return {
            ...prev,
            trimPreset: preset,
            trimStart: 0,
            trimEnd: nextSpan,
            fadeOutSec: 3.0,
          };
        }
        nextSpan = Math.max(0.5, prev.trimEnd - prev.trimStart);
        return { ...prev, trimPreset: 'custom' };
      });
      if (audioRef.current) {
        clampManualClipsToSpan(Math.max(0.5, nextSpan));
      }
    },
    [audioRef, clampManualClipsToSpan, pushImmediateHistory, setConfig]
  );

  const handlePreviewFadeOut = useCallback(() => {
    if (!audioRef.current) return;
    const previewOffset = Math.max(trimStart, trimEnd - Math.max(3, fadeOutSec + 2.2));
    startPlaybackAt(previewOffset);
  }, [audioRef, fadeOutSec, startPlaybackAt, trimEnd, trimStart]);

  const handleSetTrimStart = useCallback(
    (sec: number) => {
      if (!audioRef.current) return;
      queueDebouncedHistory();
      const prevCfg = configRef.current;
      const clamped = Number(Math.max(0, Math.min(prevCfg.trimEnd - 0.5, sec)).toFixed(2));
      setConfig((prev) => ({
        ...prev,
        trimPreset: 'custom',
        trimStart: clamped,
      }));
      clampManualClipsToSpan(Math.max(0.5, prevCfg.trimEnd - clamped));
    },
    [audioRef, clampManualClipsToSpan, configRef, queueDebouncedHistory, setConfig]
  );

  const handleSetTrimEnd = useCallback(
    (sec: number) => {
      const aud = audioRef.current;
      if (!aud) return;
      queueDebouncedHistory();
      const prevCfg = configRef.current;
      const clamped = Number(
        Math.min(aud.duration, Math.max(prevCfg.trimStart + 0.5, sec)).toFixed(2)
      );
      setConfig((prev) => ({
        ...prev,
        trimPreset: 'custom',
        trimEnd: clamped,
      }));
      clampManualClipsToSpan(Math.max(0.5, clamped - prevCfg.trimStart));
    },
    [audioRef, clampManualClipsToSpan, configRef, queueDebouncedHistory, setConfig]
  );

  return {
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
  };
}
