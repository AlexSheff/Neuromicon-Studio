import { MediaBinItem, StudioConfig, VisualMediaState } from '../types/studio';
import { getMediaContentSignature, getNormalizedManualClipIntervals } from './audioAnalyzer';
import { findNearDuplicateGroups } from './mediaVisualAnalyzer';
import { resolveExportDimensions } from './videoExporter';

export type PreflightSeverity = 'error' | 'warning' | 'info';

export type PreflightIssueCode =
  | 'empty_timeline'
  | 'timeline_gaps'
  | 'low_res_upscale'
  | 'aspect_mismatch'
  | 'adjacent_repeat'
  | 'duplicate_bin_assets'
  | 'unmuted_clip_audio'
  | 'flat_or_black_media';

export interface PreflightIssue {
  code: PreflightIssueCode;
  severity: PreflightSeverity;
  count: number;
  detail?: string;
}

export interface ExportPreflightReport {
  targetWidth: number;
  targetHeight: number;
  gapTotalSec: number;
  issues: PreflightIssue[];
  ok: boolean;
}

/**
 * Computes real, measurable pre-export risks (black gaps, low-resolution upscaling,
 * aspect mismatches, adjacent repeated clips, near-duplicate bin assets, unmuted clip
 * audio clashing with master music, and flat/black analyzed media) without mock metrics.
 */
export function runExportPreflightCheck(
  mediaItems: VisualMediaState[],
  mediaBin: MediaBinItem[],
  config: StudioConfig,
  options: { hasMasterAudio: boolean; clipDurationSec: number }
): ExportPreflightReport {
  const dims = resolveExportDimensions(
    config.aspectMode,
    mediaItems,
    config.customWidth,
    config.customHeight
  );
  const issues: PreflightIssue[] = [];

  if (mediaItems.length === 0) {
    issues.push({
      code: 'empty_timeline',
      severity: 'error',
      count: 1,
    });
    return {
      targetWidth: dims.width,
      targetHeight: dims.height,
      gapTotalSec: 0,
      issues,
      ok: false,
    };
  }

  // 1. Timeline gaps (black frames) in manual NLE mode
  let gapTotalSec = 0;
  let gapCount = 0;
  if (config.slideshowMode === 'manual') {
    const intervals = getNormalizedManualClipIntervals(mediaItems);
    let cursor = 0;
    for (const iv of intervals) {
      const gap = iv.startSec - cursor;
      if (gap > 0.08) {
        gapCount++;
        gapTotalSec += gap;
      }
      cursor = Math.max(cursor, iv.endSec);
    }
    if (options.hasMasterAudio && options.clipDurationSec - cursor > 0.5) {
      gapCount++;
      gapTotalSec += options.clipDurationSec - cursor;
    }
    if (gapCount > 0) {
      issues.push({
        code: 'timeline_gaps',
        severity: 'warning',
        count: gapCount,
        detail: `${gapTotalSec.toFixed(1)}s`,
      });
    }
  }

  // 2. Low resolution upscale risk (source < 65% of target export size)
  let lowResCount = 0;
  for (const m of mediaItems) {
    if (m.kind === 'generator' || m.width <= 0 || m.height <= 0) continue;
    const scaleNeeded = Math.max(dims.width / m.width, dims.height / m.height);
    if (scaleNeeded > 1.55) lowResCount++;
  }
  if (lowResCount > 0) {
    issues.push({
      code: 'low_res_upscale',
      severity: 'info',
      count: lowResCount,
      detail: `${dims.width}×${dims.height}`,
    });
  }

  // 3. Aspect ratio mismatch when crop/fill can slice key subjects
  const targetRatio = dims.width / Math.max(1, dims.height);
  let aspectCount = 0;
  for (const m of mediaItems) {
    if (m.kind === 'generator' || m.width <= 0 || m.height <= 0) continue;
    const srcRatio = m.width / Math.max(1, m.height);
    const ratioDiff = Math.max(srcRatio / targetRatio, targetRatio / srcRatio);
    if (ratioDiff > 1.85 && config.framingMode === 'cover') {
      aspectCount++;
    }
  }
  if (aspectCount > 0) {
    issues.push({
      code: 'aspect_mismatch',
      severity: 'warning',
      count: aspectCount,
    });
  }

  // 4. Back-to-back repeated source clips
  let adjRepeatCount = 0;
  for (let i = 1; i < mediaItems.length; i++) {
    const prev = mediaItems[i - 1];
    const curr = mediaItems[i];
    if (prev.kind === 'generator' || curr.kind === 'generator') continue;
    if (getMediaContentSignature(prev) === getMediaContentSignature(curr)) {
      adjRepeatCount++;
    }
  }
  if (adjRepeatCount > 0) {
    issues.push({
      code: 'adjacent_repeat',
      severity: 'warning',
      count: adjRepeatCount,
    });
  }

  // 5. Unmuted embedded clip audio competing with master music track
  if (options.hasMasterAudio) {
    const unmutedCount = mediaItems.filter(
      (m) => m.kind === 'video' && !m.clipAudioMuted && m.clipAudioVolume > 0.02
    ).length;
    if (unmutedCount > 0) {
      issues.push({
        code: 'unmuted_clip_audio',
        severity: 'info',
        count: unmutedCount,
      });
    }
  }

  // 6. Near-duplicate media detected in bin (requires visualAnalysis hashes)
  const dupGroups = findNearDuplicateGroups(mediaBin);
  if (dupGroups.size > 0) {
    issues.push({
      code: 'duplicate_bin_assets',
      severity: 'info',
      count: dupGroups.size,
    });
  }

  // 7. Flat or black analyzed clips present on timeline
  const flatBySig = new Set<string>();
  for (const b of mediaBin) {
    if (b.visualAnalysis?.isFlatOrBlack) {
      flatBySig.add(getMediaContentSignature(b));
    }
  }
  if (flatBySig.size > 0) {
    const flatOnTimeline = mediaItems.filter(
      (m) => m.kind !== 'generator' && flatBySig.has(getMediaContentSignature(m))
    ).length;
    if (flatOnTimeline > 0) {
      issues.push({
        code: 'flat_or_black_media',
        severity: 'warning',
        count: flatOnTimeline,
      });
    }
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    targetWidth: dims.width,
    targetHeight: dims.height,
    gapTotalSec: Number(gapTotalSec.toFixed(2)),
    issues,
    ok: !hasError,
  };
}
