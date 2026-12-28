import { Copy, Layers, Play, RotateCcw, Trash2 } from 'lucide-react';
import { tFor } from '../../i18n';
import {
  ClipGeneratorParams,
  GeneratorBlendMode,
  GeneratorEffectId,
  Language,
  OverlayBlendMode,
  StudioConfig,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../../types/studio';
import { GENERATOR_EFFECTS } from '../../utils/presets';
import { normalizeHueDeg } from '../../utils/proceduralShaders';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface GeneratorInspectorTabProps {
  lang: Language;
  t: ReturnType<typeof tFor>;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  glslError: string | null;
  clipDuration: number;
  selectedClip: VisualMediaState | null;
  fxOverlays: TimelineGeneratorOverlay[];
  selectedFx: TimelineGeneratorOverlay | null;
  updateSelectedFxParams: (patch: Partial<ClipGeneratorParams>) => void;
  onSelectFx: (id: string | null) => void;
  onApplyClipOverlay: (
    clipId: string,
    effect: GeneratorEffectId,
    blend?: OverlayBlendMode,
    opacity?: number,
    snapshotGlobalParams?: boolean
  ) => void;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onAddFxOverlay: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    target?: 'clip' | 'playhead',
    snapshotGlobalParams?: boolean
  ) => void;
  onUpdateFxOverlay: (id: string, patch: Partial<TimelineGeneratorOverlay>) => void;
  onDuplicateFxOverlay: (id: string) => void;
  onRemoveFxOverlay: (id: string) => void;
  onFitFxToSelectedClip: (fxId: string) => void;
  onResetGenerator: () => void;
  onCompileCustomGlsl: () => void;
}

export function GeneratorInspectorTab({
  lang,
  t,
  mediaItems,
  config,
  glslError,
  clipDuration,
  selectedClip,
  fxOverlays,
  selectedFx,
  updateSelectedFxParams,
  onSelectFx,
  onApplyClipOverlay,
  onUpdateConfig,
  onAddFxOverlay,
  onUpdateFxOverlay,
  onDuplicateFxOverlay,
  onRemoveFxOverlay,
  onFitFxToSelectedClip,
  onResetGenerator,
  onCompileCustomGlsl,
}: GeneratorInspectorTabProps) {
  return (
          <>
            {/* Selected Timeline FX Overlay Inspector */}
            {selectedFx && (
              <div className="rounded-lg border border-cyan-500/50 bg-[#101824] p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-cyan-200 flex items-center gap-1.5 min-w-0">
                    <Layers className="w-3.5 h-3.5 text-cyan-300 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t.fxSelectedTitle}</span>
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onDuplicateFxOverlay(selectedFx.id)}
                      title={t.fxDuplicateBtn}
                      aria-label={t.fxDuplicateBtn}
                      className="p-1 rounded border border-[#262B38] bg-[#0B0D11] hover:border-cyan-400 text-gray-300 hover:text-cyan-200 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveFxOverlay(selectedFx.id)}
                      title={t.fxDeleteBtn}
                      aria-label={t.fxDeleteBtn}
                      className="p-1 rounded border border-[#262B38] bg-[#0B0D11] hover:border-rose-500 text-gray-300 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectFx(null)}
                      className="px-1.5 py-0.5 rounded border border-[#262B38] bg-[#0B0D11] text-[10px] text-gray-300 hover:text-white cursor-pointer"
                    >
                      {t.fxBackToGlobalBtn}
                    </button>
                  </div>
                </div>

                <select
                  value={selectedFx.generatorId}
                  onChange={(e) => {
                    const nextEff = e.target.value as Exclude<GeneratorEffectId, 'none'>;
                    const meta = GENERATOR_EFFECTS.find((g) => g.id === nextEff);
                    onUpdateFxOverlay(selectedFx.id, {
                      generatorId: nextEff,
                      name: meta ? (lang === 'ru' ? meta.nameRu : meta.nameEn) : nextEff,
                    });
                  }}
                  className="w-full rounded bg-[#0B0D11] border border-[#262B38] px-2.5 py-1.5 text-xs text-gray-100 focus:border-cyan-400 focus:outline-none"
                >
                  {GENERATOR_EFFECTS.filter((g) => g.id !== 'none').map((g) => (
                    <option key={g.id} value={g.id}>
                      {lang === 'ru' ? g.nameRu : g.nameEn}
                    </option>
                  ))}
                </select>

                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { id: 'screen', label: t.overlayBlendScreen },
                      { id: 'lighter', label: t.overlayBlendLighter },
                      { id: 'soft-light', label: t.overlayBlendSoft },
                    ] as { id: OverlayBlendMode; label: string }[]
                  ).map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => onUpdateFxOverlay(selectedFx.id, { blend: b.id })}
                      className={`py-1 px-1.5 rounded border text-[10px] font-medium cursor-pointer truncate ${
                        selectedFx.blend === b.id
                          ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                          : 'border-[#262B38] bg-[#0B0D11] text-gray-300'
                      }`}
                    >
                      {b.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5 block">
                    <span className="text-[10px] text-gray-400 block">{t.overlayStartLabel}</span>
                    <NumericDraftInput
                      value={selectedFx.startSec}
                      min={0}
                      max={Math.max(0, clipDuration - 0.4)}
                      step={0.1}
                      decimals={2}
                      onCommit={(val) =>
                        onUpdateFxOverlay(selectedFx.id, {
                          startSec: Math.max(0, Math.min(Math.max(0, clipDuration - 0.4), val)),
                        })
                      }
                      className="w-full rounded bg-[#0B0D11] border border-[#262B38] px-2 py-1 text-xs font-mono tabular-nums text-gray-100"
                    />
                  </label>
                  <label className="space-y-0.5 block">
                    <span className="text-[10px] text-gray-400 block">{t.clipDurationLabel}</span>
                    <NumericDraftInput
                      value={selectedFx.durationSec}
                      min={0.4}
                      max={Math.max(0.4, clipDuration - selectedFx.startSec)}
                      step={0.1}
                      decimals={2}
                      onCommit={(val) =>
                        onUpdateFxOverlay(selectedFx.id, {
                          durationSec: Math.max(
                            0.4,
                            Math.min(Math.max(0.4, clipDuration - selectedFx.startSec), val)
                          ),
                        })
                      }
                      className="w-full rounded bg-[#0B0D11] border border-[#262B38] px-2 py-1 text-xs font-mono tabular-nums text-gray-100"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-0.5 block">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-gray-300">{t.overlayOpacityLabel}</span>
                      <span className="font-mono text-cyan-200">
                        {Math.round(selectedFx.opacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1.0}
                      step={0.05}
                      value={selectedFx.opacity}
                      onChange={(e) =>
                        onUpdateFxOverlay(selectedFx.id, { opacity: Number(e.target.value) })
                      }
                      className="w-full studio-slider"
                    />
                  </label>
                  <label className="space-y-0.5 block">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-gray-300">{t.overlayFadeLabel}</span>
                      <span className="font-mono text-cyan-200">{selectedFx.fadeSec.toFixed(2)}s</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={selectedFx.fadeSec}
                      onChange={(e) =>
                        onUpdateFxOverlay(selectedFx.id, { fadeSec: Number(e.target.value) })
                      }
                      className="w-full studio-slider"
                    />
                  </label>
                  <label className="space-y-0.5 block">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-gray-400">{t.generatorSpeedLabel}</span>
                      <span className="font-mono text-gray-200">
                        {(selectedFx.params?.speed ?? config.generatorSpeed).toFixed(2)}×
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.2}
                      max={2.5}
                      step={0.05}
                      value={selectedFx.params?.speed ?? config.generatorSpeed}
                      onChange={(e) => updateSelectedFxParams({ speed: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </label>
                  <div className="col-span-2 space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-gray-400 flex items-center gap-1.5">
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-white/25 shrink-0"
                          style={{
                            backgroundColor: `hsl(${Math.round(normalizeHueDeg(selectedFx.params?.hueShift ?? config.generatorHueShift))}, 92%, 56%)`,
                          }}
                        />
                        <span>{t.generatorHueShiftLabel}</span>
                      </span>
                      <div className="flex items-center gap-1.5">
                        {Math.round(normalizeHueDeg(selectedFx.params?.hueShift ?? config.generatorHueShift)) !== 0 && (
                          <button
                            type="button"
                            onClick={() => updateSelectedFxParams({ hueShift: 0 })}
                            className="px-1 rounded border border-[#262B38] text-[9px] font-mono text-gray-400 hover:text-cyan-200 cursor-pointer"
                          >
                            {t.hueResetBtn}
                          </button>
                        )}
                        <span className="font-mono tabular-nums text-gray-200">
                          {Math.round(normalizeHueDeg(selectedFx.params?.hueShift ?? config.generatorHueShift))}°
                        </span>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={360}
                      step={1}
                      value={Math.round(normalizeHueDeg(selectedFx.params?.hueShift ?? config.generatorHueShift))}
                      onChange={(e) => updateSelectedFxParams({ hueShift: Number(e.target.value) })}
                      className="w-full studio-hue-slider"
                    />
                  </div>
                </div>

                {selectedClip && (
                  <button
                    type="button"
                    onClick={() => onFitFxToSelectedClip(selectedFx.id)}
                    className="w-full py-1 px-2.5 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] font-medium text-cyan-200 cursor-pointer"
                  >
                    {t.fxSnapToClipBtn} (#{mediaItems.findIndex((m) => m.id === selectedClip.id) + 1})
                  </button>
                )}
              </div>
            )}

            {/* Quick List of Existing Timeline FX Overlays */}
            {fxOverlays.length > 0 && !selectedFx && (
              <div className="rounded-lg border border-[#262B38] bg-[#141821] p-2.5 space-y-1.5">
                <span className="text-[11px] font-semibold text-cyan-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-cyan-300" aria-hidden="true" />
                  <span>
                    {t.timelineFxTrackLabel} ({fxOverlays.length})
                  </span>
                </span>
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {fxOverlays.map((fx) => (
                    <button
                      key={fx.id}
                      type="button"
                      onClick={() => onSelectFx(fx.id)}
                      className="w-full flex items-center justify-between px-2 py-1 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/50 text-[11px] text-gray-200 cursor-pointer"
                    >
                      <span className="truncate">{fx.name}</span>
                      <span className="font-mono text-[10px] text-cyan-300 shrink-0 ml-2">
                        {fx.startSec.toFixed(1)}s · {fx.durationSec.toFixed(1)}s
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <h3 className="text-xs font-semibold text-gray-100">{t.generatorTitle}</h3>
              <p className="text-[11px] text-gray-400 mt-1 leading-relaxed">
                {t.generatorSubtitle}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {GENERATOR_EFFECTS.map((eff) => {
                const active = config.generatorEffect === eff.id;
                return (
                  <button
                    key={eff.id}
                    type="button"
                    onClick={() => onUpdateConfig({ generatorEffect: eff.id })}
                    className={`p-2.5 rounded-md border text-left transition-colors cursor-pointer ${
                      active
                        ? 'border-amber-500 bg-amber-500/12'
                        : 'border-[#262B38] bg-[#141821] hover:border-gray-500'
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-gray-100 truncate">
                      {lang === 'ru' ? eff.nameRu : eff.nameEn}
                    </div>
                    <div className="text-[10px] text-gray-400 mt-0.5 line-clamp-2 leading-tight">
                      {lang === 'ru' ? eff.descRu : eff.descEn}
                    </div>
                  </button>
                );
              })}
            </div>

            {config.generatorEffect !== 'none' && (
              <div className="space-y-3.5 pt-2 border-t border-[#262B38]">
                <div className="grid grid-cols-1 gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onAddFxOverlay(
                        config.generatorEffect as Exclude<GeneratorEffectId, 'none'>,
                        selectedClip ? 'clip' : 'playhead',
                        true
                      )
                    }
                    className="w-full py-1.5 px-2.5 rounded-md border border-cyan-500/50 bg-cyan-500/12 hover:bg-cyan-500/20 text-[11px] font-semibold text-cyan-200 cursor-pointer truncate"
                  >
                    {t.fxAddFromGlobalBtn}
                  </button>
                  {selectedClip && (
                    <button
                      type="button"
                      onClick={() =>
                        onApplyClipOverlay(
                          selectedClip.id,
                          config.generatorEffect,
                          'screen',
                          0.68,
                          true
                        )
                      }
                      className="w-full py-1.5 px-2.5 rounded-md border border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-medium text-amber-300 cursor-pointer truncate"
                    >
                      {t.fxApplyToSelectedClipBtn} (#
                      {mediaItems.findIndex((m) => m.id === selectedClip.id) + 1})
                    </button>
                  )}
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-gray-200 block">
                    {t.generatorModeLabel}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'backdrop', label: t.blendBackdrop },
                        { id: 'screen', label: t.blendScreen },
                        { id: 'lighter', label: t.blendLighter },
                      ] as { id: GeneratorBlendMode; label: string }[]
                    ).map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onUpdateConfig({ generatorBlend: b.id })}
                        className={`py-1.5 px-1.5 rounded-md border text-[11px] font-medium cursor-pointer truncate ${
                          config.generatorBlend === b.id
                            ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                            : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                        }`}
                      >
                        {b.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-gray-200 block">
                    {t.generatorSymmetryLabel}
                  </span>
                  <div className="grid grid-cols-5 gap-1">
                    {([1, 2, 4, 6, 8] as const).map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => onUpdateConfig({ generatorSymmetry: sym })}
                        className={`py-1.5 rounded border text-[11px] font-mono tabular-nums cursor-pointer ${
                          config.generatorSymmetry === sym
                            ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                            : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                        }`}
                      >
                        {sym}×
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorOpacityLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {Math.round(config.generatorOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={1.0}
                    step={0.05}
                    value={config.generatorOpacity}
                    onChange={(e) => onUpdateConfig({ generatorOpacity: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorSpeedLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.generatorSpeed.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={2.5}
                    step={0.05}
                    value={config.generatorSpeed}
                    onChange={(e) => onUpdateConfig({ generatorSpeed: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorScaleLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.generatorScale.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.0}
                    step={0.05}
                    value={config.generatorScale}
                    onChange={(e) => onUpdateConfig({ generatorScale: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorBeatReactLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.generatorBeatReact.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2.0}
                    step={0.05}
                    value={config.generatorBeatReact}
                    onChange={(e) => onUpdateConfig({ generatorBeatReact: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorComplexityLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.generatorComplexity.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={2.0}
                    step={0.05}
                    value={config.generatorComplexity}
                    onChange={(e) => onUpdateConfig({ generatorComplexity: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorWarpLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {Math.round(config.generatorWarp * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.05}
                    value={config.generatorWarp}
                    onChange={(e) => onUpdateConfig({ generatorWarp: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorRotSpeedLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.generatorRotationSpeed >= 0 ? '+' : ''}
                      {config.generatorRotationSpeed.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1.5}
                    max={1.5}
                    step={0.05}
                    value={config.generatorRotationSpeed}
                    onChange={(e) =>
                      onUpdateConfig({ generatorRotationSpeed: Number(e.target.value) })
                    }
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-gray-300 flex items-center gap-1.5">
                      <span
                        className="w-3 h-3 rounded-full border border-white/25 shrink-0"
                        style={{
                          backgroundColor: `hsl(${Math.round(normalizeHueDeg(config.generatorHueShift))}, 92%, 56%)`,
                        }}
                      />
                      <span>{t.generatorHueShiftLabel}</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      {Math.round(normalizeHueDeg(config.generatorHueShift)) !== 0 && (
                        <button
                          type="button"
                          onClick={() => onUpdateConfig({ generatorHueShift: 0 })}
                          className="px-1.5 py-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[10px] font-mono text-gray-300 hover:text-amber-300 cursor-pointer"
                        >
                          {t.hueResetBtn}
                        </button>
                      )}
                      <span className="font-mono tabular-nums text-gray-200">
                        {Math.round(normalizeHueDeg(config.generatorHueShift))}°
                      </span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    step={1}
                    value={Math.round(normalizeHueDeg(config.generatorHueShift))}
                    onChange={(e) => onUpdateConfig({ generatorHueShift: Number(e.target.value) })}
                    className="w-full studio-hue-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-gray-300">{t.generatorGlowLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.generatorGlow.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.4}
                    max={2.2}
                    step={0.05}
                    value={config.generatorGlow}
                    onChange={(e) => onUpdateConfig({ generatorGlow: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <button
                  type="button"
                  onClick={onResetGenerator}
                  className="w-full py-1.5 px-3 rounded-md border border-[#262B38] bg-[#141821] hover:border-amber-500/50 text-[11px] font-medium text-gray-300 hover:text-amber-300 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>{t.resetGeneratorBtn}</span>
                </button>

                {config.generatorEffect === 'custom_glsl' && (
                  <div className="space-y-2 pt-2 border-t border-[#262B38]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-gray-200">{t.customGlslTitle}</span>
                      <button
                        type="button"
                        onClick={onCompileCustomGlsl}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-[11px] font-semibold text-zinc-950 cursor-pointer transition-colors"
                      >
                        <Play className="w-3 h-3" aria-hidden="true" />
                        <span>{t.compileGlslBtn}</span>
                      </button>
                    </div>
                    <textarea
                      rows={9}
                      spellCheck={false}
                      value={config.customGlslCode}
                      onChange={(e) => onUpdateConfig({ customGlslCode: e.target.value })}
                      className="w-full rounded-md bg-[#0B0D11] border border-[#262B38] p-2.5 text-[11px] leading-relaxed font-mono text-gray-100 focus:border-amber-500 focus:outline-none resize-y"
                    />
                    {glslError ? (
                      <div className="rounded border border-rose-500/50 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-mono text-rose-300 break-words">
                        {glslError}
                      </div>
                    ) : (
                      <div className="text-[11px] text-emerald-400">{t.glslOkNote}</div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
  );
}
