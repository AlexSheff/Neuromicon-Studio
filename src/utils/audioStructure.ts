import {
  AudioAnalysisMap,
  MusicalSectionSegment,
  MusicalSectionType,
  TrackStructureAnalysis,
} from './autoClipPresets';
import { Radix2FFT } from './fft';
export interface TrackBeatGrid {
  bpm: number;
  beatSec: number;
  beats: number[]; // relative to trimStart (0..clipDuration)
  downbeatOffset?: number; // index offset (0..3) marking musical bar-1 downbeats
  exactBpm?: number; // sub-integer estimated BPM for drift-free strict grid
  anchorSec?: number; // primary phase anchor in [0..beatSec) relative to trimStart
}

/**
 * Computes a smoothed normalized energy curve [0..1] aligned to each beat index
 * across [trimStart .. trimStart + targetLimit] so Auto-Rhythm distinguishes
 * calm melodic passages from energetic rhythmic sections.
 */
export function computePhraseEnergyCurve(
  beatTimes: number[],
  trimStart: number,
  targetLimit: number,
  monoData?: Float32Array,
  sampleRate?: number
): number[] {
  const count = beatTimes.length;
  if (count === 0) return [];

  // Fallback cinematic 3-act energy arc when no audio buffer is loaded:
  // gentle calm intro -> energetic mid-section -> calm outro
  if (!monoData || monoData.length === 0 || !sampleRate || sampleRate <= 0) {
    return beatTimes.map((bt) => {
      const p = targetLimit > 0 ? Math.max(0, Math.min(1, bt / targetLimit)) : 0.5;
      if (p < 0.22) return 0.28 + (p / 0.22) * 0.22;
      if (p > 0.78) return 0.5 - ((p - 0.78) / 0.22) * 0.25;
      return 0.62 + 0.22 * Math.sin((p - 0.22) * Math.PI * 3);
    });
  }

  const rawEnergy = new Array<number>(count).fill(0);
  const totalSamples = monoData.length;

  for (let i = 0; i < count; i++) {
    const segStartRel = beatTimes[i];
    const segEndRel =
      i + 1 < count
        ? beatTimes[i + 1]
        : segStartRel + (i > 0 ? beatTimes[i] - beatTimes[i - 1] : 0.5);
    const s0 = Math.max(0, Math.min(totalSamples - 1, Math.floor((trimStart + segStartRel) * sampleRate)));
    const s1 = Math.max(s0 + 1, Math.min(totalSamples, Math.floor((trimStart + segEndRel) * sampleRate)));
    const step = Math.max(1, Math.floor((s1 - s0) / 180));

    let sqSum = 0;
    let fluxSum = 0;
    let samples = 0;
    let prev = monoData[s0];
    for (let s = s0; s < s1; s += step) {
      const v = monoData[s];
      sqSum += v * v;
      fluxSum += Math.abs(v - prev);
      prev = v;
      samples++;
    }
    const rms = Math.sqrt(sqSum / Math.max(1, samples));
    const flux = fluxSum / Math.max(1, samples);
    rawEnergy[i] = rms * 0.72 + flux * 0.28;
  }

  const sorted = [...rawEnergy].sort((a, b) => a - b);
  const lowRef = sorted[Math.floor(sorted.length * 0.12)] ?? 0;
  const highRef = sorted[Math.floor(sorted.length * 0.9)] ?? lowRef + 0.01;
  const span = Math.max(0.008, highRef - lowRef);

  const linearNorm = rawEnergy.map((v) => Math.max(0, Math.min(1, (v - lowRef) / span)));
  // Blend percentile rank so loudness-mastered tracks still distinguish verses, bridges, and peaks
  const indexedRanks = rawEnergy
    .map((v, i) => ({ v, i }))
    .sort((a, b) => a.v - b.v);
  const rankNorm = new Array<number>(count).fill(0.5);
  const denom = Math.max(1, count - 1);
  for (let r = 0; r < indexedRanks.length; r++) {
    rankNorm[indexedRanks[r].i] = r / denom;
  }
  const normalized = linearNorm.map((lin, i) => Math.max(0, Math.min(1, lin * 0.58 + rankNorm[i] * 0.42)));

  // Smooth over +-2 beats (~1 bar) so pacing changes smoothly with musical phrases
  return normalized.map((_, idx) => {
    let acc = 0;
    let w = 0;
    for (let k = -2; k <= 2; k++) {
      const j = idx + k;
      if (j >= 0 && j < normalized.length) {
        const weight = 3 - Math.abs(k);
        acc += normalized[j] * weight;
        w += weight;
      }
    }
    return w > 0 ? acc / w : 0.5;
  });
}

function normalizeScores01(arr: number[]): number[] {
  if (arr.length === 0) return [];
  const sorted = [...arr].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const high = sorted[Math.floor(sorted.length * 0.94)] ?? low + 0.01;
  const span = Math.max(0.005, high - low);
  return arr.map((v) => Math.max(0, Math.min(1, (v - low) / span)));
}

/**
 * Computes per-beat onset transient accent [0..1], 3-band spectral flux
 * (20–150 Hz sub-bass/kick, 150 Hz–2 kHz vocals & melody, 2–12 kHz high transients),
 * vocal prominence, composite beatStrength [0..1], and Self-Similarity Matrix structural novelty [0..1].
 */
export function computeBeatMusicalAccents(
  beatTimes: number[],
  trimStart: number,
  monoData?: Float32Array,
  sampleRate?: number
): {
  onsetAccent: number[];
  melodicNovelty: number[];
  subBassFlux: number[];
  vocalMelodyFlux: number[];
  highTransientFlux: number[];
  vocalPresence: number[];
  beatStrength: number[];
  structuralNovelty: number[];
  pitchHeight: number[];
} {
  const count = beatTimes.length;
  if (count === 0) {
    return {
      onsetAccent: [],
      melodicNovelty: [],
      subBassFlux: [],
      vocalMelodyFlux: [],
      highTransientFlux: [],
      vocalPresence: [],
      beatStrength: [],
      structuralNovelty: [],
      pitchHeight: [],
    };
  }

  if (!monoData || monoData.length === 0 || !sampleRate || sampleRate <= 0) {
    const onsetAccent = beatTimes.map((_, i) => (i % 4 === 0 ? 0.95 : i % 2 === 0 ? 0.65 : 0.35));
    const melodicNovelty = beatTimes.map((_, i) => (i % 8 === 0 ? 0.9 : i % 4 === 0 ? 0.6 : 0.25));
    const subBassFlux = beatTimes.map((_, i) => (i % 4 === 0 ? 0.9 : i % 2 === 0 ? 0.55 : 0.3));
    const vocalMelodyFlux = melodicNovelty;
    const highTransientFlux = beatTimes.map((_, i) => (i % 2 === 1 ? 0.72 : 0.45));
    const vocalPresence = beatTimes.map(() => 0.45);
    const beatStrength = onsetAccent.map((o, i) => Math.max(o, melodicNovelty[i] * 0.85));
    const structuralNovelty = beatTimes.map((_, i) => (i > 0 && i % 16 === 0 ? 0.88 : i % 8 === 0 ? 0.48 : 0.15));
    const pitchHeight = beatTimes.map(() => 0.5);
    return {
      onsetAccent,
      melodicNovelty,
      subBassFlux,
      vocalMelodyFlux,
      highTransientFlux,
      vocalPresence,
      beatStrength,
      structuralNovelty,
      pitchHeight,
    };
  }

  const ACCENT_FFT_SIZE = 2048;
  const fft = new Radix2FFT(ACCENT_FFT_SIZE);
  const slice = new Float32Array(ACCENT_FFT_SIZE);
  const mags = new Float32Array(ACCENT_FFT_SIZE >> 1);
  const transMags = new Float32Array(ACCENT_FFT_SIZE >> 1);
  const prevTransMags = new Float32Array(ACCENT_FFT_SIZE >> 1);
  const hann = new Float32Array(ACCENT_FFT_SIZE);
  for (let i = 0; i < ACCENT_FFT_SIZE; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (ACCENT_FFT_SIZE - 1)));
  }

  const BANDS = 24;
  const CHROMA = 12;
  const minFreq = 55;
  const maxFreq = Math.min(8000, sampleRate * 0.45);
  const logMin = Math.log(minFreq);
  const logMax = Math.log(Math.max(minFreq * 2, maxFreq));
  const binHz = sampleRate / ACCENT_FFT_SIZE;
  const maxChromaFreq = Math.min(2800, sampleRate * 0.42);
  const minChromaBin = Math.max(1, Math.floor(95 / binHz));
  const maxChromaBin = Math.min(mags.length - 1, Math.ceil(maxChromaFreq / binHz));
  const leadLoBin = Math.max(1, Math.floor(170 / binHz));
  const leadHiBin = Math.min(mags.length - 1, Math.ceil(Math.min(2200, sampleRate * 0.4) / binHz));

  // Explicit 3-band bin boundaries: 20-150 Hz (kick/sub), 150-2000 Hz (vocals/melody), 2000-12000 Hz (snare/hats)
  const subLo = Math.max(1, Math.floor(20 / binHz));
  const subHi = Math.min(mags.length - 1, Math.ceil(150 / binHz));
  const vocLo = Math.max(subHi + 1, Math.floor(150 / binHz));
  const vocHi = Math.min(mags.length - 1, Math.ceil(2000 / binHz));
  const hiLo = Math.max(vocHi + 1, Math.floor(2000 / binHz));
  const hiHi = Math.min(mags.length - 1, Math.ceil(Math.min(12000, sampleRate * 0.46) / binHz));

  const bodyMagsA = new Float32Array(ACCENT_FFT_SIZE >> 1);
  const bodyMagsB = new Float32Array(ACCENT_FFT_SIZE >> 1);
  const tonalMags = new Float32Array(ACCENT_FFT_SIZE >> 1);
  const prevTonalMags = new Float32Array(ACCENT_FFT_SIZE >> 1);

  const beatSpectra: Float32Array[] = new Array(count);
  const beatChromas: Float32Array[] = new Array(count);
  const leadSemi = new Array<number>(count).fill(0);
  const leadConf = new Array<number>(count).fill(0);
  const rawOnset = new Array<number>(count).fill(0);
  const rawSpecMel = new Array<number>(count).fill(0);
  const rawChromaStep = new Array<number>(count).fill(0);
  const rawLeadJump = new Array<number>(count).fill(0);
  const rawSubFlux = new Array<number>(count).fill(0);
  const rawVocalFlux = new Array<number>(count).fill(0);
  const rawHighFlux = new Array<number>(count).fill(0);
  const rawVocalPresence = new Array<number>(count).fill(0);
  const rawBeatStrength = new Array<number>(count).fill(0);
  const rawPitchHeight = new Array<number>(count).fill(0);
  const centLoBin = Math.max(1, Math.floor(150 / binHz));
  const centHiBin = Math.min(mags.length - 1, Math.ceil(Math.min(4800, sampleRate * 0.44) / binHz));
  const totalSamples = monoData.length;

  const sampleWindowedFft = (centerTimeSec: number, out: Float32Array) => {
    const start = Math.max(0, Math.floor(centerTimeSec * sampleRate) - (ACCENT_FFT_SIZE >> 1));
    for (let k = 0; k < ACCENT_FFT_SIZE; k++) {
      const idx = start + k;
      slice[k] = (idx < totalSamples ? monoData[idx] : 0) * hann[k];
    }
    fft.computeMagnitudes(slice, out);
  };

  for (let i = 0; i < count; i++) {
    const bt = beatTimes[i];
    const centerSample = Math.max(0, Math.min(totalSamples - 1, Math.floor((trimStart + bt) * sampleRate)));

    // 1. Transient RMS jump across beat onset (±30ms pre vs post)
    const winSamp = Math.max(64, Math.floor(sampleRate * 0.03));
    const pre0 = Math.max(0, centerSample - winSamp);
    const post1 = Math.min(totalSamples, centerSample + winSamp);
    let preSq = 0;
    for (let s = pre0; s < centerSample; s++) preSq += monoData[s] * monoData[s];
    let postSq = 0;
    for (let s = centerSample; s < post1; s++) postSq += monoData[s] * monoData[s];
    const preRms = Math.sqrt(preSq / Math.max(1, centerSample - pre0));
    const postRms = Math.sqrt(postSq / Math.max(1, post1 - centerSample));
    const rmsJump = Math.max(0, postRms - preRms * 0.8);
    rawOnset[i] = rmsJump + postRms * 0.35;

    // 1b. Transient FFT centered slightly past attack (+18ms) for percussion/transient flux
    sampleWindowedFft(trimStart + bt + 0.018, transMags);

    let subF = 0;
    let transVocF = 0;
    let hiF = 0;
    let subE = 0;
    let vocE = 0;
    let hiE = 0;
    for (let k = subLo; k <= subHi; k++) {
      const m = Math.log1p(10 * transMags[k]);
      subE += m;
      if (i > 0) subF += Math.max(0, m - prevTransMags[k]);
    }
    for (let k = vocLo; k <= vocHi; k++) {
      const m = Math.log1p(10 * transMags[k]);
      vocE += m;
      if (i > 0) transVocF += Math.max(0, m - prevTransMags[k]);
    }
    for (let k = hiLo; k <= hiHi; k++) {
      const m = Math.log1p(10 * transMags[k]);
      hiE += m;
      if (i > 0) hiF += Math.max(0, m - prevTransMags[k]);
    }
    for (let k = 0; k < transMags.length; k++) {
      prevTransMags[k] = Math.log1p(10 * transMags[k]);
    }

    const subMeanF = subF / Math.max(1, subHi - subLo + 1);
    const transVocMeanF = transVocF / Math.max(1, vocHi - vocLo + 1);
    const hiMeanF = hiF / Math.max(1, hiHi - hiLo + 1);
    const subMeanE = subE / Math.max(1, subHi - subLo + 1);
    const vocMeanE = vocE / Math.max(1, vocHi - vocLo + 1);
    const hiMeanE = hiE / Math.max(1, hiHi - hiLo + 1);

    rawSubFlux[i] = subMeanF * 0.65 + subMeanE * 0.35;
    rawHighFlux[i] = hiMeanF * 0.75 + hiMeanE * 0.25;
    rawVocalPresence[i] = vocMeanE / Math.max(0.05, subMeanE * 0.45 + vocMeanE + hiMeanE * 0.65);

    // 2. Dual-window harmonic spectrum inside beat body (avoids transient drum smear & vibrato dips)
    const segNext = i + 1 < count ? beatTimes[i + 1] : bt + 0.5;
    const beatDur = Math.max(0.16, segNext - bt);
    const bodyT1 = trimStart + bt + Math.min(0.14, Math.max(0.04, beatDur * 0.28));
    const bodyT2 = trimStart + bt + Math.min(0.32, Math.max(0.09, beatDur * 0.56));
    sampleWindowedFft(bodyT1, bodyMagsA);
    sampleWindowedFft(bodyT2, bodyMagsB);
    for (let k = 0; k < mags.length; k++) {
      mags[k] = bodyMagsA[k] * 0.58 + bodyMagsB[k] * 0.42;
    }

    // Suppress broadband drum/noise floor via local 5-bin prominence so pitched harmonics dominate
    let tonalVocEnergy = 0;
    let tonalVocFlux = 0;
    let leadPeakVal = 0;
    let leadPeakBin = leadLoBin;
    let leadMeanSum = 0;
    let leadCount = 0;
    for (let k = minChromaBin; k <= Math.min(maxChromaBin, vocHi); k++) {
      const k0 = Math.max(1, k - 3);
      const k1 = Math.min(mags.length - 1, k + 3);
      let nbSum = 0;
      let nbN = 0;
      for (let j = k0; j <= k1; j++) {
        if (Math.abs(j - k) >= 2) {
          nbSum += mags[j];
          nbN++;
        }
      }
      const floor = nbN > 0 ? nbSum / nbN : 0;
      const prominence = Math.max(0, mags[k] - floor * 0.85);
      // Keep gentle blend of absolute magnitude so dense chords retain harmonic energy
      const tonal = prominence * 0.8 + mags[k] * 0.2;
      tonalMags[k] = tonal;
      if (k >= vocLo && k <= vocHi) {
        const logT = Math.log1p(12 * tonal);
        tonalVocEnergy += logT;
        if (i > 0) tonalVocFlux += Math.max(0, logT - prevTonalMags[k]);
      }
      if (k >= leadLoBin && k <= leadHiBin) {
        leadMeanSum += mags[k];
        leadCount++;
        const vocFocus = k * binHz >= 220 && k * binHz <= 1650 ? 1.2 : 0.9;
        const score = prominence * vocFocus;
        if (score > leadPeakVal) {
          leadPeakVal = score;
          leadPeakBin = k;
        }
      }
    }
    for (let k = vocLo; k <= vocHi; k++) {
      prevTonalMags[k] = Math.log1p(12 * tonalMags[k]);
    }
    const leadMean = leadCount > 0 ? leadMeanSum / leadCount : 0;
    if (leadPeakVal > 0 && leadMean > 1e-6) {
      // Parabolic interpolation around peak bin for sub-bin pitch accuracy
      const pL = mags[Math.max(1, leadPeakBin - 1)];
      const pC = mags[leadPeakBin];
      const pR = mags[Math.min(mags.length - 1, leadPeakBin + 1)];
      const denom = pL - 2 * pC + pR;
      const delta = Math.abs(denom) > 1e-6 ? Math.max(-0.5, Math.min(0.5, (0.5 * (pL - pR)) / denom)) : 0;
      const peakFreq = Math.max(55, (leadPeakBin + delta) * binHz);
      leadSemi[i] = 12 * Math.log2(peakFreq / 440);
      leadConf[i] = Math.max(0, Math.min(1, (leadPeakVal / (leadMean * 3.2))));
    }

    // Log-frequency spectral centroid (150-4800 Hz) + confident lead register catches rising tones & key lifts
    let centLogNum = 0;
    let centDen = 1e-6;
    for (let k = centLoBin; k <= centHiBin; k++) {
      const m = mags[k];
      if (m <= 1e-6) continue;
      const w = m * m;
      centLogNum += Math.log2(Math.max(55, k * binHz)) * w;
      centDen += w;
    }
    const specCentroidOct = centLogNum / centDen; // ~7.2 (150 Hz) .. ~12.2 (4800 Hz)
    const specCentNorm = Math.max(0, Math.min(1, (specCentroidOct - 7.3) / 4.2));
    const leadOctNorm = Math.max(0, Math.min(1, (leadSemi[i] + 15) / 36));
    const leadWeight = Math.min(0.55, Math.max(0, leadConf[i] * 0.55));
    rawPitchHeight[i] = specCentNorm * (1 - leadWeight) + leadOctNorm * leadWeight;

    const tonalVocMeanE = tonalVocEnergy / Math.max(1, vocHi - vocLo + 1);
    const tonalVocMeanF = tonalVocFlux / Math.max(1, vocHi - vocLo + 1);
    // Decoupled vocal/melody flux: tonal body change dominates over broadband snare attacks
    rawVocalFlux[i] = tonalVocMeanF * 0.78 + tonalVocMeanE * 0.22;

    const bands = new Float32Array(BANDS);
    let norm = 1e-6;
    for (let b = 0; b < BANDS; b++) {
      const f0 = Math.exp(logMin + ((logMax - logMin) * b) / BANDS);
      const f1 = Math.exp(logMin + ((logMax - logMin) * (b + 1)) / BANDS);
      const k0 = Math.max(1, Math.floor(f0 / binHz));
      const k1 = Math.min(mags.length - 1, Math.max(k0, Math.ceil(f1 / binHz)));
      let sum = 0;
      for (let k = k0; k <= k1; k++) sum += mags[k];
      const val = Math.log1p(12 * (sum / Math.max(1, k1 - k0 + 1)));
      bands[b] = val;
      norm += val * val;
    }
    const invNorm = 1 / Math.sqrt(norm);
    for (let b = 0; b < BANDS; b++) bands[b] *= invNorm;
    beatSpectra[i] = bands;

    // 12-semitone tonal Pitch-Class Chroma with soft Gaussian projection (vibrato-resilient)
    const chroma = new Float32Array(CHROMA);
    for (let k = minChromaBin; k <= maxChromaBin; k++) {
      const freq = k * binHz;
      if (freq <= 0) continue;
      const semitoneFloat = 12 * Math.log2(freq / 440);
      const nearest = Math.round(semitoneFloat);
      const frac = semitoneFloat - nearest;
      const basePc = ((nearest % 12) + 12) % 12;
      const nextPc = frac >= 0 ? (basePc + 1) % 12 : (basePc + 11) % 12;
      const wMain = Math.exp(-0.5 * (frac / 0.34) * (frac / 0.34));
      const wAdj = Math.exp(-0.5 * ((1 - Math.abs(frac)) / 0.34) * ((1 - Math.abs(frac)) / 0.34));
      const wSum = wMain + wAdj;
      const vocalWeight = freq >= 190 && freq <= 1900 ? 1.5 : freq >= 120 && freq <= 2400 ? 1.0 : 0.65;
      const magWeighted = (k <= vocHi ? tonalMags[k] : mags[k] * 0.65) * vocalWeight;
      chroma[basePc] += magWeighted * (wMain / wSum);
      chroma[nextPc] += magWeighted * (wAdj / wSum);
    }
    let cNorm = 1e-6;
    for (let c = 0; c < CHROMA; c++) cNorm += chroma[c] * chroma[c];
    const invCNorm = 1 / Math.sqrt(cNorm);
    for (let c = 0; c < CHROMA; c++) chroma[c] *= invCNorm;
    beatChromas[i] = chroma;

    if (i > 0) {
      const prev = beatSpectra[i - 1];
      let cos = 0;
      let melodicShift = 0;
      for (let b = 0; b < BANDS; b++) {
        cos += bands[b] * prev[b];
        const w = b >= 5 && b <= 19 ? 1.45 : 0.55;
        melodicShift += Math.abs(bands[b] - prev[b]) * w;
      }
      const prevChroma = beatChromas[i - 1];
      let chromaCos = 0;
      for (let c = 0; c < CHROMA; c++) {
        chromaCos += chroma[c] * prevChroma[c];
      }
      rawSpecMel[i] = Math.max(0, 1 - cos) * 0.6 + melodicShift * 0.4;
      rawChromaStep[i] = Math.max(0, 1 - chromaCos);

      // Lead-melody pitch contour jump (catches note leaps even over a sustained chord pad!)
      const pairConf = Math.sqrt(Math.max(0, leadConf[i] * leadConf[i - 1]));
      if (pairConf >= 0.2) {
        const semiDelta = Math.abs(leadSemi[i] - leadSemi[i - 1]);
        if (semiDelta >= 0.75) {
          // Ignore tiny vibrato; emphasize real musical intervals (whole step .. octave)
          const intervalScore = Math.min(1, semiDelta / 7);
          rawLeadJump[i] = intervalScore * (0.45 + pairConf * 0.55);
        }
      }
    }

    rawBeatStrength[i] =
      rmsJump * 1.15 +
      rawSubFlux[i] * 0.42 +
      transVocMeanF * 0.28 +
      rawHighFlux[i] * 0.3;
  }

  // 2b. Multi-beat harmonic phrase change (trailing 3 beats vs leading 3 beats)
  // Highlights genuine chord progressions and melodic bar entrances above single-beat noise.
  const rawMelody = new Array<number>(count).fill(0);
  const trailAvg = new Float32Array(CHROMA);
  const leadAvg = new Float32Array(CHROMA);
  for (let i = 0; i < count; i++) {
    let phraseChromaChange = rawChromaStep[i];
    if (i >= 1 && count >= 4) {
      trailAvg.fill(0);
      leadAvg.fill(0);
      const tStart = Math.max(0, i - 3);
      const lEnd = Math.min(count, i + 3);
      let tN = 0;
      let lN = 0;
      for (let j = tStart; j < i; j++) {
        const ch = beatChromas[j];
        for (let c = 0; c < CHROMA; c++) trailAvg[c] += ch[c];
        tN++;
      }
      for (let j = i; j < lEnd; j++) {
        const ch = beatChromas[j];
        for (let c = 0; c < CHROMA; c++) leadAvg[c] += ch[c];
        lN++;
      }
      if (tN > 0 && lN > 0) {
        let dot = 0;
        let nt = 1e-6;
        let nl = 1e-6;
        for (let c = 0; c < CHROMA; c++) {
          dot += trailAvg[c] * leadAvg[c];
          nt += trailAvg[c] * trailAvg[c];
          nl += leadAvg[c] * leadAvg[c];
        }
        phraseChromaChange = Math.max(0, 1 - dot / Math.sqrt(nt * nl));
      }
    }
    rawMelody[i] =
      rawChromaStep[i] * 0.30 +
      phraseChromaChange * 0.30 +
      rawLeadJump[i] * 0.22 +
      rawSpecMel[i] * 0.18;
  }

  // 3. Self-Similarity Matrix (SSM) Checkerboard Novelty for Arrangement Boundaries
  const rawStructural = new Array<number>(count).fill(0);
  if (count >= 8) {
    const halfW = Math.min(8, Math.max(3, Math.floor(count / 10)));
    const simAt = (a: number, b: number): number => {
      if (a < 0 || b < 0 || a >= count || b >= count) return 0;
      const sA = beatSpectra[a];
      const sB = beatSpectra[b];
      const cA = beatChromas[a];
      const cB = beatChromas[b];
      let sCos = 0;
      for (let k = 0; k < BANDS; k++) sCos += sA[k] * sB[k];
      let cCos = 0;
      for (let k = 0; k < CHROMA; k++) cCos += cA[k] * cB[k];
      return sCos * 0.54 + cCos * 0.46;
    };

    for (let i = halfW; i < count - halfW; i++) {
      let withinSum = 0;
      let crossSum = 0;
      let wWithin = 0;
      let wCross = 0;
      for (let u = -halfW; u < halfW; u++) {
        const gu = Math.exp(-0.5 * (u / (halfW * 0.55)) * (u / (halfW * 0.55)));
        for (let v = -halfW; v < halfW; v++) {
          const gv = Math.exp(-0.5 * (v / (halfW * 0.55)) * (v / (halfW * 0.55)));
          const w = gu * gv;
          const s = simAt(i + u, i + v);
          if ((u < 0 && v < 0) || (u >= 0 && v >= 0)) {
            withinSum += s * w;
            wWithin += w;
          } else {
            crossSum += s * w;
            wCross += w;
          }
        }
      }
      const novelty = Math.max(
        0,
        (withinSum / Math.max(1e-4, wWithin)) - (crossSum / Math.max(1e-4, wCross))
      );
      rawStructural[i] = novelty;
    }
  }

  const normPitch = normalizeScores01(rawPitchHeight);
  const smoothPitch = normPitch.map((_, idx) => {
    let acc = 0;
    let w = 0;
    for (let k = -1; k <= 1; k++) {
      const j = idx + k;
      if (j >= 0 && j < normPitch.length) {
        const wt = k === 0 ? 2 : 1;
        acc += normPitch[j] * wt;
        w += wt;
      }
    }
    return w > 0 ? acc / w : 0.5;
  });

  return {
    onsetAccent: normalizeScores01(rawOnset),
    melodicNovelty: normalizeScores01(rawMelody),
    subBassFlux: normalizeScores01(rawSubFlux),
    vocalMelodyFlux: normalizeScores01(rawVocalFlux),
    highTransientFlux: normalizeScores01(rawHighFlux),
    vocalPresence: normalizeScores01(rawVocalPresence),
    beatStrength: normalizeScores01(rawBeatStrength),
    structuralNovelty: normalizeScores01(rawStructural),
    pitchHeight: smoothPitch,
  };
}

export function subtractUsedIntervals(
  baseRange: [number, number],
  used: Array<[number, number]>,
  minLen: number
): Array<[number, number]> {
  let ranges: Array<[number, number]> = [baseRange];
  for (const [us, ue] of used) {
    const next: Array<[number, number]> = [];
    for (const [rs, re] of ranges) {
      if (ue <= rs + 0.02 || us >= re - 0.02) {
        next.push([rs, re]);
      } else {
        if (us - rs >= minLen) next.push([rs, us]);
        if (re - ue >= minLen) next.push([ue, re]);
      }
    }
    ranges = next;
  }
  return ranges;
}

/**
 * Analyzes musical macro-structure along aligned beats: detects quiet intros,
 * no-beat ambient/breakdown/vocal pockets ('beatless'), rising crescendos ('buildup'),
 * high-impact drop/chorus sections ('drop'), steady grooves ('verse'), and soft endings ('outro').
 * Uses short-window RMS, 3-band spectral flux (incl. vocals/melody), and SSM structural novelty.
 */
export function analyzeMusicalStructure(
  beatTimes: number[],
  trimStart: number,
  targetLimit: number,
  monoData?: Float32Array,
  sampleRate?: number,
  barAnchorIdx = 0
): TrackStructureAnalysis {
  const count = beatTimes.length;
  const empty: TrackStructureAnalysis = {
    beatSections: [],
    segments: [],
    phraseEnergy: [],
    onsetAccent: [],
    melodicNovelty: [],
    rhythmicPulse: [],
    subBassDrive: [],
    energySlope: [],
    dropImpactBeats: [],
    beatlessMelodicCues: [],
    beatStrength: [],
    subBassFlux: [],
    vocalMelodyFlux: [],
    highTransientFlux: [],
    vocalPresence: [],
    structuralNovelty: [],
    shortRmsEnvelope: [],
    shortRmsStepSec: 0.03,
    smoothedEnergyCurve: [],
    pitchHeight: [],
    pitchSlope: [],
    eventDensity: [],
    densitySlope: [],
    intensityCurve: [],
  };
  if (count === 0) return empty;

  const phraseEnergy = computePhraseEnergyCurve(
    beatTimes,
    trimStart,
    targetLimit,
    monoData,
    sampleRate
  );
  const {
    onsetAccent,
    melodicNovelty,
    subBassFlux,
    vocalMelodyFlux,
    highTransientFlux,
    vocalPresence,
    beatStrength,
    structuralNovelty,
    pitchHeight,
  } = computeBeatMusicalAccents(beatTimes, trimStart, monoData, sampleRate);

  // Short-window RMS (~30ms resolution) & ~1.5s smoothed energy envelope
  const shortRmsStepSec = 0.03;
  const envFrames = Math.max(8, Math.min(18000, Math.ceil(Math.max(0.5, targetLimit) / shortRmsStepSec)));
  const shortRmsEnvelope = new Array<number>(envFrames).fill(0.45);
  const smoothedEnergyCurve = new Array<number>(envFrames).fill(0.45);

  const rhythmicPulse = new Array<number>(count).fill(0.5);
  const subBassDrive = new Array<number>(count).fill(0.5);
  const hasAudioSignal = Boolean(monoData && monoData.length > 0 && sampleRate && sampleRate > 0);

  if (hasAudioSignal && monoData && sampleRate) {
    const totalSamples = monoData.length;
    const rawShortRms = new Array<number>(envFrames).fill(0);
    const frameWin = Math.max(32, Math.floor(sampleRate * shortRmsStepSec));
    for (let f = 0; f < envFrames; f++) {
      const s0 = Math.max(0, Math.min(totalSamples - 1, Math.floor((trimStart + f * shortRmsStepSec) * sampleRate)));
      const s1 = Math.min(totalSamples, s0 + frameWin);
      const stride = Math.max(1, Math.floor((s1 - s0) / 48));
      let sq = 0;
      let n = 0;
      for (let s = s0; s < s1; s += stride) {
        const v = monoData[s];
        sq += v * v;
        n++;
      }
      rawShortRms[f] = Math.sqrt(sq / Math.max(1, n));
    }
    const normShort = normalizeScores01(rawShortRms);
    for (let f = 0; f < envFrames; f++) shortRmsEnvelope[f] = normShort[f];
    const smoothRad = Math.max(4, Math.round(0.75 / shortRmsStepSec)); // +-0.75s = 1.5s window
    for (let f = 0; f < envFrames; f++) {
      let acc = 0;
      let w = 0;
      const a0 = Math.max(0, f - smoothRad);
      const a1 = Math.min(envFrames - 1, f + smoothRad);
      for (let k = a0; k <= a1; k++) {
        acc += normShort[k];
        w++;
      }
      smoothedEnergyCurve[f] = w > 0 ? acc / w : 0.45;
    }

    const rawPulse = new Array<number>(count).fill(0);
    const rawSub = new Array<number>(count).fill(0);
    const lowAlpha = Math.min(0.45, Math.max(0.03, (2 * Math.PI * 145) / sampleRate));

    for (let i = 0; i < count; i++) {
      const bt = beatTimes[i];
      const nextBt =
        i + 1 < count
          ? beatTimes[i + 1]
          : bt + (i > 0 ? beatTimes[i] - beatTimes[i - 1] : 0.5);
      const sBeat = Math.max(0, Math.min(totalSamples - 1, Math.floor((trimStart + bt) * sampleRate)));
      const sPre0 = Math.max(0, sBeat - Math.floor(sampleRate * 0.02));
      const sPost1 = Math.min(totalSamples, sBeat + Math.floor(sampleRate * 0.065));
      const sBody0 = Math.min(totalSamples - 1, sBeat + Math.floor(sampleRate * 0.095));
      const sBody1 = Math.max(
        sBody0 + 1,
        Math.min(totalSamples, Math.floor((trimStart + nextBt) * sampleRate) - Math.floor(sampleRate * 0.02))
      );

      let atkSq = 0;
      let atkN = 0;
      let lp = 0;
      let lpSq = 0;
      const stepA = Math.max(1, Math.floor((sPost1 - sPre0) / 140));
      for (let s = sPre0; s < sPost1; s += stepA) {
        const v = monoData[s];
        atkSq += v * v;
        lp += lowAlpha * (v - lp);
        lpSq += lp * lp;
        atkN++;
      }

      let bodySq = 0;
      let bodyN = 0;
      const stepB = Math.max(1, Math.floor((sBody1 - sBody0) / 140));
      for (let s = sBody0; s < sBody1; s += stepB) {
        const v = monoData[s];
        bodySq += v * v;
        bodyN++;
      }

      const atkRms = Math.sqrt(atkSq / Math.max(1, atkN));
      const bodyRms = Math.sqrt(bodySq / Math.max(1, bodyN));
      const ratio = atkRms / Math.max(0.008, bodyRms);
      rawPulse[i] =
        atkRms * 0.45 +
        Math.max(0, ratio - 0.85) * 0.14 +
        (onsetAccent[i] ?? 0) * 0.21 +
        (subBassFlux[i] ?? 0) * 0.12 +
        (highTransientFlux[i] ?? 0) * 0.08;
      rawSub[i] = Math.sqrt(lpSq / Math.max(1, atkN));
    }

    const normPulse = normalizeScores01(rawPulse);
    const normSub = normalizeScores01(rawSub);
    for (let i = 0; i < count; i++) {
      let accP = 0;
      let accS = 0;
      let w = 0;
      for (let k = -1; k <= 1; k++) {
        const j = i + k;
        if (j >= 0 && j < count) {
          const wt = k === 0 ? 2 : 1;
          accP += normPulse[j] * wt;
          accS += normSub[j] * wt;
          w += wt;
        }
      }
      rhythmicPulse[i] = w > 0 ? accP / w : 0.5;
      subBassDrive[i] = w > 0 ? accS / w : 0.5;
    }
  } else {
    for (let f = 0; f < envFrames; f++) {
      const t = f * shortRmsStepSec;
      const bIdx = Math.min(count - 1, Math.floor((t / Math.max(0.5, targetLimit)) * count));
      const e = phraseEnergy[bIdx] ?? 0.5;
      shortRmsEnvelope[f] = e;
      smoothedEnergyCurve[f] = e;
    }
    for (let i = 0; i < count; i++) {
      const e = phraseEnergy[i] ?? 0.5;
      rhythmicPulse[i] = Math.max(0.15, Math.min(0.95, e * 0.85 + (((i - barAnchorIdx) % 4 + 4) % 4 === 0 ? 0.15 : 0)));
      subBassDrive[i] = e;
    }
  }

  // Sub-beat event density (catches 8th->16th note accelerations, rolls & epic ostinatos inside a fixed BPM grid)
  const eventDensity = new Array<number>(count).fill(0.5);
  if (hasAudioSignal && monoData && sampleRate) {
    const totalSamples = monoData.length;
    const rawDensity = new Array<number>(count).fill(0);
    const subWinSec = 0.035;
    for (let i = 0; i < count; i++) {
      const bt = beatTimes[i];
      const nextBt =
        i + 1 < count
          ? beatTimes[i + 1]
          : bt + (i > 0 ? beatTimes[i] - beatTimes[i - 1] : 0.5);
      const bDur = Math.max(0.16, nextBt - bt);
      const subCount = Math.max(4, Math.min(20, Math.round(bDur / subWinSec)));
      const subRms = new Float32Array(subCount);
      let meanRms = 0;
      for (let sub = 0; sub < subCount; sub++) {
        const t0 = trimStart + bt + (bDur * sub) / subCount;
        const t1 = trimStart + bt + (bDur * (sub + 1)) / subCount;
        const s0 = Math.max(0, Math.min(totalSamples - 1, Math.floor(t0 * sampleRate)));
        const s1 = Math.max(s0 + 1, Math.min(totalSamples, Math.floor(t1 * sampleRate)));
        const stride = Math.max(1, Math.floor((s1 - s0) / 36));
        let sq = 0;
        let n = 0;
        for (let s = s0; s < s1; s += stride) {
          const v = monoData[s];
          sq += v * v;
          n++;
        }
        const r = Math.sqrt(sq / Math.max(1, n));
        subRms[sub] = r;
        meanRms += r;
      }
      meanRms /= subCount;
      let posFlux = 0;
      let spikes = 0;
      for (let sub = 1; sub < subCount; sub++) {
        const diff = subRms[sub] - subRms[sub - 1];
        if (diff > 0) {
          posFlux += diff;
          if (diff > Math.max(0.022, meanRms * 0.32)) {
            spikes++;
          }
        }
      }
      const normFlux = posFlux / Math.max(0.03, meanRms * 0.9 + 0.04);
      const eWeight = 0.25 + 0.75 * (phraseEnergy[i] ?? 0.5);
      // Include beat attack pulse lightly so dense kick drops never collapse to 0 density
      rawDensity[i] =
        ((spikes / Math.max(1, bDur)) * 0.5 + normFlux * 0.35 + (rhythmicPulse[i] ?? 0) * 0.35) *
        eWeight;
    }
    const normDens = normalizeScores01(rawDensity);
    for (let i = 0; i < count; i++) {
      let acc = 0;
      let w = 0;
      for (let k = -1; k <= 1; k++) {
        const j = i + k;
        if (j >= 0 && j < count) {
          const wt = k === 0 ? 2 : 1;
          acc += normDens[j] * wt;
          w += wt;
        }
      }
      eventDensity[i] = w > 0 ? acc / w : 0.5;
    }
  } else {
    for (let i = 0; i < count; i++) {
      eventDensity[i] = phraseEnergy[i] ?? 0.5;
    }
  }

  // Per-beat smoothed energy, pitch-height & density slopes (blend local +/-3 with macro +/-7 for epic builds)
  const energySlope = new Array<number>(count).fill(0);
  const pitchSlope = new Array<number>(count).fill(0);
  const densitySlope = new Array<number>(count).fill(0);
  const intensityCurve = new Array<number>(count).fill(0.5);

  const avgWindow = (arr: number[], a: number, b: number): number => {
    const lo = Math.max(0, a);
    const hi = Math.min(arr.length - 1, b);
    if (hi < lo) return 0.5;
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += arr[k] ?? 0.5;
    return sum / (hi - lo + 1);
  };

  for (let i = 0; i < count; i++) {
    const back = Math.max(0, i - 3);
    const fwd = Math.min(count - 1, i + 3);
    const span = Math.max(1, fwd - back);
    const localESlope = ((phraseEnergy[fwd] ?? 0.5) - (phraseEnergy[back] ?? 0.5)) / span;
    const mBack = Math.max(0, i - 7);
    const mFwd = Math.min(count - 1, i + 7);
    const mSpan = Math.max(1, mFwd - mBack);
    const macroESlope = ((phraseEnergy[mFwd] ?? 0.5) - (phraseEnergy[mBack] ?? 0.5)) / mSpan;
    energySlope[i] = localESlope * 0.6 + macroESlope * 0.4;

    if (hasAudioSignal) {
      const pTrail = avgWindow(pitchHeight, i - 6, Math.max(0, i - 1));
      const pLead = avgWindow(pitchHeight, i, i + 6);
      pitchSlope[i] = Math.max(-1, Math.min(1, pLead - pTrail));

      const dTrail = avgWindow(eventDensity, i - 5, Math.max(0, i - 1));
      const dLead = avgWindow(eventDensity, i, i + 5);
      densitySlope[i] = Math.max(-1, Math.min(1, dLead - dTrail));

      intensityCurve[i] = Math.max(
        0,
        Math.min(
          1,
          (phraseEnergy[i] ?? 0.5) * 0.40 +
            (rhythmicPulse[i] ?? 0.5) * 0.22 +
            (eventDensity[i] ?? 0.5) * 0.20 +
            (pitchHeight[i] ?? 0.5) * 0.18
        )
      );
    } else {
      intensityCurve[i] = phraseEnergy[i] ?? 0.5;
    }
  }

  // Raw per-beat label classification
  const totalDur = Math.max(1, beatTimes[count - 1] - beatTimes[0]);
  const isShort = totalDur < 26;
  const rawSections: MusicalSectionType[] = new Array(count).fill('verse');

  for (let i = 0; i < count; i++) {
    const bt = beatTimes[i];
    const progress = (bt - beatTimes[0]) / totalDur;
    const e = phraseEnergy[i] ?? 0.5;
    const pulse = rhythmicPulse[i] ?? 0.5;
    const bass = subBassDrive[i] ?? 0.5;
    const voc = vocalPresence[i] ?? 0.35;
    const slope = energySlope[i] ?? 0;
    const pHeight = pitchHeight[i] ?? 0.5;
    const pSlope = pitchSlope[i] ?? 0;
    const dens = eventDensity[i] ?? 0.5;
    const dSlope = densitySlope[i] ?? 0;
    const inten = intensityCurve[i] ?? e;
    const fwdIdx = Math.min(count - 1, i + (isShort ? 3 : 6));
    const fwdEnergy = phraseEnergy[fwdIdx] ?? e;
    const fwdPulse = rhythmicPulse[fwdIdx] ?? pulse;
    const fwdInten = intensityCurve[fwdIdx] ?? inten;

    const isRisingEpicBuild =
      hasAudioSignal &&
      e < 0.80 &&
      ((pSlope >= 0.08 && dSlope >= 0.08 && (fwdEnergy >= 0.46 || fwdInten - inten >= 0.08)) ||
        (dSlope >= 0.14 && fwdEnergy >= 0.48 && (fwdInten >= 0.50 || pSlope >= 0.04)) ||
        (slope >= 0.022 && fwdEnergy >= 0.54 && fwdPulse >= 0.45 && fwdInten - inten >= 0.12));

    if (progress <= (isShort ? 0.24 : 0.16) && e < 0.56 && (pulse < 0.55 || e < 0.42)) {
      rawSections[i] = 'intro';
    } else if (progress >= (isShort ? 0.76 : 0.84) && e < 0.54 && slope <= 0.01) {
      rawSections[i] = 'outro';
    } else if (
      hasAudioSignal &&
      ((pulse < 0.24 && bass < 0.34) ||
        (e < 0.26 && pulse < 0.35) ||
        (voc >= 0.72 && bass < 0.28 && pulse < 0.32 && pSlope < 0.09))
    ) {
      // Quiet, lyrical/beatless breakdown, or ambient vocal pocket
      rawSections[i] = 'beatless';
    } else if (
      isRisingEpicBuild ||
      (((slope >= 0.030 && fwdEnergy - e >= 0.13 && fwdEnergy >= 0.56 && e < 0.78) ||
        (slope >= 0.018 && fwdPulse - pulse >= 0.38 && pulse < 0.46)) &&
        fwdPulse >= 0.50)
    ) {
      rawSections[i] = 'buildup';
    } else if (
      (e >= 0.68 && (pulse >= 0.32 || !hasAudioSignal)) ||
      (e >= 0.58 && (pulse >= 0.45 || !hasAudioSignal)) ||
      (pulse >= 0.62 && bass >= 0.55) ||
      (pulse >= 0.72 && bass >= 0.42) ||
      (hasAudioSignal && e >= 0.62 && pHeight >= 0.68 && dens >= 0.56 && slope <= 0.025)
    ) {
      rawSections[i] = 'drop';
    } else if (!hasAudioSignal && e < 0.35) {
      rawSections[i] = progress < 0.3 ? 'intro' : progress > 0.7 ? 'outro' : 'beatless';
    } else {
      rawSections[i] = 'verse';
    }
  }

  // Smoothing hysteresis with SSM boundary preservation so sections align to structural shifts cleanly
  const beatSections: MusicalSectionType[] = [...rawSections];
  const radius = isShort ? 1 : 2;
  for (let i = 0; i < count; i++) {
    const counts = new Map<MusicalSectionType, number>();
    for (let k = -radius; k <= radius; k++) {
      const j = i + k;
      if (j >= 0 && j < count) {
        const label = rawSections[j];
        counts.set(label, (counts.get(label) ?? 0) + (k === 0 ? 1.5 : 1));
      }
    }
    let bestLabel = rawSections[i];
    let bestW = -1;
    counts.forEach((w, lbl) => {
      if (w > bestW) {
        bestW = w;
        bestLabel = lbl;
      }
    });
    beatSections[i] = bestLabel;
  }

  // Enforce minimum dwell run length (>= 8 beats / 2 bars on full tracks for micro-verses,
  // while keeping genuine >= 4-beat buildup crescendos and truly silent beatless pockets intact).
  const minRunBeats = isShort ? 2 : totalDur >= 45 ? 8 : 4;
  let runStart = 0;
  while (runStart < count) {
    let runEnd = runStart + 1;
    while (runEnd < count && beatSections[runEnd] === beatSections[runStart]) {
      runEnd++;
    }
    const runLen = runEnd - runStart;
    if (runLen < minRunBeats && runStart > 0 && runEnd < count) {
      const prevType = beatSections[runStart - 1];
      const nextType = beatSections[runEnd];
      let runAvgE = 0;
      for (let k = runStart; k < runEnd; k++) runAvgE += phraseEnergy[k] ?? 0.5;
      runAvgE /= Math.max(1, runLen);
      const keepBuildup = beatSections[runStart] === 'buildup' && runLen >= 4;
      const keepBeatless =
        beatSections[runStart] === 'beatless' &&
        !(prevType === 'outro' && nextType === 'outro') &&
        (runAvgE < 0.14 || runLen >= (totalDur >= 45 ? 6 : 3));
      const replacement =
        keepBuildup || keepBeatless
          ? beatSections[runStart]
          : prevType === 'drop' || nextType === 'drop'
            ? 'drop'
            : prevType;
      for (let k = runStart; k < runEnd; k++) {
        beatSections[k] = replacement;
      }
    }
    runStart = runEnd;
  }

  // Snap major section transitions cleanly onto strong downbeat (Beat 1) within +-1 beat when safe
  const isDownbeat = (idx: number) => ((idx - barAnchorIdx) % 4 + 4) % 4 === 0;
  if (count >= 12) {
    for (let i = 2; i < count - 2; i++) {
      if (beatSections[i] !== beatSections[i - 1] && !isDownbeat(i)) {
        if (isDownbeat(i - 1) && (structuralNovelty[i - 1] ?? 0) >= (structuralNovelty[i] ?? 0) * 0.75) {
          beatSections[i - 1] = beatSections[i];
        } else if (isDownbeat(i + 1) && beatSections[i + 1] === beatSections[i]) {
          beatSections[i] = beatSections[i - 1];
        }
      }
    }
  }

  // Group into contiguous segments
  const segments: MusicalSectionSegment[] = [];
  let segStart = 0;
  while (segStart < count) {
    let segEnd = segStart + 1;
    while (segEnd < count && beatSections[segEnd] === beatSections[segStart]) {
      segEnd++;
    }
    let sumE = 0;
    for (let k = segStart; k < segEnd; k++) {
      sumE += phraseEnergy[k] ?? 0.5;
    }
    const avgSecEnd =
      segEnd < count
        ? beatTimes[segEnd]
        : Math.max(beatTimes[segEnd - 1] + 0.5, targetLimit);
    segments.push({
      type: beatSections[segStart],
      startSec: Number(beatTimes[segStart].toFixed(3)),
      endSec: Number(avgSecEnd.toFixed(3)),
      beatStartIdx: segStart,
      beatEndIdx: segEnd - 1,
      avgEnergy: Number((sumE / Math.max(1, segEnd - segStart)).toFixed(3)),
    });
    segStart = segEnd;
  }

  // Detect true drop impact beats & beatless melodic/vocal cues.
  // Confirm energy stays elevated for the next 2 beats so drops INTO silence never register as impacts.
  const dropImpactBeats: number[] = [];
  const minDropSpacing = isShort ? 4 : totalDur >= 45 ? 8 : 4;
  for (let i = 1; i < count; i++) {
    const prevSec = beatSections[i - 1];
    const curSec = beatSections[i];
    const curE = phraseEnergy[i] ?? 0.5;
    const prevE = phraseEnergy[Math.max(0, i - 4)] ?? 0.5;
    const fwd1 = phraseEnergy[Math.min(count - 1, i + 1)] ?? curE;
    const fwd2 = phraseEnergy[Math.min(count - 1, i + 2)] ?? fwd1;
    const fwdAvgE = (fwd1 + fwd2) * 0.5;
    const dE = curE - prevE;
    const dPulse = (rhythmicPulse[i] ?? 0.5) - (rhythmicPulse[Math.max(0, i - 3)] ?? 0.5);
    const energyStaysUp = fwdAvgE >= Math.max(0.32, curE * 0.60);
    const isDropEntry = curSec === 'drop' && prevSec !== 'drop' && energyStaysUp;
    const isStructuralShift = (structuralNovelty[i] ?? 0) >= 0.72 && (beatStrength[i] ?? 0) >= 0.65;
    const isBarImpact =
      isDownbeat(i) &&
      curSec === 'drop' &&
      energyStaysUp &&
      (dE >= 0.24 || dPulse >= 0.30 || isStructuralShift) &&
      (beatStrength[i] ?? onsetAccent[i] ?? 0) >= 0.64;
    if (isDropEntry || isBarImpact) {
      if (dropImpactBeats.length === 0 || i - dropImpactBeats[dropImpactBeats.length - 1] >= minDropSpacing) {
        dropImpactBeats.push(i);
      }
    }
  }

  const beatlessMelodicCues: number[] = [];
  const melodicPhraseBeats: number[] = [];
  for (let i = 2; i < count - 2; i++) {
    const melScore = (melodicNovelty[i] ?? 0) * 0.68 + (vocalMelodyFlux[i] ?? 0) * 0.32;
    const melPrev = (melodicNovelty[i - 1] ?? 0) * 0.68 + (vocalMelodyFlux[i - 1] ?? 0) * 0.32;
    const melNext = (melodicNovelty[i + 1] ?? 0) * 0.68 + (vocalMelodyFlux[i + 1] ?? 0) * 0.32;
    if (hasAudioSignal) {
      const isMelPeak = melScore >= 0.64 && melScore >= melPrev && melScore >= melNext;
      if (
        isMelPeak &&
        (melodicPhraseBeats.length === 0 ||
          i - melodicPhraseBeats[melodicPhraseBeats.length - 1] >= 4)
      ) {
        melodicPhraseBeats.push(i);
      }
    }

    if (beatSections[i] !== 'beatless' && beatSections[i] !== 'intro' && beatSections[i] !== 'outro') {
      continue;
    }
    const m = Math.max(melodicNovelty[i] ?? 0, melScore);
    const mPrev = Math.max(melodicNovelty[i - 1] ?? 0, melPrev);
    const mNext = Math.max(melodicNovelty[i + 1] ?? 0, melNext);
    const isLocalPeak = m >= 0.50 && m >= mPrev && m >= mNext;
    if (
      isLocalPeak &&
      (beatlessMelodicCues.length === 0 ||
        i - beatlessMelodicCues[beatlessMelodicCues.length - 1] >= 4)
    ) {
      beatlessMelodicCues.push(i);
    }
  }

  // Per-beat harmonic tension (melodic leap + spectral shift + pitch lift), track dynamic contrast & tempo stability
  const harmonicTension = new Array<number>(count).fill(0.5);
  for (let i = 0; i < count; i++) {
    const rawT =
      (melodicNovelty[i] ?? 0) * 0.34 +
      (structuralNovelty[i] ?? 0) * 0.24 +
      (pitchHeight[i] ?? 0.5) * 0.22 +
      Math.max(0, pitchSlope[i] ?? 0) * 0.45 +
      (vocalMelodyFlux[i] ?? 0) * 0.20;
    harmonicTension[i] = Number(Math.max(0, Math.min(1, rawT)).toFixed(3));
  }
  const sortedE = [...phraseEnergy].sort((a, b) => a - b);
  const p10E = sortedE[Math.floor(sortedE.length * 0.1)] ?? 0;
  const p90E = sortedE[Math.floor(sortedE.length * 0.9)] ?? p10E;
  const dynamicContrast = Number(Math.max(0, Math.min(1, (p90E - p10E) * 1.15)).toFixed(3));

  let tempoStability = 1.0;
  if (count >= 4) {
    const ibis: number[] = [];
    for (let i = 1; i < count; i++) {
      const dt = beatTimes[i] - beatTimes[i - 1];
      if (dt > 0.15 && dt < 2.0) ibis.push(dt);
    }
    if (ibis.length >= 3) {
      const sortedIbi = [...ibis].sort((a, b) => a - b);
      const med = sortedIbi[Math.floor(sortedIbi.length / 2)] || 0.5;
      let absDev = 0;
      for (const dt of ibis) absDev += Math.abs(dt - med);
      const relMad = absDev / (ibis.length * Math.max(0.1, med));
      tempoStability = Number(Math.max(0, Math.min(1, 1 - relMad * 3.2)).toFixed(3));
    }
  }

  return {
    beatSections,
    segments,
    phraseEnergy,
    onsetAccent,
    melodicNovelty,
    rhythmicPulse,
    subBassDrive,
    energySlope,
    dropImpactBeats,
    beatlessMelodicCues,
    melodicPhraseBeats,
    beatStrength,
    subBassFlux,
    vocalMelodyFlux,
    highTransientFlux,
    vocalPresence,
    structuralNovelty,
    shortRmsEnvelope,
    shortRmsStepSec,
    smoothedEnergyCurve,
    pitchHeight,
    pitchSlope,
    eventDensity,
    densitySlope,
    intensityCurve,
    harmonicTension,
    dynamicContrast,
    tempoStability,
  };
}

/**
 * Builds a unified AudioAnalysisMap combining calibrated BPM/beat grid, highest-priority
 * manual beat markers, short/smoothed RMS envelopes, 3-band spectral flux (incl. vocals/melody),
 * and SSM arrangement segmentation.
 */
export function buildAudioAnalysisMap(
  beatGrid: TrackBeatGrid,
  manualMarkersAbs: number[],
  trimStart: number,
  clipDuration: number,
  monoData?: Float32Array,
  sampleRate?: number
): AudioAnalysisMap {
  const beatSec = beatGrid.beatSec > 0.2 && beatGrid.beatSec < 1.5 ? beatGrid.beatSec : 0.5;
  const manualBeatTimes = manualMarkersAbs
    .map((m) => Number((m - trimStart).toFixed(3)))
    .filter((t) => t > 0.05 && t < clipDuration - 0.05)
    .sort((a, b) => a - b);

  const rawGridBeats = beatGrid.beats.filter((b) => b > 0.04 && b < clipDuration - 0.04);
  const merged = [0, ...rawGridBeats];
  for (const mt of manualBeatTimes) {
    const existingNear = merged.findIndex((b) => Math.abs(b - mt) <= Math.min(0.14, beatSec * 0.28));
    if (existingNear >= 0) {
      merged[existingNear] = mt;
    } else {
      merged.push(mt);
    }
  }
  const beatTimes = Array.from(new Set(merged.map((b) => Number(b.toFixed(3))))).sort((a, b) => a - b);
  const barAnchorIdx = beatGrid.downbeatOffset ?? 0;
  const downbeatIndices: number[] = [];
  for (let i = 0; i < beatTimes.length; i++) {
    if (((i - barAnchorIdx) % 4 + 4) % 4 === 0) {
      downbeatIndices.push(i);
    }
  }

  const structure = analyzeMusicalStructure(
    beatTimes,
    trimStart,
    clipDuration,
    monoData,
    sampleRate,
    barAnchorIdx
  );

  return {
    ...structure,
    bpm: beatGrid.bpm,
    beatSec,
    beatTimes,
    downbeatIndices,
    manualBeatTimes,
    beatStrength: structure.beatStrength ?? [],
    subBassFlux: structure.subBassFlux ?? [],
    vocalMelodyFlux: structure.vocalMelodyFlux ?? [],
    highTransientFlux: structure.highTransientFlux ?? [],
    vocalPresence: structure.vocalPresence ?? [],
    structuralNovelty: structure.structuralNovelty ?? [],
    shortRmsEnvelope: structure.shortRmsEnvelope ?? [],
    shortRmsStepSec: structure.shortRmsStepSec ?? 0.03,
    smoothedEnergyCurve: structure.smoothedEnergyCurve ?? [],
  };
}
