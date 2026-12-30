import { MediaVisualAnalysis, VideoMotionSegment } from '../types/studio';

const IMG_ANALYSIS_SIZE = 64;
const VID_ANALYSIS_W = 96;
const VID_ANALYSIS_H = 54;
const DEFAULT_VIDEO_SAMPLES = 12;

export interface FrameVisualMetrics {
  brightness: number; // 0..1
  contrast: number; // 0..1
  saturation: number; // 0..1
  dominantHue: number; // 0..360
  sharpness: number; // 0..1
  isFlatOrBlack: boolean;
  isBlurry: boolean;
  warmth: number; // -1..1
  colorfulness: number; // 0..1
  qualityScore: number; // 0..1
  aHash64: string; // 16-char lowercase hex
}

const POPCOUNT_4 = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function rgbToHueSat(r: number, g: number, b: number): { hue: number; sat: number } {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (max <= 0.001 || d <= 0.001) return { hue: 0, sat: 0 };
  const sat = d / max;
  let hue = 0;
  if (max === r) hue = ((g - b) / d) % 6;
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue *= 60;
  if (hue < 0) hue += 360;
  return { hue, sat };
}

/**
 * Computes compact, dependency-free visual metrics (brightness, contrast, saturation,
 * dominant hue, sharpness, flat/black guard, and 8x8 perceptual average hash) from RGBA pixels.
 */
export function computeVisualMetricsFromRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): FrameVisualMetrics {
  const totalPixels = Math.max(1, width * height);
  const luma = new Float32Array(totalPixels);
  const hueBins = new Float32Array(12); // 30-degree buckets

  let sumLuma = 0;
  let sumSat = 0;
  let sumRg = 0;
  let sumRgSq = 0;
  let sumYb = 0;
  let sumYbSq = 0;
  let sumWarmth = 0;
  let clippedPixels = 0;

  for (let i = 0; i < totalPixels; i++) {
    const p = i * 4;
    const r = rgba[p] / 255;
    const g = rgba[p + 1] / 255;
    const b = rgba[p + 2] / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    luma[i] = y;
    sumLuma += y;
    if (y < 0.04 || y > 0.96) clippedPixels++;

    const rg = r - g;
    const yb = 0.5 * (r + g) - b;
    sumRg += rg;
    sumRgSq += rg * rg;
    sumYb += yb;
    sumYbSq += yb * yb;
    sumWarmth += (r - b) * (0.35 + 0.65 * Math.min(1, y * 1.4));

    const { hue, sat } = rgbToHueSat(r, g, b);
    sumSat += sat;
    if (sat > 0.14 && y > 0.08 && y < 0.94) {
      const bin = Math.min(11, Math.floor(hue / 30));
      hueBins[bin] += sat * (0.4 + 0.6 * y);
    }
  }

  const meanLuma = sumLuma / totalPixels;
  const meanSat = sumSat / totalPixels;
  const meanRg = sumRg / totalPixels;
  const meanYb = sumYb / totalPixels;
  const stdRg = Math.sqrt(Math.max(0, sumRgSq / totalPixels - meanRg * meanRg));
  const stdYb = Math.sqrt(Math.max(0, sumYbSq / totalPixels - meanYb * meanYb));
  const colorfulness = clamp01((Math.hypot(stdRg, stdYb) + 0.3 * Math.hypot(meanRg, meanYb)) * 2.2);
  const warmth = Number(Math.max(-1, Math.min(1, (sumWarmth / totalPixels) * 2.4)).toFixed(3));
  const clippedRatio = clippedPixels / totalPixels;

  let varSum = 0;
  for (let i = 0; i < totalPixels; i++) {
    const diff = luma[i] - meanLuma;
    varSum += diff * diff;
  }
  const stdLuma = Math.sqrt(varSum / totalPixels);
  const contrast = clamp01(stdLuma * 2.8);

  // Simple gradient magnitude sharpness estimate (fast on small thumbnails)
  let edgeSum = 0;
  let edgeCount = 0;
  if (width >= 3 && height >= 3) {
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = row + x;
        const gx = Math.abs(luma[idx + 1] - luma[idx - 1]);
        const gy = Math.abs(luma[idx + width] - luma[idx - width]);
        edgeSum += gx + gy;
        edgeCount++;
      }
    }
  }
  const sharpness = edgeCount > 0 ? clamp01((edgeSum / edgeCount) * 4.5) : 0;

  let bestHueBin = 0;
  let bestHueWeight = 0;
  for (let b = 0; b < 12; b++) {
    if (hueBins[b] > bestHueWeight) {
      bestHueWeight = hueBins[b];
      bestHueBin = b;
    }
  }
  const dominantHue = bestHueWeight > 0.01 ? bestHueBin * 30 + 15 : 0;

  // 8x8 perceptual average hash (64 bits -> 16 hex chars)
  const cells = new Float32Array(64);
  let cellMean = 0;
  for (let cy = 0; cy < 8; cy++) {
    const y0 = Math.floor((cy * height) / 8);
    const y1 = Math.max(y0 + 1, Math.floor(((cy + 1) * height) / 8));
    for (let cx = 0; cx < 8; cx++) {
      const x0 = Math.floor((cx * width) / 8);
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * width) / 8));
      let s = 0;
      let n = 0;
      for (let y = y0; y < y1 && y < height; y++) {
        const row = y * width;
        for (let x = x0; x < x1 && x < width; x++) {
          s += luma[row + x];
          n++;
        }
      }
      const val = n > 0 ? s / n : meanLuma;
      cells[cy * 8 + cx] = val;
      cellMean += val;
    }
  }
  cellMean /= 64;

  let hex = '';
  for (let nibble = 0; nibble < 16; nibble++) {
    let bits = 0;
    const base = nibble * 4;
    for (let k = 0; k < 4; k++) {
      if (cells[base + k] >= cellMean) bits |= 1 << (3 - k);
    }
    hex += bits.toString(16);
  }

  const isFlatOrBlack = meanLuma < 0.05 || stdLuma < 0.02;
  const isBlurry = !isFlatOrBlack && sharpness < 0.14;
  // Balanced exposure peaks around midtones (0.28..0.72), penalized by heavy highlight/shadow clipping
  const exposureScore = clamp01(1 - Math.abs(meanLuma - 0.48) * 1.4 - clippedRatio * 0.65);
  const qualityScore = isFlatOrBlack
    ? 0.05
    : clamp01(exposureScore * 0.34 + sharpness * 0.36 + contrast * 0.2 + colorfulness * 0.1);

  return {
    brightness: Number(clamp01(meanLuma).toFixed(3)),
    contrast: Number(contrast.toFixed(3)),
    saturation: Number(clamp01(meanSat).toFixed(3)),
    dominantHue: Math.round(dominantHue),
    sharpness: Number(sharpness.toFixed(3)),
    isFlatOrBlack,
    isBlurry,
    warmth,
    colorfulness: Number(colorfulness.toFixed(3)),
    qualityScore: Number(qualityScore.toFixed(3)),
    aHash64: hex,
  };
}

/**
 * Computes normalized luminance delta (motion energy 0..1) between two equal-sized RGBA frames.
 */
export function computeMotionEnergyBetweenRgba(
  frameA: Uint8ClampedArray,
  frameB: Uint8ClampedArray
): number {
  const len = Math.min(frameA.length, frameB.length);
  if (len < 4) return 0;
  let diffSum = 0;
  const pixels = Math.floor(len / 4);
  for (let i = 0; i < pixels; i++) {
    const p = i * 4;
    const ya = 0.2126 * frameA[p] + 0.7152 * frameA[p + 1] + 0.0722 * frameA[p + 2];
    const yb = 0.2126 * frameB[p] + 0.7152 * frameB[p + 1] + 0.0722 * frameB[p + 2];
    diffSum += Math.abs(ya - yb) / 255;
  }
  const meanDiff = diffSum / Math.max(1, pixels);
  return Number(clamp01(meanDiff * 3.8).toFixed(3));
}

/**
 * Computes Hamming distance (0..64) between two 16-char hex perceptual hashes.
 */
export function hammingDistanceHex64(a: string, b: string): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    const na = parseInt(a[i], 16);
    const nb = parseInt(b[i], 16);
    if (Number.isNaN(na) || Number.isNaN(nb)) return 64;
    dist += POPCOUNT_4[na ^ nb];
  }
  return dist;
}

/**
 * Groups near-duplicate assets (burst shots, resized copies, re-uploads) of the same media kind
 * using 64-bit perceptual average hash distance. Flat/black frames are skipped to avoid false positives.
 * Returns Map<itemId, otherDuplicateIds[]>.
 */
export function findNearDuplicateGroups(
  items: Array<{
    id: string;
    kind: 'image' | 'video';
    visualAnalysis?: Pick<MediaVisualAnalysis, 'aHash64' | 'isFlatOrBlack'>;
  }>,
  maxDistance = 6
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const valid = items.filter(
    (it) =>
      it.visualAnalysis &&
      !it.visualAnalysis.isFlatOrBlack &&
      it.visualAnalysis.aHash64.length === 16
  );

  for (let i = 0; i < valid.length; i++) {
    const a = valid[i];
    for (let j = i + 1; j < valid.length; j++) {
      const b = valid[j];
      if (a.kind !== b.kind) continue;
      const dist = hammingDistanceHex64(
        a.visualAnalysis!.aHash64,
        b.visualAnalysis!.aHash64
      );
      if (dist <= maxDistance) {
        const listA = result.get(a.id) ?? [];
        listA.push(b.id);
        result.set(a.id, listA);

        const listB = result.get(b.id) ?? [];
        listB.push(a.id);
        result.set(b.id, listB);
      }
    }
  }
  return result;
}

/**
 * Analyzes an already-decoded HTMLImageElement using a tiny 32x32 offscreen canvas.
 */
export function analyzeImageElement(img: HTMLImageElement): MediaVisualAnalysis | undefined {
  if (typeof document === 'undefined') return undefined;
  if (!img || !img.complete || img.naturalWidth < 1 || img.naturalHeight < 1) return undefined;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = IMG_ANALYSIS_SIZE;
    canvas.height = IMG_ANALYSIS_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, IMG_ANALYSIS_SIZE, IMG_ANALYSIS_SIZE);
    const data = ctx.getImageData(0, 0, IMG_ANALYSIS_SIZE, IMG_ANALYSIS_SIZE).data;
    const metrics = computeVisualMetricsFromRgba(data, IMG_ANALYSIS_SIZE, IMG_ANALYSIS_SIZE);
    return {
      analyzedAt: Date.now(),
      ...metrics,
      motionEnergy: 0,
    };
  } catch {
    return undefined;
  }
}

function seekVideoOnce(video: HTMLVideoElement, timeSec: number, timeoutMs = 2500): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onErr);
      resolve(ok);
    };
    const onSeeked = () => finish(true);
    const onErr = () => finish(false);
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onErr, { once: true });
    try {
      video.currentTime = timeSec;
    } catch {
      finish(false);
    }
  });
}

/**
 * Lightweight sparse video analyzer: samples 6–8 tiny 96x54 frames across the usable range
 * to estimate motion energy, brightness, dominant hue, black/flat sections, and perceptual hash.
 * Always releases decoder resources when finished or aborted.
 */
export async function analyzeVideoUrl(
  url: string,
  durationSec: number,
  sampleRange?: [number, number],
  signal?: AbortSignal
): Promise<MediaVisualAnalysis | undefined> {
  if (typeof document === 'undefined' || !url || signal?.aborted) return undefined;
  const safeDur = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 10);
  const start = Math.max(0, Math.min(safeDur - 0.1, sampleRange?.[0] ?? 0));
  const end = Math.max(start + 0.1, Math.min(safeDur, sampleRange?.[1] ?? safeDur));
  const span = end - start;
  const count = Math.max(
    4,
    Math.min(DEFAULT_VIDEO_SAMPLES, Math.round(span < 5 ? 4 : span < 12 ? 6 : span < 24 ? 9 : 12))
  );

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';

  const cleanup = () => {
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore cleanup failures
    }
  };

  try {
    const loaded = await new Promise<boolean>((resolve) => {
      let settled = false;
      const fin = (ok: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        video.removeEventListener('loadeddata', onReady);
        video.removeEventListener('error', onErr);
        resolve(ok);
      };
      const onReady = () => fin(true);
      const onErr = () => fin(false);
      const timer = window.setTimeout(() => fin(false), 4000);
      video.addEventListener('loadeddata', onReady, { once: true });
      video.addEventListener('error', onErr, { once: true });
      video.src = url;
    });
    if (!loaded || signal?.aborted) return undefined;

    const canvas = document.createElement('canvas');
    canvas.width = VID_ANALYSIS_W;
    canvas.height = VID_ANALYSIS_H;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return undefined;

    const sampleTimes: number[] = [];
    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 0.5 : (i + 0.5) / count;
      sampleTimes.push(Number((start + frac * span).toFixed(3)));
    }

    const frameMetrics: FrameVisualMetrics[] = [];
    const frameDeltas: number[] = [];
    let prevRgba: Uint8ClampedArray | null = null;

    for (let i = 0; i < sampleTimes.length; i++) {
      if (signal?.aborted) return undefined;
      const ok = await seekVideoOnce(video, sampleTimes[i]);
      if (!ok) continue;
      ctx.drawImage(video, 0, 0, VID_ANALYSIS_W, VID_ANALYSIS_H);
      const raw = ctx.getImageData(0, 0, VID_ANALYSIS_W, VID_ANALYSIS_H).data;
      const copy = new Uint8ClampedArray(raw);
      frameMetrics.push(computeVisualMetricsFromRgba(copy, VID_ANALYSIS_W, VID_ANALYSIS_H));
      if (prevRgba) {
        frameDeltas.push(computeMotionEnergyBetweenRgba(prevRgba, copy));
      }
      prevRgba = copy;
    }

    if (frameMetrics.length === 0) return undefined;

    const avg = (fn: (m: FrameVisualMetrics) => number) =>
      frameMetrics.reduce((s, m) => s + fn(m), 0) / frameMetrics.length;

    const brightness = Number(avg((m) => m.brightness).toFixed(3));
    const contrast = Number(avg((m) => m.contrast).toFixed(3));
    const saturation = Number(avg((m) => m.saturation).toFixed(3));
    const sharpness = Number(avg((m) => m.sharpness).toFixed(3));
    const warmth = Number(avg((m) => m.warmth).toFixed(3));
    const colorfulness = Number(avg((m) => m.colorfulness).toFixed(3));
    const qualityScore = Number(avg((m) => m.qualityScore).toFixed(3));
    const motionEnergy =
      frameDeltas.length > 0
        ? Number((frameDeltas.reduce((s, d) => s + d, 0) / frameDeltas.length).toFixed(3))
        : 0;

    // Pick sharpest non-black frame as representative perceptual hash & hue
    const rep =
      frameMetrics
        .filter((m) => !m.isFlatOrBlack)
        .sort((a, b) => b.qualityScore - a.qualityScore || b.sharpness - a.sharpness)[0] ??
      frameMetrics[Math.floor(frameMetrics.length / 2)];

    const segments: VideoMotionSegment[] = [];
    const segLen = span / frameMetrics.length;
    for (let i = 0; i < frameMetrics.length; i++) {
      const m = frameMetrics[i];
      const deltaHere =
        i > 0 && i - 1 < frameDeltas.length
          ? frameDeltas[i - 1]
          : frameDeltas[0] ?? 0;
      const hashJump =
        i > 0 ? hammingDistanceHex64(frameMetrics[i - 1].aHash64, m.aHash64) : 0;
      const isSceneCut = i > 0 && (hashJump >= 22 || (deltaHere >= 0.72 && hashJump >= 14));
      segments.push({
        startSec: Number((start + i * segLen).toFixed(2)),
        endSec: Number((start + (i + 1) * segLen).toFixed(2)),
        motionEnergy: deltaHere,
        brightness: m.brightness,
        sharpness: m.sharpness,
        isFlatOrBlack: m.isFlatOrBlack,
        isSceneCut,
      });
    }

    return {
      analyzedAt: Date.now(),
      brightness,
      contrast,
      saturation,
      dominantHue: rep.dominantHue,
      sharpness,
      motionEnergy,
      isFlatOrBlack: frameMetrics.every((m) => m.isFlatOrBlack),
      isBlurry: frameMetrics.every((m) => m.isBlurry),
      warmth,
      colorfulness,
      qualityScore,
      aHash64: rep.aHash64,
      segments,
    };
  } catch {
    return undefined;
  } finally {
    cleanup();
  }
}

/**
 * Selects the best starting timestamp inside a free video range using analyzed motion segments.
 * High targetEnergy biases toward dynamic windows; low targetEnergy biases toward calmer windows.
 * Black/flat segments are strongly penalized.
 */
export function pickBestSourceStartFromAnalysis(
  analysis: MediaVisualAnalysis | undefined,
  rangeStart: number,
  rangeEnd: number,
  mediaNeed: number,
  targetEnergy: number
): number | undefined {
  if (!analysis?.segments || analysis.segments.length === 0) return undefined;
  const maxStart = rangeEnd - mediaNeed;
  if (maxStart <= rangeStart + 0.05) return rangeStart;

  let bestStart: number | undefined;
  let bestScore = -Infinity;

  for (const seg of analysis.segments) {
    const overlapStart = Math.max(rangeStart, seg.startSec);
    const overlapEnd = Math.min(rangeEnd, seg.endSec);
    if (overlapEnd - overlapStart < 0.25) continue;

    const candidateStart = Math.max(rangeStart, Math.min(maxStart, overlapStart));
    const energyMatch = 1 - Math.abs(seg.motionEnergy - clamp01(targetEnergy));
    const flatPenalty = seg.isFlatOrBlack ? -1.5 : 0;
    const cutPenalty = seg.isSceneCut ? -0.35 : 0;
    const sharpBonus = (seg.sharpness ?? 0.5) * 0.28;
    const score = energyMatch + flatPenalty + cutPenalty + sharpBonus + seg.brightness * 0.08;
    if (score > bestScore) {
      bestScore = score;
      bestStart = candidateStart;
    }
  }
  return bestStart !== undefined ? Number(bestStart.toFixed(2)) : undefined;
}
