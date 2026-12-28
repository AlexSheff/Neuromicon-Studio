/**
 * Pure audio mixing helpers for unmuted video clips:
 * - Anti-click crossfade / fade-in & fade-out boundary envelope
 * - Lightweight sparse RMS loudness normalization multiplier
 */

export interface AudioBufferLike {
  numberOfChannels: number;
  duration: number;
  sampleRate: number;
  length: number;
  getChannelData(channel: number): Float32Array;
}

export const DEFAULT_CLIP_FADE_SEC = 0.08;
export const DEFAULT_TARGET_CLIP_RMS = 0.16;

/**
 * Computes effective fade duration clamped so very short clips still ramp cleanly
 * without collapsing to zero volume in the middle.
 */
export function resolveClipAudioFadeSec(
  segDurSec: number,
  requestedFadeSec = DEFAULT_CLIP_FADE_SEC
): number {
  if (!Number.isFinite(segDurSec) || segDurSec <= 0.01) return 0;
  return Math.max(0.005, Math.min(requestedFadeSec, segDurSec * 0.25));
}

/**
 * Smooth cosine-eased boundary envelope ∈ [0..1] for preventing pops/clicks
 * when unmuted video clips enter and exit the timeline.
 */
export function computeClipAudioEnvelope(
  localOffsetSec: number,
  segDurSec: number,
  requestedFadeSec = DEFAULT_CLIP_FADE_SEC
): number {
  if (!Number.isFinite(segDurSec) || segDurSec <= 0) return 0;
  const t = Math.max(0, Math.min(segDurSec, localOffsetSec));
  const fade = resolveClipAudioFadeSec(segDurSec, requestedFadeSec);
  if (fade <= 0) return 1;

  let env = 1;
  if (t < fade) {
    const u = t / fade;
    env = Math.min(env, 0.5 - 0.5 * Math.cos(Math.PI * u));
  }
  const remain = segDurSec - t;
  if (remain < fade) {
    const u = Math.max(0, remain / fade);
    env = Math.min(env, 0.5 - 0.5 * Math.cos(Math.PI * u));
  }
  return Math.max(0, Math.min(1, env));
}

/**
 * Estimates RMS loudness over a slice of an AudioBuffer using sparse sampling
 * (<= 4000 samples across the active range) and returns a safe normalization gain.
 * Near-silent clips (< 0.004 RMS) return 1 so room noise is never boosted.
 */
export function computeBufferRmsGain(
  buffer: AudioBufferLike,
  startSec: number,
  durSec: number,
  targetRms = DEFAULT_TARGET_CLIP_RMS
): number {
  const chCount = buffer.numberOfChannels;
  const totalLen = buffer.length;
  const sr = buffer.sampleRate;
  if (chCount <= 0 || totalLen <= 0 || sr <= 0 || durSec <= 0) return 1;

  const sampleBudget = 4000;
  const spanSamples = Math.max(1, Math.min(totalLen * 2, Math.floor(durSec * sr)));
  const step = Math.max(1, Math.floor(spanSamples / sampleBudget));
  const startSample = Math.max(0, Math.floor(startSec * sr) % totalLen);

  let sumSq = 0;
  let counted = 0;
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < chCount; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  for (let offset = 0; offset < spanSamples; offset += step) {
    const idx = (startSample + offset) % totalLen;
    let mono = 0;
    for (let ch = 0; ch < chCount; ch++) {
      mono += channels[ch][idx] || 0;
    }
    mono /= chCount;
    sumSq += mono * mono;
    counted++;
  }

  if (counted === 0) return 1;
  const rms = Math.sqrt(sumSq / counted);
  if (!Number.isFinite(rms) || rms < 0.004) return 1;

  return Math.max(0.25, Math.min(2.0, Number((targetRms / rms).toFixed(3))));
}

/**
 * Computes final safe HTMLVideoElement volume (0..1) combining clip volume,
 * RMS normalization gain, boundary crossfade envelope, and master monitor level.
 */
export function computeNormalizedPreviewClipVolume(params: {
  clipVolume: number;
  monitorLevel: number;
  localOffsetSec: number;
  segDurSec: number;
  normGain?: number;
  fadeSec?: number;
}): number {
  const {
    clipVolume,
    monitorLevel,
    localOffsetSec,
    segDurSec,
    normGain = 1,
    fadeSec = DEFAULT_CLIP_FADE_SEC,
  } = params;
  if (clipVolume <= 0.01 || monitorLevel <= 0.001) return 0;
  const env = computeClipAudioEnvelope(localOffsetSec, segDurSec, fadeSec);
  const raw = clipVolume * normGain * env * monitorLevel;
  return Math.max(0, Math.min(1, raw));
}
