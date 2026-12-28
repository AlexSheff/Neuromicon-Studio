import {
  analyzeMusicalStructure,
  detectTrackBpmAndBeats,
  resolveCalibratedBeatGrid,
  type TrackBeatGrid,
  type TrackStructureAnalysis,
} from '../utils/audioAnalyzer';
import type { BeatGridMode } from '../types/studio';

export interface AudioAnalysisWorkerRequest {
  requestId: number;
  mono: Float32Array;
  sampleRate: number;
  trimStart: number;
  trimEnd: number;
  sensitivity: number;
  beatGridMode: BeatGridMode;
  manualBpm: number;
  offsetSec: number;
  downbeatShift: number;
  skipRawRecompute?: boolean;
  rawCacheKey: string;
}

export interface AudioAnalysisWorkerResponse {
  requestId: number;
  rawCacheKey: string;
  rawBeatGrid: TrackBeatGrid;
  trackBeatGrid: TrackBeatGrid;
  songStructure: TrackStructureAnalysis | null;
  error?: string;
}

let cachedRawKey = '';
let cachedRawGrid: TrackBeatGrid = { bpm: 0, beatSec: 0.5, beats: [] };

self.onmessage = (event: MessageEvent<AudioAnalysisWorkerRequest>) => {
  const req = event.data;
  try {
    const clipDuration = Math.max(0.5, req.trimEnd - req.trimStart);

    let rawBeatGrid: TrackBeatGrid;
    if (req.skipRawRecompute && cachedRawKey === req.rawCacheKey) {
      rawBeatGrid = cachedRawGrid;
    } else {
      rawBeatGrid = detectTrackBpmAndBeats(
        req.mono,
        req.sampleRate,
        req.trimStart,
        req.trimEnd,
        req.sensitivity
      );
      cachedRawKey = req.rawCacheKey;
      cachedRawGrid = rawBeatGrid;
    }

    const trackBeatGrid = resolveCalibratedBeatGrid(rawBeatGrid, clipDuration, {
      mode: req.beatGridMode,
      manualBpm: req.manualBpm,
      offsetSec: req.offsetSec,
      downbeatShift: req.downbeatShift,
      monoData: req.mono,
      sampleRate: req.sampleRate,
      trimStart: req.trimStart,
      sensitivity: req.sensitivity,
    });

    let songStructure: TrackStructureAnalysis | null = null;
    if (trackBeatGrid.beats.length >= 2) {
      const beatList = [
        0,
        ...trackBeatGrid.beats.filter((b) => b > 0.05 && b < clipDuration - 0.05),
      ];
      songStructure = analyzeMusicalStructure(
        beatList,
        req.trimStart,
        clipDuration,
        req.mono,
        req.sampleRate,
        trackBeatGrid.downbeatOffset ?? 0
      );
    }

    const response: AudioAnalysisWorkerResponse = {
      requestId: req.requestId,
      rawCacheKey: req.rawCacheKey,
      rawBeatGrid,
      trackBeatGrid,
      songStructure,
    };
    (self as unknown as Worker).postMessage(response);
  } catch (err) {
    const response: AudioAnalysisWorkerResponse = {
      requestId: req.requestId,
      rawCacheKey: req.rawCacheKey,
      rawBeatGrid: { bpm: 0, beatSec: 0.5, beats: [] },
      trackBeatGrid: { bpm: 0, beatSec: 0.5, beats: [] },
      songStructure: null,
      error: err instanceof Error ? err.message : String(err),
    };
    (self as unknown as Worker).postMessage(response);
  }
};
