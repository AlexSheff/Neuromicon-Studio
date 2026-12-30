import {
  KeyframeEasing,
  SlideTransitionType,
  SyncAnalysisMode,
} from '../types/studio';
export type AutoClipMode = 'auto_rhythm' | 'sequential' | 'random';
export type AutoClipRhythm = 'auto' | 'smooth' | 'beats_1' | 'beats_2' | 'beats_4' | 'mixed';
export type AutoClipTransitionStyle = 'musical' | 'dissolve' | 'cuts_only' | 'punchy';
export type AutoClipMotionLevel = 'off' | 'gentle' | 'dynamic';
export type AutoClipTargetMode = 'replace' | 'append';
export type AutoClipMediaPriority = 'auto' | 'video_first' | 'photo_beats';
export type AutoClipSourceOrder = 'library' | 'date_asc' | 'date_desc';
export type AutoClipPresetId =
  | 'music_story'
  | 'cinema_flow'
  | 'dynamic_drop'
  | 'cinema_trailer'
  | 'crescendo_arc'
  | 'hiphop_groove'
  | 'acoustic_breath'
  | 'shorts_viral'
  | 'story_order'
  | 'remix_shuffle'
  | 'slow_dream'
  | 'beat_flash';

export type AutoClipEditorialProfile =
  | 'story_arc'
  | 'cinema_flow'
  | 'edm_drop'
  | 'trailer'
  | 'crescendo'
  | 'groove'
  | 'acoustic'
  | 'viral_hook'
  | 'sequential'
  | 'remix'
  | 'dream'
  | 'beat_flash';

export type MusicalSectionType =
  | 'intro'
  | 'verse'
  | 'beatless'
  | 'buildup'
  | 'drop'
  | 'outro';

export interface MusicalSectionSegment {
  type: MusicalSectionType;
  startSec: number;
  endSec: number;
  beatStartIdx: number;
  beatEndIdx: number;
  avgEnergy: number;
}

export interface TrackStructureAnalysis {
  beatSections: MusicalSectionType[];
  segments: MusicalSectionSegment[];
  phraseEnergy: number[];
  onsetAccent: number[];
  melodicNovelty: number[];
  rhythmicPulse: number[];
  subBassDrive: number[];
  energySlope: number[];
  dropImpactBeats: number[];
  beatlessMelodicCues: number[];
  melodicPhraseBeats?: number[];
  beatStrength?: number[];
  subBassFlux?: number[];
  vocalMelodyFlux?: number[];
  highTransientFlux?: number[];
  vocalPresence?: number[];
  structuralNovelty?: number[];
  shortRmsEnvelope?: number[];
  shortRmsStepSec?: number;
  smoothedEnergyCurve?: number[];
  pitchHeight?: number[];
  pitchSlope?: number[];
  eventDensity?: number[];
  densitySlope?: number[];
  intensityCurve?: number[];
  harmonicTension?: number[];
  dynamicContrast?: number;
  tempoStability?: number;
}

export interface AudioAnalysisMap extends TrackStructureAnalysis {
  bpm: number;
  beatSec: number;
  beatTimes: number[];
  downbeatIndices: number[];
  manualBeatTimes: number[];
  beatStrength: number[];
  subBassFlux: number[];
  vocalMelodyFlux: number[];
  highTransientFlux: number[];
  vocalPresence: number[];
  structuralNovelty: number[];
  shortRmsEnvelope: number[];
  shortRmsStepSec: number;
  smoothedEnergyCurve: number[];
}

export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < 4; i++) next();
  return next;
}

export function getDefaultBoundsForAutoClipRhythm(
  rhythm: AutoClipRhythm
): { minClipSec: number; maxClipSec: number } {
  switch (rhythm) {
    case 'beats_1':
      return { minClipSec: 0.5, maxClipSec: 2.0 };
    case 'beats_2':
      return { minClipSec: 1.0, maxClipSec: 4.0 };
    case 'beats_4':
      return { minClipSec: 2.0, maxClipSec: 10.0 };
    case 'smooth':
      return { minClipSec: 4.0, maxClipSec: 16.0 };
    case 'auto':
    case 'mixed':
    default:
      return { minClipSec: 2.0, maxClipSec: 12.0 };
  }
}

export interface AutoClipGenerateConfig {
  presetId?: AutoClipPresetId;
  editorialProfile?: AutoClipEditorialProfile;
  mode: AutoClipMode;
  rhythm: AutoClipRhythm;
  transitionStyle: AutoClipTransitionStyle;
  motionLevel: AutoClipMotionLevel;
  targetMode: AutoClipTargetMode;
  minClipSec: number;
  maxClipSec: number;
  maxPhotoSec?: number;
  targetDurationSec: number | null; // null = auto / full available span
  avoidAdjacentRepeat: boolean;
  shuffleOrder: boolean;
  sourceOrder?: AutoClipSourceOrder;
  beatCenteredTransitions?: boolean;
  excludeEdgeSec?: number;
  mediaPriority?: AutoClipMediaPriority;
  allowReuseWhenExhausted?: boolean;
  allowVideoSliceOnce?: boolean;
  syncAnalysisMode?: SyncAnalysisMode;
  arrangementDynamics?: number;
  variationSeed?: number;
}

export interface AutoClipPresetDef {
  id: AutoClipPresetId;
  config: Omit<AutoClipGenerateConfig, 'presetId' | 'targetMode' | 'targetDurationSec' | 'variationSeed'>;
}

export const AUTO_CLIP_PRESETS: AutoClipPresetDef[] = [
  {
    id: 'music_story',
    config: {
      editorialProfile: 'story_arc',
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      minClipSec: 1.2,
      maxClipSec: 11.0,
      maxPhotoSec: 2.2,
      mediaPriority: 'auto',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'cinema_flow',
    config: {
      editorialProfile: 'cinema_flow',
      mode: 'auto_rhythm',
      rhythm: 'smooth',
      transitionStyle: 'dissolve',
      motionLevel: 'gentle',
      minClipSec: 3.5,
      maxClipSec: 14.0,
      maxPhotoSec: 2.8,
      mediaPriority: 'video_first',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'dynamic_drop',
    config: {
      editorialProfile: 'edm_drop',
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'punchy',
      motionLevel: 'dynamic',
      minClipSec: 0.75,
      maxClipSec: 8.5,
      maxPhotoSec: 1.5,
      mediaPriority: 'auto',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'cinema_trailer',
    config: {
      editorialProfile: 'trailer',
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'punchy',
      motionLevel: 'dynamic',
      minClipSec: 1.0,
      maxClipSec: 12.0,
      maxPhotoSec: 1.8,
      mediaPriority: 'video_first',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'crescendo_arc',
    config: {
      editorialProfile: 'crescendo',
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      minClipSec: 1.0,
      maxClipSec: 14.0,
      maxPhotoSec: 2.0,
      mediaPriority: 'auto',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'hiphop_groove',
    config: {
      editorialProfile: 'groove',
      mode: 'auto_rhythm',
      rhythm: 'beats_4',
      transitionStyle: 'punchy',
      motionLevel: 'gentle',
      minClipSec: 1.0,
      maxClipSec: 7.0,
      maxPhotoSec: 1.8,
      mediaPriority: 'photo_beats',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'acoustic_breath',
    config: {
      editorialProfile: 'acoustic',
      mode: 'auto_rhythm',
      rhythm: 'smooth',
      transitionStyle: 'dissolve',
      motionLevel: 'gentle',
      minClipSec: 2.8,
      maxClipSec: 14.0,
      maxPhotoSec: 2.6,
      mediaPriority: 'video_first',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'shorts_viral',
    config: {
      editorialProfile: 'viral_hook',
      mode: 'auto_rhythm',
      rhythm: 'beats_2',
      transitionStyle: 'punchy',
      motionLevel: 'dynamic',
      minClipSec: 0.6,
      maxClipSec: 4.0,
      maxPhotoSec: 1.2,
      mediaPriority: 'photo_beats',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 4,
    },
  },
  {
    id: 'story_order',
    config: {
      editorialProfile: 'sequential',
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      minClipSec: 1.5,
      maxClipSec: 10.0,
      maxPhotoSec: 2.4,
      mediaPriority: 'auto',
      avoidAdjacentRepeat: true,
      shuffleOrder: false,
      sourceOrder: 'date_asc',
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'remix_shuffle',
    config: {
      editorialProfile: 'remix',
      mode: 'random',
      rhythm: 'auto',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      minClipSec: 1.4,
      maxClipSec: 9.0,
      maxPhotoSec: 2.0,
      mediaPriority: 'auto',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'slow_dream',
    config: {
      editorialProfile: 'dream',
      mode: 'auto_rhythm',
      rhythm: 'smooth',
      transitionStyle: 'dissolve',
      motionLevel: 'gentle',
      minClipSec: 5.0,
      maxClipSec: 16.0,
      maxPhotoSec: 3.0,
      mediaPriority: 'video_first',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
  {
    id: 'beat_flash',
    config: {
      editorialProfile: 'beat_flash',
      mode: 'random',
      rhythm: 'beats_1',
      transitionStyle: 'cuts_only',
      motionLevel: 'off',
      minClipSec: 0.45,
      maxClipSec: 1.8,
      maxPhotoSec: 1.1,
      mediaPriority: 'photo_beats',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
    },
  },
];

export const DEFAULT_AUTO_CLIP_CONFIG: AutoClipGenerateConfig = {
  presetId: 'music_story',
  editorialProfile: 'story_arc',
  mode: 'auto_rhythm',
  rhythm: 'auto',
  transitionStyle: 'musical',
  motionLevel: 'gentle',
  targetMode: 'replace',
  minClipSec: 1.2,
  maxClipSec: 11.0,
  maxPhotoSec: 2.2,
  targetDurationSec: null,
  avoidAdjacentRepeat: true,
  shuffleOrder: true,
  sourceOrder: 'library',
  beatCenteredTransitions: true,
  excludeEdgeSec: 5,
  mediaPriority: 'auto',
  allowReuseWhenExhausted: false,
  allowVideoSliceOnce: false,
};

export interface AutoBeatSlicePlacement {
  binItemId: string;
  startSec: number;
  durationSec: number;
  sourceStartSec: number;
  playbackRate: number;
  transitionOut: SlideTransitionType;
  transitionDurationSec: number;
  scaleStart: number;
  scaleEnd: number;
  panStartX?: number;
  panStartY?: number;
  panEndX?: number;
  panEndY?: number;
  easing?: KeyframeEasing;
  cutImpact?: number;
}
