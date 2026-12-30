import { MediaBinItem, SyncAnalysisMode } from '../types/studio';
import {
  AutoBeatSlicePlacement,
  AutoClipEditorialProfile,
  AutoClipMediaPriority,
  AutoClipMode,
  AutoClipMotionLevel,
  AutoClipRhythm,
  AutoClipSourceOrder,
  AutoClipTransitionStyle,
  createSeededRng,
} from './autoClipPresets';
import { compareMediaByCreatedDate } from './mediaDate';
import { hammingDistanceHex64 } from './mediaVisualAnalyzer';
import { resolveSafeVideoSourceRange } from './timelineGeometry';
import { subtractUsedIntervals, TrackBeatGrid } from './audioStructure';
import {
  createAutoClipPoolState,
  getAssetContentKey,
  PoolAsset,
  PoolImage,
  PoolVideo,
} from './autoClipPool';
import { MusicalSlot, planMusicalSlots } from './autoClipSlotPlanner';
import { createAutoClipSliceAllocator } from './autoClipSliceAllocator';
/**
 * Generates a composition-, beat-, melody-, and transition-aware montage:
 * - Analyzes song structure (intro / beatless / buildup / drop / verse / outro) so
 *   calm/beatless passages breathe on melodic chord changes, crescendos accelerate into
 *   drop downbeats, and drops hit with rhythmic energy.
 * - Budgets transition durations & video tail headroom per cut slot.
 * - Uses `variationSeed` for genuinely distinct takes across regenerations.
 */
export function generateAutoClipPlan(
  binItems: MediaBinItem[],
  beatGrid: TrackBeatGrid,
  manualMarkersAbs: number[],
  trimStart: number,
  maxTimelineSec: number,
  options: {
    mode?: AutoClipMode;
    rhythm?: AutoClipRhythm;
    editorialProfile?: AutoClipEditorialProfile;
    transitionStyle?: AutoClipTransitionStyle;
    motionLevel?: AutoClipMotionLevel;
    mediaPriority?: AutoClipMediaPriority;
    minClipSec?: number;
    maxClipSec?: number;
    maxPhotoSec?: number;
    targetDurationSec?: number | null;
    startOffsetSec?: number;
    avoidAdjacentRepeat?: boolean;
    shuffleOrder?: boolean;
    sourceOrder?: AutoClipSourceOrder;
    excludeEdgeSec?: number;
    excludeUsedUrls?: Set<string>;
    excludeVideoRangesByUrl?: Map<string, Array<[number, number]>>;
    excludeUsedContentKeys?: Set<string>;
    preferAvoidUrls?: Set<string>;
    preferAvoidVideoRangesByUrl?: Map<string, Array<[number, number]>>;
    fillToTargetEnd?: boolean;
    strictSingleUse?: boolean;
    allowVideoSliceOnce?: boolean;
    hasAudio?: boolean;
    monoData?: Float32Array;
    sampleRate?: number;
    syncAnalysisMode?: SyncAnalysisMode;
    arrangementDynamics?: number;
    variationSeed?: number;
    rng?: () => number;
  } = {}
): AutoBeatSlicePlacement[] {
  binItems = binItems.filter((b) => b.roleTag !== 'hide');
  if (binItems.length === 0) return [];
  const sourceOrder: AutoClipSourceOrder = options.sourceOrder ?? 'library';
  if (sourceOrder === 'date_asc' || sourceOrder === 'date_desc') {
    const dir = sourceOrder === 'date_asc' ? 'asc' : 'desc';
    binItems = [...binItems].sort((a, b) => compareMediaByCreatedDate(a, b, dir));
  }
  const mode: AutoClipMode = options.mode ?? 'auto_rhythm';
  const rawRhythm = options.rhythm ?? 'auto';
  const rhythm: Exclude<AutoClipRhythm, 'mixed'> = rawRhythm === 'mixed' ? 'auto' : rawRhythm;
  const editorialProfile: AutoClipEditorialProfile =
    options.editorialProfile ??
    (mode === 'sequential'
      ? 'sequential'
      : mode === 'random'
        ? rhythm === 'beats_1'
          ? 'beat_flash'
          : 'remix'
        : rhythm === 'smooth'
          ? 'cinema_flow'
          : 'story_arc');
  const transitionStyle: AutoClipTransitionStyle = options.transitionStyle ?? 'musical';
  const motionLevel: AutoClipMotionLevel = options.motionLevel ?? 'gentle';
  const mediaPriority: AutoClipMediaPriority = options.mediaPriority ?? 'auto';
  const avoidAdjacentRepeat = options.avoidAdjacentRepeat ?? true;
  const shouldShuffle = options.shuffleOrder ?? mode !== 'sequential';
  const strictSingleUse = options.strictSingleUse ?? false;
  const uniqueVideoSourceOnly = strictSingleUse && !(options.allowVideoSliceOnce ?? false);
  const fillToTargetEnd = options.fillToTargetEnd ?? false;
  const hasAudio = options.hasAudio ?? true;
  const excludeEdgeSec = Math.max(0, options.excludeEdgeSec ?? 5);
  const syncAnalysisMode: SyncAnalysisMode = options.syncAnalysisMode ?? 'energy_arrangement';
  const isGridOnlySync = syncAnalysisMode === 'grid_only';
  const arrangementDynamics = Math.max(0, Math.min(1, options.arrangementDynamics ?? 0.7));
  const dynWeight = isGridOnlySync ? 0.12 : 0.35 + arrangementDynamics * 0.9;
  const rng =
    options.rng ??
    (options.variationSeed !== undefined ? createSeededRng(options.variationSeed) : Math.random);
  const beatSec =
    beatGrid.beatSec > 0.2 && beatGrid.beatSec < 1.5 ? beatGrid.beatSec : 0.5;
  const startOffsetSec = Math.max(0, Number((options.startOffsetSec ?? 0).toFixed(3)));

  // Prepare media pool up-front so Stage 1 & Stage 2 share exact knowledge of mixed photo + video assets.

  const poolState = createAutoClipPoolState({
    binItems,
    excludeEdgeSec,
    strictSingleUse,
    uniqueVideoSourceOnly,
    shouldShuffle,
    rng,
    excludeUsedUrls: options.excludeUsedUrls,
    excludeVideoRangesByUrl: options.excludeVideoRangesByUrl,
    excludeUsedContentKeys: options.excludeUsedContentKeys,
    preferAvoidUrls: options.preferAvoidUrls,
    preferAvoidVideoRangesByUrl: options.preferAvoidVideoRangesByUrl,
  });
  if (!poolState) return [];

  const {
    pool,
    poolVideos,
    poolImages,
    freeRangesByKey,
    usedImageKeys,
    usedSlicesByKey,
    usageCountByKey,
    excludedSourceKeys,
    excludedImgKeys,
    excludedRangesByKey,
    softExcludedImgKeys,
    softExcludedRangesByKey,
    secondaryEdgeRangesByKey,
    minSliceKeep,
    slicePad,
    getMinSlotDist,
  } = poolState;

  // Normalize double-time tempos (>= ~156 BPM / beatSec < 0.385s): treat 2 raw pulses as 1 musical beat
  // and 8 raw beats as 1 musical 4/4 bar unless user explicitly selects ultra-fast 1-beat / 2-beat flash modes.
  const beatSubdiv = beatSec < 0.385 ? 2 : 1;
  const musicalBeatSec = beatSec * beatSubdiv;
  const barBeats = 4 * beatSubdiv;
  const halfBarBeats = 2 * beatSubdiv;

  const uniqueVideoContentKeysCount = new Set(poolVideos.map((v) => v.contentKey)).size;
  const hasUsableVideos = poolVideos.some(
    (v) => (freeRangesByKey.get(v.contentKey) ?? []).length > 0
  );
  const hasUsableImages = poolImages.some((img) => !excludedImgKeys.has(img.contentKey));
  const hasMixedPool = hasUsableVideos && hasUsableImages;
  const shortBeatMaxSec = Math.max(1.4, Math.min(2.6, musicalBeatSec * 3.1));

  const estimateNoAudioBinSpan = (): number => {
    let total = 0;
    for (const b of binItems) {
      if (b.kind === 'image') {
        total += Math.max(0.5, b.defaultDurationSec || 4);
      } else {
        const safe = resolveSafeVideoSourceRange(b, excludeEdgeSec);
        const rate = Math.max(0.25, Math.min(4, b.defaultPlaybackRate ?? 1.0));
        total += safe.usableSpanSec / rate;
      }
    }
    return Math.max(12, Math.min(Math.max(12, maxTimelineSec), Math.min(600, total + 12)));
  };

  const baseLimit = hasAudio
    ? Math.max(0.5, maxTimelineSec)
    : Math.max(12, Math.min(maxTimelineSec, estimateNoAudioBinSpan()));
  const targetLimit =
    options.targetDurationSec && options.targetDurationSec > 0.5
      ? Math.min(hasAudio ? Math.max(0.5, maxTimelineSec) : Math.max(12, maxTimelineSec), startOffsetSec + options.targetDurationSec)
      : baseLimit;
  if (startOffsetSec >= targetLimit - 0.45) return [];

  const totalSpanSec = targetLimit - startOffsetSec;
  const minClipBound = Math.max(
    0.45,
    Math.min(
      16,
      options.minClipSec ??
        (rhythm === 'beats_1' ? 0.5 : rhythm === 'beats_2' ? 0.95 : rhythm === 'smooth' ? 4.0 : 2.0)
    )
  );
  const maxClipBound = Math.max(
    minClipBound + 0.3,
    Math.min(
      24,
      options.maxClipSec ??
        (rhythm === 'beats_1' ? 2.0 : rhythm === 'beats_2' ? 4.0 : rhythm === 'smooth' ? 16.0 : 12.0)
    )
  );
  const hardMaxDur = Math.max(maxClipBound + beatSec * 0.5, maxClipBound * 1.12);
  const enforceBarGrid =
    (rhythm === 'auto' || rhythm === 'smooth' || rhythm === 'beats_4') &&
    maxClipBound >= musicalBeatSec * 3.8;
  const uniqueFileCount = Math.max(1, new Set(binItems.map((b) => getAssetContentKey(b))).size);
  const avgTargetPerFile = totalSpanSec / uniqueFileCount;

  const initialTotalPoolVideoSec = poolVideos.reduce((acc, v) => {
    const prim = (freeRangesByKey.get(v.contentKey) ?? []).reduce(
      (s, [a, b]) => s + Math.max(0, b - a),
      0
    );
    const sec = (secondaryEdgeRangesByKey.get(v.contentKey) ?? []).reduce(
      (s, [a, b]) => s + Math.max(0, b - a),
      0
    );
    return acc + (prim + sec) / v.rate;
  }, 0);
  const initialUniqueImgCount = new Set(poolImages.map((img) => img.contentKey)).size;
  const initialNeededPhotoAvg =
    strictSingleUse && initialUniqueImgCount > 0
      ? Math.max(0, totalSpanSec - initialTotalPoolVideoSec * 0.94) / initialUniqueImgCount
      : 0;
  const hasExplicitMaxPhotoSec =
    typeof options.maxPhotoSec === 'number' && Number.isFinite(options.maxPhotoSec);
  const basePhotoCeiling = hasExplicitMaxPhotoSec
    ? Math.max(0.5, Math.min(maxClipBound, options.maxPhotoSec as number))
    : Math.min(maxClipBound, 2.6);
  const effectiveMaxPhotoSec =
    hasExplicitMaxPhotoSec || !strictSingleUse || !hasMixedPool || initialNeededPhotoAvg <= 2.6
      ? basePhotoCeiling
      : Math.min(maxClipBound, Math.max(2.6, initialNeededPhotoAvg * 1.1));
  const allowFastPhotoPunchesInStage1 =
    !strictSingleUse ||
    initialNeededPhotoAvg <= Math.max(musicalBeatSec * 3.0, 1.35) ||
    (hasExplicitMaxPhotoSec && hasMixedPool && mediaPriority !== 'video_first');


  const slotPlan = planMusicalSlots({
    beatGrid,
    manualMarkersAbs,
    trimStart,
    startOffsetSec,
    targetLimit,
    totalSpanSec,
    beatSec,
    beatSubdiv,
    musicalBeatSec,
    barBeats,
    halfBarBeats,
    minClipBound,
    maxClipBound,
    hardMaxDur,
    enforceBarGrid,
    shortBeatMaxSec,
    avgTargetPerFile,
    mode,
    rhythm,
    editorialProfile,
    mediaPriority,
    shouldShuffle,
    strictSingleUse,
    fillToTargetEnd,
    hasAudio,
    isGridOnlySync,
    arrangementDynamics,
    dynWeight,
    hasMixedPool,
    poolImages,
    uniqueVideoContentKeysCount,
    allowFastPhotoPunchesInStage1,
    monoData: options.monoData,
    sampleRate: options.sampleRate,
    rng,
  });
  if (!slotPlan) return [];

  const {
    workingSlots,
    beatTimes,
    beatStrength,
    onsetAccent,
    vocalMelodyFlux,
    melodicNovelty,
    phraseEnergy,
    beatSections,
    vocalPresence,
    dropImpactSet,
    isDownbeatIndex,
    isSectionBoundaryIdx,
    computeCutImpactAtBeat,
    computeSlotAudioFeatures,
    maxSlots,
  } = slotPlan;

  // =========================================================================
  // STAGE 2: Anti-Loop Unique-File-First Long Slicing & Video Priority
  // Prioritizes videos on main/long bar shots and assigns photos to short beat punches.
  // =========================================================================
  const {
    splitFloor,
    isTrimmedOk,
    canAssetFitUnused,
    hasAnyUnusedFootage,
    unlockSecondaryEdgeRanges,
    takeUnusedSlice,
    takeExhaustedFallbackSlice,
    buildPlacementForSlot,
  } = createAutoClipSliceAllocator({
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
  });

  const splitSlotAtBeat = (
    slot: MusicalSlot,
    floorOverride?: number
  ): [MusicalSlot, MusicalSlot] | null => {
    const effFloor = floorOverride !== undefined ? Math.max(0.3, floorOverride) : splitFloor;
    if (slot.dur < effFloor * 2 || slot.beatEndIdx - slot.beatStartIdx < 2) return null;
    const midTime = Number((slot.startSec + slot.dur * 0.5).toFixed(3));
    let splitTime: number | null = null;
    let splitBeatIdx = Math.floor((slot.beatStartIdx + slot.beatEndIdx) / 2);

    let bestScore = -1e9;
    const preferAsymmetric = slot.dur >= effFloor * 2.45;
    for (let b = slot.beatStartIdx + 1; b < slot.beatEndIdx; b++) {
      const t = Number(beatTimes[b].toFixed(3));
      const d1 = t - slot.startSec;
      const d2 = slot.startSec + slot.dur - t;
      if (d1 >= effFloor && d2 >= effFloor) {
        const barBonus = enforceBarGrid && isDownbeatIndex(b) ? 0.5 : 0;
        const accentBonus =
          (beatStrength[b] ?? onsetAccent[b] ?? 0.4) * 0.35 +
          ((melodicNovelty[b] ?? 0.35) * 0.68 + (vocalMelodyFlux[b] ?? 0.35) * 0.32) * 0.34 +
          (isSectionBoundaryIdx(b) ? 0.35 : 0);
        const asymBonus =
          preferAsymmetric && Math.abs(d1 - d2) >= beatSec * 1.4
            ? 0.24
            : preferAsymmetric && Math.abs(d1 - d2) < 0.18
              ? -0.22
              : 0;
        const centerTerm = 1 - Math.min(1, Math.abs(t - midTime) / Math.max(0.5, slot.dur * 0.5));
        const score = barBonus + accentBonus + asymBonus + centerTerm * 0.25;
        if (score > bestScore) {
          bestScore = score;
          splitTime = t;
          splitBeatIdx = b;
        }
      }
    }
    // Strictly require an interior beat timestamp — never create off-beat midpoint splits
    if (splitTime === null) return null;
    const leftDur = Number((splitTime - slot.startSec).toFixed(3));
    const rightDur = Number((slot.startSec + slot.dur - splitTime).toFixed(3));
    if (leftDur < effFloor || rightDur < effFloor) return null;
    const midImpact = computeCutImpactAtBeat(splitBeatIdx, slot.cutImpact);
    return [
      {
        startSec: slot.startSec,
        dur: leftDur,
        beatStartIdx: slot.beatStartIdx,
        beatEndIdx: splitBeatIdx,
        energy: slot.energy,
        cutImpact: midImpact,
        section: slot.section,
        isPreDrop: dropImpactSet.has(splitBeatIdx),
        ...computeSlotAudioFeatures(slot.beatStartIdx, splitBeatIdx),
      },
      {
        startSec: splitTime,
        dur: rightDur,
        beatStartIdx: splitBeatIdx,
        beatEndIdx: slot.beatEndIdx,
        energy: phraseEnergy[splitBeatIdx] ?? slot.energy,
        cutImpact: slot.cutImpact,
        section: beatSections[splitBeatIdx] ?? slot.section,
        isPreDrop: slot.isPreDrop,
        ...computeSlotAudioFeatures(splitBeatIdx, slot.beatEndIdx),
      },
    ];
  };

  const polishPlacementBoundaries = (
    list: AutoBeatSlicePlacement[]
  ): AutoBeatSlicePlacement[] => {
    if (transitionStyle !== 'dissolve' && transitionStyle !== 'cuts_only' && rhythm !== 'beats_1' && rhythm !== 'smooth') {
      const quickThresh = Math.max(1.35, musicalBeatSec * 2.2);
      const calmStartSet = new Set<string>();
      for (const ws of workingSlots) {
        if (ws.section === 'intro' || ws.section === 'beatless' || ws.section === 'outro' || ws.energy < 0.38) {
          calmStartSet.add(ws.startSec.toFixed(3));
        }
      }
      for (let i = 0; i < list.length - 1; i++) {
        const cur = list[i];
        const nxt = list[i + 1];
        const curIsCalm = cur.transitionOut === 'crossfade' && calmStartSet.has(cur.startSec.toFixed(3));
        if (curIsCalm) continue;
        if (cur.durationSec < quickThresh || nxt.durationSec < quickThresh) {
          if (
            cur.transitionOut === 'crossfade' ||
            cur.transitionOut === 'dip_black' ||
            cur.transitionOut === 'zoom_cross' ||
            cur.transitionOut === 'slide' ||
            cur.transitionOut === 'wipe_right'
          ) {
            cur.transitionOut = 'cut';
            cur.transitionDurationSec = 0;
          }
        }
      }
    }
    return list;
  };

  const isShortBeatSlot = (slot: MusicalSlot): boolean =>
    slot.dur <= shortBeatMaxSec || slot.beatEndIdx - slot.beatStartIdx <= halfBarBeats;

  const photoSplitFloor = Math.max(
    0.45,
    Math.min(beatSec * beatSubdiv, 0.9, effectiveMaxPhotoSec * 0.48)
  );

  // Melody-driven photo vs. video casting:
  // - Long phrases (> effectiveMaxPhotoSec), sustained vocal/legato, calm intro/outro/beatless -> video
  // - Short punchy beats, drop/pre-drop impacts, sharp onset/melodic accents (<= effectiveMaxPhotoSec) -> photo
  const prefersPhotoForMelody = (slot: MusicalSlot): boolean => {
    if (!hasMixedPool) return hasUsableImages && !hasUsableVideos;
    if (slot.dur > effectiveMaxPhotoSec + 0.05) return false;
    const isCalmFlow =
      slot.section === 'beatless' || slot.section === 'intro' || slot.section === 'outro';
    const hasSustainedVocal =
      slot.vocalLevel !== undefined && slot.vocalLevel >= 0.68 && slot.dur > 1.8;
    const isSharpAccent =
      slot.section === 'drop' ||
      slot.isPreDrop ||
      (slot.onsetPeak !== undefined && slot.onsetPeak >= 0.64) ||
      (slot.melodyPeak !== undefined && slot.melodyPeak >= 0.64 && !hasSustainedVocal) ||
      slot.cutImpact >= 0.62;
    const isShortSlot =
      slot.dur <= Math.min(effectiveMaxPhotoSec, shortBeatMaxSec + 0.05) ||
      slot.beatEndIdx - slot.beatStartIdx <= halfBarBeats;

    if (mediaPriority === 'video_first') {
      if (isCalmFlow || hasSustainedVocal) return false;
      return (
        slot.dur <= Math.min(effectiveMaxPhotoSec, Math.max(beatSec * 2.1, shortBeatMaxSec * 0.78)) &&
        isSharpAccent
      );
    }
    if (mediaPriority === 'photo_beats') {
      if (slot.section === 'beatless' && slot.dur > Math.min(effectiveMaxPhotoSec, 1.8)) {
        return false;
      }
      return (
        slot.dur <= effectiveMaxPhotoSec + 0.02 &&
        (isShortSlot || isSharpAccent || slot.dur <= Math.min(effectiveMaxPhotoSec, beatSec * 4.1))
      );
    }
    if (hasSustainedVocal) return false;
    if (slot.section === 'beatless') return false;
    if (isCalmFlow && !isSharpAccent && slot.dur > Math.min(effectiveMaxPhotoSec, 1.5)) {
      return false;
    }
    if (isShortSlot && !isCalmFlow) return true;
    if (isSharpAccent && !isCalmFlow && slot.dur <= Math.min(effectiveMaxPhotoSec, shortBeatMaxSec + 0.05)) {
      return true;
    }
    if (slot.section === 'buildup') {
      return slot.dur <= Math.min(effectiveMaxPhotoSec, musicalBeatSec * 2.1);
    }
    return false;
  };

  const isFreshRelativeToPriorTakes = (entry: PoolAsset, dur: number): boolean => {
    if (entry.kind === 'image') return !softExcludedImgKeys.has(entry.contentKey);
    const priorSoft = softExcludedRangesByKey.get(entry.contentKey);
    if (!priorSoft || priorSoft.length === 0) return true;
    const mediaNeed = Math.min(dur * entry.rate, Math.max(0.4, entry.initEnd - entry.initStart));
    const unseen = subtractUsedIntervals(
      [entry.initStart, entry.initEnd],
      [
        ...(usedSlicesByKey.get(entry.contentKey) ?? []).map(
          ([us, ue]): [number, number] => [Math.max(entry.initStart, us - slicePad), ue + slicePad]
        ),
        ...(excludedRangesByKey.get(entry.contentKey) ?? []),
        ...priorSoft,
      ],
      minSliceKeep
    );
    return unseen.some(([rs, re]) => re - rs >= mediaNeed - 0.01);
  };

  /**
   * Preserves strict chronological ordering within each tier while:
   * 1) Placing files/slices NOT shown in prior takes before already-shown ones (zero repeats across takes until exhausted).
   * 2) Deferring flat/black, blurry, or near-duplicate burst images behind visually distinct ones inside a take.
   */
  const orderChronoFreshAndDistinct = <T extends PoolAsset>(stream: T[], minDur: number): T[] => {
    if (stream.length <= 1) return stream;
    const hasSoft = softExcludedImgKeys.size > 0 || softExcludedRangesByKey.size > 0;
    const fresh: T[] = [];
    const prior: T[] = [];
    for (const item of stream) {
      if (!hasSoft || isFreshRelativeToPriorTakes(item, minDur)) {
        fresh.push(item);
      } else {
        prior.push(item);
      }
    }
    const splitDistinct = (list: T[]): T[] => {
      if (list.length < 8) return list;
      const tier0: T[] = [];
      const tier1: T[] = [];
      const keptImageHashes: string[] = [];
      for (const item of list) {
        const va = item.binItem.visualAnalysis;
        if (!va) {
          tier0.push(item);
          continue;
        }
        if (va.isFlatOrBlack || va.isBlurry) {
          tier1.push(item);
          continue;
        }
        if (item.kind === 'image' && va.aHash64 && va.aHash64.length === 16) {
          const isBurstDup = keptImageHashes.some((h) => hammingDistanceHex64(h, va.aHash64) <= 6);
          if (isBurstDup) {
            tier1.push(item);
            continue;
          }
          keptImageHashes.push(va.aHash64);
        }
        tier0.push(item);
      }
      return tier1.length > 0 ? [...tier0, ...tier1] : tier0;
    };
    return [...splitDistinct(fresh), ...splitDistinct(prior)];
  };

  if (!shouldShuffle) {
    // Chronological library/date ordering mapped onto musical intervals.
    // - mode === 'sequential': strict single-stream order across all media items.
    // - mode !== 'sequential' (e.g. chronological auto_rhythm music video):
    //   two independent chronological cursors (videos, photos) so each slot picks
    //   the best media type for the melody while preserving date order within each stream.
    const chronoVideos = orderChronoFreshAndDistinct(poolVideos, minClipBound);
    const chronoImages = orderChronoFreshAndDistinct(poolImages, 0.4);
    const chronoPool = orderChronoFreshAndDistinct(pool, minClipBound);
    const placements: AutoBeatSlicePlacement[] = [];
    let sIdx = 0;
    let lastContentKey: string | null = null;
    let splitGuard = 0;
    const uniqueKeyCount = new Set(chronoPool.map((e) => e.contentKey)).size;
    const maxSeqSplits = Math.max(1200, workingSlots.length * 4);
    const fineSeqFloor = Math.max(0.32, Math.min(splitFloor, beatSec * 0.85));

    if (mode !== 'sequential') {
      let nextVidIdx = 0;
      let nextImgIdx = 0;
      let consecPhotos = 0;
      const findInStream = <T extends PoolAsset>(
        stream: T[],
        startIdx: number,
        dur: number,
        preferTrimmed: boolean,
        respectNoAdj: boolean,
        wrap: boolean
      ): number => {
        if (stream.length === 0) return -1;
        const limit = wrap ? stream.length : Math.max(0, stream.length - startIdx);
        let bestIdx = -1;
        let bestUsage = Infinity;
        for (let off = 0; off < limit; off++) {
          const idx = wrap ? (startIdx + off) % stream.length : startIdx + off;
          const cand = stream[idx];
          if (respectNoAdj && avoidAdjacentRepeat && uniqueKeyCount > 1 && cand.contentKey === lastContentKey) {
            continue;
          }
          if (!canAssetFitUnused(cand, dur, preferTrimmed, true)) continue;
          const uses = usageCountByKey.get(cand.contentKey) ?? 0;
          if (!wrap || uses === 0) return idx;
          if (uses < bestUsage) {
            bestUsage = uses;
            bestIdx = idx;
          }
        }
        return bestIdx;
      };
      const hasAnyUnusedInStream = (stream: PoolAsset[], minDur: number): boolean =>
        stream.some(
          (e) =>
            (!uniqueVideoSourceOnly || !excludedSourceKeys.has(e.contentKey)) &&
            (!uniqueVideoSourceOnly || (usageCountByKey.get(e.contentKey) ?? 0) === 0) &&
            (!avoidAdjacentRepeat || uniqueKeyCount <= 1 || e.contentKey !== lastContentKey) &&
            (e.kind === 'image'
              ? !usedImageKeys.has(e.contentKey)
              : (freeRangesByKey.get(e.contentKey) ?? []).some(([rs, re]) => re - rs >= minDur))
        );

      type StreamPick = { asset: PoolAsset; stream: 'video' | 'image'; idx: number };

      while (sIdx < workingSlots.length && placements.length < maxSlots * 2) {
        const slot = workingSlots[sIdx];
        const photoStreakLimit = rhythm === 'beats_1' ? 2 : 3;
        const rawWantPhoto = hasMixedPool
          ? prefersPhotoForMelody(slot)
          : poolImages.length > 0 && poolVideos.length === 0;
        const wantPhoto =
          rawWantPhoto &&
          !(hasMixedPool && mediaPriority !== 'photo_beats' && consecPhotos >= photoStreakLimit);

        const tryPickVideo = (preferTrimmed: boolean, respectNoAdj: boolean): StreamPick | null => {
          const vIdx = findInStream(
            chronoVideos,
            nextVidIdx,
            slot.dur,
            preferTrimmed,
            respectNoAdj,
            !uniqueVideoSourceOnly
          );
          return vIdx >= 0 ? { asset: chronoVideos[vIdx], stream: 'video', idx: vIdx } : null;
        };
        const tryPickImage = (respectNoAdj: boolean): StreamPick | null => {
          const iIdx = findInStream(chronoImages, nextImgIdx, slot.dur, true, respectNoAdj, false);
          return iIdx >= 0 ? { asset: chronoImages[iIdx], stream: 'image', idx: iIdx } : null;
        };

        let pick: StreamPick | null = null;

        if (wantPhoto) {
          if (slot.dur > effectiveMaxPhotoSec + 0.05 && splitGuard < maxSeqSplits) {
            const pPair = splitSlotAtBeat(slot, photoSplitFloor);
            if (pPair) {
              splitGuard++;
              workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
              continue;
            }
          }
          pick = tryPickImage(true) ?? tryPickVideo(true, true) ?? tryPickVideo(false, true);
        } else {
          pick = tryPickVideo(true, true) ?? tryPickVideo(false, true);
          if (!pick) {
            // If unused video remains in a smaller slice, split on beat before falling back to photo
            if (hasAnyUnusedInStream(chronoVideos, fineSeqFloor) && splitGuard < maxSeqSplits) {
              const vPair = splitSlotAtBeat(slot, Math.min(splitFloor, fineSeqFloor));
              if (vPair) {
                splitGuard++;
                workingSlots.splice(sIdx, 1, vPair[0], vPair[1]);
                continue;
              }
            }
            // Only fall back to photo — split on beat first if the slot exceeds effectiveMaxPhotoSec
            if (hasAnyUnusedInStream(chronoImages, 0.4)) {
              if (slot.dur > effectiveMaxPhotoSec + 0.05 && splitGuard < maxSeqSplits) {
                const pPair = splitSlotAtBeat(slot, photoSplitFloor);
                if (pPair) {
                  splitGuard++;
                  workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
                  continue;
                }
              }
              pick = tryPickImage(true);
            }
          }
        }

        if (!pick) {
          if (hasAnyUnusedInStream(chronoVideos, fineSeqFloor) && splitGuard < maxSeqSplits) {
            const finePair = splitSlotAtBeat(slot, fineSeqFloor);
            if (finePair) {
              splitGuard++;
              workingSlots.splice(sIdx, 1, finePair[0], finePair[1]);
              continue;
            }
          }
          if (!fillToTargetEnd || strictSingleUse) {
            pick = tryPickVideo(true, false) ?? tryPickVideo(false, false);
            if (!pick) {
              if (
                slot.dur > effectiveMaxPhotoSec + 0.05 &&
                splitGuard < maxSeqSplits &&
                hasAnyUnusedInStream(chronoImages, 0.4)
              ) {
                const pPair = splitSlotAtBeat(slot, photoSplitFloor);
                if (pPair) {
                  splitGuard++;
                  workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
                  continue;
                }
              }
              pick = tryPickImage(false);
            }
            if (!pick && unlockSecondaryEdgeRanges()) {
              nextVidIdx = 0;
              continue;
            }
            if (!pick) break;
          } else {
            // Exhausted fallback keeping melody-driven preference & short photo cap
            if (wantPhoto && slot.dur > effectiveMaxPhotoSec + 0.05 && splitGuard < maxSeqSplits) {
              const pPair = splitSlotAtBeat(slot, photoSplitFloor);
              if (pPair) {
                splitGuard++;
                workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
                continue;
              }
            }
            const pickFallback = (stream: PoolAsset[], startIdx: number): StreamPick | null => {
              if (stream.length === 0) return null;
              for (const pt of [true, false]) {
                let bestPick: StreamPick | null = null;
                let bestUsage = Infinity;
                for (let off = 0; off < stream.length; off++) {
                  const idx = (startIdx + off) % stream.length;
                  const cand = stream[idx];
                  if (avoidAdjacentRepeat && uniqueKeyCount > 1 && cand.contentKey === lastContentKey) {
                    continue;
                  }
                  if (cand.kind === 'image' || isTrimmedOk(cand, slot.dur, pt)) {
                    const uses = usageCountByKey.get(cand.contentKey) ?? 0;
                    if (uses < bestUsage) {
                      bestUsage = uses;
                      bestPick = { asset: cand, stream: cand.kind, idx };
                    }
                  }
                }
                if (bestPick) return bestPick;
              }
              return null;
            };
            const fbStreamFirst = wantPhoto ? chronoImages : chronoVideos;
            const fbStreamSecond = wantPhoto ? chronoVideos : chronoImages;
            const fbCursorFirst = wantPhoto ? nextImgIdx : nextVidIdx;
            const fbCursorSecond = wantPhoto ? nextVidIdx : nextImgIdx;
            let fbPick = pickFallback(fbStreamFirst, fbCursorFirst);
            if (!fbPick) {
              if (
                !wantPhoto &&
                slot.dur > effectiveMaxPhotoSec + 0.05 &&
                splitGuard < maxSeqSplits &&
                chronoImages.length > 0
              ) {
                const pPair = splitSlotAtBeat(slot, photoSplitFloor);
                if (pPair) {
                  splitGuard++;
                  workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
                  continue;
                }
              }
              fbPick = pickFallback(fbStreamSecond, fbCursorSecond);
            }
            if (!fbPick) {
              // Last-resort balanced non-adjacent pick across whole pool (never spam pool[0])
              let bestIdx = 0;
              let bestScore = Infinity;
              for (let off = 0; off < chronoPool.length; off++) {
                const cand = chronoPool[off];
                const adjPen = avoidAdjacentRepeat && uniqueKeyCount > 1 && cand.contentKey === lastContentKey ? 1000 : 0;
                const uses = usageCountByKey.get(cand.contentKey) ?? 0;
                const distPen = Math.max(0, 6 - getMinSlotDist(cand.contentKey, placements.length));
                const score = adjPen + uses * 10 + distPen;
                if (score < bestScore) {
                  bestScore = score;
                  bestIdx = off;
                }
              }
              const fbAsset = chronoPool[bestIdx];
              const streamIdx = fbAsset.kind === 'video' ? chronoVideos.indexOf(fbAsset) : chronoImages.indexOf(fbAsset);
              fbPick = { asset: fbAsset, stream: fbAsset.kind, idx: Math.max(0, streamIdx) };
            }
            if (fbPick.stream === 'video' && chronoVideos.length > 0) {
              nextVidIdx = (fbPick.idx + 1) % chronoVideos.length;
            } else if (fbPick.stream === 'image' && chronoImages.length > 0) {
              nextImgIdx = (fbPick.idx + 1) % chronoImages.length;
            }
            const { sourceStartSec, rate } = canAssetFitUnused(fbPick.asset, slot.dur, false, true)
              ? takeUnusedSlice(fbPick.asset, slot.dur, true, placements.length)
              : takeExhaustedFallbackSlice(fbPick.asset, slot.dur, true, placements.length);
            placements.push(
              buildPlacementForSlot(slot, placements.length, fbPick.asset, sourceStartSec, rate)
            );
            consecPhotos = fbPick.asset.kind === 'image' ? consecPhotos + 1 : 0;
            lastContentKey = fbPick.asset.contentKey;
            sIdx++;
            continue;
          }
        }

        if (pick.stream === 'video' && chronoVideos.length > 0) {
          nextVidIdx = (pick.idx + 1) % chronoVideos.length;
        } else if (pick.stream === 'image' && chronoImages.length > 0) {
          nextImgIdx = pick.idx + 1;
        }
        const { sourceStartSec, rate } = takeUnusedSlice(pick.asset, slot.dur, true, placements.length);
        placements.push(
          buildPlacementForSlot(slot, placements.length, pick.asset, sourceStartSec, rate)
        );
        consecPhotos = pick.asset.kind === 'image' ? consecPhotos + 1 : 0;
        lastContentKey = pick.asset.contentKey;
        sIdx++;
      }

      return polishPlacementBoundaries(placements);
    }

    // Strict single-stream sequential order (mode === 'sequential')
    let seqPoolPointer = 0;
    while (sIdx < workingSlots.length && placements.length < maxSlots * 2) {
      const slot = workingSlots[sIdx];
      let matchedIdx = -1;
      for (let off = 0; off < chronoPool.length; off++) {
        const idx = (seqPoolPointer + off) % chronoPool.length;
        if (avoidAdjacentRepeat && uniqueKeyCount > 1 && chronoPool[idx].contentKey === lastContentKey) {
          continue;
        }
        if (canAssetFitUnused(chronoPool[idx], slot.dur, true, true)) {
          matchedIdx = idx;
          break;
        }
      }

      if (matchedIdx < 0) {
        const hasNonAdjUnused = chronoPool.some(
          (e) =>
            (!uniqueVideoSourceOnly || !excludedSourceKeys.has(e.contentKey)) &&
            (!uniqueVideoSourceOnly || (usageCountByKey.get(e.contentKey) ?? 0) === 0) &&
            (!avoidAdjacentRepeat || uniqueKeyCount <= 1 || e.contentKey !== lastContentKey) &&
            (e.kind === 'image'
              ? !usedImageKeys.has(e.contentKey)
              : (freeRangesByKey.get(e.contentKey) ?? []).some(([rs, re]) => re - rs >= splitFloor))
        );
        if (hasNonAdjUnused && splitGuard < maxSeqSplits) {
          const pair = splitSlotAtBeat(slot);
          if (pair) {
            splitGuard++;
            workingSlots.splice(sIdx, 1, pair[0], pair[1]);
            continue;
          }
        }
        for (let off = 0; off < chronoPool.length; off++) {
          const idx = (seqPoolPointer + off) % chronoPool.length;
          if (avoidAdjacentRepeat && uniqueKeyCount > 1 && chronoPool[idx].contentKey === lastContentKey) {
            continue;
          }
          if (canAssetFitUnused(chronoPool[idx], slot.dur, false, true)) {
            matchedIdx = idx;
            break;
          }
        }
      }

      if (matchedIdx < 0) {
        if ((!fillToTargetEnd || strictSingleUse) && splitGuard < maxSeqSplits) {
          if (hasAnyUnusedFootage(fineSeqFloor)) {
            const finePair = splitSlotAtBeat(slot, fineSeqFloor);
            if (finePair) {
              splitGuard++;
              workingSlots.splice(sIdx, 1, finePair[0], finePair[1]);
              continue;
            }
          }
        }
        if (!fillToTargetEnd || strictSingleUse) {
          for (let off = 0; off < chronoPool.length; off++) {
            const idx = (seqPoolPointer + off) % chronoPool.length;
            if (canAssetFitUnused(chronoPool[idx], slot.dur, true, true) || canAssetFitUnused(chronoPool[idx], slot.dur, false, true)) {
              matchedIdx = idx;
              break;
            }
          }
          if (matchedIdx < 0 && unlockSecondaryEdgeRanges()) {
            continue;
          }
          if (matchedIdx < 0) break;
        } else {
          let fbIdx = -1;
          for (const pt of [true, false]) {
            for (let off = 0; off < chronoPool.length; off++) {
              const idx = (seqPoolPointer + off) % chronoPool.length;
              const cand = chronoPool[idx];
              if (avoidAdjacentRepeat && uniqueKeyCount > 1 && cand.contentKey === lastContentKey) {
                continue;
              }
              if (cand.kind === 'image' || isTrimmedOk(cand, slot.dur, pt)) {
                fbIdx = idx;
                break;
              }
            }
            if (fbIdx >= 0) break;
          }
          if (fbIdx < 0) {
            for (let off = 0; off < chronoPool.length; off++) {
              const idx = (seqPoolPointer + off) % chronoPool.length;
              if (!avoidAdjacentRepeat || uniqueKeyCount <= 1 || chronoPool[idx].contentKey !== lastContentKey) {
                fbIdx = idx;
                break;
              }
            }
          }
          if (fbIdx < 0) {
            fbIdx = seqPoolPointer % chronoPool.length;
          }
          const chosen = chronoPool[fbIdx];
          if (
            hasExplicitMaxPhotoSec &&
            chosen.kind === 'image' &&
            slot.dur > effectiveMaxPhotoSec + 0.05 &&
            splitGuard < maxSeqSplits
          ) {
            const pPair = splitSlotAtBeat(slot, photoSplitFloor);
            if (pPair) {
              splitGuard++;
              workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
              continue;
            }
          }
          seqPoolPointer = (fbIdx + 1) % chronoPool.length;
          const { sourceStartSec, rate } = canAssetFitUnused(chosen, slot.dur, false, true)
            ? takeUnusedSlice(chosen, slot.dur, true, placements.length)
            : takeExhaustedFallbackSlice(chosen, slot.dur, true, placements.length);
          placements.push(buildPlacementForSlot(slot, placements.length, chosen, sourceStartSec, rate));
          lastContentKey = chosen.contentKey;
          sIdx++;
          continue;
        }
      }

      const chosen = chronoPool[matchedIdx];
      if (
        hasExplicitMaxPhotoSec &&
        chosen.kind === 'image' &&
        slot.dur > effectiveMaxPhotoSec + 0.05 &&
        splitGuard < maxSeqSplits
      ) {
        const pPair = splitSlotAtBeat(slot, photoSplitFloor);
        if (pPair) {
          splitGuard++;
          workingSlots.splice(sIdx, 1, pPair[0], pPair[1]);
          continue;
        }
      }
      seqPoolPointer = (matchedIdx + 1) % chronoPool.length;
      const { sourceStartSec, rate } = takeUnusedSlice(chosen, slot.dur, true, placements.length);
      placements.push(
        buildPlacementForSlot(slot, placements.length, chosen, sourceStartSec, rate)
      );
      lastContentKey = chosen.contentKey;
      sIdx++;
    }

    return polishPlacementBoundaries(placements);
  }

  const filterByMixedPriority = (
    list: PoolAsset[],
    slot: MusicalSlot,
    strictVideoOnLongSlots: boolean,
    ctx: {
      prevKey?: string | null;
      nextKey?: string | null;
      isFallbackPass?: boolean;
      reserveShortForPhotos?: boolean;
      avgNeededPerPhoto?: number;
      tailConsecPhotos?: number;
      holdBackPhotosForTail?: boolean;
      lastWasVideo?: boolean;
      activeVideoKeysCount?: number;
    } = {}
  ): PoolAsset[] => {
    if (!hasMixedPool || list.length === 0) return list;
    const basePool =
      avoidAdjacentRepeat && list.length > 1 && (ctx.prevKey || ctx.nextKey)
        ? list.filter((e) => e.contentKey !== ctx.prevKey && e.contentKey !== ctx.nextKey)
        : list;
    const activeList = basePool.length > 0 ? basePool : list;

    const conservePhotosForTimeline =
      strictSingleUse &&
      !hasExplicitMaxPhotoSec &&
      mediaPriority !== 'photo_beats' &&
      (ctx.avgNeededPerPhoto ?? 0) > shortBeatMaxSec &&
      slot.dur < Math.min(minClipBound, (ctx.avgNeededPerPhoto ?? 0) * 0.85);

    const preferPhotoHere =
      !conservePhotosForTimeline && prefersPhotoForMelody(slot);

    if (preferPhotoHere) {
      if (strictSingleUse && mediaPriority !== 'photo_beats') {
        const streakLimit = rhythm === 'beats_1' ? 2 : 3;
        const needVideoBreak =
          (ctx.tailConsecPhotos ?? 0) >= streakLimit ||
          (ctx.holdBackPhotosForTail &&
            (!ctx.lastWasVideo || (ctx.activeVideoKeysCount ?? 0) >= 2));
        if (needVideoBreak) {
          const breakVideos = activeList.filter((e) => e.kind === 'video');
          if (breakVideos.length > 0) return breakVideos;
        }
      }
      const photos = activeList.filter((e) => e.kind === 'image');
      if (photos.length > 0) return photos;
      if (ctx.reserveShortForPhotos) return [];
      const fallbackPhotos = list.filter((e) => e.kind === 'image');
      return fallbackPhotos.length > 0 ? fallbackPhotos : activeList;
    }

    const videos = activeList.filter((e) => e.kind === 'video');
    if (videos.length > 0) return videos;
    const isAutoRhythmPool = mode === 'auto_rhythm' || rhythm === 'auto';
    const nonAdjImages = activeList.filter((e) => e.kind === 'image');
    const uniqueVideoKeys = new Set(poolVideos.map((v) => v.contentKey)).size;
    if (
      avoidAdjacentRepeat &&
      nonAdjImages.length > 0 &&
      mediaPriority !== 'video_first' &&
      (strictSingleUse ||
        ctx.isFallbackPass ||
        uniqueVideoKeys <= 1 ||
        !isAutoRhythmPool ||
        !list.some(
          (v) =>
            v.kind === 'video' && v.contentKey !== ctx.prevKey && v.contentKey !== ctx.nextKey
        ))
    ) {
      return nonAdjImages;
    }
    if (!strictVideoOnLongSlots) {
      const allVideos = list.filter((e) => e.kind === 'video');
      if (allVideos.length > 0) return allVideos;
    }
    return strictVideoOnLongSlots ? [] : activeList;
  };

  // Strictly prioritize unused files first (minUsage exact equality, zero +1 shortcut),
  // prefer files/slices not already shown in recent takes, and maximize distance since nearest timeline placement.
  const pickShuffledAsset = (
    eligible: PoolAsset[],
    slot: MusicalSlot,
    slotIdx: number,
    prevKey: string | null,
    nextKey: string | null,
    prev2Key: string | null = null,
    next2Key: string | null = null,
    prev3Key: string | null = null,
    next3Key: string | null = null
  ): PoolAsset => {
    const nonAdj = avoidAdjacentRepeat
      ? eligible.filter((e) => e.contentKey !== prevKey && e.contentKey !== nextKey)
      : eligible;
    const poolStage1 = nonAdj.length > 0 ? nonAdj : eligible;

    const minUsage = Math.min(...poolStage1.map((e) => usageCountByKey.get(e.contentKey) ?? 0));
    const strictlyLeastUsed = poolStage1.filter(
      (e) => (usageCountByKey.get(e.contentKey) ?? 0) === minUsage
    );
    const freshInLeast =
      softExcludedImgKeys.size > 0 || softExcludedRangesByKey.size > 0
        ? strictlyLeastUsed.filter((e) => isFreshRelativeToPriorTakes(e, slot.dur))
        : [];
    const poolLeast =
      freshInLeast.length > 0
        ? freshInLeast
        : strictlyLeastUsed.length > 0
          ? strictlyLeastUsed
          : poolStage1;
    const nonPingPong2 =
      poolLeast.length > 1
        ? poolLeast.filter((e) => e.contentKey !== prev2Key && e.contentKey !== next2Key)
        : poolLeast;
    const stage2Pool = nonPingPong2.length > 0 ? nonPingPong2 : poolLeast;
    const nonPingPong3 =
      stage2Pool.length > 1 && (prev3Key || next3Key)
        ? stage2Pool.filter((e) => e.contentKey !== prev3Key && e.contentKey !== next3Key)
        : stage2Pool;
    const poolToPick = nonPingPong3.length > 0 ? nonPingPong3 : stage2Pool;

    const hasVisualOrTagHints = poolToPick.some(
      (e) => Boolean(e.binItem.roleTag) || Boolean(e.binItem.visualAnalysis)
    );
    if (hasVisualOrTagHints && poolToPick.length > 1) {
      const scoreAsset = (e: PoolAsset): number => {
        let score = 0;
        const tag = e.binItem.roleTag;
        if (tag === 'hero') {
          score += slot.section === 'drop' || slot.cutImpact >= 0.65 || slot.isPreDrop ? 2.1 : 0.7;
        } else if (tag === 'intro') {
          score += slot.section === 'intro' || slot.section === 'beatless' ? 2.6 : -0.6;
        } else if (tag === 'drop') {
          score += slot.section === 'drop' || slot.energy >= 0.65 ? 2.6 : -0.5;
        } else if (tag === 'outro') {
          score += slot.section === 'outro' ? 2.8 : -0.6;
        }
        const va = e.binItem.visualAnalysis;
        if (va) {
          if (va.isFlatOrBlack) score -= 2.5;
          if (va.isBlurry) score -= 0.85;
          if (e.kind === 'video') {
            score += (1 - Math.abs(va.motionEnergy - slot.energy)) * 1.1;
          } else {
            // Subtle visual punch, color vibrancy & warmth harmony matching calm vs drop energy
            const targetPunch = slot.energy;
            const photoPunch =
              va.brightness * 0.35 +
              va.contrast * 0.30 +
              va.saturation * 0.15 +
              (va.colorfulness ?? va.saturation) * 0.20;
            score += (1 - Math.abs(photoPunch - targetPunch)) * 0.65;
            if (va.warmth !== undefined) {
              const isCalm = slot.section === 'intro' || slot.section === 'beatless' || slot.section === 'outro';
              score += isCalm ? va.warmth * 0.12 : -Math.abs(va.warmth) * 0.04;
            }
          }
          score += (va.qualityScore ?? va.sharpness) * 0.38;
          score += va.sharpness * 0.18;
        }
        return score;
      };
      const ranked = [...poolToPick]
        .map((entry) => ({ entry, score: scoreAsset(entry) + rng() * 0.35 }))
        .sort((a, b) => b.score - a.score);
      const keepTop = Math.max(1, Math.min(ranked.length, Math.ceil(ranked.length * 0.45)));
      return ranked[Math.floor(rng() * keepTop)].entry;
    }

    if (minUsage > 0 && poolToPick.length > 1) {
      const cooled = [...poolToPick].sort(
        (a, b) => getMinSlotDist(b.contentKey, slotIdx) - getMinSlotDist(a.contentKey, slotIdx)
      );
      // Allow top ~72% cooled non-adjacent/non-ping-pong candidates so Pass 2+ reshuffles order
      // genuinely instead of locking into a fixed FIFO queue [A, B, C, D -> A, B, C, D].
      const keepCount = Math.max(2, Math.ceil(cooled.length * 0.72));
      const pickPool = cooled.slice(0, Math.min(cooled.length, keepCount));
      return pickPool[Math.floor(rng() * pickPool.length)];
    }

    return poolToPick[Math.floor(rng() * poolToPick.length)];
  };

  if (!fillToTargetEnd || strictSingleUse) {
    // Chronological 100% single-use pass: every photo & non-overlapping video slice is used at most once,
    // never leaving empty timeline gaps before placed clips and never running Pass B exhaustion repeats.
    const placements: AutoBeatSlicePlacement[] = [];
    const carvedPunchLeftSlots = new WeakSet<MusicalSlot>();
    let sIdx = 0;
    let lastKey: string | null = null;
    let last2Key: string | null = null;
    let last3Key: string | null = null;
    let lastKind: 'image' | 'video' | null = null;
    let tailConsecPhotos = 0;
    let tailConsecShort = 0;
    let splitGuard = 0;
    const maxStrictSplits = Math.max(1200, workingSlots.length * 4);
    const fineSplitFloor =
      rhythm === 'beats_1' || rhythm === 'beats_2'
        ? Math.max(0.45, Math.min(splitFloor, musicalBeatSec * 0.95))
        : minClipBound >= 1.5
          ? Math.max(0.95, musicalBeatSec * 1.85)
          : Math.max(0.42, Math.min(splitFloor, musicalBeatSec * 0.95));
    const uniqueKeyCount = new Set(pool.map((e) => e.contentKey)).size;

    const getUnusedRemainingSec = (entry: PoolAsset): number => {
      if (entry.kind === 'image') return usedImageKeys.has(entry.contentKey) ? 0 : 1.5;
      const ranges = freeRangesByKey.get(entry.contentKey) ?? [];
      let sum = 0;
      for (const [rs, re] of ranges) sum += Math.max(0, re - rs);
      return sum / entry.rate;
    };

    const pickStrictCandidate = (candidates: PoolAsset[], slot: MusicalSlot): PoolAsset => {
      if (candidates.length === 1) return candidates[0];
      const neverUsed = candidates.filter((e) => (usageCountByKey.get(e.contentKey) ?? 0) === 0);
      const base = neverUsed.length > 0 ? neverUsed : candidates;
      if (strictSingleUse && neverUsed.length === 0 && base.length > 1) {
        // Balance remaining unused span, slot distance, AND prior usage count so no single long video dominates
        const sortedByRem = [...base].sort((a, b) => {
          const distA = Math.min(8, getMinSlotDist(a.contentKey, placements.length));
          const distB = Math.min(8, getMinSlotDist(b.contentKey, placements.length));
          const usesA = usageCountByKey.get(a.contentKey) ?? 0;
          const usesB = usageCountByKey.get(b.contentKey) ?? 0;
          const scoreB = getUnusedRemainingSec(b) * 0.45 + distB * 2.8 - usesB * 3.0;
          const scoreA = getUnusedRemainingSec(a) * 0.45 + distA * 2.8 - usesA * 3.0;
          return scoreB - scoreA;
        });
        const topPool = sortedByRem.slice(0, Math.max(2, Math.ceil(sortedByRem.length * 0.65)));
        return pickShuffledAsset(
          topPool,
          slot,
          placements.length,
          lastKey,
          null,
          last2Key,
          null,
          last3Key,
          null
        );
      }
      // In uniqueVideoSourceOnly mode, match longer video files to longer phrase slots
      // so consecutive regenerations achieve consistently high coverage instead of shrinking.
      if (uniqueVideoSourceOnly && base.length > 1 && base.every((e) => e.kind === 'video')) {
        const sortedByFit = [...base].sort((a, b) => {
          const remA = getUnusedRemainingSec(a);
          const remB = getUnusedRemainingSec(b);
          return slot.dur >= 3.8 ? remB - remA : remA - remB;
        });
        const topPool = sortedByFit.slice(0, Math.max(2, Math.ceil(sortedByFit.length * 0.65)));
        return pickShuffledAsset(
          topPool,
          slot,
          placements.length,
          lastKey,
          null,
          last2Key,
          null,
          last3Key,
          null
        );
      }
      return pickShuffledAsset(
        base,
        slot,
        placements.length,
        lastKey,
        null,
        last2Key,
        null,
        last3Key,
        null
      );
    };

    const getUnusedPhotoStats = (): { remImg: number; totalImg: number } => {
      const uniqueImgs = new Set(poolImages.map((img) => img.contentKey));
      let remImg = 0;
      for (const k of uniqueImgs) {
        if (!usedImageKeys.has(k)) remImg++;
      }
      return { remImg, totalImg: Math.max(1, uniqueImgs.size) };
    };

    const getAvgNeededPerPhoto = (slotStartSec: number): number => {
      if (!strictSingleUse) return 0;
      const remTimelineSec = Math.max(0, targetLimit - slotStartSec);
      const { remImg } = getUnusedPhotoStats();
      if (remImg === 0) return 0;
      const seenKeys = new Set<string>();
      let remVid = 0;
      for (const v of poolVideos) {
        if (seenKeys.has(v.contentKey)) continue;
        seenKeys.add(v.contentKey);
        if (uniqueVideoSourceOnly && excludedSourceKeys.has(v.contentKey)) continue;
        const prim = freeRangesByKey.get(v.contentKey) ?? [];
        for (const [a, b] of prim) remVid += Math.max(0, b - a) / v.rate;
        if (!poolState.secondaryEdgesUnlocked) {
          const sec = secondaryEdgeRangesByKey.get(v.contentKey) ?? [];
          for (const [a, b] of sec) remVid += Math.max(0, b - a) / v.rate;
        }
      }
      return Math.max(0, remTimelineSec - remVid * 0.94) / remImg;
    };

    while (sIdx < workingSlots.length && placements.length < maxSlots * 2) {
      const slot = workingSlots[sIdx];
      const curAvgNeededPhoto = getAvgNeededPerPhoto(slot.startSec);
      const { remImg, totalImg } = getUnusedPhotoStats();
      const remFrac = Math.max(0.05, (targetLimit - slot.startSec) / Math.max(1, totalSpanSec));
      const holdBackPhotosForTail =
        totalImg > 6 && remImg > 0 && remImg / totalImg < remFrac * 0.72;
      let rawEligible = pool.filter((e) => canAssetFitUnused(e, slot.dur, true, false));
      const activeVideoKeysCount = new Set(
        rawEligible.filter((e) => e.kind === 'video').map((e) => e.contentKey)
      ).size;
      if (rawEligible.length === 0) {
        const canSplitThisSlot = slot.dur >= splitFloor * 2 - 0.05 && splitSlotAtBeat(slot) !== null;
        if (!canSplitThisSlot) {
          const untrimmedUnused = pool.filter(
            (e) =>
              (usageCountByKey.get(e.contentKey) ?? 0) === 0 &&
              canAssetFitUnused(e, slot.dur, false, false)
          );
          if (untrimmedUnused.length > 0) {
            rawEligible = untrimmedUnused;
          }
        }
      }
      const mixCtx = {
        prevKey: lastKey,
        avgNeededPerPhoto: curAvgNeededPhoto,
        tailConsecPhotos,
        holdBackPhotosForTail,
        lastWasVideo: lastKind === 'video',
        activeVideoKeysCount,
      };
      let eligible = filterByMixedPriority(rawEligible, slot, false, mixCtx);

      // Distribute the one-shot video pool through the arrangement instead of consuming all video sources early,
      // while never shattering calm/long lyrical slots into short photos or leaving long photo walls unbroken.
      if (uniqueVideoSourceOnly && hasMixedPool && excludedSourceKeys.size === 0) {
        const uniqueVideoKeys = new Set(poolVideos.map((video) => video.contentKey));
        const usedVideoKeys = [...uniqueVideoKeys].filter((key) => (usageCountByKey.get(key) ?? 0) > 0).length;
        const expectedVideoKeys = uniqueVideoKeys.size * Math.min(1, slot.startSec / Math.max(1, targetLimit));
        const fittingVideos = rawEligible.filter((entry) => entry.kind === 'video');
        const fittingPhotos = rawEligible.filter((entry) => entry.kind === 'image');
        const slotCanHoldPhotoCleanly =
          (!hasExplicitMaxPhotoSec || slot.dur <= effectiveMaxPhotoSec + 0.05) &&
          slot.section !== 'beatless';
        const maxAllowedPhotoRun = Math.max(
          4,
          Math.min(7, Math.ceil(totalImg / Math.max(1, uniqueVideoKeys.size)) + 1)
        );
        const shouldBreakPhotoRun =
          mediaPriority !== 'photo_beats' &&
          tailConsecPhotos >= maxAllowedPhotoRun &&
          fittingVideos.length > 0;
        if (shouldBreakPhotoRun) {
          eligible = fittingVideos;
        } else if (usedVideoKeys > expectedVideoKeys + 0.05 && fittingPhotos.length > 0 && slotCanHoldPhotoCleanly) {
          eligible = fittingPhotos;
        } else if (expectedVideoKeys > usedVideoKeys + 0.75 && fittingVideos.length > 0) {
          eligible = fittingVideos;
        }
      }

      // Showcase unused photos on crisp punch cuts proportionally across the track without 3.27 <-> 1.09 ping-pong
      // and never re-carve an already carved leftSlot into a photo-punch wall.
      const proportionalReserve = totalImg > 4 ? Math.floor(totalImg * remFrac * 0.45) : 0;
      const prev1Short = placements.length >= 1 && placements[placements.length - 1].durationSec <= shortBeatMaxSec + 0.02;
      const prev2Short = placements.length >= 2 && placements[placements.length - 2].durationSec <= shortBeatMaxSec + 0.02;
      const punchWouldPingPong = prev1Short || (prev2Short && placements.length % 2 === 0);
      if (
        !carvedPunchLeftSlots.has(slot) &&
        rhythm !== 'smooth' &&
        editorialProfile !== 'dream' &&
        editorialProfile !== 'cinema_flow' &&
        tailConsecPhotos === 0 &&
        curAvgNeededPhoto <= Math.max(shortBeatMaxSec, musicalBeatSec * 3.0) &&
        hasMixedPool &&
        mediaPriority !== 'video_first' &&
        eligible.length > 0 &&
        eligible.every((e) => e.kind === 'video' && (usageCountByKey.get(e.contentKey) ?? 0) >= 1) &&
        !punchWouldPingPong &&
        remImg > proportionalReserve &&
        (slot.section === 'drop' || slot.energy >= 0.56 || totalImg <= 6 || totalImg >= poolVideos.length * 2) &&
        poolImages.some(
          (img) =>
            !usedImageKeys.has(img.contentKey) &&
            (!avoidAdjacentRepeat || img.contentKey !== lastKey)
        )
      ) {
        if (
          !isShortBeatSlot(slot) &&
          slot.beatEndIdx - slot.beatStartIdx >= 3 * beatSubdiv &&
          slot.section !== 'beatless' &&
          splitGuard < maxStrictSplits
        ) {
          const useFourBeats =
            slot.beatEndIdx - slot.beatStartIdx >= 5 * beatSubdiv &&
            slot.energy < 0.72 &&
            placements.length % 2 === 1 &&
            beatSec * (4 * beatSubdiv) <= maxClipBound * 0.5;
          const punchBeats = useFourBeats
            ? 4 * beatSubdiv
            : beatSec * (2 * beatSubdiv) <= shortBeatMaxSec + 0.02
              ? 2 * beatSubdiv
              : beatSubdiv;
          const splitIdx = slot.beatEndIdx - punchBeats;
          if (splitIdx > slot.beatStartIdx) {
            const splitT = Number(beatTimes[splitIdx].toFixed(3));
            const leftDur = Number((splitT - slot.startSec).toFixed(3));
            const rightDur = Number((slot.startSec + slot.dur - splitT).toFixed(3));
            const minPunchRight =
              rhythm === 'auto' && minClipBound >= 1.5
                ? Math.max(0.85, musicalBeatSec * 1.8)
                : 0.45;
            if (
              leftDur >= Math.max(0.95, musicalBeatSec * 1.9) &&
              rightDur >= minPunchRight &&
              (useFourBeats || rightDur <= shortBeatMaxSec + 0.02)
            ) {
              splitGuard++;
              const midImpact = computeCutImpactAtBeat(splitIdx, slot.cutImpact);
              const remainingVideosHaveSlices = poolVideos.some(
                (v) =>
                  (!avoidAdjacentRepeat || v.contentKey !== lastKey) &&
                  canAssetFitUnused(v, leftDur, false, false)
              );
              const leftSlot: MusicalSlot = {
                startSec: slot.startSec,
                dur: leftDur,
                beatStartIdx: slot.beatStartIdx,
                beatEndIdx: splitIdx,
                energy: slot.energy,
                cutImpact: midImpact,
                section: slot.section,
                isPreDrop: dropImpactSet.has(splitIdx),
                ...computeSlotAudioFeatures(slot.beatStartIdx, splitIdx),
              };
              const rightSlot: MusicalSlot = {
                startSec: splitT,
                dur: rightDur,
                beatStartIdx: splitIdx,
                beatEndIdx: slot.beatEndIdx,
                energy: phraseEnergy[splitIdx] ?? slot.energy,
                cutImpact: slot.cutImpact,
                section: beatSections[splitIdx] ?? slot.section,
                isPreDrop: slot.isPreDrop,
                ...computeSlotAudioFeatures(splitIdx, slot.beatEndIdx),
              };
              if (remainingVideosHaveSlices) {
                carvedPunchLeftSlots.add(leftSlot);
                workingSlots.splice(sIdx, 1, leftSlot, rightSlot);
                continue;
              }
            }
          }
        }
      }

      let nonAdjFitsNow =
        !avoidAdjacentRepeat ||
        uniqueKeyCount <= 1 ||
        eligible.some((e) => e.contentKey !== lastKey);
      if (eligible.length === 0 || !nonAdjFitsNow) {
        if (hasAnyUnusedFootage(splitFloor, lastKey) && splitGuard < maxStrictSplits) {
          const pair = splitSlotAtBeat(slot);
          if (pair) {
            splitGuard++;
            workingSlots.splice(sIdx, 1, pair[0], pair[1]);
            continue;
          }
        }
        if (eligible.length === 0) {
          rawEligible = pool.filter((e) => canAssetFitUnused(e, slot.dur, false, false));
          eligible = filterByMixedPriority(rawEligible, slot, false, mixCtx);
          nonAdjFitsNow =
            !avoidAdjacentRepeat ||
            uniqueKeyCount <= 1 ||
            eligible.some((e) => e.contentKey !== lastKey);
        }
        // First try splitting finely for ANY OTHER unused asset key (`cKey !== lastKey`), OR unlocking secondary outer ranges,
        // BEFORE ever allowing consecutive slices from `lastKey`.
        if (
          (!nonAdjFitsNow || eligible.length === 0) &&
          hasAnyUnusedFootage(fineSplitFloor, lastKey) &&
          splitGuard < maxStrictSplits
        ) {
          const finePair = splitSlotAtBeat(slot, fineSplitFloor);
          if (finePair) {
            splitGuard++;
            workingSlots.splice(sIdx, 1, finePair[0], finePair[1]);
            continue;
          }
        }
        if ((!nonAdjFitsNow || eligible.length === 0) && unlockSecondaryEdgeRanges()) {
          continue;
        }
        if (eligible.length === 0 && rawEligible.length > 0) {
          eligible = rawEligible;
        }
        if (
          eligible.length === 0 &&
          hasAnyUnusedFootage(fineSplitFloor) &&
          splitGuard < maxStrictSplits
        ) {
          const finePair = splitSlotAtBeat(slot, fineSplitFloor);
          if (finePair) {
            splitGuard++;
            workingSlots.splice(sIdx, 1, finePair[0], finePair[1]);
            continue;
          }
        }
      }
      // If only unused photos fit this slot and it exceeds target pacing, split rhythmically on beats
      // with varied 2..5 musical-beat durations matched to section rather than flat 1.09s strobe bursts.
      if (
        hasMixedPool &&
        (hasExplicitMaxPhotoSec || mediaPriority !== 'video_first') &&
        eligible.length > 0 &&
        eligible.every((e) => e.kind === 'image') &&
        slot.beatEndIdx - slot.beatStartIdx >= 2 &&
        splitGuard < maxStrictSplits &&
        (hasExplicitMaxPhotoSec || !(tailConsecPhotos >= 4 && slot.dur <= Math.max(4.5, maxClipBound * 0.6)))
      ) {
        const isCalmPhotoSlot =
          slot.section === 'intro' ||
          slot.section === 'beatless' ||
          slot.section === 'outro' ||
          (slot.section === 'verse' && slot.energy < 0.62);
        const basePhotoCap =
          rhythm === 'beats_1' || rhythm === 'beats_2'
            ? Math.max(shortBeatMaxSec, musicalBeatSec * 2.4)
            : isCalmPhotoSlot && strictSingleUse
              ? Math.max(minClipBound, shortBeatMaxSec, musicalBeatSec * 4.4, 2.35)
              : tailConsecShort >= 2
                ? Math.max(minClipBound * 0.95, musicalBeatSec * 3.8, 2.1)
                : Math.max(minClipBound * 0.85, shortBeatMaxSec, musicalBeatSec * 3.1, 1.65);
        const photoSplitThreshold = hasExplicitMaxPhotoSec
          ? effectiveMaxPhotoSec + 0.05
          : curAvgNeededPhoto > 0.25
            ? Math.min(maxClipBound, Math.max(basePhotoCap, curAvgNeededPhoto * 1.7))
            : Math.min(basePhotoCap, effectiveMaxPhotoSec + 0.05);

        if (slot.dur > photoSplitThreshold) {
          const readableMinFloor =
            rhythm === 'beats_1' || rhythm === 'beats_2'
              ? Math.max(0.45, beatSec * beatSubdiv * 0.95)
              : isCalmPhotoSlot
                ? Math.max(1.6, minClipBound * 0.8, musicalBeatSec * 3.0)
                : tailConsecShort >= 2 || (tailConsecPhotos % 2 === 1 && slot.energy < 0.72)
                  ? Math.max(1.5, minClipBound * 0.75, musicalBeatSec * 2.8)
                  : Math.max(0.95, minClipBound * 0.6, musicalBeatSec * 1.9);
          const photoFloor = hasExplicitMaxPhotoSec
            ? photoSplitFloor
            : curAvgNeededPhoto > 0.25
              ? Math.max(
                  readableMinFloor,
                  Math.min(maxClipBound * 0.72, Math.max(readableMinFloor, curAvgNeededPhoto * 0.95))
                )
              : Math.max(
                  readableMinFloor,
                  rhythm === 'beats_1' || rhythm === 'beats_2' || (slot.section === 'drop' && tailConsecShort < 2) || !strictSingleUse
                    ? Math.min(musicalBeatSec * 2.2, shortBeatMaxSec * 0.9)
                    : Math.min(minClipBound * 0.95, musicalBeatSec * 3.8)
                );
          const photoPair = splitSlotAtBeat(slot, photoFloor);
          if (photoPair) {
            splitGuard++;
            workingSlots.splice(sIdx, 1, photoPair[0], photoPair[1]);
            continue;
          }
        }
      }
      if (eligible.length === 0) {
        if (unlockSecondaryEdgeRanges()) {
          continue;
        }
        break;
      }
      const chosen = pickStrictCandidate(eligible, slot);
      const { sourceStartSec, rate } = takeUnusedSlice(chosen, slot.dur, false, placements.length, slot.energy);
      placements.push(buildPlacementForSlot(slot, placements.length, chosen, sourceStartSec, rate));
      if (chosen.kind === 'image') {
        tailConsecPhotos++;
        if (slot.dur <= shortBeatMaxSec + 0.05) tailConsecShort++;
        else tailConsecShort = 0;
      } else {
        tailConsecPhotos = 0;
        tailConsecShort = 0;
      }
      lastKind = chosen.kind;
      last3Key = last2Key;
      last2Key = lastKey;
      lastKey = chosen.contentKey;
      sIdx++;
    }
    return polishPlacementBoundaries(placements);
  }

  // Pass A (fillToTargetEnd === true): Showcase every unique source file first,
  // reserving longer bar slots for videos and keeping short beat punches for photos when mixed media is present.
  const binKeyById = new Map(pool.map((p) => [p.binItem.id, p.contentKey]));
  const assigned: Array<AutoBeatSlicePlacement | null> = new Array(workingSlots.length).fill(null);
  let splitGuard = 0;
  const maxSplitBudget = Math.max(400, workingSlots.length * 2);
  const uniquePoolVideosCount = new Set(poolVideos.map((v) => v.contentKey)).size;
  const uniqueAssetKeyCount = new Set(pool.map((e) => e.contentKey)).size;

  for (const allowUntrimmed of [false, true]) {
    let madeProgress = true;
    while (madeProgress) {
      madeProgress = false;
      const unassignedIndices: number[] = [];
      for (let i = 0; i < workingSlots.length; i++) {
        if (assigned[i] === null) unassignedIndices.push(i);
      }
      if (unassignedIndices.length === 0) break;

      const anyUnusedLeft = pool.some(
        (e) => (usageCountByKey.get(e.contentKey) ?? 0) === 0
      );
      unassignedIndices.sort((a, b) => {
        if (anyUnusedLeft || uniqueAssetKeyCount <= 2 || uniquePoolVideosCount <= 2) {
          return a - b;
        }
        const diff = workingSlots[b].dur - workingSlots[a].dur;
        if (Math.abs(diff) > 0.05) return diff;
        return a - b;
      });

      for (const idx of unassignedIndices) {
        if (uniqueAssetKeyCount <= 2 && idx > 0 && assigned[idx - 1] === null) {
          break;
        }
        const slot = workingSlots[idx];
        const prevId = idx > 0 ? assigned[idx - 1]?.binItemId ?? null : null;
        const nextId = idx + 1 < assigned.length ? assigned[idx + 1]?.binItemId ?? null : null;
        const prev2Id = idx > 1 ? assigned[idx - 2]?.binItemId ?? null : null;
        const next2Id = idx + 2 < assigned.length ? assigned[idx + 2]?.binItemId ?? null : null;
        const prev3Id = idx > 2 ? assigned[idx - 3]?.binItemId ?? null : null;
        const next3Id = idx + 3 < assigned.length ? assigned[idx + 3]?.binItemId ?? null : null;
        const prevKey = prevId ? binKeyById.get(prevId) ?? null : null;
        const nextKey = nextId ? binKeyById.get(nextId) ?? null : null;
        const prev2Key = prev2Id ? binKeyById.get(prev2Id) ?? null : null;
        const next2Key = next2Id ? binKeyById.get(next2Id) ?? null : null;
        const prev3Key = prev3Id ? binKeyById.get(prev3Id) ?? null : null;
        const next3Key = next3Id ? binKeyById.get(next3Id) ?? null : null;

        const rawEligible = pool.filter((e) => canAssetFitUnused(e, slot.dur, !allowUntrimmed, false));
        const eligible = filterByMixedPriority(rawEligible, slot, !allowUntrimmed, {
          prevKey,
          nextKey,
          reserveShortForPhotos: hasMixedPool,
        });
        if (eligible.length > 0) {
          if (
            hasMixedPool &&
            mediaPriority !== 'video_first' &&
            !isShortBeatSlot(slot) &&
            slot.beatEndIdx - slot.beatStartIdx >= 3 &&
            slot.section !== 'beatless' &&
            splitGuard < maxSplitBudget &&
            eligible.every((e) => e.kind === 'video' && (usageCountByKey.get(e.contentKey) ?? 0) >= 1) &&
            poolImages.some(
              (img) =>
                !usedImageKeys.has(img.contentKey) &&
                (!avoidAdjacentRepeat || (img.contentKey !== prevKey && img.contentKey !== nextKey))
            )
          ) {
            const punchBeats = beatSec * 2 <= shortBeatMaxSec + 0.02 ? 2 : 1;
            const splitIdx = slot.beatEndIdx - punchBeats;
            if (splitIdx > slot.beatStartIdx) {
              const splitT = Number(beatTimes[splitIdx].toFixed(3));
              const leftDur = Number((splitT - slot.startSec).toFixed(3));
              const rightDur = Number((slot.startSec + slot.dur - splitT).toFixed(3));
              if (leftDur >= 0.45 && rightDur >= 0.4 && rightDur <= shortBeatMaxSec + 0.02) {
                splitGuard++;
                const midImpact =
                  (onsetAccent[splitIdx] ?? slot.cutImpact) * 0.55 +
                  (melodicNovelty[splitIdx] ?? 0.4) * 0.45;
                workingSlots.splice(
                  idx,
                  1,
                  {
                    startSec: slot.startSec,
                    dur: leftDur,
                    beatStartIdx: slot.beatStartIdx,
                    beatEndIdx: splitIdx,
                    energy: slot.energy,
                    cutImpact: midImpact,
                    section: slot.section,
                    isPreDrop: dropImpactSet.has(splitIdx),
                    ...computeSlotAudioFeatures(slot.beatStartIdx, splitIdx),
                  },
                  {
                    startSec: splitT,
                    dur: rightDur,
                    beatStartIdx: splitIdx,
                    beatEndIdx: slot.beatEndIdx,
                    energy: phraseEnergy[splitIdx] ?? slot.energy,
                    cutImpact: slot.cutImpact,
                    section: beatSections[splitIdx] ?? slot.section,
                    isPreDrop: slot.isPreDrop,
                    ...computeSlotAudioFeatures(splitIdx, slot.beatEndIdx),
                  }
                );
                assigned.splice(idx, 1, null, null);
                madeProgress = true;
                break;
              }
            }
          }
          const wouldForceAdjRepeat =
            avoidAdjacentRepeat &&
            uniqueAssetKeyCount > 1 &&
            eligible.every((e) => e.contentKey === prevKey || e.contentKey === nextKey) &&
            pool.some((e) => e.contentKey !== prevKey && e.contentKey !== nextKey);
          if (wouldForceAdjRepeat) {
            if (uniqueAssetKeyCount <= 2) break;
            continue;
          }
          const chosen = pickShuffledAsset(
            eligible,
            slot,
            idx,
            prevKey,
            nextKey,
            prev2Key,
            next2Key,
            prev3Key,
            next3Key
          );
          if (
            hasMixedPool &&
            hasExplicitMaxPhotoSec &&
            chosen.kind === 'image' &&
            slot.dur > effectiveMaxPhotoSec + 0.05 &&
            splitGuard < maxSplitBudget
          ) {
            const pPair = splitSlotAtBeat(slot, photoSplitFloor);
            if (pPair) {
              workingSlots.splice(idx, 1, pPair[0], pPair[1]);
              assigned.splice(idx, 1, null, null);
              splitGuard++;
              madeProgress = true;
              break;
            }
          }
          const { sourceStartSec, rate } = takeUnusedSlice(chosen, slot.dur, false, idx, slot.energy);
          assigned[idx] = buildPlacementForSlot(slot, idx, chosen, sourceStartSec, rate);
          madeProgress = true;
        } else if (uniqueAssetKeyCount <= 2) {
          break;
        }
      }

      if (!madeProgress && !allowUntrimmed && hasAnyUnusedFootage(splitFloor) && splitGuard < maxSplitBudget) {
        let splitAny = false;
        for (let i = 0; i < workingSlots.length && splitGuard < maxSplitBudget; i++) {
          if (assigned[i] !== null) continue;
          const pair = splitSlotAtBeat(workingSlots[i]);
          if (pair) {
            workingSlots.splice(i, 1, pair[0], pair[1]);
            assigned.splice(i, 1, null, null);
            splitGuard++;
            splitAny = true;
            i++;
          }
        }
        if (splitAny) {
          madeProgress = true;
        }
      }
      if (!madeProgress && allowUntrimmed && unlockSecondaryEdgeRanges()) {
        madeProgress = true;
      }
    }
  }

  // Coalesce unassigned orphan sub-second punch slots when photos are exhausted,
  // preventing awkward ~0.5s video blinks between multi-second video shots while
  // never collapsing valid 2-beat punch slots or photo separators between identical videos.
  const minVideoBlinkFloor =
    rhythm === 'beats_1' || rhythm === 'beats_2'
      ? 0
      : Math.min(0.85, Math.max(0.65, musicalBeatSec * 1.7));
  if (minVideoBlinkFloor > 0 && hasUsableVideos && !(hasMixedPool && uniquePoolVideosCount <= 1)) {
    const anyUnusedPhotoLeft = poolImages.some((img) => !usedImageKeys.has(img.contentKey));
    if (!anyUnusedPhotoLeft) {
      for (let i = 0; i < workingSlots.length; i++) {
        if (assigned[i] !== null) continue;
        const slot = workingSlots[i];
        if (slot.dur >= minVideoBlinkFloor) continue;
        // Try merging with adjacent unassigned slot first, then adjacent assigned video slot if safe
        if (
          i + 1 < workingSlots.length &&
          assigned[i + 1] === null &&
          slot.dur + workingSlots[i + 1].dur <= hardMaxDur + 1.2
        ) {
          const next = workingSlots[i + 1];
          workingSlots.splice(i, 2, {
            startSec: slot.startSec,
            dur: Number((slot.dur + next.dur).toFixed(3)),
            beatStartIdx: slot.beatStartIdx,
            beatEndIdx: next.beatEndIdx,
            energy: Math.max(slot.energy, next.energy),
            cutImpact: next.cutImpact,
            section: next.section,
            isPreDrop: next.isPreDrop,
          });
          assigned.splice(i, 2, null);
          i--;
          continue;
        }
        const prevAssigned = i > 0 ? assigned[i - 1] : null;
        const nextAssigned = i + 1 < assigned.length ? assigned[i + 1] : null;
        const createsAdjRepeat =
          prevAssigned !== null &&
          nextAssigned !== null &&
          binKeyById.get(prevAssigned.binItemId) === binKeyById.get(nextAssigned.binItemId);
        const prevAsset = prevAssigned
          ? pool.find((p) => p.binItem.id === prevAssigned.binItemId)
          : undefined;
        if (
          prevAssigned !== null &&
          prevAsset &&
          prevAsset.kind === 'video' &&
          !createsAdjRepeat &&
          workingSlots[i - 1].dur + slot.dur <= hardMaxDur + 1.2
        ) {
          const prevSlot = workingSlots[i - 1];
          const mergedDur = Number((prevSlot.dur + slot.dur).toFixed(3));
          const oldEndSrc = prevAssigned.sourceStartSec + prevSlot.dur * prevAssigned.playbackRate;
          const newEndSrc = prevAssigned.sourceStartSec + mergedDur * prevAssigned.playbackRate;
          const priorSlices = usedSlicesByKey.get(prevAsset.contentKey) ?? [];
          // Ensure extending this slice's tail does not collide with any other already-placed slice of the same video
          const tailOverlapsOther = priorSlices.some(([ps, pe]) => {
            const isSelfSlice =
              Math.abs(ps - prevAssigned.sourceStartSec) < 0.05 && Math.abs(pe - oldEndSrc) < 0.12;
            if (isSelfSlice) return false;
            return newEndSrc > ps - slicePad && oldEndSrc < pe + slicePad;
          });
          if (!tailOverlapsOther && newEndSrc <= prevAsset.initEnd + 0.05) {
            prevSlot.dur = mergedDur;
            prevSlot.beatEndIdx = slot.beatEndIdx;
            prevSlot.cutImpact = slot.cutImpact;
            prevSlot.isPreDrop = slot.isPreDrop;
            prevAssigned.durationSec = mergedDur;
            prevAssigned.cutImpact = Number(slot.cutImpact.toFixed(3));
            // Keep usedSlicesByKey and freeRangesByKey synchronized so Pass B never re-picks the absorbed tail
            const updatedSlices = priorSlices.map(([ps, pe]): [number, number] =>
              Math.abs(ps - prevAssigned.sourceStartSec) < 0.05 && Math.abs(pe - oldEndSrc) < 0.12
                ? [ps, Number(newEndSrc.toFixed(2))]
                : [ps, pe]
            );
            usedSlicesByKey.set(prevAsset.contentKey, updatedSlices);
            const curFree = freeRangesByKey.get(prevAsset.contentKey) ?? [];
            const nextFree: Array<[number, number]> = [];
            for (const rngPair of curFree) {
              nextFree.push(
                ...subtractUsedIntervals(
                  rngPair,
                  [[Math.max(0, oldEndSrc - 0.02), newEndSrc + slicePad]],
                  minSliceKeep
                )
              );
            }
            freeRangesByKey.set(prevAsset.contentKey, nextFree);
            workingSlots.splice(i, 1);
            assigned.splice(i, 1);
            i--;
            continue;
          }
        }
      }
    }
  }

  // Pass B: Exhaustion fallback ONLY after unique footage is depleted; maintains video priority on long slots
  // and photo priority on short beat punches while keeping least-used, max-distance cooled files and 0 adjacent repeats.
  let passBSplitCount = 0;
  for (let i = 0; i < workingSlots.length; i++) {
    if (assigned[i] !== null) continue;
    const slot = workingSlots[i];
    const prevId = i > 0 ? assigned[i - 1]?.binItemId ?? null : null;
    const nextId = i + 1 < assigned.length ? assigned[i + 1]?.binItemId ?? null : null;
    const prev2Id = i > 1 ? assigned[i - 2]?.binItemId ?? null : null;
    const next2Id = i + 2 < assigned.length ? assigned[i + 2]?.binItemId ?? null : null;
    const prev3Id = i > 2 ? assigned[i - 3]?.binItemId ?? null : null;
    const next3Id = i + 3 < assigned.length ? assigned[i + 3]?.binItemId ?? null : null;
    const prevKey = prevId ? binKeyById.get(prevId) ?? null : null;
    const nextKey = nextId ? binKeyById.get(nextId) ?? null : null;
    const prev2Key = prev2Id ? binKeyById.get(prev2Id) ?? null : null;
    const next2Key = next2Id ? binKeyById.get(next2Id) ?? null : null;
    const prev3Key = prev3Id ? binKeyById.get(prev3Id) ?? null : null;
    const next3Key = next3Id ? binKeyById.get(next3Id) ?? null : null;

    if (
      hasMixedPool &&
      avoidAdjacentRepeat &&
      (mode === 'auto_rhythm' || rhythm === 'auto') &&
      !isShortBeatSlot(slot) &&
      uniquePoolVideosCount >= 2 &&
      poolVideos.every((v) => v.contentKey === prevKey || v.contentKey === nextKey) &&
      slot.beatEndIdx - slot.beatStartIdx >= 3 * beatSubdiv &&
      passBSplitCount < workingSlots.length
    ) {
      const punchBeats =
        beatSec * (2 * beatSubdiv) <= shortBeatMaxSec + 0.01 ? 2 * beatSubdiv : beatSubdiv;
      const splitIdx = slot.beatEndIdx - punchBeats;
      if (splitIdx > slot.beatStartIdx) {
        const splitT = Number(beatTimes[splitIdx].toFixed(3));
        const leftDur = Number((splitT - slot.startSec).toFixed(3));
        const rightDur = Number((slot.startSec + slot.dur - splitT).toFixed(3));
        if (leftDur >= 0.85 && rightDur >= 0.8 && rightDur <= shortBeatMaxSec + 0.01) {
          passBSplitCount++;
          const midImpact =
            (onsetAccent[splitIdx] ?? slot.cutImpact) * 0.55 +
            (melodicNovelty[splitIdx] ?? 0.4) * 0.45;
          workingSlots.splice(
            i,
            1,
            {
              startSec: slot.startSec,
              dur: leftDur,
              beatStartIdx: slot.beatStartIdx,
              beatEndIdx: splitIdx,
              energy: slot.energy,
              cutImpact: midImpact,
              section: slot.section,
              isPreDrop: dropImpactSet.has(splitIdx),
              ...computeSlotAudioFeatures(slot.beatStartIdx, splitIdx),
            },
            {
              startSec: splitT,
              dur: rightDur,
              beatStartIdx: splitIdx,
              beatEndIdx: slot.beatEndIdx,
              energy: phraseEnergy[splitIdx] ?? slot.energy,
              cutImpact: slot.cutImpact,
              section: beatSections[splitIdx] ?? slot.section,
              isPreDrop: slot.isPreDrop,
              ...computeSlotAudioFeatures(splitIdx, slot.beatEndIdx),
            }
          );
          assigned.splice(i, 1, null, null);
          i--;
          continue;
        }
      }
    }

    let candidates: PoolAsset[] = [];
    for (const pt of [true, false]) {
      const fitting = pool.filter((e) => e.kind === 'image' || isTrimmedOk(e, slot.dur, pt));
      const prioritized = filterByMixedPriority(fitting, slot, false, {
        prevKey,
        nextKey,
        isFallbackPass: true,
      });
      if (prioritized.length > 0) {
        candidates = prioritized;
        break;
      }
    }
    if (candidates.length === 0) {
      candidates = filterByMixedPriority(pool, slot, false, {
        prevKey,
        nextKey,
        isFallbackPass: true,
      });
    }

    const nonAdj = avoidAdjacentRepeat
      ? candidates.filter((e) => e.contentKey !== prevKey && e.contentKey !== nextKey)
      : candidates;
    if (
      avoidAdjacentRepeat &&
      uniqueAssetKeyCount >= 2 &&
      nonAdj.length === 0 &&
      slot.beatEndIdx - slot.beatStartIdx >= 2 &&
      passBSplitCount < workingSlots.length
    ) {
      const midBeatIdx = Math.floor((slot.beatStartIdx + slot.beatEndIdx) / 2);
      if (midBeatIdx > slot.beatStartIdx && midBeatIdx < slot.beatEndIdx) {
        const splitT = Number(beatTimes[midBeatIdx].toFixed(3));
        const leftDur = Number((splitT - slot.startSec).toFixed(3));
        const rightDur = Number((slot.startSec + slot.dur - splitT).toFixed(3));
        if (leftDur >= 0.45 && rightDur >= 0.45) {
          passBSplitCount++;
          const midImpact =
            (onsetAccent[midBeatIdx] ?? slot.cutImpact) * 0.55 +
            (melodicNovelty[midBeatIdx] ?? 0.4) * 0.45;
          workingSlots.splice(
            i,
            1,
            {
              startSec: slot.startSec,
              dur: leftDur,
              beatStartIdx: slot.beatStartIdx,
              beatEndIdx: midBeatIdx,
              energy: slot.energy,
              cutImpact: midImpact,
              section: slot.section,
              isPreDrop: dropImpactSet.has(midBeatIdx),
              ...computeSlotAudioFeatures(slot.beatStartIdx, midBeatIdx),
            },
            {
              startSec: splitT,
              dur: rightDur,
              beatStartIdx: midBeatIdx,
              beatEndIdx: slot.beatEndIdx,
              energy: phraseEnergy[midBeatIdx] ?? slot.energy,
              cutImpact: slot.cutImpact,
              section: beatSections[midBeatIdx] ?? slot.section,
              isPreDrop: slot.isPreDrop,
              ...computeSlotAudioFeatures(midBeatIdx, slot.beatEndIdx),
            }
          );
          assigned.splice(i, 1, null, null);
          i--;
          continue;
        }
      }
    }
    const poolStage1 = nonAdj.length > 0 ? nonAdj : candidates;
    let balancedStage1 = poolStage1;
    // In fallback Pass B, prevent one small media kind (e.g. 3 videos or 3 photos) from repeating
    // heavily while the other kind sits significantly less used.
    if (hasMixedPool) {
      const prefMin = Math.min(...poolStage1.map((e) => usageCountByKey.get(e.contentKey) ?? 0));
      const prefKind = poolStage1[0]?.kind;
      if (prefMin >= 1 && prefKind) {
        const altNonAdj = pool.filter((e) => {
          if (e.kind === prefKind) return false;
          if (avoidAdjacentRepeat && (e.contentKey === prevKey || e.contentKey === nextKey)) return false;
          if (e.kind === 'image' && (!isShortBeatSlot(slot) || slot.dur > effectiveMaxPhotoSec + 0.05)) return false;
          return (usageCountByKey.get(e.contentKey) ?? 0) <= prefMin - 2;
        });
        if (altNonAdj.length > 0) {
          balancedStage1 = altNonAdj;
        }
      }
    }
    const minUsage = Math.min(...balancedStage1.map((e) => usageCountByKey.get(e.contentKey) ?? 0));
    const leastUsed = balancedStage1
      .filter((e) => (usageCountByKey.get(e.contentKey) ?? 0) === minUsage)
      .sort((a, b) => getMinSlotDist(b.contentKey, i) - getMinSlotDist(a.contentKey, i));
    const nonPingPong2 = leastUsed.filter(
      (e) => e.contentKey !== prev2Key && e.contentKey !== next2Key
    );
    const stage2Pool = nonPingPong2.length > 0 ? nonPingPong2 : leastUsed;
    const nonPingPong3 =
      stage2Pool.length > 1 && (prev3Key || next3Key)
        ? stage2Pool.filter((e) => e.contentKey !== prev3Key && e.contentKey !== next3Key)
        : stage2Pool;
    const pickSource = nonPingPong3.length > 0 ? nonPingPong3 : stage2Pool;
    const cooledPool =
      pickSource.length > 2
        ? pickSource.slice(0, Math.max(2, Math.ceil(pickSource.length * 0.72)))
        : pickSource;
    const finalPickPool = cooledPool.length > 0 ? cooledPool : balancedStage1;
    const chosen = finalPickPool[Math.floor(rng() * finalPickPool.length)];
    if (
      hasMixedPool &&
      hasExplicitMaxPhotoSec &&
      chosen.kind === 'image' &&
      slot.dur > effectiveMaxPhotoSec + 0.05 &&
      passBSplitCount < workingSlots.length * 2
    ) {
      const pPair = splitSlotAtBeat(slot, photoSplitFloor);
      if (pPair) {
        passBSplitCount++;
        workingSlots.splice(i, 1, pPair[0], pPair[1]);
        assigned.splice(i, 1, null, null);
        i--;
        continue;
      }
    }
    const { sourceStartSec, rate } = canAssetFitUnused(chosen, slot.dur, false, false)
      ? takeUnusedSlice(chosen, slot.dur, false, i, slot.energy)
      : takeExhaustedFallbackSlice(chosen, slot.dur, false, i);
    assigned[i] = buildPlacementForSlot(slot, i, chosen, sourceStartSec, rate);
  }

  const finalPlacements: AutoBeatSlicePlacement[] = [];
  for (let i = 0; i < assigned.length; i++) {
    const p = assigned[i];
    if (p) finalPlacements.push(p);
  }

  return polishPlacementBoundaries(finalPlacements);
}

/**
 * Backwards-compatible wrapper defaulting to random non-repeating mode.
 */
export function generateRandomBeatAutoClips(
  binItems: MediaBinItem[],
  beatGrid: TrackBeatGrid,
  manualMarkersAbs: number[],
  trimStart: number,
  maxTimelineSec: number,
  options: {
    rhythm?: AutoClipRhythm;
    hasAudio?: boolean;
    monoData?: Float32Array;
    sampleRate?: number;
    rng?: () => number;
  } = {}
): AutoBeatSlicePlacement[] {
  return generateAutoClipPlan(
    binItems,
    beatGrid,
    manualMarkersAbs,
    trimStart,
    maxTimelineSec,
    { ...options, mode: 'random', fillToTargetEnd: false }
  );
}

export * from './autoClipEditing';
