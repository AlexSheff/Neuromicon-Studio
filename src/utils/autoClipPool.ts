import { MediaBinItem } from '../types/studio';
import { subtractUsedIntervals } from './audioStructure';
import { resolveSafeVideoSourceRange } from './timelineGeometry';

/**
 * Key solely on physical file identity so duplicate bin entries with differing
 * trim bounds still share one non-overlapping timeline pool.
 */
export function getAssetContentKey(b: MediaBinItem): string {
  const cleanName = (b.fileName || '').trim().toLowerCase();
  const sizeKey = b.fileSize !== undefined && b.fileSize > 0 ? `:${b.fileSize}` : '';
  if (b.kind === 'image') {
    return cleanName ? `img:${cleanName}:${b.width}x${b.height}${sizeKey}` : `url:${b.url}`;
  }
  const durKey = Math.round((b.videoDuration ?? b.defaultDurationSec ?? 0) * 10);
  return cleanName
    ? `vid:${cleanName}:${durKey}:${b.width}x${b.height}${sizeKey}`
    : `url:${b.url}`;
}

export interface PoolImage {
  kind: 'image';
  binItem: MediaBinItem;
  contentKey: string;
}

export interface PoolVideo {
  kind: 'video';
  binItem: MediaBinItem;
  contentKey: string;
  rate: number;
  initStart: number;
  initEnd: number;
  usableSpan: number;
  vDur: number;
}

export type PoolAsset = PoolImage | PoolVideo;

export interface CreateAutoClipPoolParams {
  binItems: MediaBinItem[];
  excludeEdgeSec: number;
  strictSingleUse: boolean;
  uniqueVideoSourceOnly: boolean;
  shouldShuffle: boolean;
  rng: () => number;
  excludeUsedUrls?: Set<string>;
  excludeVideoRangesByUrl?: Map<string, Array<[number, number]>>;
  excludeUsedContentKeys?: Set<string>;
  preferAvoidUrls?: Set<string>;
  preferAvoidVideoRangesByUrl?: Map<string, Array<[number, number]>>;
}

export interface AutoClipPoolState {
  pool: PoolAsset[];
  poolVideos: PoolVideo[];
  poolImages: PoolImage[];
  freeRangesByKey: Map<string, Array<[number, number]>>;
  canonicalSpanByKey: Map<string, [number, number]>;
  usedImageKeys: Set<string>;
  seqCursorByKey: Map<string, number>;
  usedSlicesByKey: Map<string, Array<[number, number]>>;
  usageCountByKey: Map<string, number>;
  lastSlotIdxByKey: Map<string, number>;
  placedIndicesByKey: Map<string, number[]>;
  excludedSourceKeys: Set<string>;
  excludedImgKeys: Set<string>;
  excludedRangesByKey: Map<string, Array<[number, number]>>;
  softExcludedImgKeys: Set<string>;
  softExcludedRangesByKey: Map<string, Array<[number, number]>>;
  secondaryEdgeRangesByKey: Map<string, Array<[number, number]>>;
  minSliceKeep: number;
  slicePad: number;
  secondaryEdgesUnlocked: boolean;
  activeRespectExclusions: boolean;
  getMinSlotDist: (key: string, slotIdx: number) => number;
}

export function mergeRangeIntervals(raw: Array<[number, number]>): Array<[number, number]> {
  if (raw.length <= 1) return raw.map(([a, b]) => [a, b] as [number, number]);
  const sorted = [...raw].sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = out[out.length - 1];
    if (sorted[i][0] <= prev[1] + 0.05) {
      prev[1] = Math.max(prev[1], sorted[i][1]);
    } else {
      out.push([sorted[i][0], sorted[i][1]]);
    }
  }
  return out;
}

export function createAutoClipPoolState(
  params: CreateAutoClipPoolParams
): AutoClipPoolState | null {
  const {
    binItems,
    excludeEdgeSec,
    strictSingleUse,
    uniqueVideoSourceOnly,
    shouldShuffle,
    rng,
  } = params;

  const freeRangesByKey = new Map<string, Array<[number, number]>>();
  const canonicalSpanByKey = new Map<string, [number, number]>();
  const usedImageKeys = new Set<string>();
  const seqCursorByKey = new Map<string, number>();
  const usedSlicesByKey = new Map<string, Array<[number, number]>>();
  const usageCountByKey = new Map<string, number>();
  const lastSlotIdxByKey = new Map<string, number>();
  const placedIndicesByKey = new Map<string, number[]>();

  // Map URL-based external exclusions onto canonical content keys so duplicate files in bin also honor them
  const urlToKey = new Map<string, string>();
  for (const b of binItems) {
    urlToKey.set(b.url, getAssetContentKey(b));
  }
  const excludedSourceKeys = new Set(params.excludeUsedContentKeys ?? []);
  const excludedImgKeys = new Set<string>();
  if (params.excludeUsedUrls) {
    for (const u of params.excludeUsedUrls) {
      excludedImgKeys.add(urlToKey.get(u) ?? `url:${u}`);
    }
  }
  const excludedRangesByKey = new Map<string, Array<[number, number]>>();
  if (params.excludeVideoRangesByUrl) {
    for (const [u, list] of params.excludeVideoRangesByUrl.entries()) {
      const k = urlToKey.get(u) ?? `url:${u}`;
      const merged = excludedRangesByKey.get(k) ?? [];
      merged.push(...list);
      excludedRangesByKey.set(k, merged);
    }
  }
  const softExcludedImgKeys = new Set<string>();
  if (params.preferAvoidUrls) {
    for (const u of params.preferAvoidUrls) {
      softExcludedImgKeys.add(urlToKey.get(u) ?? `url:${u}`);
    }
  }
  const softExcludedRangesByKey = new Map<string, Array<[number, number]>>();
  if (params.preferAvoidVideoRangesByUrl) {
    for (const [u, list] of params.preferAvoidVideoRangesByUrl.entries()) {
      const k = urlToKey.get(u) ?? `url:${u}`;
      const merged = softExcludedRangesByKey.get(k) ?? [];
      merged.push(...list);
      softExcludedRangesByKey.set(k, merged);
    }
  }

  const getMinSlotDist = (key: string, slotIdx: number): number => {
    const list = placedIndicesByKey.get(key);
    if (!list || list.length === 0) return 9999;
    let best = Infinity;
    for (let k = 0; k < list.length; k++) {
      const d = Math.abs(slotIdx - list[k]);
      if (d < best) best = d;
    }
    return best;
  };

  const minSliceKeep = 0.32;
  const slicePad = strictSingleUse ? 0.03 : 0.08;
  const secondaryEdgeRangesByKey = new Map<string, Array<[number, number]>>();

  const state: AutoClipPoolState = {
    pool: [],
    poolVideos: [],
    poolImages: [],
    freeRangesByKey,
    canonicalSpanByKey,
    usedImageKeys,
    seqCursorByKey,
    usedSlicesByKey,
    usageCountByKey,
    lastSlotIdxByKey,
    placedIndicesByKey,
    excludedSourceKeys,
    excludedImgKeys,
    excludedRangesByKey,
    softExcludedImgKeys,
    softExcludedRangesByKey,
    secondaryEdgeRangesByKey,
    minSliceKeep,
    slicePad,
    secondaryEdgesUnlocked: false,
    activeRespectExclusions: true,
    getMinSlotDist,
  };

  const getTaperedEdgeSec = (b: MediaBinItem): number => {
    if (excludeEdgeSec <= 0) return 0;
    if (b.defaultSourceStartSec !== undefined || b.defaultSourceEndSec !== undefined) {
      return excludeEdgeSec;
    }
    const rawDur = Math.max(0.5, b.videoDuration ?? b.defaultDurationSec ?? 10);
    if (rawDur < excludeEdgeSec * 2 + 4) return 0;
    if (rawDur >= 28) return excludeEdgeSec;
    if (rawDur >= 18) return Math.min(excludeEdgeSec, Number((rawDur * 0.14).toFixed(2)));
    return Math.min(excludeEdgeSec, Number((rawDur * 0.085).toFixed(2)));
  };

  const initPoolAndRanges = (respectExclusions: boolean): PoolAsset[] => {
    state.activeRespectExclusions = respectExclusions;
    freeRangesByKey.clear();
    canonicalSpanByKey.clear();
    secondaryEdgeRangesByKey.clear();
    state.secondaryEdgesUnlocked = false;
    usedImageKeys.clear();
    if (respectExclusions) {
      for (const k of excludedImgKeys) usedImageKeys.add(k);
      if (uniqueVideoSourceOnly) {
        for (const k of excludedSourceKeys) usedImageKeys.add(k);
        for (const k of [...excludedImgKeys, ...excludedSourceKeys]) {
          usageCountByKey.set(k, Math.max(1, usageCountByKey.get(k) ?? 0));
        }
      } else {
        for (const k of excludedImgKeys) {
          usageCountByKey.set(k, Math.max(1, usageCountByKey.get(k) ?? 0));
        }
      }
    }
    const baseIntervalsByKey = new Map<string, Array<[number, number]>>();
    const assets: PoolAsset[] = [];
    for (const b of binItems) {
      const cKey = getAssetContentKey(b);
      if (b.kind === 'image') {
        if (!usedImageKeys.has(cKey)) {
          assets.push({ kind: 'image', binItem: b, contentKey: cKey });
        }
      } else {
        const effEdge = getTaperedEdgeSec(b);
        const safe = resolveSafeVideoSourceRange(b, effEdge);
        const rate = Math.max(0.25, Math.min(4, b.defaultPlaybackRate ?? 1.0));
        const baseRange: [number, number] = [safe.sourceStartSec, safe.sourceEndSec];
        const excluded = respectExclusions ? excludedRangesByKey.get(cKey) ?? [] : [];
        const entryRanges =
          excluded.length > 0
            ? subtractUsedIntervals(baseRange, excluded, minSliceKeep)
            : baseRange[1] - baseRange[0] >= 0.25
              ? [baseRange]
              : [];
        if (entryRanges.length > 0) {
          const acc = baseIntervalsByKey.get(cKey) ?? [];
          acc.push(...entryRanges);
          baseIntervalsByKey.set(cKey, mergeRangeIntervals(acc));
          const merged = baseIntervalsByKey.get(cKey)!;
          freeRangesByKey.set(cKey, merged);
          canonicalSpanByKey.set(cKey, [merged[0][0], merged[merged.length - 1][1]]);
          if (!seqCursorByKey.has(cKey)) {
            seqCursorByKey.set(cKey, merged[0][0]);
          }
        } else if (!freeRangesByKey.has(cKey)) {
          freeRangesByKey.set(cKey, []);
          canonicalSpanByKey.set(cKey, [safe.sourceStartSec, safe.sourceEndSec]);
          seqCursorByKey.set(cKey, safe.sourceStartSec);
        }

        // Preserve trimmed outer edges as secondary non-overlapping slices across entries sharing physical file
        if (
          b.defaultSourceStartSec === undefined &&
          b.defaultSourceEndSec === undefined &&
          effEdge > 0
        ) {
          const outer: Array<[number, number]> = [];
          const leftOuterEnd = Number((safe.sourceStartSec - slicePad).toFixed(2));
          if (leftOuterEnd >= 0.45) outer.push([0, leftOuterEnd]);
          const rightOuterStart = Number((safe.sourceEndSec + slicePad).toFixed(2));
          if (safe.rawDurationSec - rightOuterStart >= 0.45) {
            outer.push([rightOuterStart, Number(safe.rawDurationSec.toFixed(2))]);
          }
          const cleanOuter: Array<[number, number]> = secondaryEdgeRangesByKey.get(cKey) ?? [];
          for (const oRange of outer) {
            const filtered =
              excluded.length > 0
                ? subtractUsedIntervals(oRange, excluded, minSliceKeep)
                : [oRange];
            cleanOuter.push(...filtered);
          }
          if (cleanOuter.length > 0) {
            secondaryEdgeRangesByKey.set(cKey, mergeRangeIntervals(cleanOuter));
          }
        }

        const availRanges = freeRangesByKey.get(cKey) ?? [];
        const hasOuterBackup = (secondaryEdgeRangesByKey.get(cKey) ?? []).length > 0;
        if (availRanges.length > 0 || hasOuterBackup) {
          assets.push({
            kind: 'video',
            binItem: b,
            contentKey: cKey,
            rate,
            initStart: safe.sourceStartSec,
            initEnd: safe.sourceEndSec,
            usableSpan: safe.usableSpanSec,
            vDur: safe.rawDurationSec,
          });
        }
      }
    }
    return assets;
  };

  let pool = initPoolAndRanges(true);
  if (pool.length === 0) {
    pool = initPoolAndRanges(false);
  }
  if (pool.length === 0) return null;

  if (shouldShuffle && pool.length > 1) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }
  }

  state.pool = pool;
  state.poolVideos = pool.filter((e): e is PoolVideo => e.kind === 'video');
  state.poolImages = pool.filter((e): e is PoolImage => e.kind === 'image');
  return state;
}
