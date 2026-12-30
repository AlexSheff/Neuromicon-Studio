import {
  AutoClipEditorialProfile,
  AutoClipMediaPriority,
  AutoClipMode,
  AutoClipRhythm,
  MusicalSectionType,
} from './autoClipPresets';
import { PoolImage } from './autoClipPool';
import { analyzeMusicalStructure, TrackBeatGrid } from './audioStructure';

export interface MusicalSlot {
  startSec: number;
  dur: number;
  beatStartIdx: number;
  beatEndIdx: number;
  energy: number;
  cutImpact: number;
  section: MusicalSectionType;
  isPreDrop: boolean;
  melodyPeak?: number;
  vocalLevel?: number;
  onsetPeak?: number;
  intensity?: number;
  pitchHeight?: number;
  isRising?: boolean;
  densityAccel?: number;
}

export interface PlanMusicalSlotsParams {
  beatGrid: TrackBeatGrid;
  manualMarkersAbs: number[];
  trimStart: number;
  startOffsetSec: number;
  targetLimit: number;
  totalSpanSec: number;
  beatSec: number;
  beatSubdiv: number;
  musicalBeatSec: number;
  barBeats: number;
  halfBarBeats: number;
  minClipBound: number;
  maxClipBound: number;
  hardMaxDur: number;
  enforceBarGrid: boolean;
  shortBeatMaxSec: number;
  avgTargetPerFile: number;
  mode: AutoClipMode;
  rhythm: Exclude<AutoClipRhythm, 'mixed'>;
  editorialProfile: AutoClipEditorialProfile;
  mediaPriority: AutoClipMediaPriority;
  shouldShuffle: boolean;
  strictSingleUse: boolean;
  fillToTargetEnd: boolean;
  hasAudio: boolean;
  isGridOnlySync: boolean;
  arrangementDynamics: number;
  dynWeight: number;
  hasMixedPool: boolean;
  poolImages: PoolImage[];
  uniqueVideoContentKeysCount: number;
  allowFastPhotoPunchesInStage1: boolean;
  monoData?: Float32Array;
  sampleRate?: number;
  rng: () => number;
}

export interface PlanMusicalSlotsResult {
  workingSlots: MusicalSlot[];
  beatTimes: number[];
  beatStrength: number[];
  onsetAccent: number[];
  vocalMelodyFlux: number[];
  melodicNovelty: number[];
  phraseEnergy: number[];
  beatSections: MusicalSectionType[];
  vocalPresence: number[];
  dropImpactSet: Set<number>;
  isDownbeatIndex: (idx: number) => boolean;
  isSectionBoundaryIdx: (idx: number) => boolean;
  computeCutImpactAtBeat: (idx: number, fallback?: number) => number;
  computeSlotAudioFeatures: (
    startIdx: number,
    endIdx: number
  ) => Pick<
    MusicalSlot,
    'melodyPeak' | 'vocalLevel' | 'onsetPeak' | 'intensity' | 'pitchHeight' | 'isRising' | 'densityAccel'
  >;
  maxSlots: number;
}

export function planMusicalSlots(params: PlanMusicalSlotsParams): PlanMusicalSlotsResult | null {
  const {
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
    monoData,
    sampleRate,
    rng,
  } = params;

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
    monoData,
    sampleRate,
    barAnchorIdx
  );
  const {
    phraseEnergy,
    onsetAccent,
    melodicNovelty,
    beatSections,
    dropImpactBeats,
    beatlessMelodicCues,
    melodicPhraseBeats = [],
    beatStrength = onsetAccent,
    vocalMelodyFlux = melodicNovelty,
    vocalPresence = new Array(beatTimes.length).fill(0.35),
    structuralNovelty = new Array(beatTimes.length).fill(0),
    pitchHeight = new Array(beatTimes.length).fill(0.5),
    pitchSlope = new Array(beatTimes.length).fill(0),
    eventDensity = new Array(beatTimes.length).fill(0.5),
    densitySlope = new Array(beatTimes.length).fill(0),
    intensityCurve = phraseEnergy,
  } = structure;
  const dropImpactSet = new Set(dropImpactBeats);
  const beatlessCueSet = new Set(beatlessMelodicCues);
  const melodicCueSet = new Set([...beatlessMelodicCues, ...melodicPhraseBeats]);
  const melodyScoreAt = (idx: number, fallback = 0.35): number =>
    (melodicNovelty[idx] ?? fallback) * 0.68 + (vocalMelodyFlux[idx] ?? fallback) * 0.32;

  const isDownbeatIndex = (idx: number): boolean =>
    ((idx - barAnchorIdx) % barBeats + barBeats) % barBeats === 0;
  const isSectionBoundaryIdx = (idx: number): boolean =>
    idx > 0 && beatSections[idx] !== beatSections[idx - 1];
  const computeCutImpactAtBeat = (idx: number, fallback = 0.5): number => {
    if (isGridOnlySync) {
      return isDownbeatIndex(idx) ? 0.56 : 0.42;
    }
    const bs = beatStrength[idx] ?? onsetAccent[idx] ?? fallback;
    const vm = melodyScoreAt(idx, fallback * 0.8);
    const sn = structuralNovelty[idx] ?? 0;
    const voc = vocalPresence[idx] ?? 0.35;
    const sec = beatSections[idx] ?? 'verse';
    const isMelodicFocus = sec === 'beatless' || sec === 'intro' || sec === 'outro' || voc >= 0.62;
    const boundaryBoost = isSectionBoundaryIdx(idx) ? 0.16 : melodicCueSet.has(idx) && isMelodicFocus ? 0.1 : 0;
    const weighted = isMelodicFocus
      ? vm * 0.56 + bs * 0.24 + sn * 0.20
      : sec === 'drop'
        ? bs * 0.50 + vm * 0.30 + sn * 0.20
        : bs * 0.40 + vm * 0.40 + sn * 0.20;
    return Math.max(0.15, Math.min(1, weighted + boundaryBoost));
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
    monoData && monoData.length > 0 && sampleRate && sampleRate > 0
  );
  const computeSlotAudioFeatures = (
    startIdx: number,
    endIdx: number
  ): Pick<
    MusicalSlot,
    'melodyPeak' | 'vocalLevel' | 'onsetPeak' | 'intensity' | 'pitchHeight' | 'isRising' | 'densityAccel'
  > => {
    if (isGridOnlySync || !hasRealAudioSignals || beatTimes.length === 0) {
      return {};
    }
    const s = Math.max(0, Math.min(beatTimes.length - 1, startIdx));
    const eExclusive = Math.max(s + 1, Math.min(beatTimes.length, endIdx));
    let melodyPeak = melodyScoreAt(s, 0.35);
    let onsetPeak = Math.max(beatStrength[s] ?? 0, onsetAccent[s] ?? 0);
    let vocalSum = 0;
    let intenSum = 0;
    let pitchSum = 0;
    let pSlopeSum = 0;
    let dSlopeSum = 0;
    let countN = 0;
    for (let b = s; b < eExclusive; b++) {
      const m = melodyScoreAt(b, 0.35);
      if (m > melodyPeak) melodyPeak = m;
      const o = Math.max(beatStrength[b] ?? 0, onsetAccent[b] ?? 0);
      if (b <= s + 1 && o > onsetPeak) onsetPeak = o;
      vocalSum += vocalPresence[b] ?? 0.35;
      intenSum += intensityCurve[b] ?? phraseEnergy[b] ?? 0.5;
      pitchSum += pitchHeight[b] ?? 0.5;
      pSlopeSum += pitchSlope[b] ?? 0;
      dSlopeSum += densitySlope[b] ?? 0;
      countN++;
    }
    const inv = countN > 0 ? 1 / countN : 1;
    const avgPSlope = pSlopeSum * inv;
    const avgDSlope = dSlopeSum * inv;
    return {
      melodyPeak: Number(Math.max(0, Math.min(1, melodyPeak)).toFixed(3)),
      onsetPeak: Number(Math.max(0, Math.min(1, onsetPeak)).toFixed(3)),
      vocalLevel: Number(Math.max(0, Math.min(1, vocalSum * inv)).toFixed(3)),
      intensity: Number(Math.max(0, Math.min(1, intenSum * inv)).toFixed(3)),
      pitchHeight: Number(Math.max(0, Math.min(1, pitchSum * inv)).toFixed(3)),
      isRising: avgPSlope >= 0.06 || avgDSlope >= 0.09,
      densityAccel: Number(Math.max(-1, Math.min(1, avgDSlope)).toFixed(3)),
    };
  };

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
    const curMelody = melodyScoreAt(bIdx, 0.4);
    const curVocal = vocalPresence[bIdx] ?? 0.35;
    const isMelodicContext =
      !isGridOnlySync &&
      (section === 'beatless' ||
        section === 'intro' ||
        section === 'outro' ||
        curVocal >= 0.55 ||
        rawEnergy < 0.56);
    const hitStrength = isGridOnlySync
      ? 0.5
      : isMelodicContext
        ? curMelody * 0.62 + curOnset * 0.38
        : curOnset * 0.54 + curMelody * 0.46;
    const isShortSpan = totalSpanSec < 26;
    const prevStep1 = recentSteps.length > 0 ? recentSteps[recentSteps.length - 1] : 0;
    const prevStep2 = recentSteps.length > 1 ? recentSteps[recentSteps.length - 2] : 0;
    const prevStep3 = recentSteps.length > 2 ? recentSteps[recentSteps.length - 3] : 0;

    // Locate next upcoming drop impact beat, major section boundary & melodic phrase turn
    // so holds land cleanly onto musical transitions instead of overshooting across them.
    let nextDropDelta = -1;
    let nextBoundaryDelta = -1;
    let nextNoveltyDelta = -1;
    let nextMelodyDelta = -1;
    for (let d = 1; d <= 20 && bIdx + d < beatTimes.length; d++) {
      const idxD = bIdx + d;
      if (nextDropDelta < 0 && dropImpactSet.has(idxD)) {
        nextDropDelta = d;
      }
      if (!isGridOnlySync && nextBoundaryDelta < 0 && isSectionBoundaryIdx(idxD)) {
        nextBoundaryDelta = d;
      }
      if (
        !isGridOnlySync &&
        nextNoveltyDelta < 0 &&
        (structuralNovelty[idxD] ?? 0) >= 0.78 &&
        isDownbeatIndex(idxD)
      ) {
        nextNoveltyDelta = d;
      }
      if (
        hasRealAudioSignals &&
        !isGridOnlySync &&
        nextMelodyDelta < 0 &&
        d >= 2 &&
        melodicCueSet.has(idxD) &&
        melodyScoreAt(idxD) >= (isMelodicContext ? 0.64 : 0.78)
      ) {
        nextMelodyDelta = d;
      }
      if (nextDropDelta > 0 && (nextBoundaryDelta > 0 || isGridOnlySync) && (nextMelodyDelta > 0 || isGridOnlySync)) break;
    }
    if (nextBoundaryDelta < 0 && nextNoveltyDelta > 0) {
      nextBoundaryDelta = nextNoveltyDelta;
    }
    const curPitch = pitchHeight[bIdx] ?? 0.5;
    const curPitchSlope = pitchSlope[bIdx] ?? 0;
    const curDensity = eventDensity[bIdx] ?? 0.5;
    const curDensitySlope = densitySlope[bIdx] ?? 0;
    const curIntensity = intensityCurve[bIdx] ?? rawEnergy;
    const isAcceleratingRise =
      hasRealAudioSignals &&
      !isGridOnlySync &&
      section !== 'drop' &&
      section !== 'outro' &&
      (section === 'buildup' ||
        (curPitchSlope >= 0.08 && curDensitySlope >= 0.08) ||
        (curDensitySlope >= 0.15 && rawEnergy >= 0.44));
    const isLyricalTheme =
      hasRealAudioSignals &&
      !isGridOnlySync &&
      !isAcceleratingRise &&
      (section === 'beatless' ||
        section === 'intro' ||
        section === 'outro' ||
        (section === 'verse' &&
          curIntensity < 0.47 &&
          curDensity < 0.48 &&
          curPitchSlope < 0.08 &&
          curDensitySlope < 0.08));
    const isBuildupBeforeDrop =
      section === 'buildup' ||
      isAcceleratingRise ||
      (nextDropDelta > 0 && nextDropDelta <= 8 && section !== 'drop');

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
      (section === 'beatless' ||
        section === 'outro' ||
        isLyricalTheme ||
        (section === 'intro' && rawEnergy < 0.36) ||
        (uniqueVideoContentKeysCount >= 3 &&
          uniqueImageKeysCount > 4 &&
          (section === 'intro' || (section === 'verse' && rawEnergy < 0.46))));

    const allowShortPhotoPunch =
      allowFastPhotoPunchesInStage1 &&
      hasMixedPool &&
      (shouldShuffle || mode !== 'sequential') &&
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
    } else if (isBuildupBeforeDrop && (section === 'buildup' || isAcceleratingRise)) {
      // Progressive staircase acceleration heading into epic peak (8 -> 6 -> 4 -> 2 -> 1 beat)
      const riseDrive = Math.max(
        0,
        Math.min(
          1,
          curIntensity * 0.45 +
            Math.max(0, curPitchSlope) * 1.15 +
            Math.max(0, curDensitySlope) * 1.25 +
            (nextDropDelta > 0 && nextDropDelta <= 12 ? (12 - nextDropDelta) / 24 : 0)
        )
      );
      if (nextDropDelta > 0 && nextDropDelta <= halfBarBeats) {
        preferredOrder = [nextDropDelta, halfBarBeats, beatSubdiv];
      } else if (nextDropDelta > halfBarBeats && nextDropDelta <= barBeats) {
        preferredOrder =
          editorialProfile === 'trailer' || riseDrive >= 0.72
            ? [halfBarBeats, beatSubdiv, nextDropDelta]
            : [halfBarBeats, nextDropDelta, barBeats];
      } else if (hasRealAudioSignals && !isGridOnlySync) {
        preferredOrder = scaleSteps(
          riseDrive >= 0.72
            ? [2, 1, 4]
            : riseDrive >= 0.46
              ? [4, 2, 6]
              : [8, 6, 4]
        );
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
      if (section === 'intro' || section === 'outro' || section === 'beatless' || isLyricalTheme || rawEnergy < 0.38) {
        preferredOrder = scaleSteps([8, 6, 4]);
      } else if (section === 'drop' || rawEnergy >= 0.66 || curIntensity >= 0.70) {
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
          (rawEnergy >= 0.68 || curIntensity >= 0.72) && musicalBeatSec >= 0.45 && section === 'drop'
            ? [2, 4, 6]
            : [2, 4, 6, 8]
        );
      } else if (isLyricalTheme && section === 'verse') {
        preferredOrder = scaleSteps(
          isSlowEditorial ? [16, 12, 20, 8] : [12, 16, 8, 6]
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
        const isHighPeak = curIntensity >= 0.72 || curPitch >= 0.70 || curDensity >= 0.68;
        preferredOrder = scaleSteps(
          editorialProfile === 'edm_drop' || isHighPeak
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
          curIntensity >= 0.68 || trackProg >= 0.68
            ? [2, 4, 6]
            : curIntensity >= 0.48 || trackProg >= 0.35
              ? [6, 8, 4, 12]
              : [12, 16, 8]
        );
      } else if (editorialProfile === 'trailer') {
        preferredOrder = scaleSteps(rawEnergy >= 0.55 || curIntensity >= 0.58 ? [4, 2, 6] : [12, 8, 16, 6]);
      } else if (editorialProfile === 'edm_drop') {
        preferredOrder = scaleSteps(rawEnergy >= 0.52 || curIntensity >= 0.56 ? [4, 2, 6, 8] : [6, 4, 8, 2]);
      } else if (rawEnergy < 0.36) {
        preferredOrder = scaleSteps(
          isSlowEditorial
            ? [12, 16, 8, 20]
            : hasRealAudioSignals
              ? curMelody >= 0.58
                ? [8, 4, 12]
                : [8, 12, 4, 16]
              : [8, 6, 12, 4]
        );
      } else if (rawEnergy < 0.64) {
        preferredOrder = scaleSteps(
          hasRealAudioSignals && curMelody >= 0.62 && curVocal >= 0.52
            ? [4, 8, 12]
            : avgTargetPerFile >= 9
              ? [8, 4, 12]
              : [4, 6, 8, 12]
        );
      } else {
        preferredOrder = scaleSteps(totalSpanSec >= 40 ? [4, 8, 2] : [4, 8, 6, 12]);
      }
    }

    const isPhotoOnlyBin = !hasMixedPool && poolImages.length > 0 && uniqueVideoContentKeysCount === 0;
    const effectiveMinBound = allowShortPhotoPunch
      ? Math.min(
          minClipBound,
          rhythm === 'auto' && minClipBound >= 1.5
            ? Math.max(0.88, musicalBeatSec * 1.85)
            : rawEnergy >= 0.68 && musicalBeatSec >= 0.45
              ? musicalBeatSec
              : musicalBeatSec * 2
        )
      : isAcceleratingRise && rhythm === 'auto'
        ? Math.min(minClipBound, Math.max(0.65, musicalBeatSec * 1.5))
        : minClipBound;
    const minSteps = Math.max(1, Math.ceil(effectiveMinBound / beatSec - 0.05));
    const maxSteps = Math.max(minSteps, Math.floor(maxClipBound / beatSec + 0.05));
    // Strong lyrical-to-epic phrase contrast in `auto` rhythm:
    // calm/lyrical video themes breathe up to ~9.5s; full-length photo-only bins cap at 2 bars calm / 1–2 bars active
    // so static photos never freeze for 10s across major drops.
    const rawNaturalCapSec =
      rhythm === 'smooth' || editorialProfile === 'dream' || editorialProfile === 'cinema_flow' || section === 'beatless'
        ? maxClipBound
        : isLyricalTheme
          ? Math.min(maxClipBound, 9.5)
          : section === 'intro' || section === 'outro' || (!isGridOnlySync && rawEnergy < 0.36)
            ? Math.min(maxClipBound, 8.2)
            : isAcceleratingRise
              ? Math.min(maxClipBound, Math.max(2.2, 5.2 - Math.max(0, curIntensity - 0.35) * 4.0))
              : section === 'drop' && (curIntensity >= 0.72 || curPitch >= 0.70 || curDensity >= 0.68)
                ? Math.min(maxClipBound, 3.6)
                : section === 'drop' || rawEnergy >= 0.72
                  ? Math.min(maxClipBound, 4.4)
                  : Math.min(maxClipBound, 6.2);
    const photoOnlyCapSec =
      isPhotoOnlyBin &&
      totalSpanSec >= 40 &&
      rhythm === 'auto' &&
      editorialProfile !== 'dream' &&
      editorialProfile !== 'cinema_flow'
        ? section === 'beatless' || section === 'intro' || section === 'outro' || isLyricalTheme
          ? Math.max(barBeats * beatSec * 2, 4.6)
          : section === 'drop' || rawEnergy >= 0.66
            ? Math.max(barBeats * beatSec * 1.15, 2.5)
            : Math.max(barBeats * beatSec * 1.6, 3.8)
        : rawNaturalCapSec;
    const naturalCapSec = Math.min(rawNaturalCapSec, photoOnlyCapSec);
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
    if (
      !isGridOnlySync &&
      arrangementDynamics >= 0.3 &&
      (section === 'beatless' || section === 'intro' || section === 'outro') &&
      nextMelodyDelta >= minSteps &&
      nextMelodyDelta <= maxDirectDropStep &&
      rhythm !== 'beats_1'
    ) {
      candSet.add(nextMelodyDelta);
    }

    if (enforceBarGrid) {
      const phaseRem = ((bIdx - barAnchorIdx) % barBeats + barBeats) % barBeats;
      const firstBarStep = phaseRem === 0 ? barBeats : barBeats - phaseRem;
      const barExtMax = isShortSpan ? Math.min(naturalMaxSteps, 8 * beatSubdiv) : naturalMaxSteps;
      for (let s = firstBarStep; s <= barExtMax; s += barBeats) {
        if (s >= minSteps) candSet.add(s);
      }
      const stepSix = 6 * beatSubdiv;
      if (
        !isShortSpan &&
        (!isPhotoOnlyBin || totalSpanSec < 40 || minSteps > barBeats) &&
        naturalMaxSteps >= stepSix &&
        minSteps <= stepSix &&
        rhythm !== 'smooth'
      ) {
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
      const barOrBoundary = candidates.filter((s) => {
        if (
          s === nextDropDelta ||
          s === nextBoundaryDelta ||
          (s === nextMelodyDelta && (isMelodicContext || melodyScoreAt(bIdx + s) >= 0.72))
        ) {
          return true;
        }
        const nextIdx = Math.min(beatTimes.length - 1, bIdx + s);
        const halfBar = ((nextIdx - barAnchorIdx) % halfBarBeats + halfBarBeats) % halfBarBeats === 0;
        return isDownbeatIndex(nextIdx) || ((!isPhotoOnlyBin || totalSpanSec < 40) && s === 6 * beatSubdiv && halfBar);
      });
      if (barOrBoundary.length > 0) {
        candidates = barOrBoundary;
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
        const vm = melodyScoreAt(idx, 0.35);
        const voc = vocalPresence[idx] ?? 0.35;
        const sn = structuralNovelty[idx] ?? 0;
        const sec = beatSections[idx] ?? 'verse';
        const melodicLead = sec === 'beatless' || sec === 'intro' || sec === 'outro' || voc >= 0.55;
        const boundaryTerm = isSectionBoundaryIdx(idx) ? 0.58 : sn >= 0.7 ? 0.38 : 0;
        const impactTerm = dropImpactSet.has(idx)
          ? 0.58
          : beatlessCueSet.has(idx)
            ? 0.34
            : melodicCueSet.has(idx)
              ? melodicLead
                ? 0.16
                : 0.08
              : 0;
        const coreMix = melodicLead ? bs * 0.34 + vm * 0.66 : bs * 0.50 + vm * 0.50;
        return coreMix * dynWeight + (boundaryTerm + impactTerm) * (0.65 + arrangementDynamics * 0.5);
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
        if (
          hasRealAudioSignals &&
          nextMelodyDelta > 0 &&
          arrangementDynamics >= 0.35 &&
          stepLen > nextMelodyDelta &&
          (section === 'beatless' || melodyScoreAt(bIdx + nextMelodyDelta) >= 0.84)
        ) {
          return (section === 'beatless' ? 0.28 : 0.14) * dynWeight + overLen;
        }
        let maxDropJump = 0;
        for (let m = bIdx + Math.max(barBeats, minSteps); m < Math.min(beatTimes.length - 1, bIdx + stepLen); m++) {
          const dE = (phraseEnergy[m] ?? rawEnergy) - rawEnergy;
          const mPeak = (beatStrength[m] ?? onsetAccent[m] ?? 0) * 0.45 + melodyScoreAt(m, 0) * 0.55;
          if (
            dropImpactSet.has(m) ||
            isSectionBoundaryIdx(m) ||
            dE >= 0.24 ||
            (isDownbeatIndex(m) && (dE >= 0.16 || (mPeak >= 0.88 && Math.abs(dE) >= 0.08)))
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
        ...computeSlotAudioFeatures(beatIdx, nextIdx),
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
          ...computeSlotAudioFeatures(beatIdx, endIdx),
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

  if (workingSlots.length === 0) return null;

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
          ...computeSlotAudioFeatures(startBeatIdx, endBeat),
        });
      }
    }
  }

  return {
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
  };
}
