import { Film, Sparkles } from 'lucide-react';
import { tFor } from '../../i18n';
import {
  BeatPresetId,
  Language,
  LutPresetId,
  MediaColorFilter,
  StudioConfig,
  VisualizerPlacement,
} from '../../types/studio';
import { STUDIO_CINEMA_PRESETS, STUDIO_MOOD_PRESETS } from '../../utils/presets';
import { hexToHueDeg, hexToHsv, hsvToHex } from '../../utils/proceduralShaders';

const BEAT_PRESETS: BeatPresetId[] = [
  'none',
  'spectrum_bars',
  'radial_pulse',
  'horizon_wave',
  'beat_zoom',
  'particle_drift',
  'editorial_frame',
];

interface EffectsInspectorTabProps {
  lang: Language;
  t: ReturnType<typeof tFor>;
  config: StudioConfig;
  colorFilters: { id: MediaColorFilter; label: string }[];
  lutPresets: { id: LutPresetId; label: string }[];
  isCinemaPresetActive: (patch: Partial<StudioConfig>) => boolean;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onApplyMoodPreset: (patch: Partial<StudioConfig>) => void;
}

export function EffectsInspectorTab({
  lang,
  t,
  config,
  colorFilters,
  lutPresets,
  isCinemaPresetActive,
  onUpdateConfig,
  onApplyMoodPreset,
}: EffectsInspectorTabProps) {
  return (
          <>
            {/* Cinema & Film Color Grading Presets */}
            <div className="space-y-2 pb-3 border-b border-[#262B38]">
              <div>
                <label className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                  <Film className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>{t.cinemaPresetsTitle}</span>
                </label>
                <p className="text-[10px] text-gray-400 mt-0.5 leading-snug">
                  {t.cinemaPresetsHint}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {STUDIO_CINEMA_PRESETS.map((preset) => {
                  const isActive = isCinemaPresetActive(preset.patch);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onApplyMoodPreset(preset.patch)}
                      className={`px-2 py-2 rounded-md border text-left transition-colors cursor-pointer space-y-0.5 ${
                        isActive
                          ? 'border-amber-500 bg-amber-500/15'
                          : 'border-[#262B38] bg-[#141821] hover:border-amber-500/65 hover:bg-amber-500/10'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="w-3 h-3 rounded-full shrink-0 border border-white/25"
                          style={{
                            background: `linear-gradient(135deg, ${preset.swatch[0]}, ${preset.swatch[1]})`,
                          }}
                        />
                        <span className="text-[11px] font-semibold text-gray-100 truncate">
                          {lang === 'ru' ? preset.nameRu : preset.nameEn}
                        </span>
                      </div>
                      <p className="text-[9.5px] text-gray-400 truncate">
                        {lang === 'ru' ? preset.descRu : preset.descEn}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 pb-3 border-b border-[#262B38]">
              <label className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                <span>{t.moodPresetsLabel}</span>
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {STUDIO_MOOD_PRESETS.map((mood) => (
                  <button
                    key={mood.id}
                    type="button"
                    onClick={() => onApplyMoodPreset(mood.patch)}
                    className="px-2.5 py-2 rounded-md border border-[#262B38] bg-[#141821] hover:border-amber-500/70 hover:bg-amber-500/10 text-left text-[11px] font-medium text-gray-200 transition-colors cursor-pointer truncate"
                  >
                    {lang === 'ru' ? mood.nameRu : mood.nameEn}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="rounded-lg border border-[#262B38] bg-[#141821] p-2.5 space-y-2">
                <label className="flex items-center justify-between text-xs font-medium text-gray-200 cursor-pointer">
                  <span>{t.showVisualizerLabel}</span>
                  <input
                    type="checkbox"
                    checked={config.showVisualizer !== false}
                    onChange={(e) => onUpdateConfig({ showVisualizer: e.target.checked })}
                    className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
                  />
                </label>

                {config.showVisualizer !== false && (
                  <div className="space-y-2 pt-1.5 border-t border-[#262B38]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-gray-300">{t.visualizerColorLabel}</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ visualizerColor: 'auto' })}
                          className={`px-2 py-0.5 rounded border text-[10px] font-medium cursor-pointer ${
                            config.visualizerColor === 'auto' || !config.visualizerColor
                              ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#0B0D11] text-gray-400 hover:text-gray-200'
                          }`}
                        >
                          {t.visualizerColorAuto}
                        </button>
                        <input
                          type="color"
                          aria-label={t.visualizerColorLabel}
                          value={
                            config.visualizerColor && config.visualizerColor !== 'auto'
                              ? config.visualizerColor
                              : '#F59E0B'
                          }
                          onChange={(e) => onUpdateConfig({ visualizerColor: e.target.value })}
                          className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[10px] text-gray-400">
                        <span>{t.visualizerHueLabel}</span>
                        <span className="font-mono tabular-nums text-gray-300">
                          {hexToHueDeg(
                            config.visualizerColor && config.visualizerColor !== 'auto'
                              ? config.visualizerColor
                              : '#F59E0B'
                          )}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={360}
                        step={1}
                        aria-label={t.visualizerHueLabel}
                        value={hexToHueDeg(
                          config.visualizerColor && config.visualizerColor !== 'auto'
                            ? config.visualizerColor
                            : '#F59E0B'
                        )}
                        onChange={(e) => {
                          const baseHex =
                            config.visualizerColor && config.visualizerColor !== 'auto'
                              ? config.visualizerColor
                              : '#F59E0B';
                          const [, s, v] = hexToHsv(baseHex);
                          onUpdateConfig({
                            visualizerColor: hsvToHex(
                              Number(e.target.value),
                              Math.max(0.75, s),
                              Math.max(0.85, v)
                            ),
                          });
                        }}
                        className="w-full studio-hue-slider"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-gray-200 block">{t.beatPresetLabel}</label>
                {config.beatPreset !== 'none' && (
                  <button
                    type="button"
                    onClick={() => onUpdateConfig({ beatPreset: 'none' })}
                    className="px-2 py-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-gray-500 text-[10px] font-medium text-gray-300 hover:text-gray-100 transition-colors cursor-pointer"
                  >
                    {t.disableVisualPresetBtn}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                {BEAT_PRESETS.map((id) => {
                  const info = t.presets[id];
                  const active = config.beatPreset === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        if (id === 'none') {
                          onUpdateConfig({ beatPreset: 'none' });
                        } else {
                          onUpdateConfig({
                            beatPreset: id,
                            showVisualizer: true,
                            ...(id === 'beat_zoom' &&
                            config.backgroundPulse <= 0.05 &&
                            !config.disableBeatPulse
                              ? { backgroundPulse: 0.45 }
                              : {}),
                          });
                        }
                      }}
                      className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer ${
                        active
                          ? id === 'none'
                            ? 'border-slate-400 bg-slate-500/15'
                            : 'border-amber-500 bg-amber-500/12'
                          : 'border-[#262B38] bg-[#141821] hover:border-gray-500'
                      }`}
                    >
                      <div className="text-xs font-semibold text-gray-100 truncate">{info.name}</div>
                      <div className="text-[11px] text-gray-400 mt-0.5 line-clamp-2 leading-tight">
                        {info.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              <span className="text-xs font-semibold text-gray-200 block">
                {t.visualizerPosLabel}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {(['bottom', 'center', 'top'] as VisualizerPlacement[]).map((pos) => (
                  <button
                    key={pos}
                    type="button"
                    onClick={() => onUpdateConfig({ visualizerPlacement: pos })}
                    className={`py-1.5 px-2 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                      config.visualizerPlacement === pos
                        ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                        : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                    }`}
                  >
                    {pos === 'bottom' ? t.posBottom : pos === 'center' ? t.posCenter : t.posTop}
                  </button>
                ))}
              </div>

              <label className="flex items-center justify-between text-xs text-gray-300 cursor-pointer pt-1">
                <span>{t.mirrorVisualizerLabel}</span>
                <input
                  type="checkbox"
                  checked={config.mirrorVisualizer}
                  onChange={(e) => onUpdateConfig({ mirrorVisualizer: e.target.checked })}
                  className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
                />
              </label>
            </div>

            <div className="space-y-3 pt-1">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.visualizerWidthLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.visualizerWidth * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.25}
                  max={1.0}
                  step={0.02}
                  value={config.visualizerWidth}
                  onChange={(e) => onUpdateConfig({ visualizerWidth: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.visualizerThicknessLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {config.visualizerThickness.toFixed(2)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={2.5}
                  step={0.05}
                  value={config.visualizerThickness}
                  onChange={(e) => onUpdateConfig({ visualizerThickness: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.scaleLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {config.visualizerScale.toFixed(2)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={1.6}
                  step={0.05}
                  value={config.visualizerScale}
                  onChange={(e) => onUpdateConfig({ visualizerScale: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.sensitivityLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {config.beatSensitivity.toFixed(2)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.05}
                  value={config.beatSensitivity}
                  onChange={(e) => onUpdateConfig({ beatSensitivity: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.visualizerSmoothingLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.visualizerSmoothing * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.15}
                  max={0.85}
                  step={0.05}
                  value={config.visualizerSmoothing}
                  onChange={(e) => onUpdateConfig({ visualizerSmoothing: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.opacityLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.visualizerOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={1.0}
                  step={0.02}
                  value={config.visualizerOpacity}
                  onChange={(e) => onUpdateConfig({ visualizerOpacity: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.bgPulseLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {config.disableBeatPulse || config.stabilizeMotion
                      ? '0%'
                      : `${Math.round(config.backgroundPulse * 100)}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={Boolean(config.disableBeatPulse || config.stabilizeMotion)}
                  value={
                    config.disableBeatPulse || config.stabilizeMotion ? 0 : config.backgroundPulse
                  }
                  onChange={(e) => onUpdateConfig({ backgroundPulse: Number(e.target.value) })}
                  className="w-full studio-slider disabled:opacity-40"
                />
              </div>

              <div className="space-y-1.5 pt-1">
                <label className="flex items-start justify-between gap-2 text-xs text-gray-200 cursor-pointer">
                  <div>
                    <span className="block">{t.disableBeatPulseLabel}</span>
                    <span className="block text-[10px] text-gray-500 leading-tight mt-0.5">
                      {t.disableBeatPulseHint}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(config.disableBeatPulse)}
                    onChange={(e) => onUpdateConfig({ disableBeatPulse: e.target.checked })}
                    className="accent-amber-500 w-4 h-4 rounded cursor-pointer mt-0.5 shrink-0"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 text-xs text-gray-200 cursor-pointer pt-0.5">
                  <span>{t.stabilizeMotionLabel}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.stabilizeMotion)}
                    onChange={(e) => onUpdateConfig({ stabilizeMotion: e.target.checked })}
                    className="accent-cyan-500 w-4 h-4 rounded cursor-pointer shrink-0"
                  />
                </label>
              </div>
            </div>

            <div className="space-y-3 pt-3 border-t border-[#262B38]">
              <h3 className="text-xs font-semibold text-gray-200">{t.bgGradingTitle}</h3>

              <div className="space-y-1.5">
                <span className="text-[11px] text-gray-400 block">{t.mediaFilterLabel}</span>
                <div className="grid grid-cols-3 gap-1">
                  {colorFilters.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => onUpdateConfig({ mediaFilter: f.id })}
                      className={`py-1.5 px-1.5 rounded border text-[11px] font-medium cursor-pointer truncate ${
                        config.mediaFilter === f.id
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                          : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.mediaBrightnessLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.mediaBrightness * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={1.3}
                  step={0.05}
                  value={config.mediaBrightness}
                  onChange={(e) => onUpdateConfig({ mediaBrightness: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.mediaBlurLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">{config.mediaBlur} px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={18}
                  step={1}
                  value={config.mediaBlur}
                  onChange={(e) => onUpdateConfig({ mediaBlur: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.vignetteLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.vignetteAmount * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={config.vignetteAmount}
                  onChange={(e) => onUpdateConfig({ vignetteAmount: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.scrimLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.scrimStrength * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.9}
                  step={0.05}
                  value={config.scrimStrength}
                  onChange={(e) => onUpdateConfig({ scrimStrength: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1.5 pt-1">
                <span className="text-[11px] text-gray-400 block">{t.lutPresetLabel}</span>
                <div className="grid grid-cols-3 gap-1">
                  {lutPresets.map((lut) => (
                    <button
                      key={lut.id}
                      type="button"
                      onClick={() => onUpdateConfig({ lutPreset: lut.id })}
                      className={`py-1.5 px-1.5 rounded border text-[11px] font-medium cursor-pointer truncate ${
                        config.lutPreset === lut.id
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                          : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                      }`}
                    >
                      {lut.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.glitchStrengthLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.glitchStrength * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={config.glitchStrength}
                  onChange={(e) => onUpdateConfig({ glitchStrength: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-gray-300">{t.letterboxLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round((config.letterboxAmount ?? 0) * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.14}
                  step={0.005}
                  value={config.letterboxAmount ?? 0}
                  onChange={(e) => onUpdateConfig({ letterboxAmount: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>
            </div>
          </>
  );
}
