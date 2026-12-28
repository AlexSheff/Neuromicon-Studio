import {
  Copy,
  Film,
  Lock,
  Move,
  Orbit,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { tFor } from '../../i18n';
import {
  ClipGeneratorParams,
  ClipTransform,
  GeneratorEffectId,
  InspectorTab,
  KeyframeEasing,
  Language,
  OverlayBlendMode,
  SlideTransitionType,
  StudioConfig,
  VisualMediaState,
} from '../../types/studio';
import {
  DEFAULT_CLIP_TRANSFORM,
  GENERATOR_EFFECTS,
  STUDIO_CINEMA_PRESETS,
} from '../../utils/presets';
import { normalizeHueDeg } from '../../utils/proceduralShaders';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface ClipInspectorTabProps {
  lang: Language;
  t: ReturnType<typeof tFor>;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  selectedClip: VisualMediaState | null;
  clipTransform: ClipTransform;
  clipGenParams: ClipGeneratorParams;
  updateSelectedTransform: (patch: Partial<ClipTransform>) => void;
  updateSelectedGenParams: (patch: Partial<ClipGeneratorParams>) => void;
  updateClipOverlayParams: (patch: Partial<ClipGeneratorParams>) => void;
  isCinemaPresetActive: (patch: Partial<StudioConfig>) => boolean;
  onChangeTab: (tab: InspectorTab) => void;
  onSelectClip: (id: string) => void;
  onUpdateClip: (id: string, patch: Partial<VisualMediaState>) => void;
  onMoveClipPosition?: (id: string, rawStartSec: number, disableSnap?: boolean) => void;
  onApplyClipOverlay: (
    clipId: string,
    effect: GeneratorEffectId,
    blend?: OverlayBlendMode,
    opacity?: number,
    snapshotGlobalParams?: boolean
  ) => void;
  onMoveClipOverlayToFxTrack: (clipId: string) => void;
  onDuplicateClip: (id: string) => void;
  onAutoReplaceClip?: (id: string) => void;
  onRemoveVisual: (id: string) => void;
  onSetClipTransition: (id: string, tr: SlideTransitionType, applyAll?: boolean) => void;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onApplyMoodPreset: (patch: Partial<StudioConfig>) => void;
  onUseClipAudioAsMaster?: (clipId: string) => void;
  onMuteAllClipAudio?: (muted: boolean) => void;
}

export function ClipInspectorTab({
  lang,
  t,
  mediaItems,
  config,
  selectedClip,
  clipTransform,
  clipGenParams,
  updateSelectedTransform,
  updateSelectedGenParams,
  updateClipOverlayParams,
  isCinemaPresetActive,
  onChangeTab,
  onSelectClip,
  onUpdateClip,
  onMoveClipPosition,
  onApplyClipOverlay,
  onMoveClipOverlayToFxTrack,
  onDuplicateClip,
  onAutoReplaceClip,
  onRemoveVisual,
  onSetClipTransition,
  onUpdateConfig,
  onApplyMoodPreset,
  onUseClipAudioAsMaster,
  onMuteAllClipAudio,
}: ClipInspectorTabProps) {
  return (
          <>
            {mediaItems.length > 0 && selectedClip ? (
              <div className="space-y-4">
                {/* Clip Switcher + Quick Actions */}
                <div className="space-y-2 pb-3 border-b border-[#262B38]">
                  <span className="text-[11px] font-semibold text-amber-300 block">
                    {t.selectedClipTitle}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={selectedClip.id}
                      onChange={(e) => onSelectClip(e.target.value)}
                      className="flex-1 min-w-0 rounded-md bg-[#141821] border border-[#262B38] px-2.5 py-1.5 text-xs text-gray-100 focus:border-amber-500 focus:outline-none"
                    >
                      {mediaItems.map((m, idx) => (
                        <option key={m.id} value={m.id}>
                          #{idx + 1} {m.fileName} ({m.durationSec.toFixed(1)}s)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => onUpdateClip(selectedClip.id, { locked: !selectedClip.locked })}
                      title={selectedClip.locked ? t.clipUnlockBtn : t.clipLockBtn}
                      aria-label={selectedClip.locked ? t.clipUnlockBtn : t.clipLockBtn}
                      className={`p-1.5 rounded-md border cursor-pointer ${
                        selectedClip.locked
                          ? 'border-cyan-400/75 bg-cyan-500/20 text-cyan-200'
                          : 'border-[#262B38] bg-[#141821] hover:border-cyan-500/60 text-gray-300 hover:text-cyan-200'
                      }`}
                    >
                      {selectedClip.locked ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <Unlock className="w-3.5 h-3.5" />
                      )}
                    </button>
                    {onAutoReplaceClip && (
                      <button
                        type="button"
                        onClick={() => onAutoReplaceClip(selectedClip.id)}
                        title={t.autoReplaceClipTitle}
                        aria-label={t.autoReplaceClipBtn}
                        className="p-1.5 rounded-md border border-[#262B38] bg-[#141821] hover:border-cyan-500/60 text-cyan-300 hover:text-cyan-200 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDuplicateClip(selectedClip.id)}
                      title={t.duplicateClipLabel}
                      aria-label={t.duplicateClipLabel}
                      className="p-1.5 rounded-md border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-gray-300 hover:text-amber-300 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveVisual(selectedClip.id)}
                      title={t.rippleDeleteBtn}
                      aria-label={t.rippleDeleteBtn}
                      className="p-1.5 rounded-md border border-[#262B38] bg-[#141821] hover:border-rose-500/60 text-gray-300 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Timeline Start (Manual Mode) */}
                {config.slideshowMode === 'manual' && (
                  <div className="flex items-center justify-between text-xs pb-2 border-b border-[#262B38]/60">
                    <span className="text-gray-200 font-medium">{t.clipTimelineStartLabel}</span>
                    <div className="flex items-center gap-1">
                      <NumericDraftInput
                        value={selectedClip.startSec ?? 0}
                        min={0}
                        max={3600}
                        step={0.1}
                        decimals={2}
                        ariaLabel={t.clipTimelineStartLabel}
                        onCommit={(v) => {
                          if (onMoveClipPosition) {
                            onMoveClipPosition(selectedClip.id, v, true);
                          } else {
                            onUpdateClip(selectedClip.id, { startSec: Number(v.toFixed(2)) });
                          }
                        }}
                        className="w-16 rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-right text-xs font-mono tabular-nums text-cyan-300"
                      />
                      <span className="text-[11px] font-mono text-gray-500">s</span>
                    </div>
                  </div>
                )}

                {/* Clip Duration */}
                <div className="space-y-2">
                  {(() => {
                    const sliderMax = Math.max(
                      60,
                      Math.ceil(Math.max(selectedClip.durationSec, selectedClip.videoDuration || 0) / 10) * 10
                    );
                    const inputMax = Math.max(600, sliderMax);
                    return (
                      <>
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-gray-200 font-medium">{t.clipDurationLabel}</span>
                          <div className="flex items-center gap-1">
                            <NumericDraftInput
                              value={selectedClip.durationSec}
                              min={0.4}
                              max={inputMax}
                              step={0.5}
                              decimals={1}
                              ariaLabel={t.clipDurationLabel}
                              onCommit={(v) =>
                                onUpdateClip(selectedClip.id, { durationSec: Number(v.toFixed(1)) })
                              }
                              className="w-16 rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-right text-xs font-mono tabular-nums text-amber-300"
                            />
                            <span className="text-[11px] font-mono text-gray-500">s</span>
                          </div>
                        </div>
                        <input
                          type="range"
                          min={0.5}
                          max={sliderMax}
                          step={0.5}
                          value={Math.min(sliderMax, selectedClip.durationSec)}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, { durationSec: Number(e.target.value) })
                          }
                          className="w-full studio-slider"
                        />
                      </>
                    );
                  })()}
                  <div className="grid grid-cols-5 gap-1">
                    {[2, 4, 5, 8, 12].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => onUpdateClip(selectedClip.id, { durationSec: sec })}
                        className={`py-1 rounded border text-[11px] font-mono tabular-nums cursor-pointer ${
                          Math.abs(selectedClip.durationSec - sec) < 0.05
                            ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                            : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>

                {/* Generator Scene & Per-Clip Shader Overrides */}
                {selectedClip.kind === 'generator' && (
                  <div className="space-y-3 pt-3 border-t border-[#262B38]">
                    <div className="space-y-1">
                      <span className="text-xs font-semibold text-gray-200 block">
                        {t.clipGeneratorSceneLabel}
                      </span>
                      <select
                        value={selectedClip.generatorId || 'galaxy_spiral'}
                        onChange={(e) => {
                          const nextEff = e.target.value as Exclude<GeneratorEffectId, 'none'>;
                          const meta = GENERATOR_EFFECTS.find((g) => g.id === nextEff);
                          onUpdateClip(selectedClip.id, {
                            generatorId: nextEff,
                            fileName: meta ? (lang === 'ru' ? meta.nameRu : meta.nameEn) : nextEff,
                          });
                        }}
                        className="w-full rounded-md bg-[#141821] border border-[#262B38] px-2.5 py-1.5 text-xs text-gray-100 focus:border-amber-500 focus:outline-none"
                      >
                        {GENERATOR_EFFECTS.filter((g) => g.id !== 'none').map((g) => (
                          <option key={g.id} value={g.id}>
                            {lang === 'ru' ? g.nameRu : g.nameEn}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-2 rounded-lg border border-[#262B38] bg-[#141821] p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-gray-200 flex items-center gap-1.5">
                          <Orbit className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                          <span>{t.clipGenParamsTitle}</span>
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateClip(selectedClip.id, {
                              generatorParams: {
                                speed: config.generatorSpeed,
                                scale: config.generatorScale,
                                beatReact: config.generatorBeatReact,
                                complexity: config.generatorComplexity,
                                warp: config.generatorWarp,
                                symmetry: config.generatorSymmetry,
                                rotationSpeed: config.generatorRotationSpeed,
                                hueShift: config.generatorHueShift,
                                glow: config.generatorGlow,
                              },
                            })
                          }
                          className="py-1 px-2 rounded border border-[#262B38] bg-[#0E1016] hover:border-amber-500/60 text-[10px] font-medium text-amber-300 cursor-pointer truncate"
                        >
                          {t.clipGenCopyGlobal}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateClip(selectedClip.id, { generatorParams: undefined })
                          }
                          className="py-1 px-2 rounded border border-[#262B38] bg-[#0E1016] hover:border-gray-500 text-[10px] font-medium text-gray-400 hover:text-gray-200 cursor-pointer truncate"
                        >
                          {t.clipGenUseGlobal}
                        </button>
                      </div>

                      <div className="grid grid-cols-5 gap-1">
                        {([1, 2, 4, 6, 8] as const).map((sym) => {
                          const curSym = clipGenParams.symmetry ?? config.generatorSymmetry;
                          return (
                            <button
                              key={sym}
                              type="button"
                              onClick={() => updateSelectedGenParams({ symmetry: sym })}
                              className={`py-1 rounded border text-[10px] font-mono tabular-nums cursor-pointer ${
                                curSym === sym
                                  ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                                  : 'border-[#262B38] bg-[#0E1016] text-gray-300'
                              }`}
                            >
                              {sym}×
                            </button>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorSpeedLabel}</span>
                            <span className="font-mono text-gray-200">
                              {(clipGenParams.speed ?? config.generatorSpeed).toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.2}
                            max={2.5}
                            step={0.05}
                            value={clipGenParams.speed ?? config.generatorSpeed}
                            onChange={(e) =>
                              updateSelectedGenParams({ speed: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorScaleLabel}</span>
                            <span className="font-mono text-gray-200">
                              {(clipGenParams.scale ?? config.generatorScale).toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.5}
                            max={2.0}
                            step={0.05}
                            value={clipGenParams.scale ?? config.generatorScale}
                            onChange={(e) =>
                              updateSelectedGenParams({ scale: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorComplexityLabel}</span>
                            <span className="font-mono text-gray-200">
                              {(clipGenParams.complexity ?? config.generatorComplexity).toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.4}
                            max={2.0}
                            step={0.05}
                            value={clipGenParams.complexity ?? config.generatorComplexity}
                            onChange={(e) =>
                              updateSelectedGenParams({ complexity: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorWarpLabel}</span>
                            <span className="font-mono text-gray-200">
                              {Math.round((clipGenParams.warp ?? config.generatorWarp) * 100)}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={1.5}
                            step={0.05}
                            value={clipGenParams.warp ?? config.generatorWarp}
                            onChange={(e) =>
                              updateSelectedGenParams({ warp: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                        <div className="col-span-2 space-y-1 pt-0.5">
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="text-gray-400 flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 rounded-full border border-white/25 shrink-0"
                                style={{
                                  backgroundColor: `hsl(${Math.round(normalizeHueDeg(clipGenParams.hueShift ?? config.generatorHueShift))}, 92%, 56%)`,
                                }}
                              />
                              <span>{t.generatorHueShiftLabel}</span>
                            </span>
                            <div className="flex items-center gap-1.5">
                              {Math.round(normalizeHueDeg(clipGenParams.hueShift ?? config.generatorHueShift)) !== 0 && (
                                <button
                                  type="button"
                                  onClick={() => updateSelectedGenParams({ hueShift: 0 })}
                                  className="px-1 py-0.2 rounded border border-[#262B38] text-[9px] font-mono text-gray-400 hover:text-amber-300 cursor-pointer"
                                >
                                  {t.hueResetBtn}
                                </button>
                              )}
                              <span className="font-mono tabular-nums text-gray-200">
                                {Math.round(normalizeHueDeg(clipGenParams.hueShift ?? config.generatorHueShift))}°
                              </span>
                            </div>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={360}
                            step={1}
                            value={Math.round(normalizeHueDeg(clipGenParams.hueShift ?? config.generatorHueShift))}
                            onChange={(e) =>
                              updateSelectedGenParams({ hueShift: Number(e.target.value) })
                            }
                            className="w-full studio-hue-slider"
                          />
                        </div>
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorGlowLabel}</span>
                            <span className="font-mono text-gray-200">
                              {(clipGenParams.glow ?? config.generatorGlow).toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.4}
                            max={2.2}
                            step={0.05}
                            value={clipGenParams.glow ?? config.generatorGlow}
                            onChange={(e) =>
                              updateSelectedGenParams({ glow: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorBeatReactLabel}</span>
                            <span className="font-mono text-gray-200">
                              {Math.round(
                                (clipGenParams.beatReact ?? config.generatorBeatReact) * 100
                              )}
                              %
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={2.0}
                            step={0.05}
                            value={clipGenParams.beatReact ?? config.generatorBeatReact}
                            onChange={(e) =>
                              updateSelectedGenParams({ beatReact: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                        <label className="space-y-0.5 block col-span-2">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorRotSpeedLabel}</span>
                            <span className="font-mono text-gray-200">
                              {(
                                clipGenParams.rotationSpeed ?? config.generatorRotationSpeed
                              ).toFixed(2)}
                              ×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={-1.5}
                            max={1.5}
                            step={0.05}
                            value={clipGenParams.rotationSpeed ?? config.generatorRotationSpeed}
                            onChange={(e) =>
                              updateSelectedGenParams({ rotationSpeed: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </label>
                      </div>
                    </div>
                  </div>
                )}

                {/* Video Source Trim & Audio */}
                {selectedClip.kind === 'video' && (
                  <div className="space-y-2.5 pt-3 border-t border-[#262B38]">
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="space-y-1 block">
                        <span className="text-[10px] text-gray-400 block">
                          {t.clipVideoStartLabel}
                        </span>
                        <NumericDraftInput
                          value={selectedClip.sourceStartSec}
                          min={0}
                          max={Math.max(0, (selectedClip.videoDuration || 10) - 0.4)}
                          step={0.2}
                          decimals={2}
                          ariaLabel={t.clipVideoStartLabel}
                          onCommit={(v) =>
                            onUpdateClip(selectedClip.id, {
                              sourceStartSec: Number(v.toFixed(2)),
                            })
                          }
                          className="w-full rounded bg-[#141821] border border-[#262B38] px-2 py-1 text-xs font-mono tabular-nums text-gray-100"
                        />
                      </label>

                      <div className="space-y-1">
                        <span className="text-[10px] text-gray-400 block">{t.clipSpeedLabel}</span>
                        <select
                          value={selectedClip.playbackRate}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, { playbackRate: Number(e.target.value) })
                          }
                          className="w-full rounded bg-[#141821] border border-[#262B38] px-2 py-1 text-xs font-mono text-gray-100"
                        >
                          {[0.25, 0.35, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((spd) => (
                            <option key={spd} value={spd}>
                              {spd}×
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Quick Slow-Mo & Motion Stabilization Pills */}
                    <div className="flex flex-wrap items-center gap-1">
                      {[
                        { rate: 0.25, label: t.slowMoQuarterBtn },
                        { rate: 0.5, label: t.slowMoHalfBtn },
                        { rate: 1.0, label: t.normalSpeedBtn },
                      ].map((preset) => (
                        <button
                          key={preset.rate}
                          type="button"
                          onClick={() =>
                            onUpdateClip(selectedClip.id, { playbackRate: preset.rate })
                          }
                          className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors ${
                            Math.abs(selectedClip.playbackRate - preset.rate) < 0.02
                              ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateConfig({ stabilizeMotion: !config.stabilizeMotion })
                        }
                        className={`ml-auto px-2 py-0.5 rounded border text-[10px] font-medium cursor-pointer transition-colors ${
                          config.stabilizeMotion
                            ? 'border-cyan-500/70 bg-cyan-500/15 text-cyan-200'
                            : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                        }`}
                      >
                        {t.stabilizeMotionLabel}
                      </button>
                    </div>

                    <div className="rounded-lg border border-[#262B38] bg-[#141821] p-2.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-gray-300 flex items-center gap-1.5">
                          {selectedClip.clipAudioMuted ? (
                            <VolumeX className="w-3.5 h-3.5 text-gray-500" aria-hidden="true" />
                          ) : (
                            <Volume2 className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                          )}
                          <span>{t.clipAudioTitle}</span>
                        </span>
                        <label className="flex items-center gap-1.5 text-[11px] text-gray-400 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedClip.clipAudioMuted}
                            onChange={(e) =>
                              onUpdateClip(selectedClip.id, {
                                clipAudioMuted: e.target.checked,
                                clipAudioVolume:
                                  !e.target.checked && selectedClip.clipAudioVolume === 0
                                    ? 0.8
                                    : selectedClip.clipAudioVolume,
                              })
                            }
                            className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                          />
                          <span>{t.clipMuteLabel}</span>
                        </label>
                      </div>

                      {!selectedClip.clipAudioMuted && (
                        <div className="space-y-2">
                          <div className="space-y-1">
                            <div className="flex justify-between text-[10px]">
                              <span className="text-gray-400">{t.clipVolumeLabel}</span>
                              <span className="font-mono tabular-nums text-gray-200">
                                {Math.round(selectedClip.clipAudioVolume * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1.5}
                              step={0.05}
                              value={selectedClip.clipAudioVolume}
                              onChange={(e) =>
                                onUpdateClip(selectedClip.id, {
                                  clipAudioVolume: Number(e.target.value),
                                })
                              }
                              className="w-full studio-slider"
                            />
                          </div>

                          <div className="space-y-1">
                            <div className="flex justify-between text-[10px]">
                              <span className="text-gray-400">{t.audioDuckingLabel}</span>
                              <span className="font-mono tabular-nums text-gray-200">
                                {Math.round(config.audioDucking * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={0.9}
                              step={0.05}
                              value={config.audioDucking}
                              onChange={(e) =>
                                onUpdateConfig({ audioDucking: Number(e.target.value) })
                              }
                              className="w-full studio-slider"
                            />
                          </div>
                        </div>
                      )}

                      {selectedClip.decodedAudioBuffer && onUseClipAudioAsMaster && (
                        <button
                          type="button"
                          onClick={() => onUseClipAudioAsMaster(selectedClip.id)}
                          className="w-full py-1.5 px-2.5 rounded border border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-medium text-amber-300 cursor-pointer transition-colors"
                        >
                          {t.useClipAudioAsMasterBtn}
                        </button>
                      )}

                      {onMuteAllClipAudio && mediaItems.some((m) => m.kind === 'video') && (
                        <button
                          type="button"
                          onClick={() => {
                            const allMuted = mediaItems.every(
                              (m) => m.kind !== 'video' || m.clipAudioMuted
                            );
                            onMuteAllClipAudio(!allMuted);
                          }}
                          className="w-full py-1 px-2.5 rounded border border-[#262B38] bg-[#0B0D11] hover:border-amber-500/50 text-[11px] text-gray-300 hover:text-amber-200 cursor-pointer transition-colors"
                        >
                          {mediaItems.every((m) => m.kind !== 'video' || m.clipAudioMuted)
                            ? t.unmuteAllClipAudioBtn
                            : t.muteAllClipAudioBtn}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Transform & Keyframes */}
                <div className="pt-3 border-t border-[#262B38] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                      <Move className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                      <span>{t.clipTransformTitle}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateClip(selectedClip.id, {
                          transform: { ...DEFAULT_CLIP_TRANSFORM },
                        })
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[10px] text-gray-300 hover:text-amber-300 cursor-pointer transition-colors"
                    >
                      <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                      <span>{t.resetTransformBtn}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-gray-400">{t.clipScaleStartLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {clipTransform.scale.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.4}
                        max={2.2}
                        step={0.05}
                        value={clipTransform.scale}
                        onChange={(e) => updateSelectedTransform({ scale: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-gray-400">{t.clipScaleEndLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {clipTransform.endScale.toFixed(2)}×
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.4}
                        max={2.2}
                        step={0.05}
                        value={clipTransform.endScale}
                        onChange={(e) =>
                          updateSelectedTransform({ endScale: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-gray-400">{t.clipOffsetXLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {Math.round(clipTransform.offsetX * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-0.45}
                        max={0.45}
                        step={0.02}
                        value={clipTransform.offsetX}
                        onChange={(e) =>
                          updateSelectedTransform({
                            offsetX: Number(e.target.value),
                            endOffsetX: Number(e.target.value),
                          })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-gray-400">{t.clipOffsetYLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {Math.round(clipTransform.offsetY * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-0.45}
                        max={0.45}
                        step={0.02}
                        value={clipTransform.offsetY}
                        onChange={(e) =>
                          updateSelectedTransform({
                            offsetY: Number(e.target.value),
                            endOffsetY: Number(e.target.value),
                          })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-gray-400">{t.clipRotationLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {clipTransform.rotationDeg}°
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-45}
                        max={45}
                        step={1}
                        value={clipTransform.rotationDeg}
                        onChange={(e) =>
                          updateSelectedTransform({ rotationDeg: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10px]">
                        <span className="text-gray-400">{t.clipOpacityLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {Math.round(clipTransform.opacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={clipTransform.opacity}
                        onChange={(e) =>
                          updateSelectedTransform({ opacity: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-gray-400">{t.clipEasingLabel}</span>
                    <select
                      value={clipTransform.easing}
                      onChange={(e) =>
                        updateSelectedTransform({ easing: e.target.value as KeyframeEasing })
                      }
                      className="rounded bg-[#141821] border border-[#262B38] px-2 py-1 text-[11px] text-gray-100"
                    >
                      <option value="linear">Linear</option>
                      <option value="ease_in_out">Ease In-Out</option>
                      <option value="ease_out">Ease Out</option>
                    </select>
                  </div>
                </div>

                {/* Generator Overlay Directly On This Clip */}
                <div className="pt-3 border-t border-[#262B38] space-y-2.5">
                  <div>
                    <span className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                      <Orbit className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
                      <span>{t.clipOverlayTitle}</span>
                    </span>
                    <p className="text-[10px] text-gray-400 mt-0.5 leading-snug">
                      {t.clipOverlayDesc}
                    </p>
                  </div>

                  <select
                    value={selectedClip.overlayEffect?.effect || 'none'}
                    onChange={(e) => {
                      const nextEff = e.target.value as GeneratorEffectId;
                      onApplyClipOverlay(
                        selectedClip.id,
                        nextEff,
                        selectedClip.overlayEffect?.blend || 'screen',
                        selectedClip.overlayEffect?.opacity ?? 0.68
                      );
                    }}
                    aria-label={t.clipOverlayTitle}
                    className="w-full rounded-md bg-[#141821] border border-[#262B38] px-2.5 py-1.5 text-xs text-gray-100 focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="none">{t.clipOverlayNone}</option>
                    {GENERATOR_EFFECTS.filter((g) => g.id !== 'none').map((g) => (
                      <option key={g.id} value={g.id}>
                        {lang === 'ru' ? g.nameRu : g.nameEn}
                      </option>
                    ))}
                  </select>

                  {selectedClip.overlayEffect && (
                    <div className="rounded-lg border border-cyan-500/35 bg-[#111722] p-2.5 space-y-2.5">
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
                            onClick={() =>
                              onUpdateClip(selectedClip.id, {
                                overlayEffect: { ...selectedClip.overlayEffect!, blend: b.id },
                              })
                            }
                            className={`py-1 px-1 rounded border text-[10px] font-medium cursor-pointer truncate ${
                              selectedClip.overlayEffect!.blend === b.id
                                ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                                : 'border-[#262B38] bg-[#0E1016] text-gray-300'
                            }`}
                          >
                            {b.label}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-0.5">
                        <div className="flex justify-between text-[10px]">
                          <span className="text-gray-300">{t.overlayOpacityLabel}</span>
                          <span className="font-mono tabular-nums text-cyan-200">
                            {Math.round(selectedClip.overlayEffect.opacity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.1}
                          max={1.0}
                          step={0.05}
                          value={selectedClip.overlayEffect.opacity}
                          onChange={(e) =>
                            onUpdateClip(selectedClip.id, {
                              overlayEffect: {
                                ...selectedClip.overlayEffect!,
                                opacity: Number(e.target.value),
                              },
                            })
                          }
                          className="w-full studio-slider"
                        />
                      </div>

                      <div className="space-y-2">
                        <label className="space-y-0.5 block">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.generatorSpeedLabel}</span>
                            <span className="font-mono text-gray-200">
                              {(selectedClip.overlayEffect.params?.speed ?? config.generatorSpeed).toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.2}
                            max={2.5}
                            step={0.05}
                            value={selectedClip.overlayEffect.params?.speed ?? config.generatorSpeed}
                            onChange={(e) => updateClipOverlayParams({ speed: Number(e.target.value) })}
                            className="w-full studio-slider"
                          />
                        </label>
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="text-gray-400 flex items-center gap-1.5">
                              <span
                                className="w-2.5 h-2.5 rounded-full border border-white/25 shrink-0"
                                style={{
                                  backgroundColor: `hsl(${Math.round(normalizeHueDeg(selectedClip.overlayEffect.params?.hueShift ?? config.generatorHueShift))}, 92%, 56%)`,
                                }}
                              />
                              <span>{t.generatorHueShiftLabel}</span>
                            </span>
                            <div className="flex items-center gap-1.5">
                              {Math.round(normalizeHueDeg(selectedClip.overlayEffect.params?.hueShift ?? config.generatorHueShift)) !== 0 && (
                                <button
                                  type="button"
                                  onClick={() => updateClipOverlayParams({ hueShift: 0 })}
                                  className="px-1 rounded border border-[#262B38] text-[9px] font-mono text-gray-400 hover:text-cyan-200 cursor-pointer"
                                >
                                  {t.hueResetBtn}
                                </button>
                              )}
                              <span className="font-mono tabular-nums text-gray-200">
                                {Math.round(normalizeHueDeg(selectedClip.overlayEffect.params?.hueShift ?? config.generatorHueShift))}°
                              </span>
                            </div>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={360}
                            step={1}
                            value={Math.round(normalizeHueDeg(selectedClip.overlayEffect.params?.hueShift ?? config.generatorHueShift))}
                            onChange={(e) => updateClipOverlayParams({ hueShift: Number(e.target.value) })}
                            className="w-full studio-hue-slider"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => onMoveClipOverlayToFxTrack(selectedClip.id)}
                          className="py-1 px-2 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[10px] font-medium text-cyan-200 cursor-pointer truncate"
                        >
                          {t.fxAddFromGlobalBtn}
                        </button>
                        <button
                          type="button"
                          onClick={() => onApplyClipOverlay(selectedClip.id, 'none')}
                          className="py-1 px-2 rounded border border-[#262B38] bg-[#0E1016] hover:border-rose-500/50 text-[10px] font-medium text-gray-400 hover:text-rose-300 cursor-pointer truncate"
                        >
                          {t.clipOverlayNone}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Outgoing Transition */}
                {mediaItems.length > 1 && (
                  <div className="space-y-2 pt-3 border-t border-[#262B38]">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="space-y-1">
                        <span className="text-[10px] text-gray-400 block">
                          {t.clipTransitionLabel}
                        </span>
                        <select
                          value={selectedClip.transitionOut}
                          onChange={(e) =>
                            onSetClipTransition(
                              selectedClip.id,
                              e.target.value as SlideTransitionType,
                              false
                            )
                          }
                          className="w-full rounded bg-[#141821] border border-[#262B38] px-2 py-1 text-[11px] text-gray-100"
                        >
                          <option value="crossfade">{t.transitionCrossfade}</option>
                          <option value="zoom_cross">{t.transitionZoomCross}</option>
                          <option value="wipe_right">{t.transitionWipeRight}</option>
                          <option value="dip_black">{t.transitionDipBlack}</option>
                          <option value="slide">{t.transitionSlide}</option>
                          <option value="cut">{t.transitionCut}</option>
                        </select>
                      </div>

                      <label className="space-y-1 block">
                        <span className="text-[10px] text-gray-400 block">
                          {t.clipTransDurationLabel}
                        </span>
                        <NumericDraftInput
                          value={selectedClip.transitionDurationSec}
                          min={0.1}
                          max={2.5}
                          step={0.1}
                          decimals={1}
                          ariaLabel={t.clipTransDurationLabel}
                          onCommit={(v) =>
                            onUpdateClip(selectedClip.id, {
                              transitionDurationSec: Number(v.toFixed(1)),
                            })
                          }
                          className="w-full rounded bg-[#141821] border border-[#262B38] px-2 py-1 text-xs font-mono tabular-nums text-gray-100"
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onSetClipTransition(selectedClip.id, selectedClip.transitionOut, true)
                      }
                      className="w-full py-1 px-2.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/50 text-[10px] font-medium text-gray-300 hover:text-amber-300 cursor-pointer"
                    >
                      {t.applyTransToAllBtn}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-[#262B38] bg-[#141821]/60 p-6 text-center space-y-2">
                <SlidersHorizontal className="w-6 h-6 text-amber-400/70 mx-auto" aria-hidden="true" />
                <p className="text-xs text-gray-400 leading-relaxed">{t.noClipSelectedHint}</p>
              </div>
            )}

            {/* Quick Cinema & Film Looks right inside Clip Inspector */}
            <div className="space-y-2 pt-3 border-t border-[#262B38]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                  <Film className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>{t.cinemaPresetsTitle}</span>
                </span>
                <button
                  type="button"
                  onClick={() => onChangeTab('effects')}
                  className="text-[10px] font-medium text-amber-400 hover:text-amber-300 cursor-pointer whitespace-nowrap"
                >
                  {t.cinemaOpenFullGradingBtn}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {STUDIO_CINEMA_PRESETS.map((preset) => {
                  const isActive = isCinemaPresetActive(preset.patch);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onApplyMoodPreset(preset.patch)}
                      title={lang === 'ru' ? preset.descRu : preset.descEn}
                      className={`px-2 py-1.5 rounded-md border text-left transition-colors cursor-pointer flex items-center gap-1.5 ${
                        isActive
                          ? 'border-amber-500/80 bg-amber-500/15 text-amber-200'
                          : 'border-[#262B38] bg-[#141821] hover:border-amber-500/50 text-gray-200'
                      }`}
                    >
                      <span
                        className="w-3 h-3 rounded-full shrink-0 border border-white/25"
                        style={{
                          background: `linear-gradient(135deg, ${preset.swatch[0]}, ${preset.swatch[1]})`,
                        }}
                      />
                      <span className="text-[11px] font-medium truncate">
                        {lang === 'ru' ? preset.nameRu : preset.nameEn}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
  );
}
