import {
  ClipTransform,
  ColorScheme,
  ColorSchemeId,
  FontFamilyId,
  GeneratorEffectId,
  StudioConfig,
} from '../types/studio';

export const DEFAULT_CLIP_TRANSFORM: ClipTransform = {
  offsetX: 0,
  offsetY: 0,
  scale: 1.0,
  rotationDeg: 0,
  opacity: 1.0,
  endScale: 1.0,
  endOffsetX: 0,
  endOffsetY: 0,
  easing: 'ease_in_out',
};

export const DEFAULT_CUSTOM_GLSL = `// Custom GLSL fragment helper — use uv, uTime, uBass, uMid, uTreble, uBeat, uScale, uAccent, uSecondary
vec3 renderCustom(vec2 uv) {
  float r = length(uv * uScale);
  float a = atan(uv.y, uv.x);
  float wave = sin(r * 10.0 - uTime * 2.5 + sin(a * 4.0 + uTime) * (1.2 + uBass * 2.0));
  float ring = smoothstep(0.35, 0.0, abs(wave));
  vec3 bg = vec3(0.015, 0.02, 0.035);
  vec3 col = mix(bg, uAccent, ring * (0.65 + uBeat * 0.6));
  col += uSecondary * exp(-r * 2.2) * (0.35 + uTreble * 0.65);
  return col;
}`;

export const COLOR_SCHEMES: ColorScheme[] = [
  {
    id: 'obsidian_amber',
    nameRu: 'Графит и янтарь',
    nameEn: 'Obsidian & Amber',
    textColor: '#F9FAFB',
    secondaryTextColor: '#D1D5DB',
    accentColor: '#F59E0B',
    visualizerSecondary: '#FDE68A',
    scrimTint: '#090B10',
  },
  {
    id: 'ivory_crimson',
    nameRu: 'Слоновая кость и кармин',
    nameEn: 'Ivory & Crimson',
    textColor: '#FAF8F5',
    secondaryTextColor: '#E5E0D8',
    accentColor: '#E11D48',
    visualizerSecondary: '#FDA4AF',
    scrimTint: '#0D080A',
  },
  {
    id: 'cobalt_ice',
    nameRu: 'Кобальт и лёд',
    nameEn: 'Cobalt & Ice',
    textColor: '#F8FAFC',
    secondaryTextColor: '#CBD5E1',
    accentColor: '#38BDF8',
    visualizerSecondary: '#BAE6FD',
    scrimTint: '#070B12',
  },
  {
    id: 'emerald_platinum',
    nameRu: 'Изумруд и платина',
    nameEn: 'Emerald & Platinum',
    textColor: '#F3F4F6',
    secondaryTextColor: '#CBD5E1',
    accentColor: '#10B981',
    visualizerSecondary: '#A7F3D0',
    scrimTint: '#060D0B',
  },
  {
    id: 'monochrome_silver',
    nameRu: 'Монохромное серебро',
    nameEn: 'Monochrome Silver',
    textColor: '#FFFFFF',
    secondaryTextColor: '#D4D4D8',
    accentColor: '#E4E4E7',
    visualizerSecondary: '#A1A1AA',
    scrimTint: '#09090B',
  },
  {
    id: 'warm_copper',
    nameRu: 'Тёплая медь',
    nameEn: 'Warm Copper',
    textColor: '#FFFBEB',
    secondaryTextColor: '#E7E5E4',
    accentColor: '#EA580C',
    visualizerSecondary: '#FDBA74',
    scrimTint: '#110A07',
  },
];

export const FONT_OPTIONS: {
  id: FontFamilyId;
  label: string;
  categoryRu: string;
  categoryEn: string;
}[] = [
  { id: 'Manrope', label: 'Manrope', categoryRu: 'Нео-гротеск', categoryEn: 'Neo-Grotesk' },
  { id: 'Montserrat', label: 'Montserrat', categoryRu: 'Геометрический', categoryEn: 'Geometric' },
  { id: 'Oswald', label: 'Oswald', categoryRu: 'Узкий акцентный', categoryEn: 'Condensed' },
  {
    id: 'Cormorant Garamond',
    label: 'Cormorant Garamond',
    categoryRu: 'Антиква',
    categoryEn: 'Editorial Serif',
  },
  {
    id: 'Playfair Display',
    label: 'Playfair Display',
    categoryRu: 'Контрастный сериф',
    categoryEn: 'Display Serif',
  },
  { id: 'JetBrains Mono', label: 'JetBrains Mono', categoryRu: 'Моноширинный', categoryEn: 'Monospace' },
];

export const GENERATOR_EFFECTS: {
  id: GeneratorEffectId;
  nameRu: string;
  nameEn: string;
  descRu: string;
  descEn: string;
}[] = [
  {
    id: 'none',
    nameRu: 'Выключено',
    nameEn: 'Disabled',
    descRu: 'Только загруженные медиа и визуализатор',
    descEn: 'Use uploaded media and visualizer only',
  },
  {
    id: 'fractal_julia',
    nameRu: 'Фрактал Жюлиа',
    nameEn: 'Julia Fractal',
    descRu: 'Живая комплексная орбита, дышащая под бас',
    descEn: 'Morphing complex-plane fractal driven by bass',
  },
  {
    id: 'fractal_kaleido',
    nameRu: 'Калейдоскоп IFS',
    nameEn: 'Fractal Kaleidoscope',
    descRu: 'Симметричная геометрия и лучевые отражения',
    descEn: 'Symmetric IFS mandala with beat reflections',
  },
  {
    id: 'mandelbrot_zoom',
    nameRu: 'Зум Мандельброта',
    nameEn: 'Mandelbrot Orbit',
    descRu: 'Бесконечное погружение в градиентные спирали',
    descEn: 'Continuous logarithmic fractal zoom with harmonic bands',
  },
  {
    id: 'space_nebula',
    nameRu: 'Туманность космоса',
    nameEn: 'Deep Space Nebula',
    descRu: 'Объёмные облака пыли и звёздная глубина',
    descEn: 'Volumetric cosmic dust clouds & deep starfield',
  },
  {
    id: 'galaxy_spiral',
    nameRu: 'Спиральная галактика',
    nameEn: 'Spiral Galaxy',
    descRu: 'Вращающиеся рукава галактики и яркое ядро',
    descEn: 'Rotating logarithmic spiral arms & glowing core',
  },
  {
    id: 'aurora_ribbons',
    nameRu: 'Северное сияние',
    nameEn: 'Solar Aurora',
    descRu: 'Переливающиеся ленты магнитной плазмы',
    descEn: 'Flowing volumetric solar plasma ribbons & stars',
  },
  {
    id: 'blackhole_accretion',
    nameRu: 'Чёрная дыра',
    nameEn: 'Event Horizon',
    descRu: 'Гравитационное линзирование и аккреционный диск',
    descEn: 'Gravitational lensing ring & swirling accretion disk',
  },
  {
    id: 'cosmic_particles',
    nameRu: 'Гиперпоток частиц',
    nameEn: 'Cosmic Particle Warp',
    descRu: '3D-туннель звёзд и частиц с ускорением под бит',
    descEn: '3D star & energy particle warp synced to kick',
  },
  {
    id: 'cyber_grid_tunnel',
    nameRu: 'Кибер-сетка неон',
    nameEn: 'Synthwave Cyber Grid',
    descRu: 'Бесконечный ретро-туннель и неоновый горизонт',
    descEn: 'Infinite perspective neon horizon & geometric tunnel',
  },
  {
    id: 'voronoi_plasma',
    nameRu: 'Плазма Вороного',
    nameEn: 'Voronoi Bio-Plasma',
    descRu: 'Кристаллическая клеточная мембрана под ритм',
    descEn: 'Liquid crystalline cellular energy rippling on beats',
  },
  {
    id: 'custom_glsl',
    nameRu: 'Свой GLSL-шейдер',
    nameEn: 'Custom GLSL Sandbox',
    descRu: 'Редактируемый фрагментный шейдер с компиляцией',
    descEn: 'Live fragment shader sandbox with diagnostics',
  },
];

export interface StudioMoodPreset {
  id: string;
  nameRu: string;
  nameEn: string;
  patch: Partial<StudioConfig>;
}

export const STUDIO_MOOD_PRESETS: StudioMoodPreset[] = [
  {
    id: 'deep_cosmos',
    nameRu: 'Глубокий космос',
    nameEn: 'Deep Cosmos',
    patch: {
      beatPreset: 'radial_pulse',
      generatorEffect: 'blackhole_accretion',
      generatorBlend: 'backdrop',
      generatorOpacity: 0.92,
      generatorSymmetry: 1,
      generatorHueShift: 0,
      colorSchemeId: 'obsidian_amber',
      lutPreset: 'deep_ocean',
      glitchStrength: 0.1,
      textAnimation: 'fade_rise',
    },
  },
  {
    id: 'neon_synth',
    nameRu: 'Кибер-синтвейв',
    nameEn: 'Neon Synthwave',
    patch: {
      beatPreset: 'spectrum_bars',
      generatorEffect: 'cyber_grid_tunnel',
      generatorBlend: 'screen',
      generatorOpacity: 0.85,
      generatorSymmetry: 1,
      generatorHueShift: 25,
      colorSchemeId: 'cobalt_ice',
      lutPreset: 'cyber_magenta',
      glitchStrength: 0.45,
      textAnimation: 'chromatic_shift',
    },
  },
  {
    id: 'mandala_trance',
    nameRu: 'Фрактал-мандала',
    nameEn: 'Fractal Mandala',
    patch: {
      beatPreset: 'particle_drift',
      generatorEffect: 'fractal_kaleido',
      generatorBlend: 'lighter',
      generatorOpacity: 0.88,
      generatorSymmetry: 6,
      generatorRotationSpeed: 0.35,
      colorSchemeId: 'emerald_platinum',
      lutPreset: 'teal_orange',
      glitchStrength: 0.15,
      textAnimation: 'beat_pop',
    },
  },
  {
    id: 'editorial_noir',
    nameRu: 'Минимал Нуар',
    nameEn: 'Editorial Noir',
    patch: {
      beatPreset: 'editorial_frame',
      generatorEffect: 'aurora_ribbons',
      generatorBlend: 'backdrop',
      generatorOpacity: 0.65,
      generatorSymmetry: 1,
      colorSchemeId: 'monochrome_silver',
      lutPreset: 'vintage_gold',
      glitchStrength: 0,
      textAnimation: 'kerning_breathe',
    },
  },
  {
    id: 'indie_film_stage',
    nameRu: 'Инди Киноклип',
    nameEn: 'Indie Music Film',
    patch: {
      beatPreset: 'horizon_wave',
      generatorEffect: 'none',
      colorSchemeId: 'warm_copper',
      lutPreset: 'sunset_amber',
      mediaFilter: 'warm_film',
      vignetteAmount: 0.42,
      scrimStrength: 0.28,
      glitchStrength: 0,
      kenBurnsMotion: true,
      disableBeatPulse: true,
      textAnimation: 'fade_rise',
      fontFamily: 'Cormorant Garamond',
    },
  },
  {
    id: 'pure_cinema_frame',
    nameRu: 'Чистый Широкий Кадр',
    nameEn: 'Pure Cinema Frame',
    patch: {
      beatPreset: 'editorial_frame',
      generatorEffect: 'none',
      colorSchemeId: 'obsidian_amber',
      lutPreset: 'teal_orange',
      mediaFilter: 'high_contrast',
      vignetteAmount: 0.48,
      scrimStrength: 0.34,
      glitchStrength: 0,
      kenBurnsMotion: true,
      disableBeatPulse: true,
      textAnimation: 'static',
      fontFamily: 'Oswald',
    },
  },
];

export interface StudioCinemaPreset {
  id: string;
  nameRu: string;
  nameEn: string;
  descRu: string;
  descEn: string;
  swatch: [string, string];
  patch: Partial<StudioConfig>;
}

export const STUDIO_CINEMA_PRESETS: StudioCinemaPreset[] = [
  {
    id: 'cinema_clean',
    nameRu: 'Чистый оригинал',
    nameEn: 'Clean Natural',
    descRu: 'Естественная картинка без фильтров',
    descEn: 'Natural footage without grading',
    swatch: ['#94A3B8', '#E2E8F0'],
    patch: {
      lutPreset: 'none',
      mediaFilter: 'none',
      mediaBrightness: 1.0,
      mediaBlur: 0,
      vignetteAmount: 0.15,
      scrimStrength: 0.2,
      glitchStrength: 0,
    },
  },
  {
    id: 'kodak_35mm',
    nameRu: 'Плёнка 35мм Тёплая',
    nameEn: '35mm Warm Film',
    descRu: 'Тёплое золотистое пленочное кино',
    descEn: 'Warm golden analog film look',
    swatch: ['#D97706', '#FDE68A'],
    patch: {
      lutPreset: 'vintage_gold',
      mediaFilter: 'warm_film',
      mediaBrightness: 1.02,
      vignetteAmount: 0.44,
      scrimStrength: 0.32,
      glitchStrength: 0,
      colorSchemeId: 'warm_copper',
    },
  },
  {
    id: 'blockbuster_teal_orange',
    nameRu: 'Блокбастер T&O',
    nameEn: 'Teal & Orange',
    descRu: 'Голливудский контраст бирюзы и кожи',
    descEn: 'Cinematic blockbuster contrast',
    swatch: ['#0D9488', '#EA580C'],
    patch: {
      lutPreset: 'teal_orange',
      mediaFilter: 'high_contrast',
      mediaBrightness: 0.96,
      vignetteAmount: 0.48,
      scrimStrength: 0.36,
      glitchStrength: 0,
      colorSchemeId: 'obsidian_amber',
    },
  },
  {
    id: 'noir_silver',
    nameRu: 'Нуар Ч/Б Кино',
    nameEn: 'Silver Noir B&W',
    descRu: 'Глубокий монохром с виньеткой',
    descEn: 'High-contrast monochrome cinema',
    swatch: ['#18181B', '#D4D4D8'],
    patch: {
      lutPreset: 'none',
      mediaFilter: 'bw',
      mediaBrightness: 0.96,
      vignetteAmount: 0.58,
      scrimStrength: 0.42,
      glitchStrength: 0,
      colorSchemeId: 'monochrome_silver',
    },
  },
  {
    id: 'anamorphic_night',
    nameRu: 'Ночной Анаморф',
    nameEn: 'Anamorphic Night',
    descRu: 'Холодные сумерки и глубокие тени',
    descEn: 'Moody midnight cool grading',
    swatch: ['#0F4C81', '#38BDF8'],
    patch: {
      lutPreset: 'deep_ocean',
      mediaFilter: 'cool_noir',
      mediaBrightness: 0.94,
      vignetteAmount: 0.5,
      scrimStrength: 0.4,
      glitchStrength: 0,
      colorSchemeId: 'cobalt_ice',
    },
  },
  {
    id: 'blade_neon',
    nameRu: 'Неон Кибер-Фильм',
    nameEn: 'Neon Blade Film',
    descRu: 'Ночной неон маджента + циан',
    descEn: 'Vibrant magenta & cyan nightlife',
    swatch: ['#C026D3', '#0EA5E9'],
    patch: {
      lutPreset: 'cyber_magenta',
      mediaFilter: 'high_contrast',
      mediaBrightness: 0.95,
      vignetteAmount: 0.45,
      scrimStrength: 0.38,
      glitchStrength: 0.12,
      colorSchemeId: 'cobalt_ice',
    },
  },
  {
    id: 'bleach_bypass_action',
    nameRu: 'Блич-байпас Экшн',
    nameEn: 'Bleach Bypass',
    descRu: 'Жёсткий серебристый контраст для драйва',
    descEn: 'Gritty silver-retained action film grade',
    swatch: ['#334155', '#CBD5E1'],
    patch: {
      lutPreset: 'bleach_bypass',
      mediaFilter: 'high_contrast',
      mediaBrightness: 0.95,
      vignetteAmount: 0.54,
      scrimStrength: 0.4,
      glitchStrength: 0,
      colorSchemeId: 'monochrome_silver',
    },
  },
  {
    id: 'velvet_crimson_clip',
    nameRu: 'Алый Клип',
    nameEn: 'Crimson Velvet',
    descRu: 'Глубокий багровый драматичный свет',
    descEn: 'Deep crimson drama for rock & night clips',
    swatch: ['#BE123C', '#18181B'],
    patch: {
      lutPreset: 'crimson_noir',
      mediaFilter: 'high_contrast',
      mediaBrightness: 0.94,
      vignetteAmount: 0.52,
      scrimStrength: 0.42,
      glitchStrength: 0.05,
      colorSchemeId: 'ivory_crimson',
    },
  },
  {
    id: 'indie_golden_hour',
    nameRu: 'Инди Закат',
    nameEn: 'Indie Golden Hour',
    descRu: 'Солнечный ореол и мягкая инди-плёнка',
    descEn: 'Golden sunset flare & warm indie vibes',
    swatch: ['#F59E0B', '#FB923C'],
    patch: {
      lutPreset: 'sunset_amber',
      mediaFilter: 'warm_film',
      mediaBrightness: 1.04,
      vignetteAmount: 0.38,
      scrimStrength: 0.26,
      glitchStrength: 0,
      colorSchemeId: 'warm_copper',
    },
  },
  {
    id: 'nordic_ice_cinema',
    nameRu: 'Сканди Холод',
    nameEn: 'Nordic Ice',
    descRu: 'Прохладный стальной тон с мягким светом',
    descEn: 'Crisp nordic steel & airy contrast',
    swatch: ['#1E3A8A', '#7DD3FC'],
    patch: {
      lutPreset: 'deep_ocean',
      mediaFilter: 'none',
      mediaBrightness: 0.98,
      vignetteAmount: 0.34,
      scrimStrength: 0.28,
      glitchStrength: 0,
      colorSchemeId: 'cobalt_ice',
    },
  },
];

export function resolveColorScheme(
  id: ColorSchemeId,
  customTextColor: string,
  customAccentColor: string
): ColorScheme {
  if (id === 'custom') {
    return {
      id: 'custom',
      nameRu: 'Своя палитра',
      nameEn: 'Custom Palette',
      textColor: customTextColor,
      secondaryTextColor: customTextColor,
      accentColor: customAccentColor,
      visualizerSecondary: customTextColor,
      scrimTint: '#090B10',
    };
  }
  return COLOR_SCHEMES.find((s) => s.id === id) || COLOR_SCHEMES[0];
}

export type AutoClipLookId =
  | 'keep'
  | 'clean_cinema'
  | 'film_35mm'
  | 'teal_orange'
  | 'neon_night'
  | 'golden_hour'
  | 'noir_bw';

export interface AutoClipLookDef {
  id: AutoClipLookId;
  swatch: [string, string];
  patch: Partial<StudioConfig>;
}

export const AUTO_CLIP_LOOK_PRESETS: AutoClipLookDef[] = [
  {
    id: 'keep',
    swatch: ['#334155', '#64748B'],
    patch: {},
  },
  {
    id: 'clean_cinema',
    swatch: ['#1E293B', '#E2E8F0'],
    patch: {
      lutPreset: 'none',
      mediaFilter: 'high_contrast',
      mediaBrightness: 1.0,
      mediaBlur: 0,
      vignetteAmount: 0.22,
      scrimStrength: 0.2,
      glitchStrength: 0,
    },
  },
  {
    id: 'film_35mm',
    swatch: ['#D97706', '#FDE68A'],
    patch: {
      lutPreset: 'vintage_gold',
      mediaFilter: 'warm_film',
      mediaBrightness: 1.02,
      mediaBlur: 0,
      vignetteAmount: 0.36,
      scrimStrength: 0.24,
      glitchStrength: 0,
      colorSchemeId: 'warm_copper',
    },
  },
  {
    id: 'teal_orange',
    swatch: ['#0D9488', '#EA580C'],
    patch: {
      lutPreset: 'teal_orange',
      mediaFilter: 'high_contrast',
      mediaBrightness: 0.98,
      mediaBlur: 0,
      vignetteAmount: 0.4,
      scrimStrength: 0.24,
      glitchStrength: 0,
      colorSchemeId: 'obsidian_amber',
    },
  },
  {
    id: 'neon_night',
    swatch: ['#C026D3', '#0EA5E9'],
    patch: {
      lutPreset: 'cyber_magenta',
      mediaFilter: 'high_contrast',
      mediaBrightness: 0.98,
      mediaBlur: 0,
      vignetteAmount: 0.38,
      scrimStrength: 0.26,
      glitchStrength: 0.08,
      colorSchemeId: 'cobalt_ice',
    },
  },
  {
    id: 'golden_hour',
    swatch: ['#F59E0B', '#FB923C'],
    patch: {
      lutPreset: 'sunset_amber',
      mediaFilter: 'warm_film',
      mediaBrightness: 1.03,
      mediaBlur: 0,
      vignetteAmount: 0.32,
      scrimStrength: 0.2,
      glitchStrength: 0,
      colorSchemeId: 'warm_copper',
    },
  },
  {
    id: 'noir_bw',
    swatch: ['#18181B', '#D4D4D8'],
    patch: {
      lutPreset: 'bleach_bypass',
      mediaFilter: 'bw',
      mediaBrightness: 0.98,
      mediaBlur: 0,
      vignetteAmount: 0.48,
      scrimStrength: 0.28,
      glitchStrength: 0,
      colorSchemeId: 'monochrome_silver',
    },
  },
];

export function resolveAutoClipLookConfigPatch(
  lookId: AutoClipLookId = 'keep',
  cleanFootage = false,
  letterboxBars?: boolean
): Partial<StudioConfig> {
  const def = AUTO_CLIP_LOOK_PRESETS.find((l) => l.id === lookId);
  const patch: Partial<StudioConfig> = def ? { ...def.patch } : {};
  if (cleanFootage) {
    patch.generatorEffect = 'none';
  }
  if (letterboxBars !== undefined) {
    patch.letterboxAmount = letterboxBars ? 0.095 : 0;
  }
  return patch;
}

export const DEFAULT_STUDIO_CONFIG: StudioConfig = {
  showVisualizer: true,
  visualizerColor: 'auto',
  beatPreset: 'spectrum_bars',
  beatSensitivity: 1.15,
  visualizerOpacity: 0.88,
  visualizerScale: 1.0,
  visualizerWidth: 0.8,
  visualizerThickness: 1.0,
  visualizerSmoothing: 0.45,
  mirrorVisualizer: false,
  visualizerPlacement: 'bottom',
  backgroundPulse: 0,
  disableBeatPulse: false,
  stabilizeMotion: false,
  showBottomAudioTrack: true,

  generatorEffect: 'none',
  generatorBlend: 'screen',
  generatorOpacity: 0.72,
  generatorSpeed: 1.0,
  generatorScale: 1.0,
  generatorBeatReact: 1.0,
  generatorComplexity: 1.0,
  generatorWarp: 0.35,
  generatorSymmetry: 1,
  generatorRotationSpeed: 0.15,
  generatorHueShift: 0,
  generatorGlow: 1.1,
  customGlslCode: DEFAULT_CUSTOM_GLSL,
  fxOverlays: [],

  slideshowMode: 'manual',
  slideDurationSec: 4.0,
  minBeatCutSec: 2.0,
  transitionType: 'crossfade',
  transitionDurationSec: 0.65,
  beatCenteredTransitions: false,
  kenBurnsMotion: true,
  framingMode: 'cover',
  mediaFilter: 'none',
  lutPreset: 'none',
  glitchStrength: 0,
  mediaBrightness: 1.0,
  mediaBlur: 0,
  scrimStrength: 0.24,
  vignetteAmount: 0.3,
  letterboxAmount: 0,

  titleText: 'Midnight Resonance',
  artistText: 'Neuromicon',
  albumText: 'Studio Master · 2026',
  showText: true,
  textAnimation: 'fade_rise',
  fontFamily: 'Manrope',
  fontWeight: 700,
  fontSizeScale: 1.0,
  letterSpacingEm: 0.02,
  textPlacement: 'bottom',
  textAlign: 'center',
  textUppercase: false,
  textBackdrop: 'none',
  textShadowStrength: 0.75,

  showSubtitles: true,
  subtitleSizeScale: 1.0,
  subtitles: [],
  overlays: [],

  manualBeatMarkers: [],
  snapToBeats: true,
  beatGridMode: 'auto',
  manualBpm: 0,
  beatOffsetSec: 0,
  beatDownbeatShift: 0,
  beatMetronomeEnabled: false,
  syncAnalysisMode: 'energy_arrangement',
  arrangementDynamics: 0.7,

  colorSchemeId: 'obsidian_amber',
  customTextColor: '#F9FAFB',
  customAccentColor: '#F59E0B',

  showSafeZones: false,

  aspectMode: 'auto',
  customWidth: 1920,
  customHeight: 1080,
  fps: 30,
  bitrateMbps: 12,
  audioGain: 1.0,
  audioDucking: 0.45,
  trimPreset: 'full',
  trimStart: 0,
  trimEnd: 24,
  fadeInSec: 0.8,
  fadeOutSec: 3.0,
};
