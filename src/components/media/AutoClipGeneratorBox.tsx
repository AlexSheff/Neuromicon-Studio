import { Calendar, Shuffle, SlidersHorizontal, Sparkles } from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import { AudioTrackState, MediaBinItem, StudioConfig, SyncAnalysisMode, VisualMediaState } from '../../types/studio';
import {
  AUTO_CLIP_PRESETS,
  AutoClipGenerateConfig,
  AutoClipMediaPriority,
  AutoClipMode,
  AutoClipMotionLevel,
  AutoClipPresetId,
  AutoClipRhythm,
  AutoClipTargetMode,
  AutoClipTransitionStyle,
  getDefaultBoundsForAutoClipRhythm,
  MusicalSectionType,
  TrackStructureAnalysis,
} from '../../utils/audioAnalyzer';
import { AutoClipSourceOrder } from '../../utils/autoClipPresets';
import { getMediaSortTimestamp } from '../../utils/mediaDate';

interface AutoClipGeneratorBoxProps {
  t: ReturnType<typeof tFor>;
  audio: AudioTrackState | null;
  mediaBin: MediaBinItem[];
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  songStructure: TrackStructureAnalysis | null;
  currentTime: number;
  activeDisplayBpm: number;
  autoClipCfg: AutoClipGenerateConfig;
  setAutoClipCfg: React.Dispatch<React.SetStateAction<AutoClipGenerateConfig>>;
  autoSettingsOpen: boolean;
  setAutoSettingsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  variationTake: number;
  isTimelineFullMusic: boolean;
  applyAutoClipPreset: (presetId: AutoClipPresetId) => void;
  handleTriggerAutoClipGenerate: () => void;
  presetLabel: (id: AutoClipPresetId) => string;
  sectionLabel: (secType: MusicalSectionType) => string;
  sectionColorClass: (secType: MusicalSectionType) => string;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onSeekAbsolute?: (sec: number) => void;
  freshImagesRemaining?: number;
  freshImagesTotal?: number;
  nearDuplicateCount?: number;
  onResetAutoClipCycle?: () => void;
}

export function AutoClipGeneratorBox({
  t,
  audio,
  mediaBin,
  mediaItems,
  config,
  songStructure,
  currentTime,
  activeDisplayBpm,
  autoClipCfg,
  setAutoClipCfg,
  autoSettingsOpen,
  setAutoSettingsOpen,
  variationTake,
  isTimelineFullMusic,
  applyAutoClipPreset,
  handleTriggerAutoClipGenerate,
  presetLabel,
  sectionLabel,
  sectionColorClass,
  onUpdateConfig,
  onSeekAbsolute,
  freshImagesRemaining,
  freshImagesTotal,
  nearDuplicateCount = 0,
  onResetAutoClipCycle,
}: AutoClipGeneratorBoxProps) {
  const sourceOrder: AutoClipSourceOrder = autoClipCfg.sourceOrder ?? 'library';
  const isChronoOrder = sourceOrder === 'date_asc' || sourceOrder === 'date_desc';
  const activeItems = mediaBin.filter((b) => b.roleTag !== 'hide');
  const activeMediaCount = activeItems.length;
  const activePhotosCount = activeItems.filter((b) => b.kind === 'image').length;
  const activeVideosCount = activeItems.filter((b) => b.kind === 'video').length;
  const hasPhotos = activePhotosCount > 0;
  const hasMixedMedia = activePhotosCount > 0 && activeVideosCount > 0;
  const analyzedCount = activeItems.filter((b) => Boolean(b.visualAnalysis)).length;
  const datedMediaCount = activeItems.filter(
    (b) => getMediaSortTimestamp(b) !== undefined
  ).length;
  const maxPhotoSecVal = Math.max(0.6, Math.min(6.0, autoClipCfg.maxPhotoSec ?? 2.4));
  const hasFreshTracker =
    typeof freshImagesTotal === 'number' &&
    freshImagesTotal > 0 &&
    typeof freshImagesRemaining === 'number';
  const hasStartedCycle = hasFreshTracker && freshImagesRemaining < freshImagesTotal;
  const isChronoPresetActive =
    autoClipCfg.presetId === 'story_order' ||
    (isChronoOrder && autoClipCfg.mode === 'auto_rhythm');
  return (
    <div className="rounded-lg border border-amber-500/35 bg-[#151A25] p-2.5 space-y-2 mt-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
                          <Shuffle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{t.binAutoClipTitle}</span>
                          {audio && activeDisplayBpm > 0 && (
                            <span className="px-1 py-0.2 rounded bg-[#0B0D11] border border-[#262B38] text-[9.5px] font-mono text-cyan-300 shrink-0">
                              {activeDisplayBpm} BPM
                            </span>
                          )}
                        </h3>
                        <p className="text-[10px] text-gray-400 leading-snug mt-0.5">
                          {sourceOrder === 'date_asc'
                            ? autoClipCfg.mode === 'sequential'
                              ? t.autoClipModeHintDateAsc
                              : t.autoClipModeHintDateAscRhythm
                            : sourceOrder === 'date_desc'
                              ? autoClipCfg.mode === 'sequential'
                                ? t.autoClipModeHintDateDesc
                                : t.autoClipModeHintDateDescRhythm
                              : autoClipCfg.mode === 'auto_rhythm'
                                ? t.autoClipModeHintAuto
                                : autoClipCfg.mode === 'sequential'
                                  ? t.autoClipModeHintSeq
                                  : t.autoClipModeHintRandom}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAutoSettingsOpen((v) => !v)}
                        title={t.autoClipSettingsToggle}
                        aria-expanded={autoSettingsOpen}
                        className={`p-1 rounded border text-[10px] cursor-pointer shrink-0 transition-colors ${
                          autoSettingsOpen
                            ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                            : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:text-gray-200 hover:border-gray-500'
                        }`}
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    {/* Detected Musical Composition Bar (clickable to seek) */}
                    {songStructure && songStructure.segments.length > 0 && audio && (
                      <div className="space-y-1 rounded border border-[#262B38] bg-[#0B0D11]/80 px-2 py-1.5">
                        <div className="flex items-center justify-between text-[9.5px] text-gray-400">
                          <span>{t.songStructureTitle}</span>
                          <span className="text-[9px] text-gray-500">
                            {t.songStructureSeekHint} ·{' '}
                            <span className="font-mono">{songStructure.segments.length}</span>
                          </span>
                        </div>
                        <div className="flex h-2.5 w-full rounded overflow-hidden bg-[#141821] gap-[1px]">
                          {(() => {
                            const totalSpan = Math.max(
                              0.5,
                              songStructure.segments[songStructure.segments.length - 1].endSec -
                                songStructure.segments[0].startSec
                            );
                            const localNow = Math.max(0, currentTime - (config.trimStart || 0));
                            return songStructure.segments.map((seg, sIdx) => {
                              const pct = Math.max(
                                2,
                                ((seg.endSec - seg.startSec) / totalSpan) * 100
                              );
                              const isCurrentSeg =
                                localNow >= seg.startSec && localNow < seg.endSec;
                              return (
                                <button
                                  key={`${seg.type}-${sIdx}`}
                                  type="button"
                                  onClick={() =>
                                    onSeekAbsolute?.(Math.max(0, (config.trimStart || 0) + seg.startSec))
                                  }
                                  style={{ width: `${pct}%` }}
                                  title={`${sectionLabel(seg.type)} (${seg.startSec.toFixed(1)}s–${seg.endSec.toFixed(1)}s)`}
                                  className={`h-full ${sectionColorClass(seg.type)} transition-opacity cursor-pointer ${
                                    isCurrentSeg
                                      ? 'opacity-100 ring-1 ring-inset ring-white/80'
                                      : 'opacity-80 hover:opacity-100'
                                  }`}
                                />
                              );
                            });
                          })()}
                        </div>
                        <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-gray-400">
                          {Array.from(new Set(songStructure.segments.map((s) => s.type))).map(
                            (secType) => (
                              <span key={secType} className="inline-flex items-center gap-1">
                                <span
                                  className={`w-2 h-2 rounded-xs ${sectionColorClass(secType)}`}
                                />
                                {sectionLabel(secType)}
                              </span>
                            )
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 pt-1 border-t border-[#262B38]/70 text-[9px] text-gray-400 font-mono">
                          <span className="text-amber-300/90">
                            {songStructure.dropImpactBeats.length} {t.songAnalysisDropsLabel}
                          </span>
                          {songStructure.dynamicContrast !== undefined && (
                            <span className="text-cyan-300/90">
                              {t.songAnalysisContrastLabel}: {Math.round(songStructure.dynamicContrast * 100)}%
                            </span>
                          )}
                          {songStructure.tempoStability !== undefined && (
                            <span className="text-emerald-300/90">
                              {t.songAnalysisStabilityLabel}: {Math.round(songStructure.tempoStability * 100)}%
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Prominent Chronological Music Video Preset Card */}
                    <button
                      type="button"
                      onClick={() => applyAutoClipPreset('story_order')}
                      className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors cursor-pointer flex items-start gap-2 ${
                        isChronoPresetActive
                          ? 'border-cyan-400/90 bg-cyan-500/18 text-cyan-100'
                          : 'border-cyan-500/35 bg-[#0E1620] text-gray-200 hover:border-cyan-400/70 hover:bg-cyan-500/10'
                      }`}
                    >
                      <Calendar className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold truncate">
                            {t.autoClipChronoFeaturedTitle}
                          </span>
                          {datedMediaCount > 0 && (
                            <span className="font-mono text-[9px] px-1 rounded bg-[#0B0D11]/80 border border-cyan-500/35 text-cyan-300 shrink-0">
                              {datedMediaCount}/{activeMediaCount}
                            </span>
                          )}
                        </div>
                        <p className="text-[9.5px] text-cyan-200/75 leading-snug mt-0.5">
                          {t.autoClipChronoFeaturedDesc}
                        </p>
                      </div>
                    </button>

                    {/* Quick Auto-Clip Presets */}
                    <div className="space-y-1">
                      <span className="text-[9.5px] uppercase tracking-wider text-gray-500 font-medium block">
                        {t.autoClipPresetsLabel}
                      </span>
                      <div className="grid grid-cols-4 gap-1">
                        {AUTO_CLIP_PRESETS.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyAutoClipPreset(preset.id)}
                            className={`py-1 px-1 rounded border text-[9.5px] font-medium cursor-pointer truncate transition-colors ${
                              autoClipCfg.presetId === preset.id
                                ? preset.id === 'story_order'
                                  ? 'border-cyan-400/90 bg-cyan-500/20 text-cyan-200'
                                  : 'border-amber-400/90 bg-amber-500/20 text-amber-200'
                                : 'border-[#262B38] bg-[#0E1016] text-gray-300 hover:border-gray-500'
                            }`}
                          >
                            {presetLabel(preset.id)}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 3 Auto-Creation Modes */}
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'auto_rhythm', label: t.autoClipModeAutoRhythm },
                          { id: 'sequential', label: t.autoClipModeSequential },
                          { id: 'random', label: t.autoClipModeRandom },
                        ] as { id: AutoClipMode; label: string }[]
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setAutoClipCfg((prev) => {
                              const prevOrd = prev.sourceOrder ?? 'library';
                              const keepChrono =
                                m.id !== 'random' &&
                                (prevOrd === 'date_asc' || prevOrd === 'date_desc');
                              return {
                                ...prev,
                                mode: m.id,
                                editorialProfile: undefined,
                                sourceOrder: m.id === 'random' ? 'library' : prevOrd,
                                shuffleOrder:
                                  m.id === 'random' ? true : m.id === 'sequential' || keepChrono ? false : true,
                                presetId: undefined,
                              };
                            })
                          }
                          className={`py-1 px-1 rounded border text-[10px] font-semibold cursor-pointer truncate ${
                            autoClipCfg.mode === m.id
                              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                              : 'border-[#262B38] bg-[#0E1016] text-gray-300 hover:border-gray-500'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    {/* Explicit Clip Order: Library vs Creation Time (chronological) */}
                    <div className="space-y-1 rounded border border-[#262B38] bg-[#0E1016]/80 px-2 py-1.5">
                      <div className="flex items-center justify-between gap-2 text-[9.5px]">
                        <span className="text-gray-400 inline-flex items-center gap-1 font-medium">
                          <Calendar className="w-3 h-3 text-cyan-400 shrink-0" aria-hidden="true" />
                          {t.autoClipOrderLabel}
                        </span>
                        {activeMediaCount > 0 && (
                          <span className="font-mono text-[9px] text-gray-400">
                            {datedMediaCount}/{activeMediaCount} {t.autoClipOrderDatedCount}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: 'library', label: t.autoClipOrderLibrary },
                            { id: 'date_asc', label: t.autoClipOrderDateAsc },
                            { id: 'date_desc', label: t.autoClipOrderDateDesc },
                          ] as { id: AutoClipSourceOrder; label: string }[]
                        ).map((ord) => (
                          <button
                            key={ord.id}
                            type="button"
                            onClick={() =>
                              setAutoClipCfg((prev) => ({
                                ...prev,
                                sourceOrder: ord.id,
                                mode:
                                  ord.id === 'library'
                                    ? prev.mode
                                    : prev.mode === 'random'
                                      ? 'auto_rhythm'
                                      : prev.mode,
                                shuffleOrder:
                                  ord.id === 'library'
                                    ? prev.mode !== 'sequential'
                                    : false,
                                presetId: undefined,
                              }))
                            }
                            className={`py-1 px-1 rounded border text-[9.5px] font-medium cursor-pointer truncate transition-colors ${
                              sourceOrder === ord.id
                                ? ord.id === 'library'
                                  ? 'border-gray-500 bg-[#1A202D] text-gray-100'
                                  : 'border-cyan-400/90 bg-cyan-500/20 text-cyan-200'
                                : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                            }`}
                          >
                            {ord.label}
                          </button>
                        ))}
                      </div>
                      {isChronoOrder && activeMediaCount > 0 && datedMediaCount === 0 && (
                        <p className="text-[9.5px] text-amber-300/85 leading-snug">
                          {t.autoClipOrderNoDatesHint}
                        </p>
                      )}
                    </div>

                    {/* Melody-Driven Photo vs Video Controls (always visible when relevant) */}
                    {(hasMixedMedia || hasPhotos) && (
                      <div className="space-y-1.5 rounded border border-[#262B38] bg-[#0E1016]/80 px-2 py-1.5">
                        {hasMixedMedia && (
                          <div className="space-y-1">
                            <span className="text-[9.5px] text-gray-400 block font-medium">
                              {t.autoClipMediaMixLabel}
                            </span>
                            <div className="grid grid-cols-3 gap-1">
                              {(
                                [
                                  { id: 'auto', label: t.autoClipMixAuto },
                                  { id: 'video_first', label: t.autoClipMixVideoFirst },
                                  { id: 'photo_beats', label: t.autoClipMixPhotoBeats },
                                ] as { id: AutoClipMediaPriority; label: string }[]
                              ).map((mp) => (
                                <button
                                  key={mp.id}
                                  type="button"
                                  onClick={() =>
                                    setAutoClipCfg((prev) => ({
                                      ...prev,
                                      mediaPriority: mp.id,
                                      presetId: undefined,
                                    }))
                                  }
                                  className={`py-1 px-1 rounded border text-[9.5px] font-medium cursor-pointer truncate transition-colors ${
                                    (autoClipCfg.mediaPriority ?? 'auto') === mp.id
                                      ? 'border-emerald-500/80 bg-emerald-500/15 text-emerald-200'
                                      : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                                  }`}
                                >
                                  {mp.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                        {hasPhotos && (
                          <label className="block space-y-0.5">
                            <div className="flex justify-between text-[9.5px] text-gray-400">
                              <span>{t.autoClipMaxPhotoLabel}</span>
                              <span className="font-mono text-amber-200">
                                {maxPhotoSecVal.toFixed(1)}s
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.6}
                              max={6.0}
                              step={0.2}
                              value={maxPhotoSecVal}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setAutoClipCfg((prev) => ({
                                  ...prev,
                                  maxPhotoSec: val,
                                  presetId: undefined,
                                }));
                              }}
                              className="w-full studio-slider"
                            />
                            {hasMixedMedia && (
                              <span className="text-[9px] text-gray-500 leading-snug block">
                                {t.autoClipMaxPhotoHint}
                              </span>
                            )}
                          </label>
                        )}
                      </div>
                    )}

                    {/* Optional Timeline Slice Shuffle Toggle (Sequential vs Shuffled on Timeline) */}
                    <label
                      className={`flex items-center justify-between text-[10px] cursor-pointer px-0.5 pt-0.5 ${
                        isChronoOrder ? 'text-gray-500' : 'text-gray-300'
                      }`}
                    >
                      <span>{t.autoClipShuffleOrderLabel}</span>
                      <input
                        type="checkbox"
                        checked={isChronoOrder ? false : autoClipCfg.shuffleOrder}
                        onChange={(e) =>
                          setAutoClipCfg((prev) => ({
                            ...prev,
                            shuffleOrder: e.target.checked,
                            sourceOrder: e.target.checked ? 'library' : prev.sourceOrder ?? 'library',
                            presetId: undefined,
                          }))
                        }
                        className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                      />
                    </label>

                    {/* Pacing Options */}
                    <div className="grid grid-cols-5 gap-1">
                      {(
                        [
                          { id: 'auto', label: t.autoClipPaceAuto },
                          { id: 'smooth', label: t.autoClipPaceSmooth },
                          { id: 'beats_2', label: t.autoClipPace2Beats },
                          { id: 'beats_4', label: t.autoClipPace4Beats },
                          { id: 'beats_1', label: t.autoClipPace1Beat },
                        ] as { id: AutoClipRhythm; label: string }[]
                      ).map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => {
                            const nextBounds = getDefaultBoundsForAutoClipRhythm(r.id);
                            setAutoClipCfg((prev) => ({
                              ...prev,
                              rhythm: r.id,
                              minClipSec: nextBounds.minClipSec,
                              maxClipSec: nextBounds.maxClipSec,
                              presetId: undefined,
                            }));
                          }}
                          className={`py-1 px-0.5 rounded border text-[9.5px] font-medium cursor-pointer truncate ${
                            autoClipCfg.rhythm === r.id
                              ? 'border-cyan-500/80 bg-cyan-500/15 text-cyan-200'
                              : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:border-gray-500'
                          }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>

                    {/* Target Mode: Replace vs Append (prevents overwriting / squeezing existing timeline edits) */}
                    {mediaItems.length > 0 && (
                      <div className="grid grid-cols-2 gap-1">
                        {(
                          [
                            { id: 'replace', label: t.autoClipTargetReplace },
                            { id: 'append', label: t.autoClipTargetAppend },
                          ] as { id: AutoClipTargetMode; label: string }[]
                        ).map((tm) => (
                          <button
                            key={tm.id}
                            type="button"
                            onClick={() =>
                              setAutoClipCfg((prev) => ({ ...prev, targetMode: tm.id }))
                            }
                            className={`py-1 px-1.5 rounded border text-[10px] font-medium cursor-pointer truncate ${
                              autoClipCfg.targetMode === tm.id
                                ? 'border-emerald-500/80 bg-emerald-500/15 text-emerald-200'
                                : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:border-gray-500'
                            }`}
                          >
                            {tm.label}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Expandable Fine Settings */}
                    {autoSettingsOpen && (
                      <div className="rounded-md border border-[#262B38] bg-[#0E1016] p-2 space-y-2">
                        {/* Transition Style */}
                        <div className="space-y-1">
                          <span className="text-[10px] text-gray-400 block">
                            {t.autoClipTransLabel}
                          </span>
                          <div className="grid grid-cols-4 gap-1">
                            {(
                              [
                                { id: 'musical', label: t.autoClipTransMusical },
                                { id: 'dissolve', label: t.autoClipTransDissolve },
                                { id: 'cuts_only', label: t.autoClipTransCutsOnly },
                                { id: 'punchy', label: t.autoClipTransPunchy },
                              ] as { id: AutoClipTransitionStyle; label: string }[]
                            ).map((tr) => (
                              <button
                                key={tr.id}
                                type="button"
                                onClick={() =>
                                  setAutoClipCfg((prev) => ({
                                    ...prev,
                                    transitionStyle: tr.id,
                                    presetId: undefined,
                                  }))
                                }
                                className={`py-1 px-1 rounded border text-[9.5px] cursor-pointer truncate ${
                                  autoClipCfg.transitionStyle === tr.id
                                    ? 'border-amber-400/80 bg-amber-500/15 text-amber-200'
                                    : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                                }`}
                              >
                                {tr.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Motion Level */}
                        <div className="space-y-1">
                          <span className="text-[10px] text-gray-400 block">
                            {t.autoClipMotionLabel}
                          </span>
                          <div className="grid grid-cols-3 gap-1">
                            {(
                              [
                                { id: 'off', label: t.autoClipMotionOff },
                                { id: 'gentle', label: t.autoClipMotionGentle },
                                { id: 'dynamic', label: t.autoClipMotionDynamic },
                              ] as { id: AutoClipMotionLevel; label: string }[]
                            ).map((ml) => (
                              <button
                                key={ml.id}
                                type="button"
                                onClick={() =>
                                  setAutoClipCfg((prev) => ({
                                    ...prev,
                                    motionLevel: ml.id,
                                    presetId: undefined,
                                  }))
                                }
                                className={`py-1 px-1 rounded border text-[9.5px] cursor-pointer truncate ${
                                  autoClipCfg.motionLevel === ml.id
                                    ? 'border-cyan-500/80 bg-cyan-500/15 text-cyan-200'
                                    : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                                }`}
                              >
                                {ml.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Media Mix Priority (shown here only if not already shown above for mixed libraries) */}
                        {!hasMixedMedia && (
                          <div className="space-y-1">
                            <span className="text-[10px] text-gray-400 block">
                              {t.autoClipMediaMixLabel}
                            </span>
                            <div className="grid grid-cols-3 gap-1">
                              {(
                                [
                                  { id: 'auto', label: t.autoClipMixAuto },
                                  { id: 'video_first', label: t.autoClipMixVideoFirst },
                                  { id: 'photo_beats', label: t.autoClipMixPhotoBeats },
                                ] as { id: AutoClipMediaPriority; label: string }[]
                              ).map((mp) => (
                                <button
                                  key={mp.id}
                                  type="button"
                                  onClick={() =>
                                    setAutoClipCfg((prev) => ({
                                      ...prev,
                                      mediaPriority: mp.id,
                                    }))
                                  }
                                  className={`py-1 px-1 rounded border text-[9.5px] cursor-pointer truncate ${
                                    (autoClipCfg.mediaPriority ?? 'auto') === mp.id
                                      ? 'border-emerald-500/80 bg-emerald-500/15 text-emerald-200'
                                      : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                                  }`}
                                >
                                  {mp.label}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Min & Max Clip Duration Sliders */}
                        <div className="grid grid-cols-2 gap-2">
                          <label className="block space-y-0.5">
                            <div className="flex justify-between text-[9.5px] text-gray-400">
                              <span>{t.autoClipMinDurLabel}</span>
                              <span className="font-mono text-gray-200">
                                {autoClipCfg.minClipSec.toFixed(1)}s
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.5}
                              max={8.0}
                              step={0.5}
                              value={Math.min(8.0, autoClipCfg.minClipSec)}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setAutoClipCfg((prev) => ({
                                  ...prev,
                                  minClipSec: val,
                                  maxClipSec: Math.max(prev.maxClipSec, Number((val + 0.5).toFixed(1))),
                                  presetId: undefined,
                                }));
                              }}
                              className="w-full studio-slider"
                            />
                          </label>
                          <label className="block space-y-0.5">
                            <div className="flex justify-between text-[9.5px] text-gray-400">
                              <span>{t.autoClipMaxDurLabel}</span>
                              <span className="font-mono text-gray-200">
                                {autoClipCfg.maxClipSec.toFixed(1)}s
                              </span>
                            </div>
                            <input
                              type="range"
                              min={2.0}
                              max={24.0}
                              step={0.5}
                              value={Math.min(24.0, autoClipCfg.maxClipSec)}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setAutoClipCfg((prev) => ({
                                  ...prev,
                                  maxClipSec: val,
                                  minClipSec: Math.min(prev.minClipSec, Number((val - 0.5).toFixed(1))),
                                  presetId: undefined,
                                }));
                              }}
                              className="w-full studio-slider"
                            />
                          </label>
                        </div>

                        {/* Duration Span Limit */}
                        <div className="space-y-1">
                          <span className="text-[10px] text-gray-400 block">
                            {t.autoClipSpanLabel}
                          </span>
                          <div className="grid grid-cols-4 gap-1">
                            {(
                              [
                                { val: null, label: t.autoClipSpanFull },
                                { val: 15, label: '15s' },
                                { val: 30, label: '30s' },
                                { val: 60, label: '60s' },
                              ] as { val: number | null; label: string }[]
                            ).map((sp) => (
                              <button
                                key={String(sp.val)}
                                type="button"
                                onClick={() =>
                                  setAutoClipCfg((prev) => ({ ...prev, targetDurationSec: sp.val }))
                                }
                                className={`py-1 px-1 rounded border text-[9.5px] cursor-pointer truncate ${
                                  autoClipCfg.targetDurationSec === sp.val
                                    ? 'border-amber-400/80 bg-amber-500/15 text-amber-200'
                                    : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                                }`}
                              >
                                {sp.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Sync Analysis Mode & Arrangement Dynamics */}
                        <div className="space-y-1.5 pt-0.5 border-t border-[#262B38]/60">
                          <span className="text-[10px] text-gray-400 block">
                            {t.syncAnalysisModeLabel}
                          </span>
                          <div className="grid grid-cols-2 gap-1">
                            {(
                              [
                                {
                                  id: 'energy_arrangement',
                                  label: t.syncModeEnergyArrangement,
                                },
                                { id: 'grid_only', label: t.syncModeGridOnly },
                              ] as { id: SyncAnalysisMode; label: string }[]
                            ).map((sm) => {
                              const currentMode =
                                autoClipCfg.syncAnalysisMode ??
                                config.syncAnalysisMode ??
                                'energy_arrangement';
                              return (
                                <button
                                  key={sm.id}
                                  type="button"
                                  onClick={() => {
                                    setAutoClipCfg((prev) => ({
                                      ...prev,
                                      syncAnalysisMode: sm.id,
                                    }));
                                    onUpdateConfig({ syncAnalysisMode: sm.id });
                                  }}
                                  className={`py-1 px-1 rounded border text-[9.5px] cursor-pointer truncate ${
                                    currentMode === sm.id
                                      ? 'border-cyan-500/80 bg-cyan-500/15 text-cyan-200'
                                      : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
                                  }`}
                                >
                                  {sm.label}
                                </button>
                              );
                            })}
                          </div>
                          {(autoClipCfg.syncAnalysisMode ??
                            config.syncAnalysisMode ??
                            'energy_arrangement') === 'energy_arrangement' && (
                            <label className="block space-y-0.5">
                              <div className="flex justify-between text-[9.5px] text-gray-400">
                                <span>{t.arrangementDynamicsLabel}</span>
                                <span className="font-mono text-gray-200">
                                  {Math.round(
                                    (autoClipCfg.arrangementDynamics ??
                                      config.arrangementDynamics ??
                                      0.7) * 100
                                  )}
                                  %
                                </span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.05}
                                value={
                                  autoClipCfg.arrangementDynamics ??
                                  config.arrangementDynamics ??
                                  0.7
                                }
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  setAutoClipCfg((prev) => ({
                                    ...prev,
                                    arrangementDynamics: val,
                                  }));
                                  onUpdateConfig({ arrangementDynamics: val });
                                }}
                                className="w-full studio-slider"
                              />
                            </label>
                          )}
                        </div>

                        {/* Beat-Centered Transitions */}
                        <label className="flex items-center justify-between text-[10px] text-gray-300 cursor-pointer pt-0.5">
                          <span>{t.autoClipCenteredTransLabel}</span>
                          <input
                            type="checkbox"
                            checked={
                              autoClipCfg.beatCenteredTransitions ??
                              config.beatCenteredTransitions ??
                              true
                            }
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setAutoClipCfg((prev) => ({
                                ...prev,
                                beatCenteredTransitions: checked,
                              }));
                              onUpdateConfig({ beatCenteredTransitions: checked });
                            }}
                            className="accent-cyan-400 w-3.5 h-3.5 rounded cursor-pointer"
                          />
                        </label>

                        {/* Exclude ±5s Edges */}
                        <label className="flex items-center justify-between text-[10px] text-gray-300 cursor-pointer pt-0.5">
                          <span>{t.autoClipEdgeTrimLabel}</span>
                          <input
                            type="checkbox"
                            checked={(autoClipCfg.excludeEdgeSec ?? 5) > 0}
                            onChange={(e) =>
                              setAutoClipCfg((prev) => ({
                                ...prev,
                                excludeEdgeSec: e.target.checked ? 5 : 0,
                              }))
                            }
                            className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                          />
                        </label>

                        {/* Avoid Back-to-Back Repeat */}
                        <label className="flex items-center justify-between text-[10px] text-gray-300 cursor-pointer pt-0.5">
                          <span>{t.autoClipAvoidRepeatLabel}</span>
                          <input
                            type="checkbox"
                            checked={autoClipCfg.avoidAdjacentRepeat}
                            onChange={(e) =>
                              setAutoClipCfg((prev) => ({
                                ...prev,
                                avoidAdjacentRepeat: e.target.checked,
                              }))
                            }
                            className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                          />
                        </label>

                        {/* Opt-in non-overlapping video slicing (each slice used once only) */}
                        <div className="pt-0.5 space-y-0.5">
                          <label
                            className={`flex items-center justify-between text-[10px] cursor-pointer ${
                              autoClipCfg.allowReuseWhenExhausted ? 'text-gray-500' : 'text-gray-300'
                            }`}
                          >
                            <span>{t.autoClipVideoSliceOnceLabel}</span>
                            <input
                              type="checkbox"
                              disabled={Boolean(autoClipCfg.allowReuseWhenExhausted)}
                              checked={Boolean(autoClipCfg.allowVideoSliceOnce)}
                              onChange={(e) =>
                                setAutoClipCfg((prev) => ({
                                  ...prev,
                                  allowVideoSliceOnce: e.target.checked,
                                }))
                              }
                              className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer disabled:opacity-40"
                            />
                          </label>
                          <p className="text-[9.5px] leading-snug text-gray-500">
                            {t.autoClipVideoSliceOnceHint}
                          </p>
                        </div>

                        {/* Optional Exhaustion Reuse (OFF by default: strict 1x usage per slice/photo) */}
                        <label className="flex items-center justify-between text-[10px] text-gray-300 cursor-pointer pt-0.5">
                          <span>{t.autoClipAllowReuseLabel}</span>
                          <input
                            type="checkbox"
                            checked={Boolean(autoClipCfg.allowReuseWhenExhausted)}
                            onChange={(e) =>
                              setAutoClipCfg((prev) => ({
                                ...prev,
                                allowReuseWhenExhausted: e.target.checked,
                              }))
                            }
                            className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                          />
                        </label>
                      </div>
                    )}

                    {isTimelineFullMusic && autoClipCfg.targetMode === 'append' && (
                      <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 flex items-center justify-between gap-2">
                        <span className="text-[10px] text-amber-200 leading-snug">
                          {t.autoClipFullSwitchHint}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAutoClipCfg((prev) => ({ ...prev, targetMode: 'replace' }))
                          }
                          className="px-2 py-0.5 rounded border border-emerald-500/60 bg-emerald-500/15 hover:bg-emerald-500/25 text-[9.5px] font-semibold text-emerald-200 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {t.autoClipSwitchReplaceBtn}
                        </button>
                      </div>
                    )}

                    {(activeMediaCount > 0 && (analyzedCount > 0 || hasFreshTracker)) && (
                      <div className="rounded border border-[#262B38] bg-[#0B0D11]/80 px-2 py-1.5 space-y-1 text-[9.5px]">
                        {analyzedCount > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-gray-400">
                            <span>{t.mediaAnalysisSummaryLabel}</span>
                            <span className="font-mono text-gray-300">
                              {analyzedCount}/{activeMediaCount} {t.mediaAnalysisAnalyzedShortLabel}
                              {nearDuplicateCount > 0 && (
                                <span className="text-amber-300/90">
                                  {' · '}
                                  {nearDuplicateCount} {t.mediaAnalysisDupShortLabel}
                                </span>
                              )}
                            </span>
                          </div>
                        )}
                        {hasFreshTracker && (
                          <div className="flex items-center justify-between gap-2 text-gray-300">
                            <span>{t.autoClipFreshRemainingLabel}</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className={`font-mono font-semibold ${
                                  freshImagesRemaining > 0 ? 'text-emerald-300' : 'text-amber-300'
                                }`}
                              >
                                {freshImagesRemaining}/{freshImagesTotal}
                              </span>
                              {hasStartedCycle && onResetAutoClipCycle && (
                                <button
                                  type="button"
                                  onClick={onResetAutoClipCycle}
                                  className="px-1.5 py-0.2 rounded border border-[#343B4D] bg-[#141821] hover:border-cyan-400/70 text-[9px] text-cyan-200 cursor-pointer"
                                >
                                  {t.autoClipResetCycleBtn}
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleTriggerAutoClipGenerate}
                      className="w-full py-1.5 px-3 rounded-md border border-amber-500/70 bg-amber-500/18 hover:bg-amber-500/28 text-xs font-semibold text-amber-200 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                      <span>
                        {mediaItems.length > 0 && autoClipCfg.targetMode === 'append'
                          ? t.autoClipAppendBtn
                          : mediaItems.length > 0 && autoClipCfg.targetMode === 'replace' && hasStartedCycle && freshImagesRemaining! > 0
                            ? t.autoClipRegenFreshBtn
                            : isChronoOrder && variationTake <= 1
                              ? t.autoClipCreateChronoBtn
                              : variationTake > 1
                                ? t.autoClipVariantBtn
                                : t.binAutoClipBtn}
                      </span>
                      {variationTake > 1 && (
                        <span className="px-1.5 py-0.2 rounded bg-[#0B0D11]/80 border border-amber-400/45 text-[9.5px] font-mono text-amber-300">
                          {t.autoClipVariantBadge} #{variationTake}
                        </span>
                      )}
                    </button>
                  </div>
  );
}
