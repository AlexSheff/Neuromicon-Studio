import {
  ArrowLeftRight,
  Calendar,
  Layers,
  RotateCcw,
  Scissors,
  Sparkles,
} from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import {
  AudioTrackState,
  BeatSyncMode,
  MediaFramingMode,
  SlideTransitionType,
  SlideshowMode,
  StudioConfig,
  SyncAnalysisMode,
  TrimPresetId,
  VisualMediaState,
} from '../../types/studio';
import { getTimelineSpanSec } from '../../utils/audioAnalyzer';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface MediaTimingTabProps {
  t: ReturnType<typeof tFor>;
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  trackBpm: number;
  maxDur: number;
  trimPresets: { id: TrimPresetId; label: string }[];
  syncWithMotion: boolean;
  setSyncWithMotion: React.Dispatch<React.SetStateAction<boolean>>;
  formatSec: (sec: number) => string;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onReverseClips: () => void;
  onSortClipsByDate?: (direction: 'asc' | 'desc') => void;
  onFitClipsToAudio: () => void;
  onFitTrimToClips: () => void;
  onAutoBeatSyncClips: (
    mode?: BeatSyncMode,
    applyMotionAndTrans?: boolean,
    analysisModeOverride?: SyncAnalysisMode
  ) => void;
  onSelectTrimPreset: (preset: TrimPresetId) => void;
  onPreviewFadeOut: () => void;
  onResetAutosave: () => void;
}

export function MediaTimingTab({
  t,
  audio,
  mediaItems,
  config,
  trackBpm,
  maxDur,
  trimPresets,
  syncWithMotion,
  setSyncWithMotion,
  formatSec,
  onUpdateConfig,
  onReverseClips,
  onSortClipsByDate,
  onFitClipsToAudio,
  onFitTrimToClips,
  onAutoBeatSyncClips,
  onSelectTrimPreset,
  onPreviewFadeOut,
  onResetAutosave,
}: MediaTimingTabProps) {
  return (
          <>
            {/* Framing & Motion */}
            <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-gray-300 font-medium">{t.framingLabel}</span>
                <div className="inline-flex rounded-md bg-[#141821] p-0.5 border border-[#262B38]">
                  {(['cover', 'fit_blur'] as MediaFramingMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => onUpdateConfig({ framingMode: mode })}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                        config.framingMode === mode
                          ? 'bg-[#262B38] text-gray-100'
                          : 'text-gray-400 hover:text-gray-200'
                      }`}
                    >
                      {mode === 'cover' ? t.framingCover : t.framingFitBlur}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between text-xs text-gray-300 cursor-pointer py-0.5">
                <span>{t.kenBurnsLabel}</span>
                <input
                  type="checkbox"
                  checked={config.kenBurnsMotion}
                  onChange={(e) => onUpdateConfig({ kenBurnsMotion: e.target.checked })}
                  className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between text-xs text-gray-300 cursor-pointer py-0.5">
                <span>{t.stabilizeMotionLabel}</span>
                <input
                  type="checkbox"
                  checked={Boolean(config.stabilizeMotion)}
                  onChange={(e) => onUpdateConfig({ stabilizeMotion: e.target.checked })}
                  className="accent-cyan-500 w-4 h-4 rounded cursor-pointer"
                />
              </label>
            </section>

            {/* Timeline Sequencing */}
            <section className="p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-gray-200 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>{t.sequenceSectionTitle}</span>
                </h3>
                {mediaItems.length > 0 && (
                  <span className="text-[11px] font-mono tabular-nums text-gray-400">
                    {t.seqDurationBadge}:{' '}
                    {(audio
                      ? Math.min(
                          Math.max(0.5, config.trimEnd - config.trimStart),
                          getTimelineSpanSec(mediaItems, config)
                        )
                      : getTimelineSpanSec(mediaItems, config)
                    ).toFixed(1)}
                    s
                  </span>
                )}
              </div>

              {mediaItems.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {audio && (
                    <>
                      <button
                        type="button"
                        onClick={() => onAutoBeatSyncClips('fit_track', syncWithMotion)}
                        title={t.autoBeatSyncHint}
                        className="w-full py-1.5 px-2.5 rounded border border-amber-500/60 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-semibold text-amber-300 cursor-pointer flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{t.autoBeatSyncBtn}</span>
                        {trackBpm > 0 && (
                          <span className="font-mono text-[10px] px-1 py-0.2 rounded bg-[#0B0D11]/80 text-amber-200">
                            {trackBpm} {t.detectedBpmLabel}
                          </span>
                        )}
                      </button>
                      <div className="w-full grid grid-cols-3 gap-1">
                        {(
                          [
                            { id: 'beats_2', label: t.beatSync2Beats },
                            { id: 'beats_4', label: t.beatSync4Beats },
                            { id: 'beats_8', label: t.beatSync8Beats },
                          ] as { id: BeatSyncMode; label: string }[]
                        ).map((bm) => (
                          <button
                            key={bm.id}
                            type="button"
                            onClick={() => onAutoBeatSyncClips(bm.id, syncWithMotion)}
                            className="py-1 px-1.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[10px] font-medium text-gray-300 hover:text-amber-300 cursor-pointer truncate"
                          >
                            {bm.label}
                          </button>
                        ))}
                      </div>
                      <label className="w-full flex items-center justify-between text-[11px] text-gray-300 cursor-pointer py-0.5">
                        <span>{t.beatSyncAutoMotion}</span>
                        <input
                          type="checkbox"
                          checked={syncWithMotion}
                          onChange={(e) => setSyncWithMotion(e.target.checked)}
                          className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={onFitClipsToAudio}
                        className="flex-1 py-1 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[11px] font-medium text-amber-400 cursor-pointer whitespace-nowrap"
                      >
                        {t.fitClipsToAudioBtn}
                      </button>
                      <button
                        type="button"
                        onClick={onFitTrimToClips}
                        className="flex-1 py-1 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[11px] font-medium text-gray-300 hover:text-amber-300 cursor-pointer whitespace-nowrap"
                      >
                        {t.fitTrimToClipsBtn}
                      </button>
                    </>
                  )}
                  {mediaItems.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={onReverseClips}
                        className="inline-flex items-center gap-1 py-1 px-2.5 rounded border border-[#262B38] bg-[#141821] hover:border-gray-500 text-[11px] font-medium text-gray-300 cursor-pointer whitespace-nowrap"
                      >
                        <ArrowLeftRight className="w-3 h-3" aria-hidden="true" />
                        <span>{t.reverseClipsBtn}</span>
                      </button>
                      {onSortClipsByDate && (
                        <>
                          <button
                            type="button"
                            onClick={() => onSortClipsByDate('asc')}
                            className="inline-flex items-center gap-1 py-1 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 hover:text-amber-300 text-[11px] font-medium text-gray-300 cursor-pointer whitespace-nowrap"
                          >
                            <Calendar className="w-3 h-3" aria-hidden="true" />
                            <span>{t.timelineSortDateAsc}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onSortClipsByDate('desc')}
                            className="inline-flex items-center gap-1 py-1 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 hover:text-amber-300 text-[11px] font-medium text-gray-300 cursor-pointer whitespace-nowrap"
                          >
                            <Calendar className="w-3 h-3" aria-hidden="true" />
                            <span>{t.timelineSortDateDesc}</span>
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ slideshowMode: 'manual' })}
                  className={`col-span-2 py-1.5 px-2 rounded border text-[11px] font-semibold cursor-pointer truncate ${
                    config.slideshowMode === 'manual'
                      ? 'border-amber-500/80 bg-amber-500/15 text-amber-300'
                      : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                  }`}
                >
                  {t.slideshowManual}
                </button>
                {(
                  [
                    { id: 'custom_durations', label: t.slideshowCustom },
                    { id: 'even', label: t.slideshowEven },
                    { id: 'fixed', label: t.slideshowFixed },
                    { id: 'beat_cut', label: t.slideshowBeatCut },
                  ] as { id: SlideshowMode; label: string }[]
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onUpdateConfig({ slideshowMode: m.id })}
                    className={`py-1.5 px-2 rounded border text-[11px] font-medium cursor-pointer truncate ${
                      config.slideshowMode === m.id
                        ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                        : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {config.slideshowMode === 'manual' && (
                <p className="text-[10.5px] text-amber-200/80 leading-snug bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1.5">
                  {t.manualModeHint}
                </p>
              )}

              {config.slideshowMode === 'fixed' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-gray-400">{t.slideIntervalLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.slideDurationSec.toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={15}
                    step={0.5}
                    value={config.slideDurationSec}
                    onChange={(e) => onUpdateConfig({ slideDurationSec: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>
              )}

              {config.slideshowMode === 'beat_cut' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-gray-400">{t.minBeatHoldLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.minBeatCutSec.toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.8}
                    max={6}
                    step={0.2}
                    value={config.minBeatCutSec}
                    onChange={(e) => onUpdateConfig({ minBeatCutSec: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>
              )}

              {config.slideshowMode !== 'custom_durations' && config.slideshowMode !== 'manual' && (
                <>
                  <div className="space-y-1.5">
                    <span className="text-[11px] text-gray-400 block">{t.transitionTypeLabel}</span>
                    <div className="grid grid-cols-2 gap-1">
                      {(
                        [
                          { id: 'crossfade', label: t.transitionCrossfade },
                          { id: 'zoom_cross', label: t.transitionZoomCross },
                          { id: 'wipe_right', label: t.transitionWipeRight },
                          { id: 'dip_black', label: t.transitionDipBlack },
                          { id: 'slide', label: t.transitionSlide },
                          { id: 'cut', label: t.transitionCut },
                        ] as { id: SlideTransitionType; label: string }[]
                      ).map((tr) => (
                        <button
                          key={tr.id}
                          type="button"
                          onClick={() => onUpdateConfig({ transitionType: tr.id })}
                          className={`py-1.5 px-2 rounded border text-[11px] font-medium cursor-pointer truncate ${
                            config.transitionType === tr.id
                              ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                          }`}
                        >
                          {tr.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {config.transitionType !== 'cut' && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-gray-400">{t.transitionDurationLabel}</span>
                        <span className="font-mono tabular-nums text-gray-200">
                          {config.transitionDurationSec.toFixed(2)}s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.15}
                        max={2.0}
                        step={0.05}
                        value={config.transitionDurationSec}
                        onChange={(e) =>
                          onUpdateConfig({ transitionDurationSec: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                  )}
                </>
              )}
            </section>

            {/* Auto-Trim & Fade Out */}
            <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-gray-100 flex items-center gap-1.5">
                  <Scissors className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>{t.trimSectionTitle}</span>
                </h2>
                {audio && (
                  <span className="text-[11px] font-mono tabular-nums text-gray-400">
                    {formatSec(Math.max(0, config.trimEnd - config.trimStart))}
                  </span>
                )}
              </div>

              {audio && (
                <>
                  <div className="grid grid-cols-3 gap-1">
                    {trimPresets.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => onSelectTrimPreset(p.id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap truncate ${
                          config.trimPreset === p.id
                            ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                            : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <label className="block space-y-1">
                      <span className="text-[11px] text-gray-400 block">{t.trimStartLabel}</span>
                      <NumericDraftInput
                        value={config.trimStart}
                        min={0}
                        max={Math.max(0, config.trimEnd - 1)}
                        step={0.5}
                        decimals={1}
                        onCommit={(val) =>
                          onUpdateConfig({
                            trimStart: Math.max(0, Math.min(config.trimEnd - 1, val)),
                            trimPreset: 'custom',
                          })
                        }
                        className="w-full rounded-md bg-[#141821] border border-[#262B38] px-2 py-1 text-xs font-mono tabular-nums text-gray-100 focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-gray-400 block">{t.trimEndLabel}</span>
                      <NumericDraftInput
                        value={config.trimEnd}
                        min={Math.min(maxDur, config.trimStart + 1)}
                        max={maxDur}
                        step={0.5}
                        decimals={1}
                        onCommit={(val) =>
                          onUpdateConfig({
                            trimEnd: Math.max(config.trimStart + 1, Math.min(maxDur, val)),
                            trimPreset: 'custom',
                          })
                        }
                        className="w-full rounded-md bg-[#141821] border border-[#262B38] px-2 py-1 text-xs font-mono tabular-nums text-gray-100 focus:border-amber-500 focus:outline-none"
                      />
                    </label>
                  </div>
                </>
              )}

              <div className="space-y-2">
                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-gray-400">{t.fadeInLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.fadeInSec.toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={4}
                    step={0.1}
                    value={config.fadeInSec}
                    onChange={(e) => onUpdateConfig({ fadeInSec: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-gray-400">{t.fadeOutLabel}</span>
                    <span className="font-mono tabular-nums text-gray-200">
                      {config.fadeOutSec.toFixed(1)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={6}
                    step={0.1}
                    value={config.fadeOutSec}
                    onChange={(e) => onUpdateConfig({ fadeOutSec: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>
              </div>

              {audio && (
                <button
                  type="button"
                  onClick={onPreviewFadeOut}
                  className="w-full py-1.5 px-3 rounded-md border border-[#262B38] bg-[#161A24] hover:bg-[#1D2230] text-xs font-medium text-gray-200 transition-colors cursor-pointer"
                >
                  {t.testFadeOutBtn}
                </button>
              )}
            </section>

            {/* Autosave Maintenance */}
            <section className="p-3.5">
              <button
                type="button"
                onClick={onResetAutosave}
                className="w-full py-1.5 px-3 rounded-md border border-[#262B38] bg-[#141821] hover:border-rose-500/50 text-[11px] font-medium text-gray-400 hover:text-rose-300 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                <span>{t.resetProjectBtn}</span>
              </button>
            </section>
          </>
  );
}
