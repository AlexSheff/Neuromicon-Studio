import { SlideTransitionType } from '../../types/studio';

export const DOCK_COLLAPSED_STORAGE = 'neuromicon_timeline_collapsed_v1';
export const DOCK_HEIGHT_STORAGE = 'neuromicon_timeline_height_v1';

/** Minimum horizontal pointer delta before a clip press becomes a move drag. */
export const CLIP_MOVE_DRAG_THRESHOLD_PX = 6;
/** Minimum horizontal pointer delta before a trim handle press starts resizing. */
export const CLIP_TRIM_DRAG_THRESHOLD_PX = 4;
/** Hide trim hit areas on unselected clips narrower than this so clicking selects cleanly. */
export const NARROW_CLIP_HIDE_UNSELECTED_TRIM_PX = 28;

export function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function readStoredHeight(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    const num = raw ? Number(raw) : NaN;
    if (Number.isFinite(num) && num >= 140 && num <= 360) return num;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function formatRulerTick(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.round((safe % 1) * 10);
  if (mins > 0) {
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }
  return tenths > 0 && tenths < 10 ? `${secs}.${tenths}s` : `${secs}s`;
}

export function transitionShortTag(tr: SlideTransitionType): string {
  switch (tr) {
    case 'crossfade':
      return 'CF';
    case 'zoom_cross':
      return 'ZM';
    case 'wipe_right':
      return 'WP';
    case 'dip_black':
      return 'DIP';
    case 'slide':
      return 'SLD';
    case 'cut':
      return 'CUT';
  }
}

export function safeSetPointerCapture(el: HTMLElement | null, pointerId: number): void {
  if (!el || typeof el.setPointerCapture !== 'function') return;
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // ignore synthetic/unsupported pointer ids
  }
}

export function safeReleasePointerCapture(el: HTMLElement | null, pointerId: number): void {
  if (!el || typeof el.releasePointerCapture !== 'function') return;
  try {
    if (typeof el.hasPointerCapture === 'function' && !el.hasPointerCapture(pointerId)) {
      return;
    }
    el.releasePointerCapture(pointerId);
  } catch {
    // ignore synthetic/already-released pointer ids
  }
}

export function drawWaveformCanvas(
  canvas: HTMLCanvasElement | null,
  peaks: ArrayLike<number>,
  options: {
    duration: number;
    playedSec: number;
    trimStartSec?: number;
    trimEndSec?: number;
    showTrimHighlight: boolean;
  }
): void {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(10, Math.floor(rect.width));
  const h = Math.max(8, Math.floor(rect.height));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  // Cap backing-store width to stay safely under GPU/Canvas2D 16384px limits at 16x zoom
  const maxBufW = 4096;
  const scaleX = w * dpr > maxBufW ? maxBufW / w : dpr;
  const targetW = Math.max(1, Math.floor(w * scaleX));
  const targetH = Math.max(1, Math.floor(h * dpr));

  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(scaleX, dpr);
  ctx.clearRect(0, 0, w, h);

  if (peaks.length === 0 || options.duration <= 0) {
    // Clean unbroken center baseline when no audio is loaded
    ctx.fillStyle = '#1E2432';
    ctx.fillRect(0, Math.floor(h / 2), w, 1);
    ctx.restore();
    return;
  }

  // Subtle continuous center line behind waveform bars
  ctx.fillStyle = '#181D29';
  ctx.fillRect(0, Math.floor(h / 2), w, 1);

  const maxBars = Math.min(peaks.length, Math.max(24, Math.floor(w / 2.5)));
  const stride = peaks.length / maxBars;
  const slotW = w / maxBars;
  const barW = Math.max(1.2, slotW - 0.8);

  for (let i = 0; i < maxBars; i++) {
    const startSample = Math.floor(i * stride);
    const endSample = Math.min(peaks.length, Math.max(startSample + 1, Math.floor((i + 1) * stride)));
    let maxPeak = 0;
    for (let j = startSample; j < endSample; j++) {
      if (peaks[j] > maxPeak) maxPeak = peaks[j];
    }

    const barSec = ((i + 0.5) / maxBars) * options.duration;
    const isPlayed = barSec <= options.playedSec;
    const insideTrim = options.showTrimHighlight
      ? barSec >= (options.trimStartSec ?? 0) && barSec <= (options.trimEndSec ?? options.duration)
      : true;

    ctx.fillStyle = isPlayed
      ? '#F59E0B'
      : insideTrim
        ? options.showTrimHighlight
          ? '#6B7280'
          : '#525B70'
        : '#262B38';

    const barH = Math.max(2, maxPeak * (h * 0.84));
    const x = i * slotW;
    const y = (h - barH) * 0.5;
    ctx.fillRect(x, y, barW, barH);
  }
  ctx.restore();
}
