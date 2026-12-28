import { useCallback } from 'react';
import { AudioTrackState, StudioConfig, VisualMediaState } from '../types/studio';
import { computeClipTimelineSegments, createSmoothState } from '../utils/audioAnalyzer';

export interface TimelineBounds {
  trimBase: number;
  trimEnd: number;
  clipDuration: number;
  maxSeek: number;
}

export interface UsePlaybackTransportParams {
  configRef: { current: StudioConfig };
  mediaItemsRef: { current: VisualMediaState[] };
  audioRef: { current: AudioTrackState | null };
  currentTimeRef: { current: number };
  smoothStateRef: { current: ReturnType<typeof createSmoothState> };
  isPlaying: boolean;
  beatCutTimestamps: number[];
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => TimelineBounds;
  startPlaybackAt: (sec: number) => void;
  stopPlayback: () => void;
  syncVideosAtLocalTime: (localTime: number, playing: boolean) => void;
  setCurrentTime: (sec: number) => void;
}

export function usePlaybackTransport({
  configRef,
  mediaItemsRef,
  audioRef,
  currentTimeRef,
  smoothStateRef,
  isPlaying,
  beatCutTimestamps,
  getEffectiveTimelineBounds,
  startPlaybackAt,
  stopPlayback,
  syncVideosAtLocalTime,
  setCurrentTime,
}: UsePlaybackTransportParams) {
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
    [
      audioRef,
      configRef,
      currentTimeRef,
      getEffectiveTimelineBounds,
      isPlaying,
      mediaItemsRef,
      setCurrentTime,
      smoothStateRef,
      startPlaybackAt,
      syncVideosAtLocalTime,
    ]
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
  }, [
    audioRef,
    configRef,
    currentTimeRef,
    getEffectiveTimelineBounds,
    isPlaying,
    mediaItemsRef,
    startPlaybackAt,
    stopPlayback,
  ]);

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
  }, [
    audioRef,
    configRef,
    currentTimeRef,
    getEffectiveTimelineBounds,
    mediaItemsRef,
    setCurrentTime,
    stopPlayback,
    syncVideosAtLocalTime,
  ]);

  const handleStepFrame = useCallback(
    (deltaFrames: -1 | 1) => {
      if (isPlaying) stopPlayback();
      const fps = Math.max(1, configRef.current.fps || 30);
      handleSeekAbsolute(currentTimeRef.current + deltaFrames * (1 / fps));
    },
    [configRef, currentTimeRef, handleSeekAbsolute, isPlaying, stopPlayback]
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
    [
      audioRef,
      beatCutTimestamps,
      configRef,
      currentTimeRef,
      getEffectiveTimelineBounds,
      handleSeekAbsolute,
      mediaItemsRef,
    ]
  );

  return {
    handleSeekAbsolute,
    handleTogglePlay,
    handleResetToTrimStart,
    handleStepFrame,
    handleJumpCut,
  };
}
