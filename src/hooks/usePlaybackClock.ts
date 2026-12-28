import { useEffect } from 'react';
import type { AudioTrackState, StudioConfig, VisualMediaState } from '../types/studio';
import type { TrackBeatGrid } from '../utils/audioAnalyzer';

export interface TimelineBounds {
  trimBase: number;
  trimEnd: number;
  clipDuration: number;
  maxSeek: number;
}

export interface UsePlaybackClockParams {
  isPlaying: boolean;
  setIsPlaying: React.Dispatch<React.SetStateAction<boolean>>;
  currentTime: number;
  setCurrentTime: React.Dispatch<React.SetStateAction<number>>;
  currentTimeRef: React.MutableRefObject<number>;
  audio: AudioTrackState | null;
  config: StudioConfig;
  mediaItems: VisualMediaState[];
  audioRef: React.MutableRefObject<AudioTrackState | null>;
  configRef: React.MutableRefObject<StudioConfig>;
  mediaItemsRef: React.MutableRefObject<VisualMediaState[]>;
  audioCtxRef: React.MutableRefObject<AudioContext | null>;
  sourceNodeRef: React.MutableRefObject<AudioBufferSourceNode | null>;
  monitorGainNodeRef: React.MutableRefObject<GainNode | null>;
  trackBeatGridRef: React.MutableRefObject<TrackBeatGrid>;
  lastMetronomeBeatRef: React.MutableRefObject<number>;
  playStartCtxTimeRef: React.MutableRefObject<number>;
  playStartPerfMsRef: React.MutableRefObject<number>;
  playStartAudioRef: React.MutableRefObject<number>;
  isLoopingRef: React.MutableRefObject<boolean>;
  startPlaybackAtRef: React.MutableRefObject<(sec: number) => void>;
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => TimelineBounds;
  syncVideosAtLocalTime: (localTime: number, shouldPlay: boolean) => void;
  drawOnce: (dtSec?: number) => void;
}

/**
 * Drives the studio playback clock via requestAnimationFrame synced to Web Audio
 * output latency, schedules preview-only lookahead metronome clicks, skips canvas
 * paints while the browser tab is hidden, and resyncs paused frames on edits.
 */
export function usePlaybackClock({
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
}: UsePlaybackClockParams): void {
  useEffect(() => {
    if (!isPlaying) {
      drawOnce();
      return;
    }

    let rafId = 0;
    let lastUiSync = 0;
    let prevRafNow = performance.now();

    const loop = (now: number) => {
      const dtSec = Math.max(0.001, (now - prevRafNow) / 1000);
      prevRafNow = now;

      const bounds = getEffectiveTimelineBounds(
        configRef.current,
        mediaItemsRef.current,
        audioRef.current
      );
      const hasAudioSource = Boolean(
        audioRef.current && sourceNodeRef.current && audioCtxRef.current
      );
      let elapsedSec = 0;
      if (hasAudioSource && audioCtxRef.current) {
        const ctx = audioCtxRef.current;
        const latency = Math.min(0.18, Math.max(0, ctx.outputLatency || ctx.baseLatency || 0));
        elapsedSec = Math.max(0, ctx.currentTime - latency - playStartCtxTimeRef.current);
      } else {
        elapsedSec = Math.max(0, (now - playStartPerfMsRef.current) / 1000);
      }

      const absSec = playStartAudioRef.current + elapsedSec;
      currentTimeRef.current = Math.min(bounds.trimEnd, absSec);

      const localTime = Math.max(0, currentTimeRef.current - bounds.trimBase);
      syncVideosAtLocalTime(localTime, true);

      // Preview-only sample-accurate metronome click on calibrated beats (never mixed into export)
      if (hasAudioSource && audioCtxRef.current && configRef.current.beatMetronomeEnabled) {
        const ctx = audioCtxRef.current;
        const grid = trackBeatGridRef.current;
        const downbeat = grid.downbeatOffset ?? 0;
        const lookAheadEnd = localTime + 0.085;
        for (let bi = 0; bi < grid.beats.length; bi++) {
          const bt = grid.beats[bi];
          if (bt < localTime - 0.015) continue;
          if (bt > lookAheadEnd) break;
          if (bt <= lastMetronomeBeatRef.current + 0.015) continue;
          lastMetronomeBeatRef.current = bt;
          const isDownbeat = (((bi - downbeat) % 4) + 4) % 4 === 0;
          const beatAbs = bounds.trimBase + bt;
          const whenCtx = Math.max(
            ctx.currentTime + 0.002,
            playStartCtxTimeRef.current + (beatAbs - playStartAudioRef.current)
          );
          try {
            const osc = ctx.createOscillator();
            const clickGain = ctx.createGain();
            osc.type = isDownbeat ? 'triangle' : 'sine';
            osc.frequency.setValueAtTime(isDownbeat ? 1280 : 840, whenCtx);
            clickGain.gain.setValueAtTime(isDownbeat ? 0.24 : 0.14, whenCtx);
            clickGain.gain.exponentialRampToValueAtTime(0.0008, whenCtx + 0.036);
            osc.connect(clickGain);
            clickGain.connect(monitorGainNodeRef.current ?? ctx.destination);
            osc.start(whenCtx);
            osc.stop(whenCtx + 0.04);
          } catch {
            // ignore WebAudio scheduling edge errors
          }
        }
      }

      if (now - lastUiSync > 50 || absSec >= bounds.trimEnd) {
        setCurrentTime(currentTimeRef.current);
        lastUiSync = now;
      }

      if (!document.hidden) {
        drawOnce(dtSec);
      }
      if (absSec < bounds.trimEnd) {
        rafId = requestAnimationFrame(loop);
      } else if (!hasAudioSource) {
        if (isLoopingRef.current) {
          startPlaybackAtRef.current(bounds.trimBase);
        } else {
          setIsPlaying(false);
          currentTimeRef.current = bounds.trimBase;
          setCurrentTime(bounds.trimBase);
          syncVideosAtLocalTime(0, false);
        }
      }
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [
    audioCtxRef,
    audioRef,
    configRef,
    currentTimeRef,
    drawOnce,
    getEffectiveTimelineBounds,
    isLoopingRef,
    isPlaying,
    lastMetronomeBeatRef,
    mediaItemsRef,
    monitorGainNodeRef,
    playStartAudioRef,
    playStartCtxTimeRef,
    playStartPerfMsRef,
    setCurrentTime,
    setIsPlaying,
    sourceNodeRef,
    startPlaybackAtRef,
    syncVideosAtLocalTime,
    trackBeatGridRef,
  ]);

  useEffect(() => {
    if (!isPlaying) {
      const bounds = getEffectiveTimelineBounds(config, mediaItems, audio);
      const localTime = Math.max(0, Math.min(bounds.clipDuration, currentTime - bounds.trimBase));
      syncVideosAtLocalTime(localTime, false);
      drawOnce();
    }
  }, [audio, config, currentTime, drawOnce, getEffectiveTimelineBounds, isPlaying, mediaItems, syncVideosAtLocalTime]);
}
