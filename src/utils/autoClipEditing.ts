import { MediaBinItem, VisualMediaState } from '../types/studio';
import { AutoBeatSlicePlacement, AutoClipGenerateConfig } from './autoClipPresets';
import { resolveSafeVideoSourceRange } from './timelineGeometry';
import { TrackBeatGrid } from './audioStructure';
import { generateAutoClipPlan } from './autoClipPlanner';

export interface AutoReplaceClipResult {
  binItem: MediaBinItem;
  sourceStartSec: number;
  playbackRate: number;
}

export function getMediaContentSignature(
  item: Pick<
    MediaBinItem | VisualMediaState,
    'kind' | 'fileName' | 'fileSize' | 'url' | 'width' | 'height' | 'videoDuration'
  > & {
    defaultDurationSec?: number;
    generatorId?: string;
  }
): string {
  if (item.kind === 'generator') {
    return `gen:${item.generatorId || item.fileName || 'fx'}`;
  }
  const cleanName = (item.fileName || '').trim().toLowerCase();
  const sizeKey = item.fileSize !== undefined && item.fileSize > 0 ? `:${item.fileSize}` : '';
  if (item.kind === 'image') {
    return cleanName ? `img:${cleanName}:${item.width}x${item.height}${sizeKey}` : `url:${item.url}`;
  }
  const durKey = Math.round((item.videoDuration ?? item.defaultDurationSec ?? 0) * 10);
  return cleanName
    ? `vid:${cleanName}:${durKey}:${item.width}x${item.height}${sizeKey}`
    : `url:${item.url}`;
}

export interface AutoReplaceClipOptions {
  /** Ordered list (oldest -> newest) of canonical content signatures recently rejected in this timeline slot */
  recentRejectedSignatures?: string[];
  /** Previously tried video slices in this slot so same-video retries explore fresh segments */
  recentVideoSlicesBySignature?: Map<string, Array<[number, number]>>;
}

/**
 * Picks an automatic replacement clip from Media Bin for a timeline clip,
 * avoiding both the current clip and adjacent timeline neighbors while
 * rotating across the full Media Bin without getting trapped in small loops.
 */
export function pickAutoReplacementForTimelineClip(
  targetClip: VisualMediaState,
  timelineItems: VisualMediaState[],
  binItems: MediaBinItem[],
  excludeEdgeSec = 5,
  rng: () => number = Math.random,
  options: AutoReplaceClipOptions = {}
): AutoReplaceClipResult | null {
  if (binItems.length === 0) return null;
  const targetIdx = timelineItems.findIndex((c) => c.id === targetClip.id);
  const targetSig = getMediaContentSignature(targetClip);
  const prevClip = targetIdx > 0 ? timelineItems[targetIdx - 1] : null;
  const nextClip =
    targetIdx >= 0 && targetIdx + 1 < timelineItems.length ? timelineItems[targetIdx + 1] : null;
  const prev2Clip = targetIdx > 1 ? timelineItems[targetIdx - 2] : null;
  const next2Clip =
    targetIdx >= 0 && targetIdx + 2 < timelineItems.length ? timelineItems[targetIdx + 2] : null;
  const prevSig = prevClip ? getMediaContentSignature(prevClip) : null;
  const nextSig = nextClip ? getMediaContentSignature(nextClip) : null;
  const prev2Sig = prev2Clip ? getMediaContentSignature(prev2Clip) : null;
  const next2Sig = next2Clip ? getMediaContentSignature(next2Clip) : null;

  const usageBySig = new Map<string, number>();
  const usedSlicesBySig = new Map<string, Array<[number, number]>>();
  for (const item of timelineItems) {
    if (item.id === targetClip.id) continue;
    const sig = getMediaContentSignature(item);
    usageBySig.set(sig, (usageBySig.get(sig) ?? 0) + 1);
    if (item.kind === 'video') {
      const list = usedSlicesBySig.get(sig) ?? [];
      const s = Math.max(0, item.sourceStartSec || 0);
      const e = s + Math.max(0.4, item.durationSec || 4) * Math.max(0.25, item.playbackRate || 1);
      list.push([s, e]);
      usedSlicesBySig.set(sig, list);
    }
  }
  if (targetClip.kind === 'video') {
    const list = usedSlicesBySig.get(targetSig) ?? [];
    const s = Math.max(0, targetClip.sourceStartSec || 0);
    const e =
      s + Math.max(0.4, targetClip.durationSec || 4) * Math.max(0.25, targetClip.playbackRate || 1);
    list.push([s, e]);
    usedSlicesBySig.set(targetSig, list);
  }
  if (options.recentVideoSlicesBySignature) {
    for (const [sig, ranges] of options.recentVideoSlicesBySignature.entries()) {
      const list = usedSlicesBySig.get(sig) ?? [];
      list.push(...ranges);
      usedSlicesBySig.set(sig, list);
    }
  }

  // Deduplicate identical bin uploads by content signature so duplicate files don't bias weight
  const uniqueBySig = new Map<string, MediaBinItem>();
  for (const b of binItems) {
    const sig = getMediaContentSignature(b);
    if (!uniqueBySig.has(sig)) uniqueBySig.set(sig, b);
  }
  const uniquePool = Array.from(uniqueBySig.values());

  const diffCurrent = uniquePool.filter((b) => getMediaContentSignature(b) !== targetSig);
  const stage1 = diffCurrent.length > 0 ? diffCurrent : uniquePool;
  const nonAdj = stage1.filter((b) => {
    const sig = getMediaContentSignature(b);
    return sig !== prevSig && sig !== nextSig;
  });
  const stage2 = nonAdj.length > 0 ? nonAdj : stage1;
  const nonPingPong =
    stage2.length > 1
      ? stage2.filter((b) => {
          const sig = getMediaContentSignature(b);
          return sig !== prev2Sig && sig !== next2Sig;
        })
      : stage2;
  const stage3 = nonPingPong.length > 0 ? nonPingPong : stage2;

  const recentHistory = options.recentRejectedSignatures ?? [];
  const recentSet = new Set(recentHistory);
  const unseenInSlot = stage3.filter((b) => !recentSet.has(getMediaContentSignature(b)));

  // If all stage3 items were already tried in this slot, exclude only the most recently seen batch
  // and rank remaining items oldest-seen first so rotation spans the full bin smoothly without A<->B ping-pong.
  let candidatePool: MediaBinItem[];
  if (unseenInSlot.length > 0) {
    candidatePool = unseenInSlot;
  } else if (stage3.length > 1 && recentHistory.length > 0) {
    const coolBanCount = Math.min(stage3.length - 1, Math.max(1, Math.floor(stage3.length * 0.5)));
    const recentCoolBan = new Set(recentHistory.slice(-coolBanCount));
    const cooled = stage3.filter((b) => !recentCoolBan.has(getMediaContentSignature(b)));
    candidatePool = cooled.length > 0 ? cooled : stage3;
  } else {
    candidatePool = stage3;
  }

  const slotDur = Math.max(0.4, targetClip.durationSec || 4);
  const preferVideo = slotDur > 2.6;
  const minUsage = Math.min(...candidatePool.map((b) => usageBySig.get(getMediaContentSignature(b)) ?? 0));
  const broadMinTier = candidatePool.filter(
    (b) => (usageBySig.get(getMediaContentSignature(b)) ?? 0) <= minUsage + 2
  );
  const activePool =
    broadMinTier.length >= Math.min(4, candidatePool.length) ? broadMinTier : candidatePool;

  const recentLastIndex = new Map<string, number>();
  for (let idx = 0; idx < recentHistory.length; idx++) {
    recentLastIndex.set(recentHistory[idx], idx);
  }

  const scoredPool = activePool.map((b) => {
    const sig = getMediaContentSignature(b);
    const uses = usageBySig.get(sig) ?? 0;
    const relUses = Math.max(0, uses - minUsage);
    // Keep random spread larger than kind/usage weights so all fresh candidates rotate cleanly
    let score = -relUses * 0.55 + rng() * 1.9;
    const lastTriedIdx = recentLastIndex.get(sig);
    if (lastTriedIdx !== undefined && recentHistory.length > 0) {
      score -= ((lastTriedIdx + 1) / recentHistory.length) * 1.6;
    }
    if (preferVideo && b.kind === 'video') {
      const safe = resolveSafeVideoSourceRange(b, excludeEdgeSec);
      const rate = Math.max(0.25, Math.min(4, b.defaultPlaybackRate ?? 1.0));
      score += safe.usableSpanSec / rate >= slotDur ? 0.95 : 0.45;
    } else if (!preferVideo && b.kind === 'image') {
      score += 0.65;
    }
    return { item: b, score };
  });
  scoredPool.sort((a, b) => b.score - a.score);
  const chosen = scoredPool[0].item;
  const chosenSig = getMediaContentSignature(chosen);

  if (chosen.kind !== 'video') {
    return {
      binItem: chosen,
      sourceStartSec: 0,
      playbackRate: 1.0,
    };
  }

  const rate = Math.max(0.25, Math.min(4, chosen.defaultPlaybackRate ?? 1.0));
  const safe = resolveSafeVideoSourceRange(chosen, excludeEdgeSec);
  const need = slotDur * rate;
  const maxOff = Math.max(0, safe.usableSpanSec - Math.min(need, safe.usableSpanSec));
  const prior = usedSlicesBySig.get(chosenSig) ?? [];

  let bestStart = safe.sourceStartSec;
  if (maxOff > 0.2) {
    if (prior.length === 0) {
      bestStart = Number((safe.sourceStartSec + rng() * maxOff).toFixed(2));
    } else {
      let bestScore = -Infinity;
      const STEPS = 18;
      for (let k = 0; k <= STEPS; k++) {
        const cand = Number(
          (
            safe.sourceStartSec +
            Math.min(maxOff, Math.max(0, ((k + rng() * 0.65) / (STEPS + 1)) * maxOff))
          ).toFixed(2)
        );
        const candEnd = cand + Math.min(need, safe.usableSpanSec);
        let minDist = Infinity;
        let totalOverlap = 0;
        for (const [ps, pe] of prior) {
          const overlap = Math.max(0, Math.min(candEnd, pe) - Math.max(cand, ps));
          totalOverlap += overlap;
          const d = candEnd <= ps ? ps - candEnd : cand >= pe ? cand - pe : -overlap;
          if (d < minDist) minDist = d;
        }
        const score = minDist - totalOverlap * 4 + rng() * 0.55;
        if (score > bestScore) {
          bestScore = score;
          bestStart = cand;
        }
      }
    }
  }

  return {
    binItem: chosen,
    sourceStartSec: bestStart,
    playbackRate: rate,
  };
}

export interface LockedPlanGapResult {
  lockedClips: VisualMediaState[];
  placements: AutoBeatSlicePlacement[];
}

/**
 * Generates fresh Auto-Clip slices around any user-locked timeline clips (`clip.locked === true`)
 * while preserving locked clip timing and excluding locked media slices from reuse so
 * hero shots stay anchored across regenerations without overlaps or duplicate frames.
 */
export function planAutoClipsAroundLocked(
  existingItems: VisualMediaState[],
  binItems: MediaBinItem[],
  beatGrid: TrackBeatGrid,
  manualMarkersAbs: number[],
  trimBase: number,
  maxTimelineSec: number,
  autoCfg: AutoClipGenerateConfig,
  options: {
    hasAudio?: boolean;
    monoData?: Float32Array;
    sampleRate?: number;
    excludeUsedContentKeys?: Set<string>;
    preferAvoidUrls?: Set<string>;
    preferAvoidVideoRangesByUrl?: Map<string, Array<[number, number]>>;
  } = {}
): LockedPlanGapResult {
  const lockedRaw = existingItems
    .filter((c) => Boolean(c.locked))
    .map((c) => {
      const st = Math.max(0, Number((c.startSec ?? 0).toFixed(3)));
      const dur = Math.max(0.4, Number((c.durationSec || 0.4).toFixed(3)));
      return { ...c, startSec: st, durationSec: dur };
    })
    .filter((c) => c.startSec < maxTimelineSec - 0.1)
    .sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));

  // Clamp locked intervals so they never overlap one another or overrun maxTimelineSec
  const lockedClips: VisualMediaState[] = [];
  let lockCursor = 0;
  for (const lc of lockedRaw) {
    const startSec = Math.max(lockCursor, lc.startSec ?? 0);
    const maxAllowed = Math.max(0, maxTimelineSec - startSec);
    if (maxAllowed < 0.4) continue;
    const dur = Math.min(lc.durationSec, maxAllowed);
    lockedClips.push({
      ...lc,
      startSec: Number(startSec.toFixed(3)),
      durationSec: Number(dur.toFixed(3)),
    });
    lockCursor = Number((startSec + dur).toFixed(3));
  }

  const effectiveLimit =
    autoCfg.targetDurationSec && autoCfg.targetDurationSec > 0.5
      ? Math.min(maxTimelineSec, autoCfg.targetDurationSec)
      : maxTimelineSec;

  if (lockedClips.length === 0) {
    const placements = generateAutoClipPlan(
      binItems,
      beatGrid,
      manualMarkersAbs,
      trimBase,
      effectiveLimit,
      {
        mode: autoCfg.mode,
        rhythm: autoCfg.rhythm,
        editorialProfile: autoCfg.editorialProfile,
        transitionStyle: autoCfg.transitionStyle,
        motionLevel: autoCfg.motionLevel,
        mediaPriority: autoCfg.mediaPriority,
        minClipSec: autoCfg.minClipSec,
        maxClipSec: autoCfg.maxClipSec,
        maxPhotoSec: autoCfg.maxPhotoSec,
        targetDurationSec: autoCfg.targetDurationSec,
        startOffsetSec: 0,
        avoidAdjacentRepeat: autoCfg.avoidAdjacentRepeat,
        shuffleOrder: autoCfg.shuffleOrder,
        sourceOrder: autoCfg.sourceOrder,
        excludeEdgeSec: autoCfg.excludeEdgeSec ?? 5,
        preferAvoidUrls: options.preferAvoidUrls,
        preferAvoidVideoRangesByUrl: options.preferAvoidVideoRangesByUrl,
        fillToTargetEnd: Boolean(options.hasAudio),
        strictSingleUse: !autoCfg.allowReuseWhenExhausted,
        allowVideoSliceOnce: Boolean(autoCfg.allowVideoSliceOnce),
        hasAudio: Boolean(options.hasAudio),
        monoData: options.monoData,
        sampleRate: options.sampleRate,
        excludeUsedContentKeys:
          autoCfg.allowReuseWhenExhausted || autoCfg.allowVideoSliceOnce
            ? undefined
            : options.excludeUsedContentKeys,
        syncAnalysisMode: autoCfg.syncAnalysisMode,
        arrangementDynamics: autoCfg.arrangementDynamics,
        variationSeed: autoCfg.variationSeed,
      }
    );
    return { lockedClips: [], placements };
  }

  const usedUrls = new Set<string>();
  const usedVideoRanges = new Map<string, Array<[number, number]>>();
  const usedContentKeys = new Set(options.excludeUsedContentKeys ?? []);
  for (const lc of lockedClips) {
    usedContentKeys.add(getMediaContentSignature(lc));
    if (!lc.url) continue;
    if (lc.kind === 'image') {
      usedUrls.add(lc.url);
    } else if (lc.kind === 'video') {
      const list = usedVideoRanges.get(lc.url) ?? [];
      const srcStart = Math.max(0, lc.sourceStartSec || 0);
      const srcEnd = srcStart + lc.durationSec * Math.max(0.25, lc.playbackRate || 1);
      list.push([Number(srcStart.toFixed(2)), Number(srcEnd.toFixed(2))]);
      usedVideoRanges.set(lc.url, list);
    }
  }

  // Build open intervals [gapStart, gapEnd] around locked clips
  const gaps: Array<[number, number]> = [];
  let cursor = 0;
  for (const lc of lockedClips) {
    const st = lc.startSec ?? 0;
    if (st - cursor >= 0.45) {
      gaps.push([Number(cursor.toFixed(3)), Number(st.toFixed(3))]);
    }
    cursor = Math.max(cursor, st + lc.durationSec);
  }
  const outerEnd = options.hasAudio
    ? effectiveLimit
    : Math.max(effectiveLimit, cursor + 24);
  if (outerEnd - cursor >= 0.45) {
    gaps.push([Number(cursor.toFixed(3)), Number(outerEnd.toFixed(3))]);
  }

  const binById = new Map(binItems.map((b) => [b.id, b]));
  const allPlacements: AutoBeatSlicePlacement[] = [];
  gaps.forEach(([gapStart, gapEnd], gapIdx) => {
    const gapSpan = Number((gapEnd - gapStart).toFixed(3));
    if (gapSpan < 0.45) return;
    const gapSeed =
      autoCfg.variationSeed !== undefined
        ? (autoCfg.variationSeed + (gapIdx + 1) * 7919) >>> 0
        : undefined;
    const gapPlacements = generateAutoClipPlan(
      binItems,
      beatGrid,
      manualMarkersAbs,
      trimBase,
      gapEnd,
      {
        mode: autoCfg.mode,
        rhythm: autoCfg.rhythm,
        editorialProfile: autoCfg.editorialProfile,
        transitionStyle: autoCfg.transitionStyle,
        motionLevel: autoCfg.motionLevel,
        mediaPriority: autoCfg.mediaPriority,
        minClipSec: Math.min(autoCfg.minClipSec, Math.max(0.45, gapSpan * 0.9)),
        maxClipSec: autoCfg.maxClipSec,
        maxPhotoSec: autoCfg.maxPhotoSec,
        targetDurationSec: gapSpan,
        startOffsetSec: gapStart,
        avoidAdjacentRepeat: autoCfg.avoidAdjacentRepeat,
        shuffleOrder: autoCfg.shuffleOrder,
        sourceOrder: autoCfg.sourceOrder,
        excludeEdgeSec: autoCfg.excludeEdgeSec ?? 5,
        excludeUsedUrls: usedUrls,
        excludeUsedContentKeys:
          autoCfg.allowReuseWhenExhausted || autoCfg.allowVideoSliceOnce
            ? undefined
            : usedContentKeys,
        excludeVideoRangesByUrl: usedVideoRanges,
        preferAvoidUrls: options.preferAvoidUrls,
        preferAvoidVideoRangesByUrl: options.preferAvoidVideoRangesByUrl,
        fillToTargetEnd: true,
        strictSingleUse: !autoCfg.allowReuseWhenExhausted,
        allowVideoSliceOnce: Boolean(autoCfg.allowVideoSliceOnce),
        hasAudio: Boolean(options.hasAudio),
        monoData: options.monoData,
        sampleRate: options.sampleRate,
        syncAnalysisMode: autoCfg.syncAnalysisMode,
        arrangementDynamics: autoCfg.arrangementDynamics,
        variationSeed: gapSeed,
      }
    );
    for (const p of gapPlacements) {
      allPlacements.push(p);
      const asset = binById.get(p.binItemId);
      if (!asset?.url) continue;
      usedContentKeys.add(getMediaContentSignature(asset));
      if (asset.kind === 'image') {
        usedUrls.add(asset.url);
      } else {
        const list = usedVideoRanges.get(asset.url) ?? [];
        const sEnd = p.sourceStartSec + p.durationSec * Math.max(0.25, p.playbackRate || 1);
        list.push([Number(p.sourceStartSec.toFixed(2)), Number(sEnd.toFixed(2))]);
        usedVideoRanges.set(asset.url, list);
      }
    }
  });

  allPlacements.sort((a, b) => a.startSec - b.startSec);
  return { lockedClips, placements: allPlacements };
}

/**
 * Regenerates only the clips overlapping `[sectionStartSec, sectionEndSec]` while keeping
 * every clip outside that section untouched and excluding already-used files/slices outside the section.
 */
export function planSectionRegeneration(
  existingItems: VisualMediaState[],
  binItems: MediaBinItem[],
  beatGrid: TrackBeatGrid,
  manualMarkersAbs: number[],
  trimBase: number,
  sectionStartSec: number,
  sectionEndSec: number,
  autoCfg: AutoClipGenerateConfig,
  options: {
    hasAudio?: boolean;
    monoData?: Float32Array;
    sampleRate?: number;
  } = {}
): { preservedClips: VisualMediaState[]; placements: AutoBeatSlicePlacement[] } {
  const safeStart = Math.max(0, Number(sectionStartSec.toFixed(3)));
  const safeEnd = Math.max(safeStart + 0.5, Number(sectionEndSec.toFixed(3)));
  const span = Number((safeEnd - safeStart).toFixed(3));

  const preservedClips: VisualMediaState[] = [];
  for (const c of existingItems) {
    const cs = Math.max(0, c.startSec ?? 0);
    const cd = Math.max(0.4, c.durationSec || 0.4);
    const ce = cs + cd;
    if (ce <= safeStart + 0.05 || cs >= safeEnd - 0.05) {
      preservedClips.push(c);
      continue;
    }
    const leftDur = Number((safeStart - cs).toFixed(3));
    if (leftDur >= 0.4) {
      preservedClips.push({
        ...c,
        startSec: Number(cs.toFixed(3)),
        durationSec: leftDur,
        transitionOut: 'cut',
        transitionDurationSec: 0,
      });
    }
    const rightDur = Number((ce - safeEnd).toFixed(3));
    if (rightDur >= 0.4) {
      const rate = Math.max(0.25, c.playbackRate || 1);
      const rawNextStart = (c.sourceStartSec || 0) + (safeEnd - cs) * rate;
      const vDur = c.videoDuration || 0;
      const nextSourceStart =
        c.kind === 'video'
          ? Number((vDur > 0.2 ? rawNextStart % vDur : rawNextStart).toFixed(2))
          : c.sourceStartSec;
      const alreadyKeptLeft = leftDur >= 0.4;
      preservedClips.push({
        ...c,
        id: alreadyKeptLeft ? `${c.id}-tail` : c.id,
        startSec: safeEnd,
        durationSec: rightDur,
        sourceStartSec: nextSourceStart,
        videoElement: alreadyKeptLeft ? undefined : c.videoElement,
      });
    }
  }

  const usedUrls = new Set<string>();
  const usedContentKeys = new Set<string>();
  const usedVideoRanges = new Map<string, Array<[number, number]>>();
  for (const c of preservedClips) {
    usedContentKeys.add(getMediaContentSignature(c));
    if (!c.url) continue;
    if (c.kind === 'image') {
      usedUrls.add(c.url);
    } else if (c.kind === 'video') {
      const list = usedVideoRanges.get(c.url) ?? [];
      const s0 = Math.max(0, c.sourceStartSec || 0);
      const s1 = s0 + c.durationSec * Math.max(0.25, c.playbackRate || 1);
      list.push([Number(s0.toFixed(2)), Number(s1.toFixed(2))]);
      usedVideoRanges.set(c.url, list);
    }
  }

  const placements = generateAutoClipPlan(
    binItems,
    beatGrid,
    manualMarkersAbs,
    trimBase,
    safeEnd,
    {
      mode: autoCfg.mode,
      rhythm: autoCfg.rhythm,
      editorialProfile: autoCfg.editorialProfile,
      transitionStyle: autoCfg.transitionStyle,
      motionLevel: autoCfg.motionLevel,
      mediaPriority: autoCfg.mediaPriority,
      minClipSec: Math.min(autoCfg.minClipSec, Math.max(0.45, span * 0.9)),
      maxClipSec: autoCfg.maxClipSec,
      maxPhotoSec: autoCfg.maxPhotoSec,
      targetDurationSec: span,
      startOffsetSec: safeStart,
      avoidAdjacentRepeat: autoCfg.avoidAdjacentRepeat,
      shuffleOrder: autoCfg.shuffleOrder,
      sourceOrder: autoCfg.sourceOrder,
      excludeEdgeSec: autoCfg.excludeEdgeSec ?? 5,
      excludeUsedUrls: usedUrls,
      excludeUsedContentKeys:
        autoCfg.allowReuseWhenExhausted || autoCfg.allowVideoSliceOnce
          ? undefined
          : usedContentKeys,
      excludeVideoRangesByUrl: usedVideoRanges,
      fillToTargetEnd: true,
      strictSingleUse: !autoCfg.allowReuseWhenExhausted,
      allowVideoSliceOnce: Boolean(autoCfg.allowVideoSliceOnce),
      hasAudio: Boolean(options.hasAudio),
      monoData: options.monoData,
      sampleRate: options.sampleRate,
      syncAnalysisMode: autoCfg.syncAnalysisMode,
      arrangementDynamics: autoCfg.arrangementDynamics,
      variationSeed: autoCfg.variationSeed ?? Math.floor(Math.random() * 0xffffffff),
    }
  );

  return { preservedClips, placements };
}






