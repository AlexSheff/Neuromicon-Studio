import { KeyframeEasing, SlideTransitionType } from '../types/studio';
import { subtractUsedIntervals } from './audioStructure';
import {
  AutoBeatSlicePlacement,
  AutoClipEditorialProfile,
  AutoClipMode,
  AutoClipMotionLevel,
  AutoClipRhythm,
  AutoClipTransitionStyle,
} from './autoClipPresets';
import { AutoClipPoolState, PoolAsset, PoolVideo } from './autoClipPool';
import { MusicalSlot } from './autoClipSlotPlanner';
import { pickBestSourceStartFromAnalysis } from './mediaVisualAnalyzer';

export interface CreateSliceAllocatorParams {
  poolState: AutoClipPoolState;
  totalSpanSec: number;
  beatSec: number;
  musicalBeatSec: number;
  barBeats: number;
  minClipBound: number;
  enforceBarGrid: boolean;
  shortBeatMaxSec: number;
  mode: AutoClipMode;
  rhythm: Exclude<AutoClipRhythm, 'mixed'>;
  editorialProfile: AutoClipEditorialProfile;
  transitionStyle: AutoClipTransitionStyle;
  motionLevel: AutoClipMotionLevel;
  strictSingleUse: boolean;
  uniqueVideoSourceOnly: boolean;
  vocalPresence: number[];
  rng: () => number;
}

export function createAutoClipSliceAllocator(params: CreateSliceAllocatorParams) {
  const {
    poolState,
    totalSpanSec,
    beatSec,
    musicalBeatSec,
    barBeats,
    minClipBound,
    enforceBarGrid,
    shortBeatMaxSec,
    mode,
    rhythm,
    editorialProfile,
    transitionStyle,
    motionLevel,
    strictSingleUse,
    uniqueVideoSourceOnly,
    vocalPresence,
    rng,
  } = params;

  const {
    pool,
    poolVideos,
    freeRangesByKey,
    canonicalSpanByKey,
    usedImageKeys,
    seqCursorByKey,
    usedSlicesByKey,
    usageCountByKey,
    lastSlotIdxByKey,
    placedIndicesByKey,
    excludedSourceKeys,
    excludedRangesByKey,
    softExcludedRangesByKey,
    secondaryEdgeRangesByKey,
    minSliceKeep,
    slicePad,
  } = poolState;

  const SLICE_BUCKET_COUNT = 48;
  const sliceBucketsByKey = new Map<
    string,
    { counts: Float32Array; lastUsed: Int32Array; initStart: number; initEnd: number }
  >();
  let placementSeq = 0;

  const allShortPool = pool.every(
    (e) => e.kind === 'video' && e.usableSpan < Math.max(1.5, minClipBound * 0.95)
  );
  const splitFloor =
    allShortPool || totalSpanSec < 26
      ? Math.max(0.45, Math.min(1.0, minClipBound * 0.5))
      : enforceBarGrid
        ? Math.max(musicalBeatSec * 2, Math.min(minClipBound, barBeats * beatSec))
        : Math.max(0.45, minClipBound * 0.85);

  const isTrimmedOk = (v: PoolVideo, dur: number, preferTrimmedSlice: boolean): boolean => {
    if (!preferTrimmedSlice) return true;
    const mediaNeed = dur * v.rate;
    // Keep short b-roll (e.g. 4s..8s) trimmed cleanly below full duration rather than dropping in whole,
    // while allowing long bounded spans (>=10s raw / >=6s usable) to play continuous 6s-12s bar shots.
    if (v.vDur < 10 && v.usableSpan >= Math.max(2.0, minClipBound * 1.45) && mediaNeed > v.usableSpan * 0.7) {
      return false;
    }
    return true;
  };

  const canAssetFitUnused = (
    entry: PoolAsset,
    dur: number,
    preferTrimmedSlice: boolean,
    sequentialCursor: boolean
  ): boolean => {
    if (uniqueVideoSourceOnly && excludedSourceKeys.has(entry.contentKey)) return false;
    if (uniqueVideoSourceOnly && (usageCountByKey.get(entry.contentKey) ?? 0) > 0) return false;
    if (entry.kind === 'image') return !usedImageKeys.has(entry.contentKey);
    if (!isTrimmedOk(entry, dur, preferTrimmedSlice)) return false;
    const mediaNeed = dur * entry.rate;
    const ranges = freeRangesByKey.get(entry.contentKey) ?? [];
    if (sequentialCursor) {
      const cursor = seqCursorByKey.get(entry.contentKey) ?? entry.initStart;
      return ranges.some(([rs, re]) => {
        const lo = Math.max(rs, cursor, entry.initStart);
        const hi = Math.min(re, entry.initEnd);
        return hi - lo >= mediaNeed - 0.01;
      });
    }
    return ranges.some(([rs, re]) => {
      const lo = Math.max(rs, entry.initStart);
      const hi = Math.min(re, entry.initEnd);
      return hi - lo >= mediaNeed - 0.01;
    });
  };

  const hasAnyUnusedFootage = (minVideoSpan = splitFloor, excludeContentKey?: string | null): boolean => {
    for (const entry of pool) {
      if (excludeContentKey && entry.contentKey === excludeContentKey) continue;
      if (uniqueVideoSourceOnly && excludedSourceKeys.has(entry.contentKey)) continue;
      if (uniqueVideoSourceOnly && (usageCountByKey.get(entry.contentKey) ?? 0) > 0) continue;
      if (entry.kind === 'image') {
        if (!usedImageKeys.has(entry.contentKey)) return true;
      } else {
        const ranges = freeRangesByKey.get(entry.contentKey) ?? [];
        if (
          ranges.some(([rs, re]) => {
            const lo = Math.max(rs, entry.initStart);
            const hi = Math.min(re, entry.initEnd);
            return hi - lo >= minVideoSpan;
          })
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const unlockSecondaryEdgeRanges = (): boolean => {
    if (poolState.secondaryEdgesUnlocked) return false;
    poolState.secondaryEdgesUnlocked = true;
    let addedAny = false;
    for (const v of poolVideos) {
      const secRanges = secondaryEdgeRangesByKey.get(v.contentKey);
      if (!secRanges || secRanges.length === 0) continue;
      v.initStart = 0;
      v.initEnd = v.vDur;
      v.usableSpan = v.vDur;
      canonicalSpanByKey.set(v.contentKey, [0, v.vDur]);
      const used = usedSlicesByKey.get(v.contentKey) ?? [];
      const excluded = poolState.activeRespectExclusions ? excludedRangesByKey.get(v.contentKey) ?? [] : [];
      const blocked: Array<[number, number]> = [
        ...used.map(([us, ue]): [number, number] => [Math.max(0, us - slicePad), ue + slicePad]),
        ...excluded,
      ];
      const expanded = subtractUsedIntervals([0, v.vDur], blocked, minSliceKeep);
      freeRangesByKey.set(v.contentKey, expanded);
      if (expanded.some(([rs, re]) => re - rs >= 0.35)) {
        addedAny = true;
      }
      const curCursor = seqCursorByKey.get(v.contentKey) ?? 0;
      const curStillFits = expanded.some(([rs, re]) => re - Math.max(rs, curCursor) >= 0.4);
      if (!curStillFits && expanded.length > 0) {
        seqCursorByKey.set(v.contentKey, expanded[0][0]);
      }
    }
    return addedAny;
  };

  const ensureVideoBuckets = (cKey: string, initStart: number, initEnd: number) => {
    let bucket = sliceBucketsByKey.get(cKey);
    if (!bucket) {
      bucket = {
        counts: new Float32Array(SLICE_BUCKET_COUNT),
        lastUsed: new Int32Array(SLICE_BUCKET_COUNT),
        initStart,
        initEnd: Math.max(initStart + 0.25, initEnd),
      };
      sliceBucketsByKey.set(cKey, bucket);
    }
    return bucket;
  };

  const recordUsedSlice = (
    cKey: string,
    srcStart: number,
    srcEnd: number,
    slotOrderIdx: number,
    initStart?: number,
    initEnd?: number
  ) => {
    const list = usedSlicesByKey.get(cKey) ?? [];
    list.push([srcStart, srcEnd]);
    usedSlicesByKey.set(cKey, list);
    usageCountByKey.set(cKey, (usageCountByKey.get(cKey) ?? 0) + 1);
    lastSlotIdxByKey.set(cKey, slotOrderIdx);
    const idxs = placedIndicesByKey.get(cKey) ?? [];
    idxs.push(slotOrderIdx);
    placedIndicesByKey.set(cKey, idxs);

    const bStart = initStart ?? srcStart;
    const bEnd = initEnd ?? Math.max(bStart + 0.25, srcEnd);
    const bucket = ensureVideoBuckets(cKey, bStart, bEnd);
    const span = Math.max(0.25, bucket.initEnd - bucket.initStart);
    const seq = ++placementSeq;
    const normLo = Math.max(0, Math.min(1, (srcStart - bucket.initStart) / span));
    const normHi = Math.max(normLo, Math.min(1, (srcEnd - bucket.initStart) / span));
    const lo = Math.max(0, Math.min(SLICE_BUCKET_COUNT - 1, Math.floor(normLo * SLICE_BUCKET_COUNT)));
    const hi = Math.max(lo, Math.min(SLICE_BUCKET_COUNT - 1, Math.ceil(normHi * SLICE_BUCKET_COUNT) - 1));
    for (let b = lo; b <= hi; b++) {
      bucket.counts[b] += 1;
      bucket.lastUsed[b] = seq;
    }
  };

  const takeUnusedSlice = (
    entry: PoolAsset,
    dur: number,
    sequentialCursor: boolean,
    slotOrderIdx: number,
    targetEnergy?: number
  ): { sourceStartSec: number; rate: number } => {
    if (entry.kind === 'image') {
      usedImageKeys.add(entry.contentKey);
      usageCountByKey.set(entry.contentKey, (usageCountByKey.get(entry.contentKey) ?? 0) + 1);
      lastSlotIdxByKey.set(entry.contentKey, slotOrderIdx);
      const idxs = placedIndicesByKey.get(entry.contentKey) ?? [];
      idxs.push(slotOrderIdx);
      placedIndicesByKey.set(entry.contentKey, idxs);
      return { sourceStartSec: 0, rate: 1.0 };
    }

    const mediaNeed = dur * entry.rate;
    const rawRanges = freeRangesByKey.get(entry.contentKey) ?? [];
    const clippedRanges: Array<[number, number]> = rawRanges
      .map(([rs, re]): [number, number] => [Math.max(rs, entry.initStart), Math.min(re, entry.initEnd)])
      .filter(([rs, re]) => re - rs >= 0.25);
    const ranges = clippedRanges.length > 0 ? clippedRanges : rawRanges;
    const canonicalSpan = canonicalSpanByKey.get(entry.contentKey) ?? [entry.initStart, entry.initEnd];
    let srcStart = entry.initStart;
    let srcEnd =
      entry.initStart + Math.min(mediaNeed, Math.max(0.25, entry.initEnd - entry.initStart));

    if (sequentialCursor) {
      const cursor = seqCursorByKey.get(entry.contentKey) ?? entry.initStart;
      let picked: [number, number] | null = null;
      for (const [rs, re] of ranges) {
        const startAt = Math.max(rs, cursor);
        if (re - startAt >= mediaNeed - 0.01) {
          picked = [startAt, re];
          break;
        }
      }
      const [rs, re] = picked || ranges[0];
      const clampedNeed = Math.min(mediaNeed, Math.max(0.25, re - rs));
      srcStart = Number(rs.toFixed(2));
      srcEnd = Number((srcStart + clampedNeed).toFixed(2));
      seqCursorByKey.set(entry.contentKey, Number((srcEnd + slicePad).toFixed(2)));
    } else {
      const transHeadroom =
        transitionStyle === 'cuts_only' ? 0 : Math.min(0.4, dur * 0.14) * entry.rate;
      const priorSoft = softExcludedRangesByKey.get(entry.contentKey);
      const wasteFloor = strictSingleUse
        ? Math.max(1.4, minClipBound * 0.75)
        : Math.max(1.0, minSliceKeep + slicePad);
      const minCleanKeep = Math.max(minSliceKeep, mediaNeed - 0.01);
      const unseenByPrior =
        priorSoft && priorSoft.length > 0 && ranges.length > 0
          ? subtractUsedIntervals([entry.initStart, entry.initEnd], [
              ...(usedSlicesByKey.get(entry.contentKey) ?? []).map(
                ([us, ue]): [number, number] => [Math.max(canonicalSpan[0], us - slicePad), ue + slicePad]
              ),
              ...(excludedRangesByKey.get(entry.contentKey) ?? []),
              ...priorSoft,
            ], minSliceKeep).filter(([rs, re]) => re - rs >= minCleanKeep)
          : [];
      const cleanUnseenByPrior = unseenByPrior.filter(([rs, re]) => {
        const spanLen = re - rs;
        const slack = spanLen - mediaNeed;
        return slack <= 0.18 || slack >= wasteFloor || spanLen >= mediaNeed + transHeadroom;
      });
      // Avoid carving a healthy contiguous free range into tiny leftover scraps solely to dodge a prior take
      const maxFreeRangeLen = ranges.reduce((m, [rs, re]) => Math.max(m, re - rs), 0);
      const bestUnseenLen = cleanUnseenByPrior.reduce((m, [rs, re]) => Math.max(m, re - rs), 0);
      const useUnseen =
        cleanUnseenByPrior.length > 0 &&
        (bestUnseenLen >= Math.min(maxFreeRangeLen * 0.45, mediaNeed + wasteFloor) ||
          bestUnseenLen >= mediaNeed + transHeadroom);
      const activeRanges = useUnseen ? cleanUnseenByPrior : ranges;
      const fittingWithHeadroom: Array<[number, number]> =
        transHeadroom > 0
          ? activeRanges.filter(([rs, re]) => re - rs >= mediaNeed + transHeadroom)
          : [];
      const fitting: Array<[number, number]> =
        fittingWithHeadroom.length > 0
          ? fittingWithHeadroom
          : activeRanges.filter(([rs, re]) => re - rs >= mediaNeed - 0.01);
      const [rs, re] =
        fitting.length > 0 ? fitting[Math.floor(rng() * fitting.length)] : ranges[0];
      const clampedNeed = Math.min(mediaNeed, Math.max(0.25, re - rs));
      const slack = Math.max(0, re - rs - clampedNeed);
      const safeTailMargin = slack > transHeadroom + 0.1 ? Math.min(transHeadroom, slack * 0.5) : 0;
      const prior = usedSlicesByKey.get(entry.contentKey) ?? [];

      if (slack <= 0.18) {
        srcStart = Number(rs.toFixed(2));
        srcEnd = Number((srcStart + clampedNeed).toFixed(2));
      } else if (slack < wasteFloor * 3 || re - rs < clampedNeed * 2.4) {
        // Non-giant span: pop cleanly from head or tail so the remaining range stays one contiguous unfragmented block
        const useTail = rng() < 0.5;
        const rawCand = useTail ? re - clampedNeed - safeTailMargin : rs;
        srcStart = Number(Math.max(rs, Math.min(re - clampedNeed, rawCand)).toFixed(2));
        srcEnd = Number((srcStart + clampedNeed).toFixed(2));
      } else {
        // Large slack: generate only clean non-fragmenting candidates (head, tail, or interior splits leaving >= wasteFloor on both sides)
        const cleanCands: number[] = [
          Number(rs.toFixed(2)),
          Number(Math.max(rs, re - clampedNeed - safeTailMargin).toFixed(2)),
        ];
        const innerLo = rs + wasteFloor;
        const innerHi = re - clampedNeed - wasteFloor;
        if (innerHi > innerLo + 0.1) {
          const steps = 6;
          for (let k = 0; k <= steps; k++) {
            const frac = (k + rng() * 0.7) / (steps + 1);
            cleanCands.push(
              Number(Math.max(innerLo, Math.min(innerHi, innerLo + frac * (innerHi - innerLo))).toFixed(2))
            );
          }
        }
        if (prior.length === 0) {
          srcStart = cleanCands[Math.floor(rng() * cleanCands.length)];
        } else {
          let bestOffset = cleanCands[0];
          let bestScore = -Infinity;
          for (const cand of cleanCands) {
            const candEnd = cand + clampedNeed;
            let minDist = Infinity;
            for (const [ps, pe] of prior) {
              const d = candEnd <= ps ? ps - candEnd : cand >= pe ? cand - pe : 0;
              if (d < minDist) minDist = d;
            }
            const score = minDist + rng() * 1.1;
            if (score > bestScore) {
              bestScore = score;
              bestOffset = cand;
            }
          }
          srcStart = bestOffset;
        }
        srcEnd = Number((srcStart + clampedNeed).toFixed(2));
      }

      if (targetEnergy !== undefined && entry.binItem.visualAnalysis?.segments?.length) {
        const guided = pickBestSourceStartFromAnalysis(
          entry.binItem.visualAnalysis,
          rs,
          re,
          clampedNeed,
          targetEnergy
        );
        if (guided !== undefined) {
          srcStart = Number(Math.max(rs, Math.min(re - clampedNeed, guided)).toFixed(2));
          srcEnd = Number((srcStart + clampedNeed).toFixed(2));
        }
      }
    }

    const updated = subtractUsedIntervals(
      canonicalSpan,
      [
        ...(usedSlicesByKey.get(entry.contentKey) ?? []).map(
          ([us, ue]): [number, number] => [Math.max(canonicalSpan[0], us - slicePad), ue + slicePad]
        ),
        [Math.max(canonicalSpan[0], srcStart - slicePad), srcEnd + slicePad],
        ...(excludedRangesByKey.get(entry.contentKey) ?? []),
      ],
      minSliceKeep
    );
    freeRangesByKey.set(entry.contentKey, updated);
    recordUsedSlice(entry.contentKey, srcStart, srcEnd, slotOrderIdx, canonicalSpan[0], canonicalSpan[1]);

    return { sourceStartSec: srcStart, rate: entry.rate };
  };

  // Exhaustion fallback strictly clamped inside [initStart .. initEnd]
  const reuseSeqCursorByKey = new Map<string, number>();
  const reusePassByKey = new Map<string, number>();
  const takeExhaustedFallbackSlice = (
    entry: PoolAsset,
    dur: number,
    sequentialOrder: boolean,
    slotOrderIdx: number
  ): { sourceStartSec: number; rate: number } => {
    if (entry.kind === 'image') {
      usageCountByKey.set(entry.contentKey, (usageCountByKey.get(entry.contentKey) ?? 0) + 1);
      lastSlotIdxByKey.set(entry.contentKey, slotOrderIdx);
      const idxs = placedIndicesByKey.get(entry.contentKey) ?? [];
      idxs.push(slotOrderIdx);
      placedIndicesByKey.set(entry.contentKey, idxs);
      return { sourceStartSec: 0, rate: 1.0 };
    }
    const mediaNeed = dur * entry.rate;
    const availSpan = Math.max(0.25, entry.initEnd - entry.initStart);
    if (sequentialOrder) {
      const clampedNeed = Math.min(mediaNeed, availSpan);
      const maxOff = Math.max(0, availSpan - clampedNeed);
      const passCount = reusePassByKey.get(entry.contentKey) ?? 1;
      const storedCur = reuseSeqCursorByKey.get(entry.contentKey);
      const initFallbackShift = Math.min(
        maxOff,
        ((passCount * 0.381966) % 0.85) * Math.min(maxOff, Math.max(0.8, clampedNeed * 0.75))
      );
      const cur = storedCur ?? entry.initStart + initFallbackShift;
      const validCur =
        cur >= entry.initStart && cur + clampedNeed <= entry.initEnd + 0.02
          ? cur
          : entry.initStart + initFallbackShift;
      const srcStart = Number(
        Math.max(entry.initStart, Math.min(entry.initEnd - 0.25, validCur)).toFixed(2)
      );
      const stepEnd = srcStart + Math.min(mediaNeed, entry.initEnd - srcStart) + slicePad;
      if (stepEnd <= entry.initEnd - 0.25) {
        reuseSeqCursorByKey.set(entry.contentKey, Number(stepEnd.toFixed(2)));
      } else {
        const nextPass = passCount + 1;
        reusePassByKey.set(entry.contentKey, nextPass);
        const phaseShift = Math.min(
          maxOff,
          (((nextPass * 0.381966) % 0.85) * Math.min(maxOff, Math.max(0.8, clampedNeed * 0.75)))
        );
        reuseSeqCursorByKey.set(
          entry.contentKey,
          Number((entry.initStart + phaseShift).toFixed(2))
        );
      }
      recordUsedSlice(
        entry.contentKey,
        srcStart,
        Number((srcStart + Math.min(mediaNeed, entry.initEnd - srcStart)).toFixed(2)),
        slotOrderIdx,
        entry.initStart,
        entry.initEnd
      );
      return { sourceStartSec: srcStart, rate: entry.rate };
    }

    const clampedNeed = Math.min(mediaNeed, availSpan);
    const maxOff = Math.max(0, availSpan - clampedNeed);
    const prior = usedSlicesByKey.get(entry.contentKey) ?? [];
    const bucket = ensureVideoBuckets(entry.contentKey, entry.initStart, entry.initEnd);
    let bestOffset = Number((entry.initStart + rng() * maxOff).toFixed(2));
    if (maxOff > 0.2) {
      const cands: number[] = [];
      const GRID_STEPS = 32;
      const binWidth = maxOff / GRID_STEPS;
      const phaseShift = (((prior.length * 0.61803398875 + rng() * 0.35) % 1) * binWidth);
      for (let g = 0; g <= GRID_STEPS; g++) {
        const base = entry.initStart + (g / GRID_STEPS) * maxOff;
        cands.push(Number(base.toFixed(2)));
        if (g < GRID_STEPS) {
          cands.push(
            Number(Math.min(entry.initStart + maxOff, base + phaseShift).toFixed(2))
          );
        }
      }
      for (let k = 0; k < 6; k++) {
        const phiFrac = ((prior.length + k + 1) * 0.61803398875 + rng() * 0.18) % 1;
        cands.push(Number((entry.initStart + phiFrac * maxOff).toFixed(2)));
      }
      for (const [ps, pe] of prior) {
        if (ps - clampedNeed >= entry.initStart) cands.push(Number((ps - clampedNeed - 0.04).toFixed(2)));
        if (pe + 0.04 <= entry.initStart + maxOff) cands.push(Number((pe + 0.04).toFixed(2)));
      }
      const span = Math.max(0.25, bucket.initEnd - bucket.initStart);
      const startDupThreshold = Math.max(0.75, clampedNeed * 0.45);
      const recentStartIdx = Math.max(0, prior.length - 8);
      const distWindowIdx = Math.max(0, prior.length - 4);
      const normSeq = Math.max(1, placementSeq);

      let bestCost = Infinity;

      for (const rawCand of cands) {
        const cand = Number(
          Math.max(entry.initStart, Math.min(entry.initStart + maxOff, rawCand)).toFixed(2)
        );
        const candEnd = cand + clampedNeed;
        const normLo = Math.max(0, Math.min(1, (cand - bucket.initStart) / span));
        const normHi = Math.max(normLo, Math.min(1, (candEnd - bucket.initStart) / span));
        const lo = Math.max(0, Math.min(SLICE_BUCKET_COUNT - 1, Math.floor(normLo * SLICE_BUCKET_COUNT)));
        const hi = Math.max(lo, Math.min(SLICE_BUCKET_COUNT - 1, Math.ceil(normHi * SLICE_BUCKET_COUNT) - 1));
        let sumCount = 0;
        let maxCount = 0;
        let sumLast = 0;
        const bLen = hi - lo + 1;
        for (let b = lo; b <= hi; b++) {
          const c = bucket.counts[b];
          sumCount += c;
          if (c > maxCount) maxCount = c;
          sumLast += bucket.lastUsed[b];
        }
        const avgCount = sumCount / bLen;
        const avgLast = sumLast / bLen;

        // Score against ALL prior slices of this source footage to prevent A->B->A->B frame loops
        let nearStartPenalty = 0;
        let weightedOverlap = 0;
        let recentWeightedDist = prior.length === 0 ? maxOff : Infinity;
        let globalMinStartGap = prior.length === 0 ? maxOff : Infinity;

        for (let pIdx = 0; pIdx < prior.length; pIdx++) {
          const [ps, pe] = prior[pIdx];
          const age = prior.length - 1 - pIdx;
          const recencyWeight = age < 3 ? 3.5 / (1 + age * 0.6) : 1 / (1 + age * 0.35);
          const startGap = Math.abs(cand - ps);
          if (startGap < globalMinStartGap) globalMinStartGap = startGap;
          if (startGap < startDupThreshold) {
            const sev = 1 - startGap / startDupThreshold;
            nearStartPenalty += sev * (pIdx >= recentStartIdx ? 2.2 * recencyWeight : 0.8);
          }
          const overlapSec = Math.max(0, Math.min(candEnd, pe) - Math.max(cand, ps));
          if (overlapSec > 0) {
            weightedOverlap += (overlapSec / Math.max(0.25, clampedNeed)) * recencyWeight;
          }
          if (pIdx >= distWindowIdx) {
            const d = candEnd <= ps ? ps - candEnd : cand >= pe ? cand - pe : -overlapSec;
            const adjDist = d - age * 0.15;
            if (adjDist < recentWeightedDist) recentWeightedDist = adjDist;
          }
        }

        const cost =
          avgCount * 12.0 +
          maxCount * 5.0 +
          nearStartPenalty * 6.5 +
          weightedOverlap * 4.5 +
          (avgLast / normSeq) * 2.5 -
          Math.min(maxOff, Math.max(-clampedNeed, recentWeightedDist)) * 0.35 -
          Math.min(maxOff, globalMinStartGap) * 0.45 -
          rng() * 0.25;

        if (cost < bestCost) {
          bestCost = cost;
          bestOffset = cand;
        }
      }
    }
    recordUsedSlice(
      entry.contentKey,
      bestOffset,
      Number((bestOffset + Math.min(mediaNeed, entry.initEnd - bestOffset)).toFixed(2)),
      slotOrderIdx,
      entry.initStart,
      entry.initEnd
    );
    return { sourceStartSec: bestOffset, rate: entry.rate };
  };

    const buildPlacementForSlot = (
    slot: MusicalSlot,
    slotIdx: number,
    asset: PoolAsset,
    sourceStartSec: number,
    rate: number
  ): AutoBeatSlicePlacement => {
    const isImage = asset.kind === 'image';
    const isShortSlot = slot.dur <= shortBeatMaxSec || slot.beatEndIdx - slot.beatStartIdx <= 2;
    const isCalmSection =
      slot.section === 'intro' || slot.section === 'beatless' || slot.section === 'outro';
    const musicalPalette: SlideTransitionType[] = isImage
      ? ['cut', 'cut', 'crossfade', 'cut', 'cut']
      : ['cut', 'cut', 'zoom_cross', 'crossfade', 'cut'];
    const punchyPalette: SlideTransitionType[] = isImage
      ? ['cut', 'slide', 'wipe_right', 'cut']
      : ['cut', 'zoom_cross', 'wipe_right', 'slide'];
    let trType: SlideTransitionType;
    if (transitionStyle === 'dissolve') {
      trType = 'crossfade';
    } else if (transitionStyle === 'cuts_only' || rhythm === 'beats_1') {
      trType = 'cut';
    } else if (transitionStyle === 'punchy') {
      if (
        (editorialProfile === 'trailer' || editorialProfile === 'edm_drop') &&
        slot.isPreDrop &&
        slot.dur >= 1.2
      ) {
        trType = 'dip_black';
      } else if (slot.section === 'beatless' || (slot.section === 'intro' && slot.dur >= 2.8)) {
        trType = 'crossfade';
      } else if (editorialProfile === 'groove') {
        trType =
          slot.cutImpact >= 0.72
            ? slotIdx % 2 === 0
              ? 'slide'
              : 'wipe_right'
            : slotIdx % 3 === 1
              ? 'cut'
              : 'slide';
      } else {
        trType =
          slot.cutImpact >= 0.72
            ? slotIdx % 4 === 2 && !isImage
              ? 'zoom_cross'
              : 'slide'
            : slot.cutImpact >= 0.52 && slotIdx % 3 === 1
              ? 'wipe_right'
              : punchyPalette[slotIdx % punchyPalette.length];
      }
    } else if (mode === 'auto_rhythm' || rhythm === 'auto') {
      if (slot.isPreDrop && (slot.section === 'beatless' || slot.section === 'buildup') && slot.dur >= 1.6) {
        trType = 'dip_black';
      } else if (rhythm === 'smooth' || isCalmSection || slot.energy < 0.38) {
        trType = 'crossfade';
      } else if (editorialProfile === 'trailer' && slot.isPreDrop && slot.dur >= 1.2) {
        trType = 'dip_black';
      } else if (slot.energy >= 0.45 || slot.cutImpact >= 0.52) {
        const allowZoomTransition =
          (!isImage || (slot.dur >= 2.2 && !isShortSlot && slot.cutImpact >= 0.72)) &&
          (slot.cutImpact >= 0.66 ||
            ((slot.section === 'drop' || slot.energy >= 0.56) && !isImage && slotIdx % 4 === 2));
        trType = allowZoomTransition ? 'zoom_cross' : 'cut';
      } else if (
        asset.binItem.defaultTransitionOut &&
        asset.binItem.defaultTransitionOut !== 'crossfade' &&
        (!isImage || asset.binItem.defaultTransitionOut !== 'zoom_cross')
      ) {
        trType = asset.binItem.defaultTransitionOut;
      } else {
        trType = musicalPalette[slotIdx % musicalPalette.length];
      }
    } else if (
      asset.binItem.defaultTransitionOut &&
      asset.binItem.defaultTransitionOut !== 'crossfade' &&
      (!isImage || asset.binItem.defaultTransitionOut !== 'zoom_cross')
    ) {
      trType = asset.binItem.defaultTransitionOut;
    } else if (mode === 'sequential') {
      trType = isCalmSection || (slot.dur >= 2.8 && slot.energy < 0.45) ? 'crossfade' : 'cut';
    } else if (rhythm === 'smooth') {
      trType = 'crossfade';
    } else {
      trType =
        slot.cutImpact >= 0.6
          ? !isImage && slotIdx % 3 === 0
            ? 'zoom_cross'
            : 'cut'
          : musicalPalette[slotIdx % musicalPalette.length];
    }

    // Never allow zoom_cross on tight short beat photos (prevents abrupt photo jump)
    if (isImage && isShortSlot && trType === 'zoom_cross') {
      trType = 'cut';
    }

    // Tighten active short punches to clean hard cuts unless explicit dissolve is selected,
    // while keeping gentle calm-section dissolves intact.
    const activeQuickFloor =
      !isCalmSection && slot.energy >= 0.38
        ? Math.max(1.25, musicalBeatSec * 2.15)
        : Math.max(0.75, beatSec * 1.35);
    if (
      trType !== 'cut' &&
      transitionStyle !== 'dissolve' &&
      rhythm !== 'smooth' &&
      slot.dur < activeQuickFloor
    ) {
      trType = 'cut';
    }

    const slotIntensity = slot.intensity ?? slot.energy;
    const isCalmLyricalSlot = isCalmSection || (slotIntensity < 0.42 && !slot.isRising);
    if (transitionStyle === 'musical' && isCalmLyricalSlot && !isImage && !slot.isPreDrop && (mode === 'auto_rhythm' || rhythm === 'auto') && slot.dur >= 2.2) {
      trType = 'crossfade';
    } else if (transitionStyle === 'musical' && !isCalmSection && slot.isRising && slot.cutImpact >= 0.52 && slot.dur >= 1.5 && !isImage && (mode === 'auto_rhythm' || rhythm === 'auto')) {
      trType = slotIdx % 2 === 0 ? 'cut' : 'zoom_cross';
    }

    const isCalmVocalVerse =
      slot.section === 'verse' &&
      (vocalPresence[slot.beatStartIdx] ?? 0) >= 0.68 &&
      slot.cutImpact < 0.56 &&
      !slot.isRising;
    const isSlowDissolve =
      transitionStyle === 'dissolve' ||
      rhythm === 'smooth' ||
      isCalmSection ||
      ((mode === 'auto_rhythm' || rhythm === 'auto') &&
        ((slot.energy < 0.36 && !slot.isRising) || isCalmLyricalSlot || isCalmVocalVerse));
    const allowLongDissolve =
      transitionStyle === 'dissolve' ||
      rhythm === 'smooth' ||
      isCalmSection ||
      isCalmLyricalSlot ||
      isCalmVocalVerse ||
      editorialProfile === 'dream' ||
      editorialProfile === 'acoustic';
    const maxDissolveSec =
      editorialProfile === 'dream' ? 0.85 : allowLongDissolve ? 0.68 : 0.36;
    const isWhipOrMotion =
      trType === 'wipe_right' || trType === 'slide' || trType === 'zoom_cross';

    const idealTrans =
      trType === 'cut'
        ? 0
        : trType === 'dip_black'
          ? Number(Math.max(0.16, Math.min(0.28, beatSec * 0.48, slot.dur * 0.22)).toFixed(3))
          : isWhipOrMotion
            ? Number(Math.max(0.09, Math.min(0.135, beatSec * 0.26, slot.dur * 0.16)).toFixed(3))
            : isSlowDissolve
              ? Number(
                  Math.max(
                    0.35,
                    Math.min(maxDissolveSec, beatSec * (editorialProfile === 'dream' ? 1.15 : 0.95), slot.dur * 0.32)
                  ).toFixed(3)
                )
              : Number(
                  Math.max(
                    0.18,
                    Math.min(0.34, beatSec * 0.55, slot.dur * 0.22)
                  ).toFixed(3)
                );

    // Editorial alternating camera choreography: push-in, lateral pan drift, tilt, or pull-out,
    // scaled smoothly by `cutImpact`, lyrical calm vs rising-tone acceleration, and epic climax.
    // Short punch photos (<1.85s or short beat slots) stay strictly static (1.0 -> 1.0, pan=0).
    const isShortPunchPhoto = isImage && (isShortSlot || slot.dur < 1.85);
    const dynamicsGain = isCalmLyricalSlot
      ? 0.72
      : slot.isRising
        ? 1.24
        : slotIntensity >= 0.72 || slot.section === 'drop'
          ? 1.18
          : 1.0;
    let scaleStart = 1.0;
    let scaleEnd = 1.0;
    let panStartX = 0;
    let panStartY = 0;
    let panEndX = 0;
    let panEndY = 0;

    if (motionLevel !== 'off' && !isShortPunchPhoto) {
      const camPattern = slotIdx % 4;
      if (motionLevel === 'gentle') {
        const pushAmt = Math.max(0.02, Math.min(0.052, (0.022 + slot.cutImpact * 0.017) * dynamicsGain));
        scaleStart = 1.0;
        if (camPattern === 0 || slot.isRising) {
          scaleEnd = Number((1 + pushAmt).toFixed(3));
        } else if (camPattern === 1) {
          scaleEnd = Number((1 + pushAmt * 0.92).toFixed(3));
          panStartX = -0.006;
          panEndX = 0.011;
        } else if (camPattern === 2) {
          scaleEnd = Number((1 + pushAmt * 0.88).toFixed(3));
          panStartY = 0.005;
          panEndY = -0.008;
        } else {
          scaleEnd = Number((1 + pushAmt * 0.92).toFixed(3));
          panStartX = 0.006;
          panEndX = -0.011;
        }
      } else {
        // Dynamic editorial motion: bold push-ins, lateral sweeps, and pull-out reveals scaled by cutImpact & dynamics
        const dynPush = Math.max(0.032, Math.min(0.095, (0.036 + slot.cutImpact * 0.036) * dynamicsGain));
        if (camPattern === 0 || slot.isRising) {
          scaleStart = 1.0;
          scaleEnd = Number((1 + dynPush).toFixed(3));
        } else if (camPattern === 1) {
          scaleStart = 1.042;
          scaleEnd = 1.042;
          panStartX = -0.017;
          panEndX = 0.017;
        } else if (camPattern === 2 && !isImage) {
          scaleStart = Number((1 + dynPush * 0.92).toFixed(3));
          scaleEnd = 1.0;
          panStartY = 0.006;
          panEndY = 0;
        } else {
          scaleStart = 1.042;
          scaleEnd = 1.042;
          panStartX = 0.017;
          panEndX = -0.017;
        }
      }
    }

    const easing: KeyframeEasing =
      slot.section === 'drop' || slot.cutImpact >= 0.62
        ? 'ease_out'
        : slot.isRising
          ? 'ease_in_out'
          : 'ease_in_out';

    return {
      binItemId: asset.binItem.id,
      startSec: Number(slot.startSec.toFixed(3)),
      durationSec: Number(Math.max(0.4, slot.dur).toFixed(3)),
      sourceStartSec,
      playbackRate: rate,
      transitionOut: trType,
      transitionDurationSec: idealTrans,
      scaleStart,
      scaleEnd,
      panStartX,
      panStartY,
      panEndX,
      panEndY,
      easing,
      cutImpact: Number(slot.cutImpact.toFixed(3)),
    };
  };

  return {
    allShortPool,
    splitFloor,
    isTrimmedOk,
    canAssetFitUnused,
    hasAnyUnusedFootage,
    unlockSecondaryEdgeRanges,
    takeUnusedSlice,
    takeExhaustedFallbackSlice,
    buildPlacementForSlot,
  };
}
