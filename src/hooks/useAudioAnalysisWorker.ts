import { useEffect, useRef, useState } from 'react';
import {
  analyzeMusicalStructure,
  detectTrackBpmAndBeats,
  resolveCalibratedBeatGrid,
  type TrackBeatGrid,
  type TrackStructureAnalysis,
} from '../utils/audioAnalyzer';
import type { AudioTrackState, BeatGridMode } from '../types/studio';
import type {
  AudioAnalysisWorkerRequest,
  AudioAnalysisWorkerResponse,
} from '../workers/audioAnalysisWorker';

const EMPTY_GRID: TrackBeatGrid = { bpm: 0, beatSec: 0.5, beats: [] };

export interface UseAudioAnalysisWorkerParams {
  audio: AudioTrackState | null;
  monoDataRef: React.MutableRefObject<Float32Array>;
  trimStart: number;
  trimEnd: number;
  beatSensitivity: number;
  beatGridMode: BeatGridMode;
  manualBpm: number;
  beatOffsetSec: number;
  beatDownbeatShift: number;
}

export interface UseAudioAnalysisWorkerResult {
  rawTrackBeatGrid: TrackBeatGrid;
  trackBeatGrid: TrackBeatGrid;
  songStructure: TrackStructureAnalysis | null;
  isAnalyzingAudio: boolean;
}

function runMainThreadAnalysis(
  mono: Float32Array,
  sampleRate: number,
  params: {
    trimStart: number;
    trimEnd: number;
    beatSensitivity: number;
    beatGridMode: BeatGridMode;
    manualBpm: number;
    beatOffsetSec: number;
    beatDownbeatShift: number;
  }
): {
  rawBeatGrid: TrackBeatGrid;
  trackBeatGrid: TrackBeatGrid;
  songStructure: TrackStructureAnalysis | null;
} {
  const clipDuration = Math.max(0.5, params.trimEnd - params.trimStart);
  const rawBeatGrid = detectTrackBpmAndBeats(
    mono,
    sampleRate,
    params.trimStart,
    params.trimEnd,
    params.beatSensitivity
  );
  const trackBeatGrid = resolveCalibratedBeatGrid(rawBeatGrid, clipDuration, {
    mode: params.beatGridMode,
    manualBpm: params.manualBpm,
    offsetSec: params.beatOffsetSec,
    downbeatShift: params.beatDownbeatShift,
    monoData: mono,
    sampleRate,
    trimStart: params.trimStart,
    sensitivity: params.beatSensitivity,
  });
  let songStructure: TrackStructureAnalysis | null = null;
  if (trackBeatGrid.beats.length >= 2) {
    const beatList = [
      0,
      ...trackBeatGrid.beats.filter((b) => b > 0.05 && b < clipDuration - 0.05),
    ];
    songStructure = analyzeMusicalStructure(
      beatList,
      params.trimStart,
      clipDuration,
      mono,
      sampleRate,
      trackBeatGrid.downbeatOffset ?? 0
    );
  }
  return { rawBeatGrid, trackBeatGrid, songStructure };
}

export function useAudioAnalysisWorker({
  audio,
  monoDataRef,
  trimStart,
  trimEnd,
  beatSensitivity,
  beatGridMode,
  manualBpm,
  beatOffsetSec,
  beatDownbeatShift,
}: UseAudioAnalysisWorkerParams): UseAudioAnalysisWorkerResult {
  const [state, setState] = useState<UseAudioAnalysisWorkerResult>({
    rawTrackBeatGrid: EMPTY_GRID,
    trackBeatGrid: EMPTY_GRID,
    songStructure: null,
    isAnalyzingAudio: false,
  });

  const workerRef = useRef<Worker | null>(null);
  const workerDisabledRef = useRef(false);
  const requestIdRef = useRef(0);
  const lastAudioRef = useRef<AudioTrackState | null>(null);
  const lastRawKeyRef = useRef('');
  const audioIdRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const fallbackRef = useRef<() => void>(() => {});

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    const mono = monoDataRef.current;
    if (!audio || mono.length === 0) {
      lastAudioRef.current = null;
      lastRawKeyRef.current = '';
      setState({
        rawTrackBeatGrid: EMPTY_GRID,
        trackBeatGrid: EMPTY_GRID,
        songStructure: null,
        isAnalyzingAudio: false,
      });
      return;
    }

    const isNewAudio = lastAudioRef.current !== audio;
    if (isNewAudio) {
      lastAudioRef.current = audio;
      audioIdRef.current += 1;
    }

    const rawCacheKey = `${audioIdRef.current}:${audio.sampleRate}:${mono.length}:${trimStart.toFixed(3)}:${trimEnd.toFixed(3)}:${beatSensitivity.toFixed(3)}`;
    const skipRawRecompute = !isNewAudio && lastRawKeyRef.current === rawCacheKey;
    const reqId = ++requestIdRef.current;

    const runSyncFallback = () => {
      if (requestIdRef.current !== reqId) return;
      const result = runMainThreadAnalysis(mono, audio.sampleRate, {
        trimStart,
        trimEnd,
        beatSensitivity,
        beatGridMode,
        manualBpm,
        beatOffsetSec,
        beatDownbeatShift,
      });
      lastRawKeyRef.current = rawCacheKey;
      setState({
        rawTrackBeatGrid: result.rawBeatGrid,
        trackBeatGrid: result.trackBeatGrid,
        songStructure: result.songStructure,
        isAnalyzingAudio: false,
      });
    };
    fallbackRef.current = runSyncFallback;

    const dispatch = () => {
      if (requestIdRef.current !== reqId) return;
      if (workerDisabledRef.current || typeof Worker === 'undefined') {
        runSyncFallback();
        return;
      }

      if (!workerRef.current) {
        try {
          const worker = new Worker(
            new URL('../workers/audioAnalysisWorker.ts', import.meta.url),
            { type: 'module' }
          );
          worker.onmessage = (event: MessageEvent<AudioAnalysisWorkerResponse>) => {
            const msg = event.data;
            if (!msg || msg.requestId !== requestIdRef.current) return;
            if (msg.error) {
              workerDisabledRef.current = true;
              fallbackRef.current();
              return;
            }
            lastRawKeyRef.current = msg.rawCacheKey;
            setState({
              rawTrackBeatGrid: msg.rawBeatGrid,
              trackBeatGrid: msg.trackBeatGrid,
              songStructure: msg.songStructure,
              isAnalyzingAudio: false,
            });
          };
          worker.onerror = () => {
            workerDisabledRef.current = true;
            if (workerRef.current) {
              workerRef.current.terminate();
              workerRef.current = null;
            }
            fallbackRef.current();
          };
          workerRef.current = worker;
        } catch {
          workerDisabledRef.current = true;
          runSyncFallback();
          return;
        }
      }

      setState((prev) => (prev.isAnalyzingAudio ? prev : { ...prev, isAnalyzingAudio: true }));

      // Send a transferable copy so monoDataRef.current remains intact on the main thread
      const monoCopy = new Float32Array(mono);
      const payload: AudioAnalysisWorkerRequest = {
        requestId: reqId,
        mono: monoCopy,
        sampleRate: audio.sampleRate,
        trimStart,
        trimEnd,
        sensitivity: beatSensitivity,
        beatGridMode,
        manualBpm,
        offsetSec: beatOffsetSec,
        downbeatShift: beatDownbeatShift,
        skipRawRecompute,
        rawCacheKey,
      };
      workerRef.current.postMessage(payload, [monoCopy.buffer]);
    };

    if (isNewAudio) {
      dispatch();
    } else {
      // Short debounce avoids spamming worker during continuous trim/sensitivity slider drags
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        dispatch();
      }, 45);
    }
  }, [
    audio,
    beatDownbeatShift,
    beatGridMode,
    beatOffsetSec,
    beatSensitivity,
    manualBpm,
    monoDataRef,
    trimEnd,
    trimStart,
  ]);

  return state;
}
