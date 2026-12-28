import {
  KeyframeEasing,
  MediaBinItem,
  SlideTransitionType,
  SyncAnalysisMode,
} from '../types/studio';
import { pickBestSourceStartFromAnalysis } from './mediaVisualAnalyzer';
import {
  AutoBeatSlicePlacement,
  AutoClipEditorialProfile,
  AutoClipMediaPriority,
  AutoClipMode,
  AutoClipMotionLevel,
  AutoClipRhythm,
  AutoClipTransitionStyle,
  createSeededRng,
  MusicalSectionType,
} from './autoClipPresets';
import { resolveSafeVideoSourceRange } from './timelineGeometry';
import {
  analyzeMusicalStructure,
  subtractUsedIntervals,
  TrackBeatGrid,
} from './audioStructure';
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
    targetDurationSec?: number | null;
    startOffsetSec?: number;
    avoidAdjacentRepeat?: boolean;
    shuffleOrder?: boolean;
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
  // Key solely on physical file identity so duplicate bin entries with differing trim bounds still share one non-overlapping timeline pool.
  const getAssetContentKey = (b: MediaBinItem): string => {
    const cleanName = (b.fileName || '').trim().toLowerCase();
    const sizeKey = b.fileSize !== undefined && b.fileSize > 0 ? `:${b.fileSize}` : '';
    if (b.kind === 'image') {
      return cleanName ? `img:${cleanName}:${b.width}x${b.height}${sizeKey}` : `url:${b.url}`;
    }
    const durKey = Math.round((b.videoDuration ?? b.defaultDurationSec ?? 0) * 10);
    return cleanName
      ? `vid:${cleanName}:${durKey}:${b.width}x${b.height}${sizeKey}`
      : `url:${b.url}`;
  };

  interface PoolImage {
    kind: 'image';
    binItem: MediaBinItem;
    contentKey: string;
  }
  interface PoolVideo {
    kind: 'video';
    binItem: MediaBinItem;
    contentKey: string;
    rate: number;
    initStart: number;
    initEnd: number;
    usableSpan: number;
    vDur: number;
  }
  type PoolAsset = PoolImage | PoolVideo;

  const freeRangesByKey = new Map<string, Array<[number, number]>>();
  const canonicalSpanByKey = new Map<string, [number, number]>();
  const usedImageKeys = new Set<string>();
  const seqCursorByKey = new Map<string, number>();
  const usedSlicesByKey = new Map<string, Array<[number, number]>>();
  const usageCountByKey = new Map<string, number>();
  const lastSlotIdxByKey = new Map<string, number>();
  const placedIndicesByKey = new Map<string, number[]>();
  const SLICE_BUCKET_COUNT = 48;
  const sliceBucketsByKey = new Map<
    string,
    { counts: Float32Array; lastUsed: Int32Array; initStart: number; initEnd: number }
  >();
  let placementSeq = 0;

  // Map URL-based external exclusions onto canonical content keys so duplicate files in bin also honor them
  const urlToKey = new Map<string, string>();
  for (const b of binItems) {
    urlToKey.set(b.url, getAssetContentKey(b));
  }
  const excludedSourceKeys = new Set(options.excludeUsedContentKeys ?? []);
  const excludedImgKeys = new Set<string>();
  if (options.excludeUsedUrls) {
    for (const u of options.excludeUsedUrls) {
      excludedImgKeys.add(urlToKey.get(u) ?? `url:${u}`);
    }
  }
  const excludedRangesByKey = new Map<string, Array<[number, number]>>();
  if (options.excludeVideoRangesByUrl) {
    for (const [u, list] of options.excludeVideoRangesByUrl.entries()) {
      const k = urlToKey.get(u) ?? `url:${u}`;
      const merged = excludedRangesByKey.get(k) ?? [];
      merged.push(...list);
      excludedRangesByKey.set(k, merged);
    }
  }
  const softExcludedImgKeys = new Set<string>();
  if (options.preferAvoidUrls) {
    for (const u of options.preferAvoidUrls) {
      softExcludedImgKeys.add(urlToKey.get(u) ?? `url:${u}`);
    }
  }
  const softExcludedRangesByKey = new Map<string, Array<[number, number]>>();
  if (options.preferAvoidVideoRangesByUrl) {
    for (const [u, list] of options.preferAvoidVideoRangesByUrl.entries()) {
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

  const mergeRangeIntervals = (raw: Array<[number, number]>): Array<[number, number]> => {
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
  };

  const minSliceKeep = 0.32;
  const slicePad = strictSingleUse ? 0.03 : 0.08;
  const secondaryEdgeRangesByKey = new Map<string, Array<[number, number]>>();
  let secondaryEdgesUnlocked = false;
  let activeRespectExclusions = true;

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
    activeRespectExclusions = respectExclusions;
    freeRangesByKey.clear();
    canonicalSpanByKey.clear();
    secondaryEdgeRangesByKey.clear();
    secondaryEdgesUnlocked = false;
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
  if (pool.length === 0) return [];

  if (shouldShuffle && pool.length > 1) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }
  }

  // Normalize double-time tempos (>= ~156 BPM / beatSec < 0.385s): treat 2 raw pulses as 1 musical beat
  // and 8 raw beats as 1 musical 4/4 bar unless user explicitly selects ultra-fast 1-beat / 2-beat flash modes.
  const beatSubdiv = beatSec < 0.385 ? 2 : 1;
  const musicalBeatSec = beatSec * beatSubdiv;
  const barBeats = 4 * beatSubdiv;
  const halfBarBeats = 2 * beatSubdiv;

  const poolVideos = pool.filter((e): e is PoolVideo => e.kind === 'video');
  const poolImages = pool.filter((e): e is PoolImage => e.kind === 'image');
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
  const allowFastPhotoPunchesInStage1 =
    !strictSingleUse || initialNeededPhotoAvg <= Math.max(musicalBeatSec * 3.0, 1.35);

  // =========================================================================
  // STAGE 1: Audio-First Bar & Phrase Segmentation
  // Quantizes cuts cleanly onto musical bar downbeats ("тактовый бит") while keeping
  // segments as long as possible to avoid choppy rapid-fire fragmentation.
  // =========================================================================
  const manualRel = manualMarkersAbs
    .map((m) => Number((m - trimStart).toFixed(3)))
    .filter((t) => t > startOffsetSec + 0.15 && t < targetLimit - 0.15)
    .sort((a, b) => a - b);

  const detectedFiltered =
    beatGrid.beats.length >= 2
      ? beatGrid.beats.filter((b) => b > startOffsetSec + 0.05 && b < targetLimit - 0.12)
      : [];
  const filteredIdx =
    beatGrid.beats.length >= 2
      ? beatGrid.beats.findIndex((b) => b > startOffsetSec + 0.05 && b < targetLimit - 0.12)
      : -1;

  let baseBeats: number[];
  let barAnchorIdx = 0;
  if (manualRel.length >= 2) {
    const merged: number[] = [startOffsetSec];
    const denseMarkers = [startOffsetSec, ...manualRel];
    for (let i = 0; i < denseMarkers.length; i++) {
      const a = denseMarkers[i];
      if (i > 0 && a - merged[merged.length - 1] >= 0.15) {
        merged.push(a);
      }
      const nextAnchor = i + 1 < denseMarkers.length ? denseMarkers[i + 1] : null;
      if (nextAnchor !== null && nextAnchor - a > beatSec * 1.65) {
        const innerDetected = detectedFiltered.filter(
          (b) => b > a + beatSec * 0.48 && b < nextAnchor - beatSec * 0.48
        );
        if (innerDetected.length > 0) {
          for (const b of innerDetected) {
            if (b - merged[merged.length - 1] >= beatSec * 0.48) {
              merged.push(b);
            }
          }
        } else {
          let filler = a + beatSec;
          while (filler < nextAnchor - beatSec * 0.48) {
            merged.push(Number(filler.toFixed(3)));
            filler += beatSec;
          }
        }
      }
    }
    baseBeats = merged;
    barAnchorIdx = manualRel[0] > startOffsetSec + 0.05 ? 1 : 0;
  } else if (detectedFiltered.length >= 1) {
    const gridDownbeat = beatGrid.downbeatOffset ?? 0;
    const isNearZeroPickup =
      detectedFiltered.length >= 2 &&
      detectedFiltered[0] - startOffsetSec <= Math.min(0.24, beatSec * 0.48);
    baseBeats = isNearZeroPickup
      ? [startOffsetSec, ...detectedFiltered.slice(1)]
      : [startOffsetSec, ...detectedFiltered];
    if (filteredIdx >= 0) {
      const offsetInFiltered = ((gridDownbeat - filteredIdx) % barBeats + barBeats) % barBeats;
      barAnchorIdx = isNearZeroPickup
        ? offsetInFiltered
        : (detectedFiltered[0] > startOffsetSec + 0.05 ? 1 : 0) + offsetInFiltered;
    }
  } else {
    baseBeats = [startOffsetSec];
  }

  const beatTimes = Array.from(new Set(baseBeats.map((b) => Number(b.toFixed(3))))).sort(
    (a, b) => a - b
  );
  if (beatTimes.length === 0 || beatTimes[0] > startOffsetSec + 0.05) {
    beatTimes.unshift(startOffsetSec);
  }
  let lastBeat = beatTimes[beatTimes.length - 1];
  const maxBeatEntries = Math.max(
    2400,
    Math.ceil(totalSpanSec / Math.max(0.25, beatSec)) + 32
  );
  while (lastBeat + beatSec < targetLimit + beatSec * 6 && beatTimes.length < maxBeatEntries) {
    lastBeat = Number((lastBeat + beatSec).toFixed(3));
    beatTimes.push(lastBeat);
  }

  const structure = analyzeMusicalStructure(
    beatTimes,
    trimStart,
    targetLimit,
    options.monoData,
    options.sampleRate,
    barAnchorIdx
  );
  const {
    phraseEnergy,
    onsetAccent,
    melodicNovelty,
    beatSections,
    dropImpactBeats,
    beatlessMelodicCues,
    beatStrength = onsetAccent,
    vocalMelodyFlux = melodicNovelty,
    vocalPresence = new Array(beatTimes.length).fill(0.35),
    structuralNovelty = new Array(beatTimes.length).fill(0),
  } = structure;
  const dropImpactSet = new Set(dropImpactBeats);
  const beatlessCueSet = new Set(beatlessMelodicCues);

  const isDownbeatIndex = (idx: number): boolean =>
    ((idx - barAnchorIdx) % barBeats + barBeats) % barBeats === 0;
  const isSectionBoundaryIdx = (idx: number): boolean =>
    idx > 0 && beatSections[idx] !== beatSections[idx - 1];
  const computeCutImpactAtBeat = (idx: number, fallback = 0.5): number => {
    if (isGridOnlySync) {
      return isDownbeatIndex(idx) ? 0.56 : 0.42;
    }
    const bs = beatStrength[idx] ?? onsetAccent[idx] ?? fallback;
    const vm = Math.max(vocalMelodyFlux[idx] ?? fallback * 0.8, melodicNovelty[idx] ?? fallback * 0.8);
    const sn = structuralNovelty[idx] ?? 0;
    const boundaryBoost = isSectionBoundaryIdx(idx) ? 0.16 : 0;
    return Math.max(0.15, Math.min(1, bs * 0.52 + vm * 0.28 + sn * 0.20 + boundaryBoost));
  };

  // Compute run-level personality dials once via RNG when shouldShuffle=true so every
  // take/regeneration produces a noticeably different montage arc and pacing pattern.
  const takeEnergyBias = shouldShuffle ? (rng() - 0.5) * 0.14 : 0;
  const takeSyncopationPref = shouldShuffle ? rng() : 0.5;
  const takeOpeningRoll = shouldShuffle ? rng() : 0.5;

  const recentSteps: number[] = [];
  let stage1SlotOrd = 0;
  let consecutiveShortPunches = 0;
  let shortPhotoPunchSlotsCreated = 0;
  const hasRealAudioSignals = Boolean(
    options.monoData && options.monoData.length > 0 && options.sampleRate && options.sampleRate > 0
  );

  const getBeatStepsForIndex = (
    bIdx: number
  ): {
    steps: number[];
    energy: number;
    hitStrength: number;
    allowShortPhotoPunch: boolean;
    section: MusicalSectionType;
  } => {
    const rawEnergy = phraseEnergy[bIdx] ?? 0.5;
    const energy = isGridOnlySync
      ? 0.5
      : Math.max(0, Math.min(1, rawEnergy + takeEnergyBias * 0.5));
    const section: MusicalSectionType = isGridOnlySync ? 'verse' : beatSections[bIdx] ?? 'verse';
    const curOnset = beatStrength[bIdx] ?? onsetAccent[bIdx] ?? 0.5;
    const curMelody = Math.max(vocalMelodyFlux[bIdx] ?? 0.4, melodicNovelty[bIdx] ?? 0.4);
    const hitStrength = isGridOnlySync ? 0.5 : curOnset * 0.58 + curMelody * 0.42;
    const isShortSpan = totalSpanSec < 26;
    const prevStep1 = recentSteps.length > 0 ? recentSteps[recentSteps.length - 1] : 0;
    const prevStep2 = recentSteps.length > 1 ? recentSteps[recentSteps.length - 2] : 0;
    const prevStep3 = recentSteps.length > 2 ? recentSteps[recentSteps.length - 3] : 0;

    // Locate next upcoming drop impact beat & major section boundary within the next maxClipBound window
    // so long holds land cleanly onto structural transitions instead of overshooting across them.
    let nextDropDelta = -1;
    let nextBoundaryDelta = -1;
    for (let d = 1; d <= 20 && bIdx + d < beatTimes.length; d++) {
      if (nextDropDelta < 0 && dropImpactSet.has(bIdx + d)) {
        nextDropDelta = d;
      }
      if (
        !isGridOnlySync &&
        nextBoundaryDelta < 0 &&
        (isSectionBoundaryIdx(bIdx + d) || (structuralNovelty[bIdx + d] ?? 0) >= 0.72)
      ) {
        nextBoundaryDelta = d;
      }
      if (nextDropDelta > 0 && (nextBoundaryDelta > 0 || isGridOnlySync)) break;
    }
    const isBuildupBeforeDrop =
      section === 'buildup' || (nextDropDelta > 0 && nextDropDelta <= 8 && section !== 'drop');

    const uniqueImageKeysCount = new Set(poolImages.map((img) => img.contentKey)).size;
    const richPhotoBin = hasMixedPool && mediaPriority !== 'video_first' && uniqueImageKeysCount > 3;
    const photoMajorityBin =
      richPhotoBin && uniqueImageKeysCount >= Math.max(6, Math.round(uniqueVideoContentKeysCount * 1.4));

    const trackProgressFrac = Math.max(
      0,
      Math.min(1, (beatTimes[bIdx] - startOffsetSec) / Math.max(1, totalSpanSec))
    );
    const maxConsecutivePunchesHere =
      section === 'drop' && rawEnergy >= 0.65 && beatTimes[bIdx] > startOffsetSec + 2 ? 2 : 1;
    // Budget short photo punches progressively across the whole song so drops don't burn all photos early
    const maxStage1PunchesSoFar =
      uniqueImageKeysCount <= 4
        ? uniqueImageKeysCount
        : Math.max(
            3,
            Math.floor(uniqueImageKeysCount * (0.22 + 0.65 * trackProgressFrac))
          );
    const withinPhotoPunchBudget =
      !strictSingleUse || shortPhotoPunchSlotsCreated < maxStage1PunchesSoFar;
    const cadenceAllowsPunch =
      uniqueImageKeysCount <= 6
        ? prevStep1 >= halfBarBeats * 2 || (stage1SlotOrd % 2 === 1 && prevStep2 >= halfBarBeats * 2)
        : section === 'drop' && rawEnergy >= 0.65
          ? stage1SlotOrd % 3 === 1 || (stage1SlotOrd % 2 === 1 && prevStep1 >= barBeats)
          : stage1SlotOrd % 3 === 1 && prevStep1 >= barBeats;
    const calmSectionSuppressesTinyPunch =
      hasRealAudioSignals &&
      uniqueVideoContentKeysCount >= 3 &&
      uniqueImageKeysCount > 4 &&
      (section === 'intro' ||
        section === 'outro' ||
        section === 'beatless' ||
        (section === 'verse' && rawEnergy < 0.46));

    const allowShortPhotoPunch =
      allowFastPhotoPunchesInStage1 &&
      hasMixedPool &&
      shouldShuffle &&
      section !== 'beatless' &&
      !calmSectionSuppressesTinyPunch &&
      mediaPriority !== 'video_first' &&
      (rhythm === 'auto' || rhythm === 'beats_4') &&
      maxClipBound >= musicalBeatSec * 1.8 &&
      recentSteps.length > 0 &&
      consecutiveShortPunches < maxConsecutivePunchesHere &&
      withinPhotoPunchBudget &&
      cadenceAllowsPunch &&
      (isGridOnlySync
        ? stage1SlotOrd >= 2 && (stage1SlotOrd % (uniqueImageKeysCount <= 6 ? 2 : 3) === 1)
        : section === 'intro'
          ? (uniqueVideoContentKeysCount <= 2 && stage1SlotOrd >= 1) ||
            (stage1SlotOrd >= 2 && (photoMajorityBin || (takeOpeningRoll > 0.4 && curOnset >= 0.48)))
          : isShortSpan
            ? hasRealAudioSignals
              ? energy >= 0.52 || hitStrength >= 0.58 || (prevStep2 >= halfBarBeats * 2 && curOnset >= 0.5)
              : prevStep2 >= halfBarBeats * 2 || stage1SlotOrd % 2 === 1
            : rhythm === 'auto'
              ? (prevStep2 >= halfBarBeats * 2 ||
                  energy >= 0.65 ||
                  section === 'drop' ||
                  uniqueVideoContentKeysCount <= 2 ||
                  richPhotoBin) &&
                (hasRealAudioSignals
                  ? energy >= 0.48 ||
                    hitStrength >= (richPhotoBin ? 0.5 : 0.58) ||
                    (stage1SlotOrd % 3 === 1 && curOnset >= 0.42)
                  : stage1SlotOrd % 3 === 1)
              : (prevStep2 >= halfBarBeats * 2 || richPhotoBin) &&
                (hasRealAudioSignals
                  ? stage1SlotOrd % 3 === 1 || hitStrength >= 0.56
                  : stage1SlotOrd % 3 === 1));

    const scaleSteps = (raw: number[]): number[] =>
      beatSubdiv === 1 ? raw : raw.map((s) => s * beatSubdiv);

    let preferredOrder: number[];
    const effectiveRhythm =
      mode === 'random' && rhythm === 'auto' && takeSyncopationPref > 0.6
        ? 'beats_4'
        : rhythm;

    if (rhythm === 'beats_1') {
      preferredOrder = beatSec < 0.44 ? [2, 1] : [1, 2];
    } else if (rhythm === 'beats_2') {
      if (editorialProfile === 'viral_hook' && bIdx < 6) {
        preferredOrder = scaleSteps([2, 1, 3]);
      } else {
        preferredOrder = scaleSteps(beatSec < 0.48 ? [2, 4, 3, 1] : [2, 4, 1, 3]);
      }
    } else if (effectiveRhythm === 'beats_4') {
      if (allowShortPhotoPunch) {
        preferredOrder = scaleSteps([2, 4, 6, 8]);
      } else if (
        mode !== 'sequential' &&
        (section === 'beatless' || section === 'intro' || section === 'outro')
      ) {
        preferredOrder = scaleSteps(isShortSpan ? [8, 6, 4] : [12, 8, 16, 6]);
      } else if (isShortSpan) {
        preferredOrder = scaleSteps([4, 6, 8, 2]);
      } else if (editorialProfile === 'groove') {
        preferredOrder = scaleSteps(
          section === 'drop' || rawEnergy >= 0.68
            ? [4, 6, 2, 8]
            : takeSyncopationPref > 0.5
              ? [4, 6, 8, 2]
              : [6, 4, 8, 12]
        );
      } else {
        preferredOrder = scaleSteps(
          avgTargetPerFile >= 8 ? [12, 8, 6, 4] : [8, 4, 12, 6]
        );
      }
    } else if (rhythm === 'smooth' || editorialProfile === 'acoustic' || editorialProfile === 'dream') {
      if (isShortSpan) {
        preferredOrder = scaleSteps(
          editorialProfile === 'dream'
            ? [12, 8, 16]
            : energy > 0.72
              ? [4, 6, 8]
              : [8, 12, 6, 4]
        );
      } else if (editorialProfile === 'dream') {
        preferredOrder = scaleSteps(
          section === 'beatless' || section === 'intro' || section === 'outro'
            ? [24, 20, 16]
            : [20, 24, 16, 12]
        );
      } else if (editorialProfile === 'acoustic') {
        preferredOrder = scaleSteps(
          section === 'beatless' || section === 'intro' || section === 'outro'
            ? [16, 12, 8]
            : curMelody >= 0.58 || energy > 0.64
              ? [8, 12, 6, 16]
              : [12, 8, 16, 6]
        );
      } else if (section === 'beatless' || section === 'intro' || section === 'outro') {
        preferredOrder = scaleSteps([16, 20, 12, 24]);
      } else {
        preferredOrder = scaleSteps(energy > 0.72 ? [12, 8, 16, 20] : [16, 24, 12, 20, 8]);
      }
    } else if (editorialProfile === 'viral_hook' && beatTimes[bIdx] - startOffsetSec < 2.6) {
      // Viral hook: snappy opening hook regardless of quiet intro before locking into music flow
      preferredOrder = scaleSteps(musicalBeatSec < 0.46 ? [2, 3, 4] : [2, 1, 4]);
    } else if (section === 'beatless' && !isShortSpan) {
      // No-beat / breakdown / ambient pocket: hold calm wide shots until chord shift / drop entry
      const slowCalm =
        editorialProfile === 'crescendo' ||
        editorialProfile === 'cinema_flow' ||
        editorialProfile === 'trailer';
      preferredOrder = scaleSteps(slowCalm ? [16, 12, 8, 20] : [8, 12, 6, 4]);
    } else if (isBuildupBeforeDrop && section === 'buildup') {
      // Crescendo / buildup: progressive staircase acceleration heading into drop
      if (nextDropDelta > 0 && nextDropDelta <= halfBarBeats) {
        preferredOrder = [nextDropDelta, halfBarBeats, beatSubdiv];
      } else if (nextDropDelta > halfBarBeats && nextDropDelta <= barBeats) {
        preferredOrder =
          editorialProfile === 'trailer'
            ? [halfBarBeats, beatSubdiv, nextDropDelta]
            : [halfBarBeats, nextDropDelta, barBeats];
      } else {
        preferredOrder = scaleSteps(
          editorialProfile === 'trailer'
            ? [4, 2, 1, 6]
            : isShortSpan
              ? [4, 2, 6]
              : [4, 2, 6, 8]
        );
      }
    } else if (isShortSpan) {
      if (section === 'intro' || section === 'outro' || section === 'beatless' || rawEnergy < 0.38) {
        preferredOrder = scaleSteps([8, 6, 4]);
      } else if (section === 'drop' || rawEnergy >= 0.66) {
        preferredOrder = scaleSteps(allowShortPhotoPunch ? [2, 4, 6] : [2, 4, 6]);
      } else {
        preferredOrder = scaleSteps(allowShortPhotoPunch ? [2, 4, 6] : [4, 6, 8]);
      }
    } else {
      // Full-track narrative phrasing adapted per section & editorial profile
      const isSlowEditorial =
        editorialProfile === 'crescendo' ||
        editorialProfile === 'cinema_flow' ||
        editorialProfile === 'trailer';
      if (allowShortPhotoPunch) {
        preferredOrder = scaleSteps(
          rawEnergy >= 0.68 && musicalBeatSec >= 0.45 && section === 'drop'
            ? [2, 4, 6]
            : [2, 4, 6, 8]
        );
      } else if (section === 'intro') {
        preferredOrder = scaleSteps(
          editorialProfile === 'edm_drop'
            ? takeOpeningRoll < 0.34
              ? [6, 8, 4, 12]
              : takeOpeningRoll < 0.68
                ? [8, 6, 4, 12]
                : [4, 8, 6, 12]
            : isSlowEditorial
              ? takeOpeningRoll < 0.34
                ? [12, 16, 8]
                : takeOpeningRoll < 0.68
                  ? [16, 12, 8]
                  : [8, 12, 16]
              : hasRealAudioSignals && rawEnergy < 0.34
                ? takeOpeningRoll < 0.34
                  ? [12, 8, 16, 6]
                  : takeOpeningRoll < 0.68
                    ? [8, 12, 6, 16]
                    : [6, 8, 12, 16]
                : takeOpeningRoll < 0.34
                  ? [8, 6, 4, 12]
                  : takeOpeningRoll < 0.68
                    ? [6, 8, 12, 4]
                    : [12, 8, 6, 4]
        );
      } else if (section === 'outro') {
        preferredOrder = scaleSteps(
          isSlowEditorial
            ? [12, 16, 8, 20]
            : hasRealAudioSignals && rawEnergy < 0.34
              ? [12, 8, 16, 6]
              : [8, 6, 12, 4]
        );
      } else if (section === 'drop') {
        preferredOrder = scaleSteps(
          editorialProfile === 'edm_drop'
            ? [2, 4, 6]
            : editorialProfile === 'trailer'
              ? [4, 2, 6, 8]
              : takeSyncopationPref > 0.55
                ? [4, 6, 8, 2]
                : [6, 4, 8]
        );
      } else if (editorialProfile === 'crescendo') {
        const trackProg = (beatTimes[bIdx] - startOffsetSec) / Math.max(1, totalSpanSec);
        preferredOrder = scaleSteps(
          trackProg < 0.35 ? [12, 16, 8] : trackProg < 0.68 ? [8, 6, 12, 4] : [4, 6, 2, 8]
        );
      } else if (editorialProfile === 'trailer') {
        preferredOrder = scaleSteps(rawEnergy >= 0.55 ? [4, 6, 2, 8] : [12, 8, 16, 6]);
      } else if (editorialProfile === 'edm_drop') {
        preferredOrder = scaleSteps(rawEnergy >= 0.52 ? [4, 2, 6, 8] : [6, 4, 8, 2]);
      } else if (rawEnergy < 0.36) {
        preferredOrder = scaleSteps(
          isSlowEditorial
            ? [12, 16, 8, 20]
            : hasRealAudioSignals
              ? [12, 8, 6, 16]
              : [8, 6, 12, 4]
        );
      } else if (rawEnergy < 0.64) {
        preferredOrder = scaleSteps(avgTargetPerFile >= 9 ? [8, 6, 12, 4] : [6, 8, 4, 12]);
      } else {
        preferredOrder = scaleSteps([4, 8, 6, 12]);
      }
    }

    const effectiveMinBound = allowShortPhotoPunch
      ? Math.min(
          minClipBound,
          rhythm === 'auto' && minClipBound >= 1.5
            ? Math.max(0.88, musicalBeatSec * 1.85)
            : rawEnergy >= 0.68 && musicalBeatSec >= 0.45
              ? musicalBeatSec
              : musicalBeatSec * 2
        )
      : minClipBound;
    const minSteps = Math.max(1, Math.ceil(effectiveMinBound / beatSec - 0.05));
    const maxSteps = Math.max(minSteps, Math.floor(maxClipBound / beatSec + 0.05));
    // Section-aware upper phrase cap in `auto` rhythm so random jitter never selects sluggish 10-12s holds in active sections
    const naturalCapSec =
      rhythm === 'smooth' || editorialProfile === 'dream' || editorialProfile === 'cinema_flow' || section === 'beatless'
        ? maxClipBound
        : section === 'intro' || section === 'outro' || (!isGridOnlySync && rawEnergy < 0.36)
          ? Math.min(maxClipBound, 7.2)
          : section === 'drop' || rawEnergy >= 0.72
            ? Math.min(maxClipBound, 4.6)
            : Math.min(maxClipBound, 6.2);
    const naturalMaxSteps = Math.max(minSteps, Math.min(maxSteps, Math.floor(naturalCapSec / beatSec + 0.15)));
    const clampedPreferred = Array.from(
      new Set(preferredOrder.map((s) => Math.max(minSteps, Math.min(maxSteps, s))))
    );
    const candSet = new Set<number>(clampedPreferred);

    // Ensure nextDropDelta or major section boundary can be landed directly
    const maxDirectDropStep = isShortSpan ? Math.min(maxSteps, 8 * beatSubdiv) : Math.min(maxSteps, 12 * beatSubdiv);
    if (nextDropDelta >= minSteps && nextDropDelta <= maxDirectDropStep && rhythm !== 'beats_1') {
      candSet.add(nextDropDelta);
    }
    if (
      !isGridOnlySync &&
      arrangementDynamics >= 0.35 &&
      nextBoundaryDelta >= minSteps &&
      nextBoundaryDelta <= maxDirectDropStep &&
      rhythm !== 'beats_1'
    ) {
      candSet.add(nextBoundaryDelta);
    }

    if (enforceBarGrid) {
      const phaseRem = ((bIdx - barAnchorIdx) % barBeats + barBeats) % barBeats;
      const firstBarStep = phaseRem === 0 ? barBeats : barBeats - phaseRem;
      const barExtMax = isShortSpan ? Math.min(naturalMaxSteps, 8 * beatSubdiv) : naturalMaxSteps;
      for (let s = firstBarStep; s <= barExtMax; s += barBeats) {
        if (s >= minSteps) candSet.add(s);
      }
      const stepSix = 6 * beatSubdiv;
      if (!isShortSpan && naturalMaxSteps >= stepSix && minSteps <= stepSix && rhythm !== 'smooth') {
        candSet.add(stepSix);
      }
    }
    if (candSet.size === 0 || !enforceBarGrid) {
      candSet.add(minSteps);
      if (naturalMaxSteps > minSteps && candSet.size < 2) {
        candSet.add(Math.round((minSteps + naturalMaxSteps) / 2));
      }
    }

    let candidates = Array.from(candSet);
    if (
      enforceBarGrid &&
      !allowShortPhotoPunch &&
      section !== 'buildup' &&
      !(isShortSpan && rawEnergy >= 0.66 && rhythm === 'auto')
    ) {
      const barOrHalfBar = candidates.filter((s) => {
        if (s === nextDropDelta || s === nextBoundaryDelta) return true;
        const nextIdx = Math.min(beatTimes.length - 1, bIdx + s);
        const halfBar = ((nextIdx - barAnchorIdx) % halfBarBeats + halfBarBeats) % halfBarBeats === 0;
        return isDownbeatIndex(nextIdx) || (s === 6 * beatSubdiv && halfBar);
      });
      if (barOrHalfBar.length > 0) {
        candidates = barOrHalfBar;
      }
    }

    const isRigidBeatFlash = rhythm === 'beats_1';
    const hasCustomBarMode = rhythm !== 'auto' && rhythm !== 'smooth';

    // Draw meaningful RNG jitter per candidate step when shouldShuffle is active so
    // multiple regenerations genuinely vary cut rhythm without violating musical phrasing.
    const jitterByStep = new Map<number, number>();
    if (shouldShuffle && !isRigidBeatFlash && candidates.length > 1) {
      const openingBoost = bIdx < 12 ? 0.14 : 0;
      for (const s of candidates) {
        jitterByStep.set(s, (rng() - 0.5) * (0.36 + openingBoost));
      }
    }

    candidates.sort((a, b) => {
      if (allowShortPhotoPunch) {
        const aShort = a <= halfBarBeats;
        const bShort = b <= halfBarBeats;
        if (aShort !== bShort) return aShort ? -1 : 1;
      }
      const idxA = Math.min(beatTimes.length - 1, bIdx + a);
      const idxB = Math.min(beatTimes.length - 1, bIdx + b);
      const musicalScoreAt = (idx: number): number => {
        if (isGridOnlySync) {
          return isDownbeatIndex(idx) ? 0.45 : 0.15;
        }
        const bs = beatStrength[idx] ?? onsetAccent[idx] ?? 0.4;
        const vm = Math.max(vocalMelodyFlux[idx] ?? 0.35, melodicNovelty[idx] ?? 0.35);
        const sn = structuralNovelty[idx] ?? 0;
        const boundaryTerm = isSectionBoundaryIdx(idx) ? 0.58 : sn >= 0.7 ? 0.38 : 0;
        const impactTerm = dropImpactSet.has(idx) ? 0.58 : beatlessCueSet.has(idx) ? 0.28 : 0;
        return (bs * 0.5 + vm * 0.5) * dynWeight + (boundaryTerm + impactTerm) * (0.65 + arrangementDynamics * 0.5);
      };
      const musicalA = musicalScoreAt(idxA);
      const musicalB = musicalScoreAt(idxB);

      const skipPenalty = (stepLen: number): number => {
        const overLen = stepLen > naturalMaxSteps ? (stepLen - naturalMaxSteps) * 0.12 : 0;
        if (hasCustomBarMode || isGridOnlySync || stepLen <= Math.max(2 * beatSubdiv, minSteps)) {
          return overLen;
        }
        if (nextDropDelta > 0 && stepLen > nextDropDelta) {
          return 0.78 + overLen; // Never overshoot an incoming drop impact!
        }
        if (nextBoundaryDelta > 0 && arrangementDynamics >= 0.45 && stepLen > nextBoundaryDelta) {
          return 0.48 * dynWeight + overLen;
        }
        let maxDropJump = 0;
        for (let m = bIdx + Math.max(barBeats, minSteps); m < Math.min(beatTimes.length - 1, bIdx + stepLen); m++) {
          const dE = (phraseEnergy[m] ?? rawEnergy) - rawEnergy;
          const mPeak = (beatStrength[m] ?? onsetAccent[m] ?? 0) * 0.5 + (vocalMelodyFlux[m] ?? melodicNovelty[m] ?? 0) * 0.5;
          if (
            dropImpactSet.has(m) ||
            isSectionBoundaryIdx(m) ||
            dE >= 0.24 ||
            (isDownbeatIndex(m) && (dE >= 0.16 || (mPeak >= 0.9 && Math.abs(dE) >= 0.08)))
          ) {
            maxDropJump = Math.max(maxDropJump, 0.36 * Math.max(0.5, arrangementDynamics));
          }
        }
        return maxDropJump + overLen;
      };

      const monotonyPenalty = (stepLen: number): number => {
        if (isRigidBeatFlash || candidates.length <= 1) return 0;
        if (stepLen === prevStep1 && stepLen === prevStep2 && stepLen === prevStep3) {
          return 1.65;
        }
        // Prevent hypnotic A -> B -> A -> B two-length alternating lockstep (e.g. 3.27s <-> 1.09s)
        if (
          candidates.length >= 2 &&
          stepLen !== prevStep1 &&
          stepLen === prevStep2 &&
          prevStep1 === prevStep3
        ) {
          return hasCustomBarMode ? 0.52 : 0.98;
        }
        if (stepLen === prevStep1 && stepLen === prevStep2) {
          return hasCustomBarMode ? 0.36 : 0.78;
        }
        if (stepLen === prevStep1) return hasCustomBarMode ? 0.14 : 0.28;
        if (candidates.length >= 3 && stepLen === prevStep2) return hasCustomBarMode ? 0.04 : 0.09;
        return 0;
      };

      const rankA = clampedPreferred.indexOf(a);
      const rankB = clampedPreferred.indexOf(b);
      const decay = hasCustomBarMode ? 0.14 : 0.09;
      const prefA = rankA >= 0 ? Math.max(0.2, 1 - rankA * decay) : 0.12;
      const prefB = rankB >= 0 ? Math.max(0.2, 1 - rankB * decay) : 0.12;
      const barA = isDownbeatIndex(idxA) ? 0.32 : ((idxA - barAnchorIdx) % halfBarBeats + halfBarBeats) % halfBarBeats === 0 ? 0.12 : 0;
      const barB = isDownbeatIndex(idxB) ? 0.32 : ((idxB - barAnchorIdx) % halfBarBeats + halfBarBeats) % halfBarBeats === 0 ? 0.12 : 0;

      const weightMusical = isGridOnlySync
        ? 0.22
        : isRigidBeatFlash
          ? 0.26
          : hasCustomBarMode
            ? 0.42 + arrangementDynamics * 0.08
            : 0.44 + arrangementDynamics * 0.18;
      const weightPref = 1 - weightMusical;
      const scoreA =
        musicalA * weightMusical +
        (prefA + barA) * weightPref -
        skipPenalty(a) -
        monotonyPenalty(a) +
        (jitterByStep.get(a) ?? 0);
      const scoreB =
        musicalB * weightMusical +
        (prefB + barB) * weightPref -
        skipPenalty(b) -
        monotonyPenalty(b) +
        (jitterByStep.get(b) ?? 0);
      return scoreB - scoreA;
    });

    return { steps: candidates, energy: rawEnergy, hitStrength, allowShortPhotoPunch, section };
  };

  interface MusicalSlot {
    startSec: number;
    dur: number;
    beatStartIdx: number;
    beatEndIdx: number;
    energy: number;
    cutImpact: number;
    section: MusicalSectionType;
    isPreDrop: boolean;
  }

  const maxSlots = Math.max(
    960,
    Math.ceil(totalSpanSec / Math.max(0.32, Math.min(beatSec, 0.45))) + 64
  );
  const workingSlots: MusicalSlot[] = [];
  let beatIdx = 0;

  while (beatIdx < beatTimes.length - 1 && workingSlots.length < maxSlots) {
    const cursorSec =
      workingSlots.length > 0
        ? Number(
            (workingSlots[workingSlots.length - 1].startSec + workingSlots[workingSlots.length - 1].dur).toFixed(3)
          )
        : Number(startOffsetSec.toFixed(3));
    if (cursorSec >= targetLimit - 0.45) break;
    const tailMergeAnchorSec =
      rhythm === 'beats_1' || rhythm === 'beats_2' ? beatSec : musicalBeatSec;
    if (
      fillToTargetEnd &&
      workingSlots.length > 0 &&
      targetLimit - cursorSec < Math.min(minClipBound * 0.75, Math.max(0.98, tailMergeAnchorSec * 1.85)) &&
      workingSlots[workingSlots.length - 1].dur + (targetLimit - cursorSec) <= hardMaxDur + 1.5
    ) {
      const prev = workingSlots[workingSlots.length - 1];
      prev.dur = Number((targetLimit - prev.startSec).toFixed(3));
      break;
    }
    while (beatIdx < beatTimes.length - 2 && beatTimes[beatIdx] < cursorSec - 0.04) {
      beatIdx++;
    }

    const { steps: stepCandidates, energy, hitStrength, allowShortPhotoPunch, section } = getBeatStepsForIndex(beatIdx);
    let chosenSlot: MusicalSlot | null = null;
    for (const stepCount of stepCandidates) {
      let nextIdx = Math.min(beatTimes.length - 1, beatIdx + stepCount);
      if (nextIdx <= beatIdx) continue;
      let rawEnd = Number(Math.min(targetLimit, beatTimes[nextIdx]).toFixed(3));
      let dur = Number((rawEnd - cursorSec).toFixed(3));
      if (dur > hardMaxDur) {
        let capBeat = -1;
        for (let b = beatIdx + 1; b < beatTimes.length; b++) {
          if (beatTimes[b] > targetLimit + 0.02 || beatTimes[b] - cursorSec > hardMaxDur) break;
          capBeat = b;
        }
        if (capBeat > beatIdx) {
          nextIdx = capBeat;
          rawEnd = Number(Math.min(targetLimit, beatTimes[capBeat]).toFixed(3));
        } else {
          nextIdx = Math.min(beatTimes.length - 1, beatIdx + 1);
          rawEnd = Number(Math.min(targetLimit, beatTimes[nextIdx], cursorSec + maxClipBound).toFixed(3));
        }
        dur = Number((rawEnd - cursorSec).toFixed(3));
      }
      const isShortDrop = totalSpanSec < 26 && (energy >= 0.66 || section === 'drop') && rhythm === 'auto';
      const minAllow =
        isShortDrop || (allowShortPhotoPunch && stepCount <= 2) || section === 'buildup'
          ? Math.max(
              0.36,
              fillToTargetEnd ? Math.min(beatSec * 0.85, targetLimit - cursorSec) : beatSec * 0.85
            )
          : Math.max(
              0.45,
              fillToTargetEnd
                ? Math.min(minClipBound * 0.85, targetLimit - cursorSec)
                : minClipBound * 0.93
            );
      if (dur < minAllow) continue;
      const cutImpact = computeCutImpactAtBeat(nextIdx, hitStrength);
      chosenSlot = {
        startSec: cursorSec,
        dur,
        beatStartIdx: beatIdx,
        beatEndIdx: nextIdx,
        energy,
        cutImpact,
        section,
        isPreDrop: dropImpactSet.has(nextIdx),
      };
      break;
    }

    if (!chosenSlot) {
      const rem = Number((targetLimit - cursorSec).toFixed(3));
      if (
        workingSlots.length > 0 &&
        rem < minClipBound &&
        workingSlots[workingSlots.length - 1].dur + rem <= (fillToTargetEnd ? hardMaxDur + 1.5 : maxClipBound + 0.05)
      ) {
        const prev = workingSlots[workingSlots.length - 1];
        prev.dur = Number((targetLimit - prev.startSec).toFixed(3));
        break;
      }
      if (!fillToTargetEnd && rem < minClipBound) {
        break;
      }
      if (rem >= 0.4) {
        let endIdx = Math.min(beatTimes.length - 1, beatIdx + 1);
        for (let b = beatIdx + 1; b < beatTimes.length; b++) {
          if (beatTimes[b] - cursorSec <= hardMaxDur && beatTimes[b] <= targetLimit - 0.12) {
            endIdx = b;
          } else {
            break;
          }
        }
        const snappedEnd =
          beatTimes[endIdx] > cursorSec + 0.35 && beatTimes[endIdx] <= targetLimit
            ? beatTimes[endIdx]
            : targetLimit;
        const clamped = Number(Math.max(0.4, Math.min(rem, snappedEnd - cursorSec, hardMaxDur)).toFixed(3));
        chosenSlot = {
          startSec: cursorSec,
          dur: clamped,
          beatStartIdx: beatIdx,
          beatEndIdx: endIdx,
          energy,
          cutImpact: hitStrength,
          section,
          isPreDrop: dropImpactSet.has(endIdx),
        };
      } else {
        break;
      }
    }

    const stepSpan = Math.max(1, chosenSlot.beatEndIdx - chosenSlot.beatStartIdx);
    recentSteps.push(stepSpan);
    if (recentSteps.length > 4) recentSteps.shift();
    if (chosenSlot.dur <= shortBeatMaxSec + 0.04 || stepSpan <= halfBarBeats) {
      consecutiveShortPunches++;
      if (allowShortPhotoPunch) {
        shortPhotoPunchSlotsCreated++;
      }
    } else {
      consecutiveShortPunches = 0;
    }
    stage1SlotOrd++;
    workingSlots.push(chosenSlot);
    beatIdx = chosenSlot.beatEndIdx;
  }

  if (workingSlots.length === 0) return [];

  if (hasAudio) {
    const lastSlot = workingSlots[workingSlots.length - 1];
    if (lastSlot.startSec + lastSlot.dur > targetLimit) {
      lastSlot.dur = Number(Math.max(0.4, targetLimit - lastSlot.startSec).toFixed(3));
    } else if (fillToTargetEnd) {
      let guard = 0;
      while (guard < 2000 && workingSlots.length < maxSlots * 2) {
        guard++;
        const tail = workingSlots[workingSlots.length - 1];
        const tailEnd = Number((tail.startSec + tail.dur).toFixed(3));
        if (tailEnd >= targetLimit - 0.02) break;
        const rem = Number((targetLimit - tailEnd).toFixed(3));
        const tailMergeCap =
          rhythm === 'beats_1' || rhythm === 'beats_2' ? beatSec * 3.5 : musicalBeatSec * 2.1;
        if (
          rem <= Math.min(tailMergeCap, Math.max(1.2, minClipBound * 0.9)) &&
          tail.dur + rem <= hardMaxDur + 1.5
        ) {
          tail.dur = Number((targetLimit - tail.startSec).toFixed(3));
          break;
        }

        let startBeatIdx = Math.min(beatTimes.length - 1, tail.beatEndIdx);
        while (startBeatIdx < beatTimes.length - 2 && beatTimes[startBeatIdx] < tailEnd - 0.04) {
          startBeatIdx++;
        }
        const { steps: tailSteps, allowShortPhotoPunch: tailPhotoPunch, section: tailSection } =
          getBeatStepsForIndex(startBeatIdx);
        const chosenTailSteps =
          tailSteps[0] ?? (rhythm === 'beats_1' ? 1 : rhythm === 'beats_2' ? 2 : 8);
        const effTailMin =
          tailPhotoPunch && chosenTailSteps <= 2 ? Math.max(0.42, beatSec * chosenTailSteps) : minClipBound;
        const targetSliceDur = Math.max(
          effTailMin,
          Math.min(maxClipBound, beatSec * chosenTailSteps)
        );

        let sliceDur: number;
        let endBeat = startBeatIdx;
        if (rem <= hardMaxDur) {
          sliceDur = rem;
          while (endBeat < beatTimes.length - 1 && beatTimes[endBeat] < targetLimit - 0.04) {
            endBeat++;
          }
        } else {
          const desiredEnd = tailEnd + targetSliceDur;
          let bestBeat = -1;
          let bestDiff = Infinity;
          for (let b = startBeatIdx + 1; b < beatTimes.length; b++) {
            const candEnd = beatTimes[b];
            const candDur = candEnd - tailEnd;
            if (candDur < effTailMin * 0.85) continue;
            if (candDur > hardMaxDur || candEnd > targetLimit - 0.4) break;
            const diff = Math.abs(candEnd - desiredEnd);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestBeat = b;
            }
          }
          if (bestBeat > startBeatIdx) {
            endBeat = bestBeat;
            sliceDur = Number((beatTimes[bestBeat] - tailEnd).toFixed(3));
          } else {
            // Fall back strictly to an actual beat timestamp within [0.4s .. hardMaxDur] instead of off-beat duration
            let anyBeat = -1;
            for (let b = startBeatIdx + 1; b < beatTimes.length; b++) {
              const candEnd = beatTimes[b];
              const candDur = candEnd - tailEnd;
              if (candDur < 0.4) continue;
              if (candDur > hardMaxDur || candEnd > targetLimit - 0.4) break;
              anyBeat = b;
            }
            if (anyBeat > startBeatIdx) {
              endBeat = anyBeat;
              sliceDur = Number((beatTimes[anyBeat] - tailEnd).toFixed(3));
            } else {
              endBeat = Math.min(beatTimes.length - 1, startBeatIdx + 1);
              sliceDur = Number(Math.max(0.4, Math.min(rem, hardMaxDur)).toFixed(3));
            }
          }
        }
        if (endBeat === startBeatIdx && startBeatIdx < beatTimes.length - 1) {
          endBeat = startBeatIdx + 1;
        }
        const stepSpan = Math.max(1, endBeat - startBeatIdx);
        recentSteps.push(stepSpan);
        if (recentSteps.length > 4) recentSteps.shift();
        stage1SlotOrd++;
        workingSlots.push({
          startSec: tailEnd,
          dur: Math.max(0.4, sliceDur),
          beatStartIdx: startBeatIdx,
          beatEndIdx: endBeat,
          energy: phraseEnergy[startBeatIdx] ?? 0.5,
          cutImpact: (onsetAccent[endBeat] ?? 0.5) * 0.55 + (melodicNovelty[endBeat] ?? 0.4) * 0.45,
          section: tailSection,
          isPreDrop: dropImpactSet.has(endBeat),
        });
      }
    }
  }

  // =========================================================================
  // STAGE 2: Anti-Loop Unique-File-First Long Slicing & Video Priority
  // Prioritizes videos on main/long bar shots and assigns photos to short beat punches.
  // =========================================================================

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
    if (secondaryEdgesUnlocked) return false;
    secondaryEdgesUnlocked = true;
    let addedAny = false;
    for (const v of poolVideos) {
      const secRanges = secondaryEdgeRangesByKey.get(v.contentKey);
      if (!secRanges || secRanges.length === 0) continue;
      v.initStart = 0;
      v.initEnd = v.vDur;
      v.usableSpan = v.vDur;
      canonicalSpanByKey.set(v.contentKey, [0, v.vDur]);
      const used = usedSlicesByKey.get(v.contentKey) ?? [];
      const excluded = activeRespectExclusions ? excludedRangesByKey.get(v.contentKey) ?? [] : [];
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
      const unseenByPrior =
        priorSoft && priorSoft.length > 0
          ? subtractUsedIntervals(ranges[0] ? [entry.initStart, entry.initEnd] : [0, 0], [
              ...(usedSlicesByKey.get(entry.contentKey) ?? []).map(
                ([us, ue]): [number, number] => [Math.max(canonicalSpan[0], us - slicePad), ue + slicePad]
              ),
              ...(excludedRangesByKey.get(entry.contentKey) ?? []),
              ...priorSoft,
            ], minSliceKeep).filter(([rs, re]) => re - rs >= mediaNeed - 0.01)
          : [];
      const activeRanges = unseenByPrior.length > 0 ? unseenByPrior : ranges;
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
      const wasteFloor = strictSingleUse
        ? Math.max(1.4, minClipBound * 0.75)
        : Math.max(1.0, minSliceKeep + slicePad);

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
      if (rhythm === 'smooth' || isCalmSection || slot.energy < 0.38) {
        trType = 'crossfade';
      } else if (editorialProfile === 'trailer' && slot.isPreDrop && slot.dur >= 1.2) {
        trType = 'dip_black';
      } else if (slot.energy >= 0.45 || slot.cutImpact >= 0.52) {
        const allowZoomTransition =
          (!isImage || (slot.dur >= 1.85 && !isShortSlot)) &&
          (slot.cutImpact >= 0.64 ||
            ((slot.section === 'drop' || slot.energy >= 0.56) && slotIdx % 4 === 2));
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

    const isCalmVocalVerse =
      slot.section === 'verse' &&
      (vocalPresence[slot.beatStartIdx] ?? 0) >= 0.68 &&
      slot.cutImpact < 0.56;
    const isSlowDissolve =
      transitionStyle === 'dissolve' ||
      rhythm === 'smooth' ||
      isCalmSection ||
      ((mode === 'auto_rhythm' || rhythm === 'auto') && (slot.energy < 0.36 || isCalmVocalVerse));
    const allowLongDissolve =
      transitionStyle === 'dissolve' ||
      rhythm === 'smooth' ||
      isCalmSection ||
      isCalmVocalVerse ||
      editorialProfile === 'dream' ||
      editorialProfile === 'acoustic';
    const maxDissolveSec =
      editorialProfile === 'dream' ? 0.72 : allowLongDissolve ? 0.58 : 0.32;
    const isWhipOrMotion =
      trType === 'wipe_right' || trType === 'slide' || trType === 'zoom_cross';

    const idealTrans =
      trType === 'cut'
        ? 0
        : trType === 'dip_black'
          ? Number(Math.max(0.12, Math.min(0.24, beatSec * 0.45, slot.dur * 0.20)).toFixed(3))
          : isWhipOrMotion
            ? Number(Math.max(0.08, Math.min(0.135, beatSec * 0.26, slot.dur * 0.16)).toFixed(3))
            : isSlowDissolve
              ? Number(
                  Math.max(
                    0.35,
                    Math.min(maxDissolveSec, beatSec * (editorialProfile === 'dream' ? 1.15 : 0.95), slot.dur * 0.32)
                  ).toFixed(3)
                )
              : Number(
                  Math.max(
                    0.10,
                    Math.min(0.20, beatSec * 0.35, slot.dur * 0.20)
                  ).toFixed(3)
                );

    // Editorial alternating camera choreography: push-in, lateral pan drift, tilt, or pull-out,
    // scaled smoothly by `cutImpact`. Short punch photos (<1.85s or short beat slots) stay strictly static (1.0 -> 1.0, pan=0).
    const isShortPunchPhoto = isImage && (isShortSlot || slot.dur < 1.85);
    let scaleStart = 1.0;
    let scaleEnd = 1.0;
    let panStartX = 0;
    let panStartY = 0;
    let panEndX = 0;
    let panEndY = 0;

    if (motionLevel !== 'off' && !isShortPunchPhoto) {
      const camPattern = slotIdx % 4;
      if (motionLevel === 'gentle') {
        const pushAmt = Math.max(0.026, Math.min(0.039, 0.022 + slot.cutImpact * 0.017));
        scaleStart = 1.0;
        if (camPattern === 0) {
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
        // Dynamic editorial motion: bold push-ins, lateral sweeps, and pull-out reveals scaled by cutImpact
        const dynPush = Math.max(0.04, Math.min(0.072, 0.036 + slot.cutImpact * 0.036));
        if (camPattern === 0) {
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
      slot.section === 'drop' || slot.cutImpact >= 0.62 ? 'ease_out' : 'ease_in_out';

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
          Math.max(vocalMelodyFlux[b] ?? 0.35, melodicNovelty[b] ?? 0.35) * 0.3 +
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
            cur.transitionOut === 'zoom_cross'
          ) {
            cur.transitionOut = 'cut';
            cur.transitionDurationSec = 0;
          }
        }
      }
    }
    return list;
  };

  if (!shouldShuffle) {
    // Chronological library slicing mapped onto musical intervals
    const placements: AutoBeatSlicePlacement[] = [];
    let sIdx = 0;
    let seqPoolPointer = 0;
    let lastContentKey: string | null = null;
    let splitGuard = 0;
    const uniqueKeyCount = new Set(pool.map((e) => e.contentKey)).size;
    const maxSeqSplits = Math.max(1200, workingSlots.length * 4);
    const fineSeqFloor = Math.max(0.32, Math.min(splitFloor, beatSec * 0.85));
    while (sIdx < workingSlots.length && placements.length < maxSlots * 2) {
      const slot = workingSlots[sIdx];
      let matchedIdx = -1;
      for (let off = 0; off < pool.length; off++) {
        const idx = (seqPoolPointer + off) % pool.length;
        if (avoidAdjacentRepeat && uniqueKeyCount > 1 && pool[idx].contentKey === lastContentKey) {
          continue;
        }
        if (canAssetFitUnused(pool[idx], slot.dur, true, true)) {
          matchedIdx = idx;
          break;
        }
      }

      if (matchedIdx < 0) {
        const hasNonAdjUnused = pool.some(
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
        for (let off = 0; off < pool.length; off++) {
          const idx = (seqPoolPointer + off) % pool.length;
          if (avoidAdjacentRepeat && uniqueKeyCount > 1 && pool[idx].contentKey === lastContentKey) {
            continue;
          }
          if (canAssetFitUnused(pool[idx], slot.dur, false, true)) {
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
          for (let off = 0; off < pool.length; off++) {
            const idx = (seqPoolPointer + off) % pool.length;
            if (canAssetFitUnused(pool[idx], slot.dur, true, true) || canAssetFitUnused(pool[idx], slot.dur, false, true)) {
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
            for (let off = 0; off < pool.length; off++) {
              const idx = (seqPoolPointer + off) % pool.length;
              const cand = pool[idx];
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
            for (let off = 0; off < pool.length; off++) {
              const idx = (seqPoolPointer + off) % pool.length;
              if (!avoidAdjacentRepeat || uniqueKeyCount <= 1 || pool[idx].contentKey !== lastContentKey) {
                fbIdx = idx;
                break;
              }
            }
          }
          if (fbIdx < 0) {
            fbIdx = seqPoolPointer % pool.length;
          }
          const chosen = pool[fbIdx];
          seqPoolPointer = (fbIdx + 1) % pool.length;
          const { sourceStartSec, rate } = canAssetFitUnused(chosen, slot.dur, false, true)
            ? takeUnusedSlice(chosen, slot.dur, true, placements.length)
            : takeExhaustedFallbackSlice(chosen, slot.dur, true, placements.length);
          placements.push(buildPlacementForSlot(slot, placements.length, chosen, sourceStartSec, rate));
          lastContentKey = chosen.contentKey;
          sIdx++;
          continue;
        }
      }

      const chosen = pool[matchedIdx];
      seqPoolPointer = (matchedIdx + 1) % pool.length;
      const { sourceStartSec, rate } = takeUnusedSlice(chosen, slot.dur, true, placements.length);
      placements.push(
        buildPlacementForSlot(slot, placements.length, chosen, sourceStartSec, rate)
      );
      lastContentKey = chosen.contentKey;
      sIdx++;
    }

    return polishPlacementBoundaries(placements);
  }

  const isShortBeatSlot = (slot: MusicalSlot): boolean =>
    slot.dur <= shortBeatMaxSec || slot.beatEndIdx - slot.beatStartIdx <= halfBarBeats;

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
      mediaPriority !== 'photo_beats' &&
      (ctx.avgNeededPerPhoto ?? 0) > shortBeatMaxSec &&
      slot.dur < Math.min(minClipBound, (ctx.avgNeededPerPhoto ?? 0) * 0.85);

    const preferPhotoHere =
      !conservePhotosForTimeline &&
      (mediaPriority === 'video_first'
        ? slot.dur <= Math.max(beatSec * 2.1, shortBeatMaxSec * 0.78) &&
          (slot.section === 'drop' || slot.cutImpact >= 0.58)
        : mediaPriority === 'photo_beats'
          ? isShortBeatSlot(slot) ||
            (slot.dur <= beatSec * 4.1 && (slot.section === 'drop' || slot.cutImpact >= 0.56))
          : isShortBeatSlot(slot));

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
          if (e.kind === 'video') {
            score += (1 - Math.abs(va.motionEnergy - slot.energy)) * 1.1;
          } else {
            // Subtle visual punch affinity for photos on energetic vs calm sections
            const targetPunch = slot.energy;
            const photoPunch = va.brightness * 0.45 + va.contrast * 0.35 + va.saturation * 0.2;
            score += (1 - Math.abs(photoPunch - targetPunch)) * 0.6;
          }
          score += va.sharpness * 0.25;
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
        // Balance remaining unused span with slot distance so one long video never clumps at the end
        const sortedByRem = [...base].sort((a, b) => {
          const distA = Math.min(8, getMinSlotDist(a.contentKey, placements.length));
          const distB = Math.min(8, getMinSlotDist(b.contentKey, placements.length));
          const scoreB = getUnusedRemainingSec(b) * 0.55 + distB * 2.2;
          const scoreA = getUnusedRemainingSec(a) * 0.55 + distA * 2.2;
          return scoreB - scoreA;
        });
        const topPool = sortedByRem.slice(0, Math.max(2, Math.ceil(sortedByRem.length * 0.68)));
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
        if (!secondaryEdgesUnlocked) {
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

      // Distribute the one-shot video pool through the arrangement instead of consuming all video sources early.
      if (uniqueVideoSourceOnly && hasMixedPool && excludedSourceKeys.size === 0) {
        const uniqueVideoKeys = new Set(poolVideos.map((video) => video.contentKey));
        const usedVideoKeys = [...uniqueVideoKeys].filter((key) => (usageCountByKey.get(key) ?? 0) > 0).length;
        const expectedVideoKeys = uniqueVideoKeys.size * Math.min(1, slot.startSec / Math.max(1, targetLimit));
        const fittingVideos = rawEligible.filter((entry) => entry.kind === 'video');
        const fittingPhotos = rawEligible.filter((entry) => entry.kind === 'image');
        if (usedVideoKeys > expectedVideoKeys + 0.05 && fittingPhotos.length > 0) {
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
        mediaPriority !== 'video_first' &&
        eligible.length > 0 &&
        eligible.every((e) => e.kind === 'image') &&
        slot.beatEndIdx - slot.beatStartIdx >= 2 * beatSubdiv &&
        splitGuard < maxStrictSplits &&
        !(tailConsecPhotos >= 4 && slot.dur <= Math.max(4.5, maxClipBound * 0.6))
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
        const photoSplitThreshold =
          curAvgNeededPhoto > 0.25
            ? Math.min(maxClipBound, Math.max(basePhotoCap, curAvgNeededPhoto * 1.7))
            : basePhotoCap;

        if (slot.dur > photoSplitThreshold) {
          const readableMinFloor =
            rhythm === 'beats_1' || rhythm === 'beats_2'
              ? Math.max(0.45, beatSec * beatSubdiv * 0.95)
              : isCalmPhotoSlot
                ? Math.max(1.6, minClipBound * 0.8, musicalBeatSec * 3.0)
                : tailConsecShort >= 2 || (tailConsecPhotos % 2 === 1 && slot.energy < 0.72)
                  ? Math.max(1.5, minClipBound * 0.75, musicalBeatSec * 2.8)
                  : Math.max(0.95, minClipBound * 0.6, musicalBeatSec * 1.9);
          const photoFloor =
            curAvgNeededPhoto > 0.25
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
        if (
          prevAssigned !== null &&
          !createsAdjRepeat &&
          binItems.find((b) => b.id === prevAssigned.binItemId)?.kind === 'video' &&
          workingSlots[i - 1].dur + slot.dur <= hardMaxDur + 1.2
        ) {
          const prevSlot = workingSlots[i - 1];
          const mergedDur = Number((prevSlot.dur + slot.dur).toFixed(3));
          const asset = pool.find((p) => p.binItem.id === prevAssigned.binItemId);
          const maxSafeEnd = asset && asset.kind === 'video' ? asset.initEnd : prevAssigned.sourceStartSec + mergedDur * prevAssigned.playbackRate;
          if (
            prevAssigned.sourceStartSec + mergedDur * prevAssigned.playbackRate <=
            maxSafeEnd + 0.05
          ) {
            prevSlot.dur = mergedDur;
            prevSlot.beatEndIdx = slot.beatEndIdx;
            prevSlot.isPreDrop = slot.isPreDrop;
            prevAssigned.durationSec = mergedDur;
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
            }
          );
          assigned.splice(i, 1, null, null);
          i--;
          continue;
        }
      }
    }
    const poolStage1 = nonAdj.length > 0 ? nonAdj : candidates;
    const minUsage = Math.min(...poolStage1.map((e) => usageCountByKey.get(e.contentKey) ?? 0));
    const leastUsed = poolStage1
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
    const finalPickPool = cooledPool.length > 0 ? cooledPool : poolStage1;
    const chosen = finalPickPool[Math.floor(rng() * finalPickPool.length)];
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
