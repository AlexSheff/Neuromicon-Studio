import {
  AudioFrameMetrics,
  BeatGridMode,
  BeatSyncMode,
  SlideTransitionType,
  StudioConfig,
  SyncAnalysisMode,
  VisualMediaState,
} from '../types/studio';
import { Radix2FFT } from './fft';
import { MusicalSectionType } from './autoClipPresets';
import { computeClipTimelineSegments, snapTimeToBeat } from './timelineGeometry';
export * from './autoClipPresets';
export * from './timelineGeometry';
import { analyzeMusicalStructure, TrackBeatGrid } from './audioStructure';
export * from './audioStructure';

const FFT_SIZE = 1024;
const fftInstance = new Radix2FFT(FFT_SIZE);
const tempSlice = new Float32Array(FFT_SIZE);
const tempMagnitudes = new Float32Array(FFT_SIZE >> 1);

export interface AnalyzerSmoothState {
  spectrum: Float32Array;
  bass: number;
  mid: number;
  treble: number;
  rms: number;
  beatPulse: number;
}

export function createSmoothState(): AnalyzerSmoothState {
  return {
    spectrum: new Float32Array(48),
    bass: 0,
    mid: 0,
    treble: 0,
    rms: 0,
    beatPulse: 0,
  };
}

export function buildMonoAudioData(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const channels = buffer.numberOfChannels;
  const mono = new Float32Array(length);
  if (channels === 1) {
    mono.set(buffer.getChannelData(0));
    return mono;
  }
  const inv = 1 / channels;
  for (let ch = 0; ch < channels; ch++) {
    const chData = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += chData[i] * inv;
    }
  }
  return mono;
}

export function computeWaveformPeaks(mono: Float32Array, barCount = 220): Float32Array {
  const peaks = new Float32Array(barCount);
  if (mono.length === 0) return peaks;
  const blockSize = Math.max(1, Math.floor(mono.length / barCount));
  let maxPeak = 0.0001;

  for (let b = 0; b < barCount; b++) {
    const start = b * blockSize;
    const end = Math.min(mono.length, start + blockSize);
    let peak = 0;
    const step = Math.max(1, Math.floor((end - start) / 64));
    for (let i = start; i < end; i += step) {
      const v = Math.abs(mono[i]);
      if (v > peak) peak = v;
    }
    peaks[b] = peak;
    if (peak > maxPeak) maxPeak = peak;
  }

  for (let b = 0; b < barCount; b++) {
    peaks[b] = peaks[b] / maxPeak;
  }
  return peaks;
}

export function analyzeAudioAtTime(
  mono: Float32Array,
  sampleRate: number,
  timeSec: number,
  sensitivity: number,
  smoothState?: AnalyzerSmoothState,
  smoothing = 0.45,
  dtSec = 1 / 30
): AudioFrameMetrics {
  const spectrumOut = new Float32Array(48);
  const waveformOut = new Float32Array(64);

  if (mono.length === 0) {
    return {
      rms: 0,
      bass: 0,
      mid: 0,
      treble: 0,
      beatPulse: 0,
      spectrum: spectrumOut,
      waveform: waveformOut,
    };
  }

  const centerIdx = Math.max(0, Math.min(mono.length - 1, Math.floor(timeSec * sampleRate)));
  const startIdx = Math.max(0, centerIdx - (FFT_SIZE >> 1));

  let sumSq = 0;
  for (let i = 0; i < FFT_SIZE; i++) {
    const idx = startIdx + i;
    const sample = idx < mono.length ? mono[idx] : 0;
    tempSlice[i] = sample;
    sumSq += sample * sample;
  }

  const rawRms = Math.min(1, Math.sqrt(sumSq / FFT_SIZE) * 2.2 * sensitivity);

  const waveStep = Math.floor(FFT_SIZE / 64);
  for (let i = 0; i < 64; i++) {
    waveformOut[i] = Math.max(-1, Math.min(1, tempSlice[i * waveStep] * sensitivity));
  }

  fftInstance.computeMagnitudes(tempSlice, tempMagnitudes);

  const nyquist = sampleRate / 2;
  const binHz = nyquist / (FFT_SIZE >> 1);
  const minFreq = 35;
  const maxFreq = Math.min(14000, nyquist * 0.9);
  const logMin = Math.log(minFreq);
  const logMax = Math.log(maxFreq);

  for (let b = 0; b < 48; b++) {
    const f0 = Math.exp(logMin + ((logMax - logMin) * b) / 48);
    const f1 = Math.exp(logMin + ((logMax - logMin) * (b + 1)) / 48);
    const k0 = Math.max(1, Math.floor(f0 / binHz));
    const k1 = Math.min(tempMagnitudes.length - 1, Math.max(k0, Math.ceil(f1 / binHz)));
    let peak = 0;
    for (let k = k0; k <= k1; k++) {
      if (tempMagnitudes[k] > peak) peak = tempMagnitudes[k];
    }
    const tilt = 1 + (b / 48) * 1.4;
    const scaled = Math.pow(Math.min(1, peak * 5.2 * sensitivity * tilt), 0.72);
    spectrumOut[b] = scaled;
  }

  let bassSum = 0;
  for (let i = 0; i < 10; i++) bassSum += spectrumOut[i];
  const rawBass = bassSum / 10;

  let midSum = 0;
  for (let i = 10; i < 28; i++) midSum += spectrumOut[i];
  const rawMid = midSum / 18;

  let trebleSum = 0;
  for (let i = 28; i < 48; i++) trebleSum += spectrumOut[i];
  const rawTreble = trebleSum / 20;

  const rawBeat = Math.max(0, Math.min(1, (rawBass - 0.16) * 1.45));

  if (smoothState) {
    // Convert 30fps reference alpha to dt-independent exponential coefficient
    const clampedDt = Math.max(0.001, Math.min(0.25, dtSec));
    const dtScale = clampedDt * 30;
    const baseDecay = Math.max(0.08, 0.45 * (1 - smoothing * 0.75));
    const baseAttack = Math.max(0.25, 0.85 * (1 - smoothing * 0.45));
    const decayRate = 1 - Math.pow(1 - baseDecay, dtScale);
    const attackRate = 1 - Math.pow(1 - baseAttack, dtScale);
    const midRate = 1 - Math.pow(1 - Math.max(0.15, baseDecay * 1.2), dtScale);
    const beatAttackRate = 1 - Math.pow(1 - Math.min(0.85, baseAttack * 1.1), dtScale);
    const beatDecayRate = 1 - Math.pow(1 - baseDecay * 0.8, dtScale);

    for (let i = 0; i < 48; i++) {
      const target = spectrumOut[i];
      const prev = smoothState.spectrum[i];
      const rate = target > prev ? attackRate : decayRate;
      smoothState.spectrum[i] = prev + (target - prev) * rate;
      spectrumOut[i] = smoothState.spectrum[i];
    }
    smoothState.bass +=
      (rawBass - smoothState.bass) * (rawBass > smoothState.bass ? attackRate : decayRate);
    smoothState.mid += (rawMid - smoothState.mid) * midRate;
    smoothState.treble += (rawTreble - smoothState.treble) * midRate;
    smoothState.rms += (rawRms - smoothState.rms) * midRate;
    smoothState.beatPulse +=
      (rawBeat - smoothState.beatPulse) *
      (rawBeat > smoothState.beatPulse ? beatAttackRate : beatDecayRate);

    return {
      rms: smoothState.rms,
      bass: smoothState.bass,
      mid: smoothState.mid,
      treble: smoothState.treble,
      beatPulse: smoothState.beatPulse,
      spectrum: spectrumOut,
      waveform: waveformOut,
    };
  }

  return {
    rms: rawRms,
    bass: rawBass,
    mid: rawMid,
    treble: rawTreble,
    beatPulse: rawBeat,
    spectrum: spectrumOut,
    waveform: waveformOut,
  };
}

export function computeBeatCutTimestamps(
  mono: Float32Array,
  sampleRate: number,
  trimStart: number,
  trimEnd: number,
  minHoldSec: number,
  sensitivity: number
): number[] {
  const clipDuration = Math.max(0.5, trimEnd - trimStart);
  const cuts: number[] = [0];
  if (mono.length === 0) return cuts;

  const stepSec = 0.05;
  const energies: number[] = [];
  const times: number[] = [];
  let maxEnergy = 0;
  let prevSpec: Float32Array | null = null;

  for (let t = 0.2; t < clipDuration - 0.3; t += stepSec) {
    const metrics = analyzeAudioAtTime(mono, sampleRate, trimStart + t, sensitivity);
    let specDelta = 0;
    if (prevSpec) {
      for (let b = 3; b < Math.min(36, metrics.spectrum.length); b++) {
        specDelta += Math.abs(metrics.spectrum[b] - prevSpec[b]);
      }
      specDelta = Math.min(1.0, specDelta / 6);
    }
    prevSpec = metrics.spectrum.slice();
    const energy =
      metrics.bass * 0.56 + metrics.mid * 0.18 + metrics.rms * 0.14 + specDelta * 0.28;
    energies.push(energy);
    times.push(t);
    if (energy > maxEnergy) maxEnergy = energy;
  }

  if (energies.length === 0 || maxEnergy < 0.02) return cuts;

  // Adaptive floor scales with track loudness so quiet ambient tracks still get musical cuts
  const adaptiveFloor = Math.max(0.04, maxEnergy * 0.24);
  let rollingAvg = energies[0];
  let lastCut = 0;

  for (let i = 0; i < energies.length; i++) {
    const t = times[i];
    const energy = energies[i];
    rollingAvg = rollingAvg * 0.88 + energy * 0.12;

    if (
      t - lastCut >= Math.max(0.6, minHoldSec) &&
      energy > rollingAvg * 1.24 &&
      energy > adaptiveFloor
    ) {
      cuts.push(Number(t.toFixed(3)));
      lastCut = t;
    }
  }

  return cuts;
}

/**
 * Merges user-authored manual beat markers (relative to trimStart) with auto-detected cuts
 * when manual markers exist, returning a clean sorted timeline cut array starting at 0.
 */
export function resolveBeatCutPoints(
  autoCuts: number[],
  manualMarkersAbs: number[],
  trimStart: number,
  clipDuration: number
): number[] {
  if (!manualMarkersAbs || manualMarkersAbs.length === 0) return autoCuts;
  const rel = manualMarkersAbs
    .map((abs) => Number((abs - trimStart).toFixed(3)))
    .filter((t) => t > 0.15 && t < clipDuration - 0.15);
  const unique = Array.from(new Set([0, ...rel])).sort((a, b) => a - b);
  return unique.length > 1 ? unique : autoCuts;
}


/**
 * Estimates track tempo (BPM) from 3-band perceptual onset flux (sub-bass kick + mid melody/snare + high attack)
 * with local adaptive baseline subtraction, harmonic comb autocorrelation, and transient-locked phase alignment.
 */
interface BeatOnsetCurves {
  clipDuration: number;
  hopSec: number;
  totalSteps: number;
  onsets: Float32Array;
  lowOnsets: Float32Array;
  attackOnsets: Float32Array;
  activeOnsetMean: number;
  combAnchorThresh: number;
}

function computeBeatOnsetCurves(
  mono: Float32Array,
  sampleRate: number,
  trimStart: number,
  trimEnd: number,
  sensitivity: number
): BeatOnsetCurves | null {
  const clipDuration = Math.max(0.5, trimEnd - trimStart);
  if (mono.length === 0 || sampleRate <= 0) {
    return null;
  }

  const hopSec = 0.01; // 100 Hz (10ms transient & tempo precision)
  const startIdx = Math.max(0, Math.floor(trimStart * sampleRate));
  const totalSteps = Math.max(16, Math.floor(clipDuration / hopSec));
  const rawOnsets = new Float32Array(totalSteps);
  const rawLowOnsets = new Float32Array(totalSteps);
  const rawAttackOnsets = new Float32Array(totalSteps);

  // Two cascaded 1-pole crossover cutoffs for bass (<~180 Hz) & mid (~180..2200 Hz)
  const alphaLow = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
  const alphaMid = 1 - Math.exp((-2 * Math.PI * 2200) / sampleRate);
  let lpLow = 0;
  let lpMid = 0;
  let prevLowLog = 0;
  let prevMidLog = 0;
  let prevHighLog = 0;
  let prevAttack = 0;
  let maxRawOnset = 0;

  for (let s = 0; s < totalSteps; s++) {
    // Exact fractional sample boundaries eliminate integer truncation drift at 22050/11025 Hz
    const base = startIdx + Math.round(s * sampleRate * hopSec);
    if (base >= mono.length) break;
    const end = Math.min(mono.length, Math.max(base + 1, startIdx + Math.round((s + 1) * sampleRate * hopSec)));
    const count = Math.max(1, end - base);

    let lowSq = 0;
    let midSq = 0;
    let highSq = 0;
    for (let i = base; i < end; i++) {
      const v = mono[i];
      lpLow += (v - lpLow) * alphaLow;
      lpMid += (v - lpMid) * alphaMid;
      const midBand = lpMid - lpLow;
      const highBand = v - lpMid;
      lowSq += lpLow * lpLow;
      midSq += midBand * midBand;
      highSq += highBand * highBand;
    }

    const lowLog = Math.log1p(14 * Math.sqrt(lowSq / count));
    const midLog = Math.log1p(16 * Math.sqrt(midSq / count));
    const highLog = Math.log1p(18 * Math.sqrt(highSq / count));

    const lowFlux = Math.max(0, lowLog - prevLowLog * 0.96);
    const midFlux = Math.max(0, midLog - prevMidLog * 0.94);
    const highFlux = Math.max(0, highLog - prevHighLog * 0.92);
    prevLowLog = lowLog;
    prevMidLog = midLog;
    prevHighLog = highLog;

    const flux = (lowFlux * 0.56 + midFlux * 0.32 + highFlux * 0.12) * sensitivity;
    const attackInstant = (midFlux * 0.45 + highFlux * 0.28 + lowFlux * 0.27) * sensitivity;
    // Emphasize sharp rising transient edge to avoid locking late onto kick boom / sidechain swells
    const attackEdge = attackInstant * 0.72 + Math.max(0, attackInstant - prevAttack * 0.65) * 0.55;
    prevAttack = attackInstant;

    rawOnsets[s] = flux;
    rawLowOnsets[s] = lowFlux * sensitivity;
    rawAttackOnsets[s] = attackEdge;
    if (flux > maxRawOnset) maxRawOnset = flux;
  }

  if (maxRawOnset < 0.002) {
    return null;
  }

  // Adaptive local baseline subtraction (±0.24s) sharpens real musical hits over sustained chords/drones
  const onsets = new Float32Array(totalSteps);
  const lowOnsets = new Float32Array(totalSteps);
  const attackOnsets = new Float32Array(totalSteps);
  const halfWin = Math.max(6, Math.round(0.24 / hopSec));
  let onsetSum = 0;
  let nonzeroCount = 0;
  for (let s = 0; s < totalSteps; s++) {
    const w0 = Math.max(0, s - halfWin);
    const w1 = Math.min(totalSteps - 1, s + halfWin);
    let sum = 0;
    let lowSum = 0;
    let atkSum = 0;
    for (let k = w0; k <= w1; k++) {
      sum += rawOnsets[k];
      lowSum += rawLowOnsets[k];
      atkSum += rawAttackOnsets[k];
    }
    const winLen = Math.max(1, w1 - w0 + 1);
    const localMean = sum / winLen;
    const localLowMean = lowSum / winLen;
    const localAtkMean = atkSum / winLen;
    const val = Math.max(0, rawOnsets[s] - localMean * 0.76);
    onsets[s] = val;
    lowOnsets[s] = Math.max(0, rawLowOnsets[s] - localLowMean * 0.72);
    attackOnsets[s] = Math.max(0, rawAttackOnsets[s] - localAtkMean * 0.78);
    if (val > 0) {
      onsetSum += val;
      nonzeroCount++;
    }
  }
  const activeOnsetMean = nonzeroCount > 0 ? onsetSum / nonzeroCount : maxRawOnset * 0.25;
  const combAnchorThresh = Math.max(0.015, activeOnsetMean * 0.72);

  return {
    clipDuration,
    hopSec,
    totalSteps,
    onsets,
    lowOnsets,
    attackOnsets,
    activeOnsetMean,
    combAnchorThresh,
  };
}

function scoreOnsetComb(
  curves: BeatOnsetCurves,
  candBeatSec: number,
  phaseStartSec: number,
  neighborWeight = 0.28
): number {
  const { totalSteps, hopSec, clipDuration, onsets, lowOnsets, attackOnsets } = curves;
  let score = 0;
  let hits = 0;
  for (let t = phaseStartSec; t < clipDuration; t += candBeatSec) {
    const fIdx = Math.max(0, Math.min(totalSteps - 1.001, t / hopSec));
    const i0 = Math.floor(fIdx);
    const frac = fIdx - i0;
    const i1 = Math.min(totalSteps - 1, i0 + 1);
    const oCenter = onsets[i0] * (1 - frac) + onsets[i1] * frac;
    const lCenter = lowOnsets[i0] * (1 - frac) + lowOnsets[i1] * frac;
    const aCenter = attackOnsets[i0] * (1 - frac) + attackOnsets[i1] * frac;
    const centerHit = oCenter * 0.44 + lCenter * 0.30 + aCenter * 0.54;
    if (neighborWeight > 0) {
      const iPrev = Math.max(0, i0 - 1);
      const iNext = Math.min(totalSteps - 1, i0 + 1);
      const neighborHit = Math.max(
        onsets[iPrev] * 0.44 + lowOnsets[iPrev] * 0.30 + attackOnsets[iPrev] * 0.54,
        onsets[iNext] * 0.44 + lowOnsets[iNext] * 0.30 + attackOnsets[iNext] * 0.54
      );
      score += Math.max(centerHit, neighborHit * neighborWeight);
    } else {
      score += centerHit;
    }
    hits++;
  }
  return hits > 0 ? score / hits : 0;
}

/**
 * Finds true sub-bass kick phase and Bar-1 downbeat modulo-4 index for a user-supplied BPM.
 */
export function detectPhaseAndDownbeatAtBpm(
  mono: Float32Array,
  sampleRate: number,
  trimStart: number,
  trimEnd: number,
  targetBpm: number,
  sensitivity = 1.0
): { anchorSec: number; downbeatOffset: number } | null {
  if (targetBpm <= 0 || mono.length === 0 || sampleRate <= 0) return null;
  const curves = computeBeatOnsetCurves(mono, sampleRate, trimStart, trimEnd, sensitivity);
  if (!curves) return null;

  const beatSec = 60 / Math.max(40, Math.min(240, targetBpm));
  const phaseSteps = Math.max(1, Math.min(curves.totalSteps, Math.round(beatSec / curves.hopSec)));
  let bestPhase = 0;
  let bestScore = -1;
  for (let ph = 0; ph < phaseSteps; ph++) {
    const phSec = ph * curves.hopSec;
    const s = scoreOnsetComb(curves, beatSec, phSec, 0.25);
    if (s > bestScore) {
      bestScore = s;
      bestPhase = phSec;
    }
  }

  let finePhase = bestPhase;
  let fineScore = -1;
  for (let dMs = -10; dMs <= 10; dMs += 2) {
    const candPh = ((bestPhase + dMs * 0.001) % beatSec + beatSec) % beatSec;
    const s = scoreOnsetComb(curves, beatSec, candPh, 0.2);
    if (s > fineScore) {
      fineScore = s;
      finePhase = candPh;
    }
  }

  const altHalfPhase = ((finePhase + beatSec * 0.5) % beatSec + beatSec) % beatSec;
  const primarySharp = scoreOnsetComb(curves, beatSec, finePhase, 0);
  const halfSharp = scoreOnsetComb(curves, beatSec, altHalfPhase, 0);
  if (halfSharp > primarySharp * 1.12) {
    finePhase = altHalfPhase;
  }

  if (finePhase > beatSec * 0.85 && curves.onsets[0] >= curves.combAnchorThresh * 0.6) {
    finePhase = 0;
  }

  const barScores = [0, 0, 0, 0];
  let idx = 0;
  for (let t = finePhase; t < curves.clipDuration - 0.02; t += beatSec) {
    const stepIdx = Math.max(0, Math.min(curves.totalSteps - 1, Math.round(t / curves.hopSec)));
    let kickPeak = 0;
    let totalPeak = 0;
    for (let d = -2; d <= 2; d++) {
      const kIdx = Math.max(0, Math.min(curves.totalSteps - 1, stepIdx + d));
      if (curves.lowOnsets[kIdx] > kickPeak) kickPeak = curves.lowOnsets[kIdx];
      if (curves.onsets[kIdx] > totalPeak) totalPeak = curves.onsets[kIdx];
    }
    const midHighExcess = Math.max(0, totalPeak - kickPeak);
    barScores[idx % 4] += kickPeak * 1.9 - midHighExcess * 0.25;
    idx++;
  }
  let downbeatOffset = 0;
  for (let k = 1; k < 4; k++) {
    if (barScores[k] > barScores[downbeatOffset]) {
      downbeatOffset = k;
    }
  }

  return {
    anchorSec: Number(((finePhase % beatSec + beatSec) % beatSec).toFixed(3)),
    downbeatOffset,
  };
}

export function detectTrackBpmAndBeats(
  mono: Float32Array,
  sampleRate: number,
  trimStart: number,
  trimEnd: number,
  sensitivity: number
): TrackBeatGrid {
  const curves = computeBeatOnsetCurves(mono, sampleRate, trimStart, trimEnd, sensitivity);
  if (!curves) {
    return { bpm: 0, beatSec: 0.5, beats: [] };
  }
  const {
    clipDuration,
    hopSec,
    totalSteps,
    onsets,
    lowOnsets,
    attackOnsets,
    activeOnsetMean,
    combAnchorThresh,
  } = curves;

  // Autocorrelation across full double/half-octave range weighting low-end kicks so 8th-note hi-hats don't steal octave
  const minLag = Math.max(16, Math.round(60 / 184 / hopSec));
  const maxLag = Math.min(Math.floor(totalSteps / 2), Math.round(60 / 66 / hopSec));
  const minAcfLag = Math.max(8, Math.floor(minLag / 2));
  const maxAcfLag = Math.min(Math.floor(totalSteps / 2), maxLag * 2);
  const acf = new Float32Array(maxAcfLag + 1);
  const lowAcf = new Float32Array(maxAcfLag + 1);
  for (let lag = minAcfLag; lag <= maxAcfLag; lag++) {
    let sum = 0;
    let lowSum = 0;
    const len = totalSteps - lag;
    for (let i = 0; i < len; i++) {
      sum += onsets[i] * onsets[i + lag];
      lowSum += lowOnsets[i] * lowOnsets[i + lag];
    }
    acf[lag] = len > 0 ? sum / len : 0;
    lowAcf[lag] = len > 0 ? lowSum / len : 0;
  }

  let bestLag = Math.round(0.5 / hopSec);
  let bestScore = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const candBpm = 60 / (lag * hopSec);
    const halfLag = Math.round(lag / 2);
    const doubleLag = lag * 2;
    const blendedLag = acf[lag] * 0.7 + lowAcf[lag] * 0.3;
    const blendedDouble =
      doubleLag <= maxAcfLag ? (acf[doubleLag] * 0.7 + lowAcf[doubleLag] * 0.3) * 0.34 : 0;
    const blendedHalf =
      halfLag >= minAcfLag ? (acf[halfLag] * 0.7 + lowAcf[halfLag] * 0.3) * 0.2 : 0;
    const harmonicSupport = blendedLag + blendedDouble + blendedHalf;
    const tempoPrior =
      candBpm >= 84 && candBpm <= 148 ? 1.09 : candBpm >= 68 && candBpm <= 176 ? 0.99 : 0.92;
    const score = harmonicSupport * tempoPrior;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // Parabolic interpolation around bestLag for sub-frame initial BPM estimate
  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const y0 = acf[bestLag - 1] * 0.7 + lowAcf[bestLag - 1] * 0.3;
    const y1 = acf[bestLag] * 0.7 + lowAcf[bestLag] * 0.3;
    const y2 = acf[bestLag + 1] * 0.7 + lowAcf[bestLag + 1] * 0.3;
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) > 1e-9) {
      const shift = Math.max(-0.5, Math.min(0.5, (y0 - y2) / denom));
      refinedLag = bestLag + shift;
    }
  }

  const coarseBpm = Math.max(60, Math.min(188, 60 / (refinedLag * hopSec)));

  // Pass 1: Full-phase 10ms comb sweep (±2.4 BPM in 0.15 BPM steps) across [0 .. beatSec)
  let lockedBpm = coarseBpm;
  let bestPhase = 0;
  let bestCombScore = -1;
  const fineStepCount = 16;
  const fineDeltaBpm = 0.15;
  const approxBeatSec = 60 / coarseBpm;
  const phaseSteps = Math.max(1, Math.min(totalSteps, Math.round(approxBeatSec / hopSec)));

  for (let bi = -fineStepCount; bi <= fineStepCount; bi++) {
    const candBpm = Math.max(60, Math.min(188, coarseBpm + bi * fineDeltaBpm));
    const candBeatSec = 60 / candBpm;
    for (let ph = 0; ph < phaseSteps; ph++) {
      const phSec = ph * hopSec;
      const avgScore = scoreOnsetComb(curves, candBeatSec, phSec, 0.28);
      if (avgScore > bestCombScore) {
        bestCombScore = avgScore;
        bestPhase = phSec;
        lockedBpm = candBpm;
      }
    }
  }

  // Pass 2: Ultra-fine 0.01 BPM & 2ms interpolated phase lock (±0.28 BPM) to eliminate multi-minute drift
  const ultraCenterBpm = lockedBpm;
  const ultraCenterPh = bestPhase;
  let ultraBestScore = -1;
  for (let bi = -28; bi <= 28; bi++) {
    const candBpm = Math.max(60, Math.min(188, ultraCenterBpm + bi * 0.01));
    const candBeatSec = 60 / candBpm;
    for (let dMs = -14; dMs <= 14; dMs += 2) {
      const phSec = ((ultraCenterPh + dMs * 0.001) % candBeatSec + candBeatSec) % candBeatSec;
      const avgScore = scoreOnsetComb(curves, candBeatSec, phSec, 0.22);
      if (avgScore > ultraBestScore) {
        ultraBestScore = avgScore;
        lockedBpm = candBpm;
        bestPhase = phSec;
      }
    }
  }

  // Sub-octave disambiguation: if locked onto >=146 BPM with strong even/odd kick asymmetry, fold to true half-tempo
  if (lockedBpm >= 146 && lockedBpm * 0.5 >= 72) {
    const fastBeatSec = 60 / lockedBpm;
    let evenLow = 0;
    let oddLow = 0;
    let beatOrd = 0;
    for (let t = bestPhase; t < clipDuration - 0.02; t += fastBeatSec) {
      const sIdx = Math.max(0, Math.min(totalSteps - 1, Math.round(t / hopSec)));
      let peakLow = 0;
      for (let d = -2; d <= 2; d++) {
        const k = Math.max(0, Math.min(totalSteps - 1, sIdx + d));
        if (lowOnsets[k] > peakLow) peakLow = lowOnsets[k];
      }
      if (beatOrd % 2 === 0) evenLow += peakLow;
      else oddLow += peakLow;
      beatOrd++;
    }
    const maxPar = Math.max(evenLow, oddLow);
    const minPar = Math.min(evenLow, oddLow);
    if (beatOrd >= 8 && maxPar > minPar * 1.48) {
      const halfBpm = lockedBpm * 0.5;
      const halfBeatSec = 60 / halfBpm;
      const domPhase = evenLow >= oddLow ? bestPhase : bestPhase + fastBeatSec;
      const halfScore = scoreOnsetComb(curves, halfBeatSec, domPhase % halfBeatSec, 0.22);
      const fastScore = scoreOnsetComb(curves, fastBeatSec, bestPhase, 0.22);
      if (halfScore >= fastScore * 0.92) {
        lockedBpm = halfBpm;
        bestPhase = domPhase % halfBeatSec;
        let refBest = -1;
        let refBpm = lockedBpm;
        let refPh = bestPhase;
        for (let bi = -20; bi <= 20; bi++) {
          const cb = Math.max(66, Math.min(188, lockedBpm + bi * 0.01));
          const cbs = 60 / cb;
          for (let dMs = -10; dMs <= 10; dMs += 2) {
            const cph = ((bestPhase + dMs * 0.001) % cbs + cbs) % cbs;
            const sc = scoreOnsetComb(curves, cbs, cph, 0.22);
            if (sc > refBest) {
              refBest = sc;
              refBpm = cb;
              refPh = cph;
            }
          }
        }
        lockedBpm = refBpm;
        bestPhase = refPh;
      }
    }
  }

  // Dotted-eighth / 4:3 polyrhythm disambiguation:
  // Synth arpeggios & delays often pulse at 4/3x the true quarter-note tempo (e.g. 139.7 vs 104.6 BPM).
  // Compare lockedBpm against a refined 0.75x candidate using the exact onset comb score so we only
  // fold down when the 3/4x pulse decisively matches the track's kicks and groove better.
  if (lockedBpm >= 116 && lockedBpm * 0.75 >= 72) {
    const curBeatSec = 60 / lockedBpm;
    const curScore = scoreOnsetComb(curves, curBeatSec, bestPhase % curBeatSec, 0.22);
    const center34 = lockedBpm * 0.75;
    let best34Bpm = center34;
    let best34Phase = 0;
    let best34Score = -1;
    const coarseSteps34 = 24; // +-1.20 BPM in 0.05 BPM steps
    for (let bi = -coarseSteps34; bi <= coarseSteps34; bi++) {
      const cb = Math.max(70, Math.min(188, center34 + bi * 0.05));
      const cbs = 60 / cb;
      const phCount = Math.max(1, Math.min(totalSteps, Math.round(cbs / hopSec)));
      for (let ph = 0; ph < phCount; ph += 2) {
        const cph = ph * hopSec;
        const sc = scoreOnsetComb(curves, cbs, cph, 0.24);
        if (sc > best34Score) {
          best34Score = sc;
          best34Bpm = cb;
          best34Phase = cph;
        }
      }
    }
    // Fine 0.01 BPM & 2ms lock around best 3/4x candidate (neighborWeight=0 for razor-sharp phase lock)
    const fine34Center = best34Bpm;
    const fine34Phase = best34Phase;
    let ultra34Score = -1;
    let ultra34Comb = -1;
    for (let bi = -32; bi <= 32; bi++) {
      const cb = Math.max(70, Math.min(188, fine34Center + bi * 0.01));
      const cbs = 60 / cb;
      for (let dMs = -14; dMs <= 14; dMs += 2) {
        const cph = ((fine34Phase + dMs * 0.001) % cbs + cbs) % cbs;
        const scSharp = scoreOnsetComb(curves, cbs, cph, 0);
        if (scSharp > ultra34Score) {
          ultra34Score = scSharp;
          ultra34Comb = scoreOnsetComb(curves, cbs, cph, 0.22);
          best34Bpm = cb;
          best34Phase = cph;
        }
      }
    }
    // Require a clear onset-comb win (>=10%) OR stronger low-end kick lock (>=16%) to override 1x
    let curLow = 0;
    let curHits = 0;
    for (let t = bestPhase % curBeatSec; t < clipDuration; t += curBeatSec) {
      const idx = Math.max(0, Math.min(totalSteps - 1, Math.round(t / hopSec)));
      curLow += Math.max(lowOnsets[Math.max(0, idx - 1)], lowOnsets[idx], lowOnsets[Math.min(totalSteps - 1, idx + 1)]);
      curHits++;
    }
    let low34 = 0;
    let hits34 = 0;
    const beatSec34 = 60 / best34Bpm;
    for (let t = best34Phase; t < clipDuration; t += beatSec34) {
      const idx = Math.max(0, Math.min(totalSteps - 1, Math.round(t / hopSec)));
      low34 += Math.max(lowOnsets[Math.max(0, idx - 1)], lowOnsets[idx], lowOnsets[Math.min(totalSteps - 1, idx + 1)]);
      hits34++;
    }
    const curLowAvg = curHits > 0 ? curLow / curHits : 0;
    const low34Avg = hits34 > 0 ? low34 / hits34 : 0;
    if (
      ultra34Comb >= curScore * 1.10 ||
      (ultra34Comb >= curScore * 1.02 && low34Avg >= curLowAvg * 1.16)
    ) {
      lockedBpm = best34Bpm;
      bestPhase = best34Phase;
    }
  }

  const lockedBeatSec = Number((60 / lockedBpm).toFixed(5));
  const bpm = Math.round(lockedBpm);
  const beatSec = lockedBeatSec;
  bestPhase = Number((bestPhase % beatSec).toFixed(3));

  // Explicit off-beat (+0.5 * beatSec) disambiguation using zero-bleed sharp attack energy
  const altHalfPhase = Number(((bestPhase + beatSec * 0.5) % beatSec).toFixed(3));
  const primarySharpScore = scoreOnsetComb(curves, beatSec, bestPhase, 0);
  const halfBeatSharpScore = scoreOnsetComb(curves, beatSec, altHalfPhase, 0);
  if (halfBeatSharpScore > primarySharpScore * 1.12) {
    bestPhase = altHalfPhase;
  }

  // Dynamic-programming (Ellis-style) beat sequence tracking:
  // Combines exact global phase lattice support during silent/beatless passages with smooth log-ratio
  // tempo tracking so real-world tracks with tempo bends, rubato, or breakdown phase resets stay dead-on the kick.
  if (bestPhase > beatSec * 0.85 && onsets[0] >= combAnchorThresh * 0.6) {
    bestPhase = 0;
  }

  const beatStepsExact = Math.max(4, beatSec / hopSec);
  const minPrevStep = Math.max(4, Math.round(beatStepsExact * 0.78));
  const maxPrevStep = Math.max(minPrevStep + 2, Math.round(beatStepsExact * 1.28));
  const minInitStep = Math.min(totalSteps - 1, Math.round(beatStepsExact * 1.45));
  const normScale = Math.max(0.03, activeOnsetMean * 1.6);

  const dpOnset = new Float32Array(totalSteps);
  for (let s = 0; s < totalSteps; s++) {
    const combo = onsets[s] * 0.46 + lowOnsets[s] * 0.34 + attackOnsets[s] * 0.54;
    dpOnset[s] = Math.min(4.0, combo / normScale);
  }

  const dpScore = new Float64Array(totalSteps);
  const prevBeat = new Int32Array(totalSteps).fill(-1);
  const tempoPenaltyWeight = 18.0;

  for (let s = 0; s < totalSteps; s++) {
    const t = s * hopSec;
    const cycles = (t - bestPhase) / beatSec;
    const distSteps = Math.abs(cycles - Math.round(cycles)) * beatStepsExact;
    const phaseGuide = distSteps < 2.2 ? (1 - distSteps / 2.2) * 0.22 : 0;
    const localScore = dpOnset[s] + phaseGuide;

    let bestPrev = -1;
    let bestVal = s <= minInitStep ? localScore : -1e9;
    const pStart = Math.max(0, s - maxPrevStep);
    const pEnd = s - minPrevStep;
    for (let p = pStart; p <= pEnd; p++) {
      const interval = s - p;
      const logRatio = Math.log(interval / beatStepsExact);
      const cand = dpScore[p] - tempoPenaltyWeight * logRatio * logRatio + localScore;
      if (cand > bestVal) {
        bestVal = cand;
        bestPrev = p;
      }
    }
    dpScore[s] = bestVal;
    prevBeat[s] = bestPrev;
  }

  let endBestIdx = totalSteps - 1;
  let endBestScore = -1e9;
  const endSearchStart = Math.max(
    0,
    totalSteps - Math.max(minPrevStep + 1, Math.round(beatStepsExact * 1.55))
  );
  for (let s = endSearchStart; s < totalSteps; s++) {
    if (dpScore[s] > endBestScore) {
      endBestScore = dpScore[s];
      endBestIdx = s;
    }
  }

  const dpPath: number[] = [];
  let cur = endBestIdx;
  while (cur >= 0) {
    dpPath.push(cur);
    cur = prevBeat[cur];
  }
  dpPath.reverse();

  const beats: number[] = [];
  for (const stepIdx of dpPath) {
    const rawCombo = onsets[stepIdx];
    const hasAttack =
      rawCombo >= combAnchorThresh || attackOnsets[stepIdx] >= combAnchorThresh * 0.8;
    let beatTimeSec: number;
    if (hasAttack && stepIdx > 0 && stepIdx < totalSteps - 1) {
      const y0 =
        onsets[stepIdx - 1] * 0.46 + lowOnsets[stepIdx - 1] * 0.34 + attackOnsets[stepIdx - 1] * 0.54;
      const y1 =
        onsets[stepIdx] * 0.46 + lowOnsets[stepIdx] * 0.34 + attackOnsets[stepIdx] * 0.54;
      const y2 =
        onsets[stepIdx + 1] * 0.46 + lowOnsets[stepIdx + 1] * 0.34 + attackOnsets[stepIdx + 1] * 0.54;
      const denom = 2 * (y0 - 2 * y1 + y2);
      let subStep = stepIdx;
      if (Math.abs(denom) > 1e-8 && denom < 0) {
        subStep += Math.max(-0.45, Math.min(0.45, (y0 - y2) / denom));
      }
      beatTimeSec = Math.max(0, subStep * hopSec);
    } else {
      // During silent intros / beatless gaps, lock tightly onto comb phase if within step jitter
      const approxT = stepIdx * hopSec;
      const gridSnap = bestPhase + Math.round((approxT - bestPhase) / beatSec) * beatSec;
      beatTimeSec =
        Math.abs(gridSnap - approxT) <= hopSec * 1.65 && gridSnap >= 0
          ? gridSnap
          : Math.max(0, approxT);
    }
    const snapped = Number(beatTimeSec.toFixed(3));
    if (
      snapped < clipDuration - 0.04 &&
      (beats.length === 0 || snapped - beats[beats.length - 1] > beatSec * 0.55)
    ) {
      beats.push(snapped);
    }
  }

  // Smooth isolated single-beat syncopation outliers when immediate neighbors sit steadily on 2*beatSec
  // while leaving sustained >=3-beat rubato or breakdown phase shifts untouched.
  for (let i = 1; i < beats.length - 1; i++) {
    const span = beats[i + 1] - beats[i - 1];
    if (Math.abs(span - beatSec * 2) > 0.024) continue;
    const mid = (beats[i - 1] + beats[i + 1]) * 0.5;
    if (Math.abs(beats[i] - mid) <= 0.026) continue;
    const midIdx = Math.max(0, Math.min(totalSteps - 1, Math.round(mid / hopSec)));
    const curIdx = Math.max(0, Math.min(totalSteps - 1, Math.round(beats[i] / hopSec)));
    const lowAtMid = lowOnsets[midIdx];
    const lowAtCur = lowOnsets[curIdx];
    if (lowAtMid * 1.25 >= lowAtCur) {
      beats[i] = Number(mid.toFixed(3));
    }
  }

  // Score modulo-4 bar phase prioritizing sub-bass kick attacks over mid/high beat-2/4 snares
  const barScores = [0, 0, 0, 0];
  for (let i = 0; i < beats.length; i++) {
    const stepIdx = Math.max(0, Math.min(totalSteps - 1, Math.round(beats[i] / hopSec)));
    let kickPeak = 0;
    let totalPeak = 0;
    for (let d = -2; d <= 2; d++) {
      const idx = Math.max(0, Math.min(totalSteps - 1, stepIdx + d));
      if (lowOnsets[idx] > kickPeak) kickPeak = lowOnsets[idx];
      if (onsets[idx] > totalPeak) totalPeak = onsets[idx];
    }
    const midHighExcess = Math.max(0, totalPeak - kickPeak);
    barScores[i % 4] += kickPeak * 1.9 - midHighExcess * 0.25;
  }
  let downbeatOffset = 0;
  for (let k = 1; k < 4; k++) {
    if (barScores[k] > barScores[downbeatOffset]) {
      downbeatOffset = k;
    }
  }

  return {
    bpm,
    beatSec,
    beats,
    downbeatOffset,
    exactBpm: Number(lockedBpm.toFixed(2)),
    anchorSec: Number(bestPhase.toFixed(3)),
  };
}

export interface BeatGridCalibrationOptions {
  mode?: BeatGridMode;
  manualBpm?: number;
  offsetSec?: number;
  downbeatShift?: number;
  monoData?: Float32Array;
  sampleRate?: number;
  trimStart?: number;
  sensitivity?: number;
}

/**
 * Applies user beat-grid calibration (Strict BPM lattice, Manual BPM, phase offset ms,
 * and Beat-1 downbeat rotation) on top of an extracted raw TrackBeatGrid without losing bar-1 tracking.
 * When `mode === 'custom_bpm'` and audio PCM (`monoData`) is supplied, phase & Bar Beat 1 are
 * re-locked directly onto true kick transients at the custom BPM.
 */
export function resolveCalibratedBeatGrid(
  rawGrid: TrackBeatGrid,
  clipDuration: number,
  options: BeatGridCalibrationOptions = {}
): TrackBeatGrid {
  const mode: BeatGridMode = options.mode ?? 'auto';
  const offsetSec = Number.isFinite(options.offsetSec)
    ? Math.max(-4, Math.min(4, options.offsetSec as number))
    : 0;
  const downbeatShift = ((((options.downbeatShift ?? 0) % 4) + 4) % 4) as 0 | 1 | 2 | 3;

  const hasCustomBpm =
    mode === 'custom_bpm' &&
    typeof options.manualBpm === 'number' &&
    Number.isFinite(options.manualBpm) &&
    options.manualBpm >= 40 &&
    options.manualBpm <= 240;

  const effectiveBpm = hasCustomBpm
    ? Number((options.manualBpm as number).toFixed(2))
    : rawGrid.exactBpm && rawGrid.exactBpm > 0
      ? rawGrid.exactBpm
      : rawGrid.bpm;

  if (effectiveBpm <= 0 || clipDuration <= 0.05) {
    return {
      bpm: 0,
      exactBpm: 0,
      beatSec: 0.5,
      beats: [],
      downbeatOffset: 0,
      anchorSec: 0,
    };
  }

  const beatSec = Number((60 / effectiveBpm).toFixed(5));
  let baseDownbeat = (((rawGrid.downbeatOffset ?? 0) % 4) + 4) % 4;

  if (mode === 'auto' && Math.abs(offsetSec) < 0.0005 && downbeatShift === 0) {
    return {
      ...rawGrid,
      bpm: Math.round(effectiveBpm),
      exactBpm: effectiveBpm,
      beatSec,
      downbeatOffset: baseDownbeat,
    };
  }

  const kept: Array<{ t: number; phase: number }> = [];

  if (mode === 'auto' && rawGrid.beats.length > 0) {
    // Preserve adaptive transient timings while allowing smooth ±offset nudging across boundaries
    const extended: Array<{ t: number; rawIdx: number }> = [];
    let backT = rawGrid.beats[0] - beatSec;
    let backIdx = -1;
    while (backT > -4.5) {
      extended.unshift({ t: backT, rawIdx: backIdx });
      backT -= beatSec;
      backIdx--;
    }
    for (let i = 0; i < rawGrid.beats.length; i++) {
      extended.push({ t: rawGrid.beats[i], rawIdx: i });
    }
    let fwdT = rawGrid.beats[rawGrid.beats.length - 1] + beatSec;
    let fwdIdx = rawGrid.beats.length;
    while (fwdT < clipDuration + 4.5) {
      extended.push({ t: fwdT, rawIdx: fwdIdx });
      fwdT += beatSec;
      fwdIdx++;
    }

    for (const item of extended) {
      const shifted = Number((item.t + offsetSec).toFixed(3));
      if (shifted > 0.02 && shifted < clipDuration - 0.02) {
        const phase = (((item.rawIdx - baseDownbeat) % 4) + 4) % 4;
        kept.push({ t: shifted, phase });
      }
    }
  } else {
    // Drift-free equidistant lattice locked to primary anchor phase (re-detected for custom_bpm if audio is available) + user offset
    let rawAnchor =
      rawGrid.anchorSec !== undefined
        ? rawGrid.anchorSec
        : rawGrid.beats.length > 0
          ? rawGrid.beats[0]
          : 0;
    if (
      hasCustomBpm &&
      options.monoData &&
      options.monoData.length > 0 &&
      options.sampleRate &&
      options.sampleRate > 0
    ) {
      const trimBase = options.trimStart ?? 0;
      const relocked = detectPhaseAndDownbeatAtBpm(
        options.monoData,
        options.sampleRate,
        trimBase,
        trimBase + clipDuration,
        effectiveBpm,
        options.sensitivity ?? 1.0
      );
      if (relocked) {
        rawAnchor = relocked.anchorSec;
        baseDownbeat = relocked.downbeatOffset;
      }
    }
    const baseAnchor = ((rawAnchor % beatSec) + beatSec) % beatSec;
    const minK = Math.ceil((0.0205 - baseAnchor - offsetSec) / beatSec);
    const maxK = Math.floor((clipDuration - 0.0205 - baseAnchor - offsetSec) / beatSec);
    for (let k = minK; k <= maxK; k++) {
      const t = Number((baseAnchor + k * beatSec + offsetSec).toFixed(3));
      if (t > 0.02 && t < clipDuration - 0.02) {
        const phase = (((k - baseDownbeat) % 4) + 4) % 4;
        kept.push({ t, phase });
      }
    }
  }

  if (kept.length === 0) {
    return {
      bpm: Math.round(effectiveBpm),
      exactBpm: effectiveBpm,
      beatSec,
      beats: [],
      downbeatOffset: 0,
      anchorSec: Number(((((rawGrid.anchorSec ?? 0) + offsetSec) % beatSec + beatSec) % beatSec).toFixed(3)),
    };
  }

  const p0 = kept[0].phase;
  const nextDownbeatOffset = (((downbeatShift - p0) % 4) + 4) % 4;
  const anchorSec = Number((((kept[0].t % beatSec) + beatSec) % beatSec).toFixed(3));

  return {
    bpm: Math.round(effectiveBpm),
    exactBpm: effectiveBpm,
    beatSec,
    beats: kept.map((k) => k.t),
    downbeatOffset: nextDownbeatOffset,
    anchorSec,
  };
}

/**
 * Computes BPM from recent user tap timestamps (ms). Ignores pauses > 2.5s and trims outliers.
 */
export function computeTapTempoBpm(tapTimestampsMs: number[]): number | null {
  if (tapTimestampsMs.length < 2) return null;
  const recent: number[] = [tapTimestampsMs[tapTimestampsMs.length - 1]];
  for (let i = tapTimestampsMs.length - 2; i >= 0 && recent.length < 9; i--) {
    if (recent[0] - tapTimestampsMs[i] > 2500) break;
    recent.unshift(tapTimestampsMs[i]);
  }
  if (recent.length < 2) return null;

  const intervals: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    const dt = recent[i] - recent[i - 1];
    if (dt >= 250 && dt <= 1500) {
      intervals.push(dt);
    }
  }
  if (intervals.length === 0) return null;

  let avgMs: number;
  if (intervals.length >= 4) {
    const sorted = [...intervals].sort((a, b) => a - b);
    const trimmed = sorted.slice(1, sorted.length - 1);
    avgMs = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
  } else {
    avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  }
  const rawBpm = 60000 / Math.max(250, avgMs);
  return Number(Math.max(45, Math.min(220, Math.round(rawBpm * 2) / 2)).toFixed(1));
}

/**
 * Computes the phase offset and downbeat rotation needed so Beat 1 lands squarely on `targetLocalSec`.
 */
export function alignBeatGridToTime(
  rawGrid: TrackBeatGrid,
  clipDuration: number,
  targetLocalSec: number,
  mode: BeatGridMode,
  manualBpm?: number,
  calibrationAudio?: Pick<BeatGridCalibrationOptions, 'monoData' | 'sampleRate' | 'trimStart' | 'sensitivity'>
): { offsetSec: number; downbeatShift: 0 | 1 | 2 | 3 } {
  const unshifted = resolveCalibratedBeatGrid(rawGrid, clipDuration, {
    mode,
    manualBpm,
    offsetSec: 0,
    downbeatShift: 0,
    ...calibrationAudio,
  });
  const beatSec =
    unshifted.beatSec > 0.2 && unshifted.beatSec < 1.5 ? unshifted.beatSec : 0.5;
  if (unshifted.beats.length === 0) {
    return { offsetSec: 0, downbeatShift: 0 };
  }

  let nearest = unshifted.beats[0];
  let bestDist = Math.abs(targetLocalSec - nearest);
  for (const b of unshifted.beats) {
    const d = Math.abs(targetLocalSec - b);
    if (d < bestDist) {
      bestDist = d;
      nearest = b;
    }
  }

  let offsetSec = Number((targetLocalSec - nearest).toFixed(3));
  if (Math.abs(offsetSec) > beatSec * 0.55) {
    // Wrap into [-beatSec/2 .. +beatSec/2]
    const anchor = unshifted.anchorSec ?? unshifted.beats[0] % beatSec;
    const k = Math.round((targetLocalSec - anchor) / beatSec);
    offsetSec = Number((targetLocalSec - (anchor + k * beatSec)).toFixed(3));
  }

  const shifted = resolveCalibratedBeatGrid(rawGrid, clipDuration, {
    mode,
    manualBpm,
    offsetSec,
    downbeatShift: 0,
    ...calibrationAudio,
  });
  if (shifted.beats.length === 0) {
    return { offsetSec, downbeatShift: 0 };
  }

  let targetIdx = 0;
  let targetDist = Infinity;
  for (let i = 0; i < shifted.beats.length; i++) {
    const d = Math.abs(targetLocalSec - shifted.beats[i]);
    if (d < targetDist) {
      targetDist = d;
      targetIdx = i;
    }
  }
  const downbeatShift = (((targetIdx - (shifted.downbeatOffset ?? 0)) % 4) + 4) % 4 as
    | 0
    | 1
    | 2
    | 3;
  return { offsetSec, downbeatShift };
}

/**
 * Generates beat_cut cut points from an already-calibrated TrackBeatGrid respecting minBeatCutSec.
 */
export function computeBeatCutsFromGrid(
  beatGrid: TrackBeatGrid,
  clipDuration: number,
  minBeatCutSec: number
): number[] {
  const cuts: number[] = [0];
  const minHold = Math.max(0.35, minBeatCutSec - 0.04);
  const downbeat = beatGrid.downbeatOffset ?? 0;
  let lastCut = 0;
  for (let i = 0; i < beatGrid.beats.length; i++) {
    const b = beatGrid.beats[i];
    if (b <= 0.15 || b >= clipDuration - 0.15) continue;
    const isDownbeat = (((i - downbeat) % 4) + 4) % 4 === 0;
    const dt = b - lastCut;
    if (dt >= minHold || (isDownbeat && dt >= minHold * 0.82 && lastCut === 0)) {
      cuts.push(Number(b.toFixed(3)));
      lastCut = b;
    }
  }
  return cuts;
}

/**
 * Resolves deterministic beat_cut timestamps shared identically between preview and export.
 */
export function resolveSlideshowBeatCuts(params: {
  hasAudio: boolean;
  mediaCount: number;
  slideshowMode: StudioConfig['slideshowMode'];
  beatGrid: TrackBeatGrid;
  monoData: Float32Array;
  sampleRate: number;
  trimStart: number;
  trimEnd: number;
  trimBase: number;
  clipDuration: number;
  minBeatCutSec: number;
  beatSensitivity: number;
  beatGridMode?: BeatGridMode;
  beatOffsetSec?: number;
  beatDownbeatShift?: number;
  manualBeatMarkers: number[];
}): number[] {
  const hasCalibratedGrid =
    (params.beatGridMode ?? 'auto') !== 'auto' ||
    Math.abs(params.beatOffsetSec ?? 0) > 0.005 ||
    (params.beatDownbeatShift ?? 0) !== 0;

  let autoCuts: number[] = [0];
  if (params.hasAudio && params.slideshowMode === 'beat_cut' && params.mediaCount > 1) {
    autoCuts =
      hasCalibratedGrid || params.beatGrid.beats.length >= 2
        ? computeBeatCutsFromGrid(params.beatGrid, params.clipDuration, params.minBeatCutSec)
        : computeBeatCutTimestamps(
            params.monoData,
            params.sampleRate,
            params.trimStart,
            params.trimEnd,
            params.minBeatCutSec,
            params.beatSensitivity
          );
  }

  return resolveBeatCutPoints(
    autoCuts,
    params.manualBeatMarkers,
    params.trimBase,
    params.clipDuration
  );
}

export interface BeatAlignedClipPlan {
  durationSec: number;
  transitionDurationSec: number;
  suggestedTransition: SlideTransitionType;
  suggestedScaleStart: number;
  suggestedScaleEnd: number;
  cutImpact?: number;
}

/**
 * Aligns every clip's duration, outgoing transition, and subtle micro-dynamics
 * to musical beats, arrangement sections, vocals/melody, and volume envelope across [0..clipDuration].
 */
export function computeAutoBeatAlignedClips(
  clipCount: number,
  clipDuration: number,
  beatGrid: TrackBeatGrid,
  manualMarkersAbs: number[],
  trimStart: number,
  mode: BeatSyncMode = 'fit_track',
  monoData?: Float32Array,
  sampleRate?: number,
  options?: {
    syncAnalysisMode?: SyncAnalysisMode;
    arrangementDynamics?: number;
  }
): BeatAlignedClipPlan[] {
  if (clipCount <= 0 || clipDuration < 0.4) return [];
  const beatSec = beatGrid.beatSec > 0.2 && beatGrid.beatSec < 1.5 ? beatGrid.beatSec : 0.5;
  const beatSubdiv = beatSec < 0.385 ? 2 : 1;
  const syncMode: SyncAnalysisMode = options?.syncAnalysisMode ?? 'energy_arrangement';
  const dynamics = Math.max(0, Math.min(1, options?.arrangementDynamics ?? 0.7));

  const makeMotionAndTrans = (
    dur: number,
    impact = 0.5,
    section: MusicalSectionType = 'verse',
    vocalProm = 0.35
  ): BeatAlignedClipPlan => {
    let tr: SlideTransitionType;
    const isCalm = section === 'intro' || section === 'beatless' || section === 'outro';
    if (syncMode === 'grid_only') {
      tr = 'cut';
    } else if (impact >= 0.88 && dur >= 1.8 && !isCalm) {
      tr = 'zoom_cross';
    } else if (impact >= 0.7 || section === 'drop') {
      tr = 'cut';
    } else if (
      isCalm ||
      (vocalProm >= 0.58 && impact < 0.55)
    ) {
      tr = 'crossfade';
    } else {
      tr = impact >= 0.56 ? 'cut' : 'crossfade';
    }

    const isDissolve = tr === 'crossfade';
    const idealTrans =
      tr === 'cut'
        ? 0
        : tr === 'zoom_cross'
          ? Number(Math.max(0.11, Math.min(0.18, beatSec * beatSubdiv * 0.32, dur * 0.22)).toFixed(3))
          : isDissolve
            ? Number(
                Math.max(
                  0.16,
                  Math.min(isCalm ? 0.58 : 0.38, beatSec * beatSubdiv * (isCalm ? 0.95 : 0.65), dur * 0.28)
                ).toFixed(3)
              )
            : Number(Math.max(0.09, Math.min(0.14, beatSec * beatSubdiv * 0.26, dur * 0.22)).toFixed(3));

    // Keep ultra-short beat punches static to prevent bounce; scale gentle push-in with cutImpact
    const scaleSpan =
      dur >= 1.8
        ? Number((1.028 + Math.max(0, Math.min(1, impact)) * 0.032).toFixed(3))
        : dur >= 1.25
          ? 1.02
          : 1.0;

    return {
      durationSec: Number(dur.toFixed(3)),
      transitionDurationSec: idealTrans,
      suggestedTransition: tr,
      suggestedScaleStart: 1.0,
      suggestedScaleEnd: scaleSpan,
      cutImpact: Number(Math.max(0, Math.min(1, impact)).toFixed(3)),
    };
  };

  // Prefer manual markers if >=2 exist inside trim range, otherwise use detected beat grid
  const manualRel = manualMarkersAbs
    .map((m) => Number((m - trimStart).toFixed(3)))
    .filter((t) => t > 0.15 && t < clipDuration - 0.15)
    .sort((a, b) => a - b);

  if (mode !== 'fit_track') {
    const baseBeatMult =
      mode === 'beats_1' ? 1 : mode === 'beats_2' ? 2 : mode === 'beats_8' ? 8 : 4;
    const beatMult = baseBeatMult * beatSubdiv;
    const detectedGrid =
      manualRel.length >= 2
        ? [0, ...manualRel]
        : beatGrid.beats.length >= 2
          ? [0, ...beatGrid.beats.filter((b) => b > 0.04 && b < clipDuration - 0.1)]
          : null;
    const structureGrid =
      detectedGrid ??
      Array.from(
        { length: Math.max(2, Math.floor(clipDuration / beatSec) + 1) },
        (_, i) => Number((i * beatSec).toFixed(3))
      );
    const fixedStructure =
      syncMode === 'energy_arrangement'
        ? analyzeMusicalStructure(
            structureGrid,
            trimStart,
            clipDuration,
            monoData,
            sampleRate,
            beatGrid.downbeatOffset ?? 0
          )
        : null;
    const plans: BeatAlignedClipPlan[] = [];
    let cursor = 0;
    let gridIdx = 0;
    for (let i = 0; i < clipCount; i++) {
      const remaining = Number((clipDuration - cursor).toFixed(3));
      if (remaining < 0.4) break;
      const startBeatIdx = Math.min(structureGrid.length - 1, gridIdx);
      let targetEnd: number;
      if (detectedGrid && gridIdx + beatMult < detectedGrid.length) {
        gridIdx += beatMult;
        targetEnd = Math.min(clipDuration, detectedGrid[gridIdx]);
      } else {
        gridIdx = Math.min(structureGrid.length - 1, gridIdx + beatMult);
        targetEnd = Math.min(clipDuration, cursor + Math.max(0.5, Math.min(30, beatSec * beatMult)));
      }
      const endBeatIdx = Math.min(structureGrid.length - 1, gridIdx);
      const d = Number(Math.max(0.4, Math.min(30, targetEnd - cursor)).toFixed(3));
      const sec = fixedStructure?.beatSections[startBeatIdx] ?? 'verse';
      const endStrength =
        fixedStructure?.beatStrength?.[endBeatIdx] ??
        fixedStructure?.onsetAccent[endBeatIdx] ??
        (mode === 'beats_1' ? 0.8 : 0.5);
      const endNovelty = fixedStructure?.structuralNovelty?.[endBeatIdx] ?? 0.3;
      const impact = fixedStructure
        ? Math.max(endStrength, endNovelty * 0.85)
        : mode === 'beats_1'
          ? 0.8
          : 0.5;
      const vocalProm = fixedStructure?.vocalPresence?.[startBeatIdx] ?? 0.35;
      plans.push(makeMotionAndTrans(Math.min(d, remaining), impact, sec, vocalProm));
      cursor = Number((cursor + Math.min(d, remaining)).toFixed(3));
    }
    return plans;
  }

  const grid =
    manualRel.length >= clipCount
      ? [0, ...manualRel]
      : beatGrid.beats.length >= 2
        ? [0, ...beatGrid.beats.filter((b) => b > 0.04 && b < clipDuration - 0.15)]
        : [0];

  const uniqueGrid = Array.from(new Set(grid)).sort((a, b) => a - b);

  if (uniqueGrid.length > clipCount) {
    const downbeatShift = beatGrid.downbeatOffset ?? 0;
    const structure =
      syncMode === 'energy_arrangement'
        ? analyzeMusicalStructure(
            uniqueGrid,
            trimStart,
            clipDuration,
            monoData,
            sampleRate,
            downbeatShift
          )
        : null;
    const sectionBoundaries = new Set<number>();
    if (structure) {
      for (const seg of structure.segments) {
        if (seg.beatStartIdx > 0) sectionBoundaries.add(seg.beatStartIdx);
      }
      for (const db of structure.dropImpactBeats) {
        if (db > 0) sectionBoundaries.add(db);
      }
    }

    // Weight beats along timeline so calm sections receive wider time slices and drops receive shorter slices
    const beatWeights = new Array<number>(uniqueGrid.length - 1).fill(1);
    if (structure && syncMode === 'energy_arrangement' && dynamics > 0.02) {
      for (let b = 0; b < beatWeights.length; b++) {
        const sec = structure.beatSections[b] ?? 'verse';
        const e = structure.phraseEnergy[b] ?? 0.5;
        let mult = 1;
        if (sec === 'intro' || sec === 'beatless' || sec === 'outro') {
          mult = 0.55;
        } else if (sec === 'buildup') {
          mult = 1.15;
        } else if (sec === 'drop' || e >= 0.68) {
          mult = 1.48;
        }
        beatWeights[b] = 1 + (mult - 1) * dynamics;
      }
    }
    const totalWeight = beatWeights.reduce((s, w) => s + w, 0) || 1;
    const cutBeatIndices: number[] = [0];
    const cutPoints: number[] = [0];
    let prevSegDur = -1;

    for (let i = 1; i < clipCount; i++) {
      const prevIdx = cutBeatIndices[cutBeatIndices.length - 1];
      const prev = cutPoints[cutPoints.length - 1];
      const remBeats = uniqueGrid.length - 1;
      const desiredWeight = (i / clipCount) * totalWeight;
      let accW = 0;
      let weightedIdx = i;
      for (let b = 0; b < beatWeights.length; b++) {
        accW += beatWeights[b];
        if (accW >= desiredWeight) {
          weightedIdx = b + 1;
          break;
        }
      }
      const targetIdx = Math.min(
        uniqueGrid.length - (clipCount - i),
        Math.max(prevIdx + 1, syncMode === 'grid_only' ? Math.round((i * (uniqueGrid.length - 1)) / clipCount) : weightedIdx)
      );
      const stepEst = Math.max(2, (uniqueGrid.length - 1) / clipCount);
      const searchRad = Math.max(2, Math.min(8, Math.round(stepEst * 0.5)));
      let chosenIdx = targetIdx;
      let bestScore = -1e9;
      const minIdx = Math.max(prevIdx + 1, targetIdx - searchRad);
      const maxIdx = Math.min(uniqueGrid.length - (clipCount - i), targetIdx + searchRad);
      for (let cIdx = minIdx; cIdx <= maxIdx; cIdx++) {
        const candTime = uniqueGrid[cIdx];
        const segDur = candTime - prev;
        if (segDur <= 0.45 || clipDuration - candTime < 0.4 * (clipCount - i)) continue;
        const barBonus = ((cIdx - downbeatShift) % 4 + 4) % 4 === 0 ? 0.34 : cIdx % 2 === 0 ? 0.1 : 0;
        const sectionBonus = sectionBoundaries.has(cIdx) ? 0.48 * dynamics : 0;
        const strength =
          structure?.beatStrength?.[cIdx] ??
          ((structure?.onsetAccent[cIdx] ?? 0.45) * 0.55 + (structure?.melodicNovelty[cIdx] ?? 0.35) * 0.45);
        const vocalNovel =
          (structure?.vocalMelodyFlux?.[cIdx] ?? 0.35) * 0.4 +
          (structure?.melodicNovelty[cIdx] ?? 0.35) * 0.6;
        const musicalScore =
          syncMode === 'grid_only'
            ? 0.25
            : (strength * 0.6 + vocalNovel * 0.4) * (0.45 + dynamics * 0.55);
        const distPenalty = (Math.abs(cIdx - targetIdx) / Math.max(1, searchRad)) * 0.18;
        const uniformPenalty =
          syncMode === 'energy_arrangement' &&
          prevSegDur > 0 &&
          Math.abs(segDur - prevSegDur) < beatSec * 0.55 &&
          searchRad >= 2
            ? 0.12 * dynamics
            : 0;
        const totalScore = sectionBonus + barBonus + musicalScore - distPenalty - uniformPenalty;
        if (totalScore > bestScore && cIdx < remBeats) {
          bestScore = totalScore;
          chosenIdx = cIdx;
        }
      }
      const candidate = uniqueGrid[chosenIdx];
      const nextCut =
        candidate > prev + 0.45
          ? Math.min(clipDuration - 0.4 * (clipCount - i), candidate)
          : Number((prev + Math.max(0.45, Math.min(beatSec, (clipDuration - prev) / (clipCount - i + 1)))).toFixed(3));
      prevSegDur = nextCut - prev;
      cutBeatIndices.push(chosenIdx);
      cutPoints.push(nextCut);
    }
    cutPoints.push(clipDuration);

    return Array.from({ length: clipCount }, (_, i) => {
      const rawDur = Math.max(0.4, Math.min(30, cutPoints[i + 1] - cutPoints[i]));
      const bStart = cutBeatIndices[i] ?? 0;
      const bEnd = i + 1 < cutBeatIndices.length ? cutBeatIndices[i + 1] : uniqueGrid.length - 1;
      const sec = structure?.beatSections[bStart] ?? 'verse';
      const endStrength =
        structure?.beatStrength?.[bEnd] ??
        structure?.onsetAccent[bEnd] ??
        0.5;
      const endNovelty = structure?.structuralNovelty?.[bEnd] ?? 0.3;
      const impact = Math.max(endStrength, endNovelty * 0.85);
      const vocalProm = structure?.vocalPresence?.[bStart] ?? 0.35;
      return makeMotionAndTrans(rawDur, impact, sec, vocalProm);
    });
  }

  // Fallback: quantize target duration per clip to integer number of beats while keeping total <= clipDuration
  const rawPerClip = clipDuration / clipCount;
  const beatsPerClip = Math.max(1, Math.floor(rawPerClip / beatSec) || Math.round(rawPerClip / beatSec));
  const quantizedDur = Math.max(0.4, Math.min(rawPerClip, beatsPerClip * beatSec));

  const plans: BeatAlignedClipPlan[] = [];
  let remaining = clipDuration;
  for (let i = 0; i < clipCount; i++) {
    if (remaining < 0.4) break;
    const isLast = i === clipCount - 1;
    const d = isLast ? Math.min(30, remaining) : Math.min(quantizedDur, remaining);
    plans.push(makeMotionAndTrans(d));
    remaining = Number((remaining - d).toFixed(3));
  }
  return plans;
}

export function snapFxOverlayToBeats(
  startSec: number,
  durationSec: number,
  beatGrid: TrackBeatGrid,
  clipDuration: number
): { startSec: number; durationSec: number } {
  const beatSec = beatGrid.beatSec > 0.2 && beatGrid.beatSec < 1.5 ? beatGrid.beatSec : 0.5;
  const points = beatGrid.beats.length >= 2 ? [0, ...beatGrid.beats, clipDuration] : [];
  let snappedStart = Math.max(0, Math.min(clipDuration - 0.4, startSec));
  if (points.length > 0) {
    snappedStart = snapTimeToBeat(snappedStart, points, Math.max(0.35, beatSec * 0.6));
  }
  const endTarget = Math.min(clipDuration, snappedStart + Math.max(0.4, durationSec));
  let snappedEnd =
    points.length > 0
      ? snapTimeToBeat(endTarget, points, Math.max(0.35, beatSec * 0.6))
      : endTarget;
  if (snappedEnd - snappedStart < Math.max(0.4, beatSec)) {
    snappedEnd = Math.min(clipDuration, snappedStart + beatSec * 2);
  }
  return {
    startSec: Number(Math.max(0, snappedStart).toFixed(2)),
    durationSec: Number(Math.max(0.4, snappedEnd - snappedStart).toFixed(2)),
  };
}

/**
 * Greedy interval packing: assigns each item a non-overlapping horizontal lane index
 * so simultaneous FX or overlay items stack cleanly without hiding one another.
 */
export function packTimelineLanes<T extends { startSec: number; durationSec: number }>(
  items: T[]
): { laneByIndex: number[]; laneCount: number } {
  if (items.length === 0) return { laneByIndex: [], laneCount: 1 };
  const indexed = items.map((item, idx) => ({
    idx,
    start: Math.max(0, item.startSec),
    end: Math.max(0, item.startSec) + Math.max(0.1, item.durationSec),
  }));
  indexed.sort((a, b) => a.start - b.start || a.end - b.end);

  const laneEnds: number[] = [];
  const laneByIndex = new Array<number>(items.length).fill(0);

  for (const item of indexed) {
    let assigned = -1;
    for (let l = 0; l < laneEnds.length; l++) {
      if (laneEnds[l] <= item.start + 0.01) {
        assigned = l;
        laneEnds[l] = item.end;
        break;
      }
    }
    if (assigned === -1) {
      assigned = laneEnds.length;
      laneEnds.push(item.end);
    }
    laneByIndex[item.idx] = assigned;
  }

  return {
    laneByIndex,
    laneCount: Math.max(1, laneEnds.length),
  };
}

export interface ActiveSlideshowSlice {
  activeIndex: number | null;
  prevIndex: number | null;
  transitionProgress: number;
  transitionType: SlideTransitionType;
  slideLocalTime: number;
  prevSlideLocalTime: number;
  activeSegmentDuration: number;
  prevSegmentDuration: number;
}

export function resolveActiveSlideshowSlice(
  mediaItems: VisualMediaState[],
  localTime: number,
  clipDuration: number,
  config: StudioConfig,
  beatCutTimestamps: number[]
): ActiveSlideshowSlice {
  const emptySlice: ActiveSlideshowSlice = {
    activeIndex: null,
    prevIndex: null,
    transitionProgress: 1,
    transitionType: 'cut',
    slideLocalTime: localTime,
    prevSlideLocalTime: 0,
    activeSegmentDuration: clipDuration,
    prevSegmentDuration: clipDuration,
  };

  const count = mediaItems.length;
  if (count === 0) {
    return emptySlice;
  }
  if (count === 1 && config.slideshowMode !== 'manual') {
    return {
      activeIndex: 0,
      prevIndex: null,
      transitionProgress: 1,
      transitionType: 'cut',
      slideLocalTime: localTime,
      prevSlideLocalTime: 0,
      activeSegmentDuration: clipDuration,
      prevSegmentDuration: clipDuration,
    };
  }

  const segments = computeClipTimelineSegments(mediaItems, clipDuration, config, beatCutTimestamps);
  if (segments.length === 0) {
    return emptySlice;
  }

  let segPos = -1;
  for (let i = 0; i < segments.length; i++) {
    if (localTime >= segments[i].startSec - 1e-6 && localTime < segments[i].endSec) {
      segPos = i;
      break;
    }
  }
  if (segPos === -1) {
    const lastSeg = segments[segments.length - 1];
    if (localTime >= lastSeg.endSec - 1e-6 && Math.abs(lastSeg.endSec - clipDuration) < 0.02) {
      segPos = segments.length - 1;
    } else {
      return emptySlice;
    }
  }

  const currentSeg = segments[segPos];
  const candidatePrev = segPos > 0 ? segments[segPos - 1] : null;
  // Only trigger clip-to-clip transition when the outgoing clip actually touches the incoming clip
  const prevSeg =
    candidatePrev && currentSeg.startSec - candidatePrev.endSec <= 0.08 ? candidatePrev : null;
  const candidateNext = segPos + 1 < segments.length ? segments[segPos + 1] : null;
  const nextSeg =
    candidateNext && candidateNext.startSec - currentSeg.endSec <= 0.08 ? candidateNext : null;
  const currentSegLen = Math.max(0.1, currentSeg.endSec - currentSeg.startSec);
  const prevSegLen = prevSeg ? Math.max(0.1, prevSeg.endSec - prevSeg.startSec) : currentSegLen;
  const timeInSlide = Math.max(0, localTime - currentSeg.startSec);
  const prevTimeInSlide = prevSeg ? Math.max(0, localTime - prevSeg.startSec) : 0;

  const usePerClipTransition =
    config.slideshowMode === 'custom_durations' || config.slideshowMode === 'manual';

  const resolveBoundaryTransition = (
    outgoingSeg: { clipIndex: number; startSec: number; endSec: number },
    incomingSeg: { clipIndex: number; startSec: number; endSec: number }
  ): { tType: SlideTransitionType; tDur: number } => {
    const outClip = mediaItems[outgoingSeg.clipIndex];
    const tType = usePerClipTransition && outClip ? outClip.transitionOut : config.transitionType;
    if (tType === 'cut') return { tType, tDur: 0 };
    const reqDur = Math.max(
      0.05,
      usePerClipTransition && outClip
        ? outClip.transitionDurationSec
        : config.transitionDurationSec
    );
    const outLen = Math.max(0.1, outgoingSeg.endSec - outgoingSeg.startSec);
    const inLen = Math.max(0.1, incomingSeg.endSec - incomingSeg.startSec);
    // Cap strictly below min(outLen, inLen) * 0.85 so adjacent centered halves (<= 0.425 each) never overlap.
    const maxAllowed = Math.min(outLen * 0.85, inLen * 0.85);
    if (maxAllowed < 0.05) return { tType, tDur: 0 };
    return { tType, tDur: Math.min(reqDur, maxAllowed) };
  };

  if (config.beatCenteredTransitions) {
    const inBoundary = prevSeg ? resolveBoundaryTransition(prevSeg, currentSeg) : { tType: 'cut' as SlideTransitionType, tDur: 0 };
    const outBoundary = nextSeg ? resolveBoundaryTransition(currentSeg, nextSeg) : { tType: 'cut' as SlideTransitionType, tDur: 0 };
    const inHalf = inBoundary.tDur * 0.5;
    const outHalf = outBoundary.tDur * 0.5;

    // 1. Pre-beat half [cut - outHalf .. cut]: blend current -> next, rawP goes 0 -> 0.5 at beat cut
    const timeToCut = Math.max(0, currentSeg.endSec - localTime);
    if (nextSeg && outHalf > 0 && timeToCut < outHalf) {
      const nextSegLen = Math.max(0.1, nextSeg.endSec - nextSeg.startSec);
      const elapsed = outHalf - timeToCut;
      const rawP = Math.max(0, Math.min(1, elapsed / outBoundary.tDur));
      const easedP = rawP * rawP * rawP * (rawP * (rawP * 6 - 15) + 10);
      return {
        activeIndex: nextSeg.clipIndex,
        prevIndex: currentSeg.clipIndex,
        transitionProgress: easedP,
        transitionType: outBoundary.tType,
        slideLocalTime: elapsed,
        prevSlideLocalTime: inHalf + timeInSlide,
        activeSegmentDuration: nextSegLen,
        prevSegmentDuration: currentSegLen,
      };
    }

    // 2. Post-beat half [cut .. cut + inHalf]: finish prev -> current, rawP goes 0.5 -> 1.0
    if (prevSeg && inHalf > 0 && timeInSlide < inHalf) {
      const prevInHalf =
        segPos > 1 && prevSeg.startSec - segments[segPos - 2].endSec <= 0.08
          ? resolveBoundaryTransition(segments[segPos - 2], prevSeg).tDur * 0.5
          : 0;
      const elapsed = inHalf + timeInSlide;
      const rawP = Math.max(0, Math.min(1, elapsed / inBoundary.tDur));
      const easedP = rawP * rawP * rawP * (rawP * (rawP * 6 - 15) + 10);
      return {
        activeIndex: currentSeg.clipIndex,
        prevIndex: prevSeg.clipIndex,
        transitionProgress: easedP,
        transitionType: inBoundary.tType,
        slideLocalTime: elapsed,
        prevSlideLocalTime: prevInHalf + prevTimeInSlide,
        activeSegmentDuration: currentSegLen,
        prevSegmentDuration: prevSegLen,
      };
    }

    return {
      activeIndex: currentSeg.clipIndex,
      prevIndex: null,
      transitionProgress: 1,
      transitionType: inBoundary.tType,
      slideLocalTime: inHalf + timeInSlide,
      prevSlideLocalTime: prevTimeInSlide,
      activeSegmentDuration: currentSegLen,
      prevSegmentDuration: prevSegLen,
    };
  }

  if (!prevSeg) {
    return {
      activeIndex: currentSeg.clipIndex,
      prevIndex: null,
      transitionProgress: 1,
      transitionType: 'cut',
      slideLocalTime: timeInSlide,
      prevSlideLocalTime: 0,
      activeSegmentDuration: currentSegLen,
      prevSegmentDuration: currentSegLen,
    };
  }

  const prevClip = mediaItems[prevSeg.clipIndex];
  const tType =
    usePerClipTransition && prevClip ? prevClip.transitionOut : config.transitionType;
  const requestedTDur =
    tType === 'cut'
      ? 0
      : Math.max(
          0.05,
          usePerClipTransition && prevClip
            ? prevClip.transitionDurationSec
            : config.transitionDurationSec
        );

  // Strictly clamp transition duration within both adjacent segment lengths so transitions
  // always finish cleanly before the next cut boundary (prevents abrupt mid-fade pops).
  const maxAllowedTDur = Math.min(currentSegLen * 0.85, prevSegLen * 0.85);
  const tDur = tType === 'cut' || maxAllowedTDur < 0.05 ? 0 : Math.min(requestedTDur, maxAllowedTDur);

  if (tDur <= 0 || timeInSlide >= tDur) {
    return {
      activeIndex: currentSeg.clipIndex,
      prevIndex: null,
      transitionProgress: 1,
      transitionType: tType,
      slideLocalTime: timeInSlide,
      prevSlideLocalTime: prevTimeInSlide,
      activeSegmentDuration: currentSegLen,
      prevSegmentDuration: prevSegLen,
    };
  }

  const rawP = Math.max(0, Math.min(1, timeInSlide / tDur));
  // Quintic smootherstep for ultra-smooth onset and finish with zero velocity kink
  const easedP = rawP * rawP * rawP * (rawP * (rawP * 6 - 15) + 10);

  return {
    activeIndex: currentSeg.clipIndex,
    prevIndex: prevSeg.clipIndex,
    transitionProgress: easedP,
    transitionType: tType,
    slideLocalTime: timeInSlide,
    prevSlideLocalTime: prevTimeInSlide,
    activeSegmentDuration: currentSegLen,
    prevSegmentDuration: prevSegLen,
  };
}

export function computeFadeEnvelope(
  localTime: number,
  clipDuration: number,
  fadeInSec: number,
  fadeOutSec: number
): number {
  let gain = 1;
  if (fadeInSec > 0.02 && localTime < fadeInSec) {
    const p = Math.max(0, Math.min(1, localTime / fadeInSec));
    gain *= 0.5 - 0.5 * Math.cos(Math.PI * p);
  }
  if (fadeOutSec > 0.02 && localTime > clipDuration - fadeOutSec) {
    const remaining = Math.max(0, clipDuration - localTime);
    const p = Math.max(0, Math.min(1, remaining / fadeOutSec));
    gain *= 0.5 - 0.5 * Math.cos(Math.PI * p);
  }
  return gain;
}

export async function generateDemoAudioBuffer(): Promise<AudioBuffer> {
  const sampleRate = 44100;
  const duration = 24;
  const offline = new OfflineAudioContext(2, sampleRate * duration, sampleRate);

  const bpm = 122;
  const beatSec = 60 / bpm;
  const totalBeats = Math.floor(duration / beatSec);

  const master = offline.createGain();
  master.gain.value = 0.72;
  master.connect(offline.destination);

  const chords = [
    [146.83, 220.0, 261.63, 329.63],
    [116.54, 174.61, 220.0, 293.66],
    [98.0, 146.83, 174.61, 233.08],
    [110.0, 164.81, 196.0, 293.66],
  ];

  const noiseBuffer = offline.createBuffer(1, sampleRate * 0.08, sampleRate);
  const noiseData = noiseBuffer.getChannelData(0);
  for (let i = 0; i < noiseData.length; i++) {
    noiseData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sampleRate * 0.015));
  }

  for (let b = 0; b < totalBeats; b++) {
    const t = b * beatSec;

    const kickOsc = offline.createOscillator();
    const kickGain = offline.createGain();
    kickOsc.type = 'sine';
    kickOsc.frequency.setValueAtTime(145, t);
    kickOsc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    kickGain.gain.setValueAtTime(0.95, t);
    kickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    kickOsc.connect(kickGain);
    kickGain.connect(master);
    kickOsc.start(t);
    kickOsc.stop(t + 0.3);

    const hatTime = t + beatSec * 0.5;
    if (hatTime < duration - 0.1) {
      const hatSrc = offline.createBufferSource();
      hatSrc.buffer = noiseBuffer;
      const hatFilter = offline.createBiquadFilter();
      hatFilter.type = 'highpass';
      hatFilter.frequency.value = 6500;
      const hatGain = offline.createGain();
      hatGain.gain.value = 0.22;
      hatSrc.connect(hatFilter);
      hatFilter.connect(hatGain);
      hatGain.connect(master);
      hatSrc.start(hatTime);
    }

    if (b % 4 === 0) {
      const chordIdx = Math.floor(b / 4) % chords.length;
      const chord = chords[chordIdx];
      const padDur = beatSec * 4;

      const bassOsc = offline.createOscillator();
      const bassGain = offline.createGain();
      bassOsc.type = 'triangle';
      bassOsc.frequency.setValueAtTime(chord[0] * 0.5, t);
      bassGain.gain.setValueAtTime(0.01, t);
      bassGain.gain.linearRampToValueAtTime(0.36, t + 0.05);
      bassGain.gain.exponentialRampToValueAtTime(0.04, t + padDur);
      bassOsc.connect(bassGain);
      bassGain.connect(master);
      bassOsc.start(t);
      bassOsc.stop(t + padDur);

      chord.forEach((freq) => {
        const osc = offline.createOscillator();
        const g = offline.createGain();
        const filter = offline.createBiquadFilter();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(700, t);
        filter.frequency.linearRampToValueAtTime(1850, t + padDur * 0.45);
        filter.frequency.linearRampToValueAtTime(650, t + padDur);

        g.gain.setValueAtTime(0.001, t);
        g.gain.linearRampToValueAtTime(0.075, t + 0.12);
        g.gain.exponentialRampToValueAtTime(0.005, t + padDur);

        osc.connect(filter);
        filter.connect(g);
        g.connect(master);
        osc.start(t);
        osc.stop(t + padDur);
      });
    }

    for (let sub = 0; sub < 2; sub++) {
      const arpTime = t + sub * beatSec * 0.5;
      if (arpTime >= duration - 0.15) continue;
      const chordIdx = Math.floor(b / 4) % chords.length;
      const chord = chords[chordIdx];
      const noteFreq = chord[(b * 2 + sub) % chord.length] * 2;
      const arpOsc = offline.createOscillator();
      const arpGain = offline.createGain();
      arpOsc.type = 'sine';
      arpOsc.frequency.value = noteFreq;
      arpGain.gain.setValueAtTime(0.001, arpTime);
      arpGain.gain.linearRampToValueAtTime(0.11, arpTime + 0.015);
      arpGain.gain.exponentialRampToValueAtTime(0.001, arpTime + 0.22);
      arpOsc.connect(arpGain);
      arpGain.connect(master);
      arpOsc.start(arpTime);
      arpOsc.stop(arpTime + 0.24);
    }
  }

  return offline.startRendering();
}

export interface ResolvedOverlayWindow {
  visible: boolean;
  startSec: number;
  durationSec: number;
  endSec: number | null;
  relTime: number;
}

/**
 * Resolves overlay layer visibility and active time window:
 * - missing startSec => 0
 * - missing or <= 0 durationSec => visible until end of clipDuration
 */
export function resolveOverlayWindow(
  ov: { startSec?: number; durationSec?: number },
  localTime: number,
  clipDuration: number
): ResolvedOverlayWindow {
  const safeClipDur = Math.max(0.4, clipDuration);
  const startSec = Math.max(0, Math.min(safeClipDur - 0.1, ov.startSec ?? 0));
  const hasBoundedDur = typeof ov.durationSec === 'number' && ov.durationSec > 0;
  const durationSec = hasBoundedDur
    ? Math.max(0.4, Math.min(safeClipDur - startSec, ov.durationSec!))
    : Math.max(0.4, safeClipDur - startSec);
  const endSec = hasBoundedDur ? startSec + ov.durationSec! : null;
  const visible = localTime >= startSec && (endSec === null || localTime <= endSec);
  return {
    visible,
    startSec,
    durationSec,
    endSec,
    relTime: Math.max(0, localTime - startSec),
  };
}


export * from './autoClipPlanner';
