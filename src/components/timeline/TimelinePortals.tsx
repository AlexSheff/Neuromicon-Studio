import {
  ArrowLeftRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Flag,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React from 'react';
import { createPortal } from 'react-dom';
import type { tFor } from '../../i18n';
import type {
  AudioTrackState,
  BeatSyncMode,
  GeneratorEffectId,
  Language,
  SlideTransitionType,
  StudioConfig,
  SyncAnalysisMode,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../../types/studio';
import { GENERATOR_EFFECTS } from '../../utils/presets';

export interface PortalCoords {
  left: number;
  bottom: number;
}

export type GeneratorTarget = 'fx_track' | 'clip_overlay' | 'clip_scene';

export interface TimelinePortalsProps {
  lang: Language;
  t: ReturnType<typeof tFor>;
  config: StudioConfig;
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  fxOverlays: TimelineGeneratorOverlay[];
  selectedClip: VisualMediaState | null;
  selectedIndex: number;
  currentTime: number;
  trackBpm: number;
  beatSyncMotion: boolean;
  setBeatSyncMotion: (v: boolean) => void;
  beatMetronomeEnabled?: boolean;
  transitionOptions: { id: SlideTransitionType; label: string }[];

  // Portal visibility + anchors + refs
  genMenuOpen: boolean;
  genCoords: PortalCoords | null;
  genPortalRef: React.RefObject<HTMLDivElement | null>;
  genTarget: GeneratorTarget;
  setGenTarget: (target: GeneratorTarget) => void;
  onPickGenerator: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    snapshotGlobalParams?: boolean
  ) => void;

  beatSyncOpen: boolean;
  beatSyncCoords: PortalCoords | null;
  beatSyncPortalRef: React.RefObject<HTMLDivElement | null>;
  setBeatSyncOpen: (open: boolean) => void;

  transMenu: { clipId: string; coords: PortalCoords } | null;
  transMenuClip: VisualMediaState | null;
  transPortalRef: React.RefObject<HTMLDivElement | null>;
  setTransMenu: (val: { clipId: string; coords: PortalCoords } | null) => void;

  moreMenuOpen: boolean;
  moreCoords: PortalCoords | null;
  morePortalRef: React.RefObject<HTMLDivElement | null>;
  setMoreMenuOpen: (open: boolean) => void;

  // Actions
  onAutoBeatSyncClips: (
    mode?: BeatSyncMode,
    includeMotion?: boolean,
    analysisModeOverride?: SyncAnalysisMode
  ) => void;
  onUpdateConfig?: (patch: Partial<StudioConfig>) => void;
  onToggleMetronome?: () => void;
  onSnapFxOverlaysToBeats: () => void;
  onSetClipTransition: (id: string, tr: SlideTransitionType, applyAll?: boolean) => void;
  onUpdateClip: (id: string, patch: Partial<VisualMediaState>) => void;
  onAddBeatMarker: () => void;
  onClearBeatMarkers: () => void;
  onSetTrimStart: (sec: number) => void;
  onSetTrimEnd: (sec: number) => void;
  onReverseClips: () => void;
  onSortClipsByDate?: (direction: 'asc' | 'desc') => void;
  onReorderClip: (fromIdx: number, toIdx: number) => void;
  onToggleBottomAudioTrack?: (show: boolean) => void;
  onMuteAllClipAudio?: (muted: boolean) => void;
}

/**
 * Portal popovers rendered into document.body for the TimelineDock toolbar:
 * + Generator menu, Auto Beat-Sync popover, Transition picker, and More tools menu.
 */
export function TimelinePortals({
  lang,
  t,
  config,
  audio,
  mediaItems,
  fxOverlays,
  selectedClip,
  selectedIndex,
  currentTime,
  trackBpm,
  beatSyncMotion,
  setBeatSyncMotion,
  beatMetronomeEnabled,
  transitionOptions,
  genMenuOpen,
  genCoords,
  genPortalRef,
  genTarget,
  setGenTarget,
  onPickGenerator,
  beatSyncOpen,
  beatSyncCoords,
  beatSyncPortalRef,
  setBeatSyncOpen,
  transMenu,
  transMenuClip,
  transPortalRef,
  setTransMenu,
  moreMenuOpen,
  moreCoords,
  morePortalRef,
  setMoreMenuOpen,
  onAutoBeatSyncClips,
  onUpdateConfig,
  onToggleMetronome,
  onSnapFxOverlaysToBeats,
  onSetClipTransition,
  onUpdateClip,
  onAddBeatMarker,
  onClearBeatMarkers,
  onSetTrimStart,
  onSetTrimEnd,
  onReverseClips,
  onSortClipsByDate,
  onReorderClip,
  onToggleBottomAudioTrack,
  onMuteAllClipAudio,
}: TimelinePortalsProps) {
  const hasVideoClips = mediaItems.some((m) => m.kind === 'video');
  const allVideoMuted = hasVideoClips
    ? mediaItems.every((m) => m.kind !== 'video' || m.clipAudioMuted)
    : false;

  return (
    <>
      {/* Portal: + Generator Menu */}
      {genMenuOpen &&
        genCoords &&
        createPortal(
          <div
            ref={genPortalRef}
            style={{ left: `${genCoords.left}px`, bottom: `${genCoords.bottom}px` }}
            className="fixed z-50 w-80 rounded-lg border border-[#323849] bg-[#141822] shadow-2xl p-2.5 space-y-2"
          >
            <div className="grid grid-cols-3 gap-1 rounded-md bg-[#0B0D11] p-0.5 border border-[#262B38]">
              <button
                type="button"
                onClick={() => setGenTarget('fx_track')}
                className={`px-1.5 py-1 rounded text-[10px] font-medium cursor-pointer truncate ${
                  genTarget === 'fx_track'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                {t.genTargetFxTrack}
              </button>
              <button
                type="button"
                disabled={!selectedClip}
                onClick={() => setGenTarget('clip_overlay')}
                className={`px-1.5 py-1 rounded text-[10px] font-medium cursor-pointer truncate disabled:opacity-35 ${
                  genTarget === 'clip_overlay'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                {t.genTargetClipOverlay}
              </button>
              <button
                type="button"
                onClick={() => setGenTarget('clip_scene')}
                className={`px-1.5 py-1 rounded text-[10px] font-medium cursor-pointer truncate ${
                  genTarget === 'clip_scene'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                {t.genTargetClipScene}
              </button>
            </div>

            {config.generatorEffect !== 'none' && (
              <button
                type="button"
                onClick={() =>
                  onPickGenerator(
                    config.generatorEffect as Exclude<GeneratorEffectId, 'none'>,
                    true
                  )
                }
                className="w-full text-left px-2.5 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] font-semibold text-amber-300 cursor-pointer truncate"
              >
                + {t.timelineAddCurrentGen}
              </button>
            )}

            <div className="grid grid-cols-2 gap-1 max-h-60 overflow-y-auto pr-0.5">
              {GENERATOR_EFFECTS.filter((g) => g.id !== 'none').map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() =>
                    onPickGenerator(g.id as Exclude<GeneratorEffectId, 'none'>)
                  }
                  className="text-left px-2 py-1.5 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/50 hover:bg-[#191E2A] text-[11px] text-gray-200 cursor-pointer truncate"
                >
                  {lang === 'ru' ? g.nameRu : g.nameEn}
                </button>
              ))}
            </div>
          </div>,
          document.body
        )}

      {/* Portal: Auto Beat-Sync Popover */}
      {beatSyncOpen &&
        beatSyncCoords &&
        createPortal(
          <div
            ref={beatSyncPortalRef}
            style={{ left: `${beatSyncCoords.left}px`, bottom: `${beatSyncCoords.bottom}px` }}
            className="fixed z-50 w-64 rounded-lg border border-[#323849] bg-[#141822] shadow-2xl p-2.5 space-y-2"
          >
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-amber-300">{t.beatSyncTitle}</span>
              {trackBpm > 0 && (
                <span className="font-mono text-[10px] text-gray-300">
                  {trackBpm} {t.detectedBpmLabel}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-1">
              {(
                [
                  { id: 'fit_track', label: t.beatSyncFitTrack },
                  { id: 'beats_1', label: t.beatSync1Beat },
                  { id: 'beats_2', label: t.beatSync2Beats },
                  { id: 'beats_4', label: t.beatSync4Beats },
                  { id: 'beats_8', label: t.beatSync8Beats },
                ] as { id: BeatSyncMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={mediaItems.length === 0}
                  onClick={() => {
                    onAutoBeatSyncClips(m.id, beatSyncMotion);
                    setBeatSyncOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded border border-[#262B38] bg-[#0E1016] hover:border-amber-500/60 hover:bg-amber-500/10 disabled:opacity-35 text-[11px] font-medium text-gray-200 cursor-pointer"
                >
                  {m.label}
                </button>
              ))}
            </div>
            <p className="px-1 text-[9px] leading-tight text-gray-500">
              {t.beatSyncOverflowHint}
            </p>

            {onUpdateConfig && (
              <div className="space-y-1.5 pt-1 border-t border-[#262B38]">
                <span className="text-[10px] text-gray-400 block">
                  {t.syncAnalysisModeLabel}
                </span>
                <div className="grid grid-cols-2 gap-1">
                  {(
                    [
                      { id: 'energy_arrangement', label: t.syncModeEnergyArrangement },
                      { id: 'grid_only', label: t.syncModeGridOnly },
                    ] as { id: SyncAnalysisMode; label: string }[]
                  ).map((sm) => {
                    const active = (config.syncAnalysisMode ?? 'energy_arrangement') === sm.id;
                    return (
                      <button
                        key={sm.id}
                        type="button"
                        onClick={() => onUpdateConfig({ syncAnalysisMode: sm.id })}
                        className={`px-1.5 py-1 rounded border text-[9.5px] font-medium cursor-pointer truncate ${
                          active
                            ? 'border-cyan-400/80 bg-cyan-500/15 text-cyan-200'
                            : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:border-gray-500'
                        }`}
                      >
                        {sm.label}
                      </button>
                    );
                  })}
                </div>
                <p className="px-1 text-[9px] leading-tight text-gray-500">
                  {(config.syncAnalysisMode ?? 'energy_arrangement') === 'energy_arrangement'
                    ? t.syncModeEnergyHint
                    : t.syncModeGridHint}
                </p>
                {(config.syncAnalysisMode ?? 'energy_arrangement') === 'energy_arrangement' && (
                  <label className="block space-y-0.5">
                    <div className="flex justify-between text-[9.5px] text-gray-400">
                      <span>{t.arrangementDynamicsLabel}</span>
                      <span className="font-mono text-gray-200">
                        {Math.round((config.arrangementDynamics ?? 0.7) * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={config.arrangementDynamics ?? 0.7}
                      onChange={(e) =>
                        onUpdateConfig({ arrangementDynamics: Number(e.target.value) })
                      }
                      className="w-full studio-slider"
                    />
                  </label>
                )}
              </div>
            )}

            <label className="flex items-center justify-between text-[11px] text-gray-300 pt-1 border-t border-[#262B38] cursor-pointer">
              <span>{t.beatSyncAutoMotion}</span>
              <input
                type="checkbox"
                checked={beatSyncMotion}
                onChange={(e) => setBeatSyncMotion(e.target.checked)}
                className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
              />
            </label>

            {onToggleMetronome && (
              <button
                type="button"
                onClick={onToggleMetronome}
                title={t.beatCalibMetronomeHint}
                className={`w-full py-1 px-2.5 rounded border text-[11px] font-medium flex items-center justify-between cursor-pointer ${
                  beatMetronomeEnabled
                    ? 'border-amber-400/80 bg-amber-500/18 text-amber-200'
                    : 'border-[#262B38] bg-[#0E1016] hover:border-gray-500 text-gray-300'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t.beatCalibMetronomeBtn}</span>
                </span>
                <span className="font-mono text-[10px]">
                  {beatMetronomeEnabled ? 'ON' : 'OFF'}
                </span>
              </button>
            )}

            {fxOverlays.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onSnapFxOverlaysToBeats();
                  setBeatSyncOpen(false);
                }}
                className="w-full py-1.5 px-2.5 rounded border border-cyan-500/50 bg-cyan-500/12 hover:bg-cyan-500/20 text-[11px] font-medium text-cyan-200 cursor-pointer"
              >
                {t.fxSnapToBeatsBtn}
              </button>
            )}
          </div>,
          document.body
        )}

      {/* Portal: Transition Picker Popover */}
      {transMenu &&
        transMenuClip &&
        createPortal(
          <div
            ref={transPortalRef}
            style={{ left: `${transMenu.coords.left}px`, bottom: `${transMenu.coords.bottom}px` }}
            className="fixed z-50 w-56 rounded-lg border border-[#323849] bg-[#141822] shadow-2xl p-2 space-y-2"
          >
            <div className="flex items-center justify-between text-[10px] text-gray-400">
              <span className="font-semibold text-gray-200">{t.clipTransitionLabel}</span>
              <span className="font-mono text-amber-300">
                {transMenuClip.transitionDurationSec.toFixed(2)}s
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {transitionOptions.map((opt) => {
                const active =
                  (config.slideshowMode === 'custom_durations' || config.slideshowMode === 'manual'
                    ? transMenuClip.transitionOut
                    : config.transitionType) === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      onSetClipTransition(transMenuClip.id, opt.id, false);
                    }}
                    className={`px-1.5 py-1 rounded border text-[10px] font-medium cursor-pointer truncate ${
                      active
                        ? 'border-amber-500 bg-amber-500/20 text-amber-200'
                        : 'border-[#262B38] bg-[#0E1016] text-gray-300 hover:border-gray-500'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <input
              type="range"
              min={0.1}
              max={2.0}
              step={0.05}
              value={transMenuClip.transitionDurationSec}
              onChange={(e) =>
                onUpdateClip(transMenuClip.id, {
                  transitionDurationSec: Number(e.target.value),
                })
              }
              className="w-full studio-slider"
              aria-label={t.clipTransDurationLabel}
            />
            <button
              type="button"
              onClick={() => {
                onSetClipTransition(transMenuClip.id, transMenuClip.transitionOut, true);
                setTransMenu(null);
              }}
              className="w-full py-1 px-2 rounded border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[10px] font-medium text-amber-300 cursor-pointer"
            >
              {t.applyTransToAllBtn}
            </button>
          </div>,
          document.body
        )}

      {/* Portal: More Tools Menu */}
      {moreMenuOpen &&
        moreCoords &&
        createPortal(
          <div
            ref={morePortalRef}
            style={{ left: `${moreCoords.left}px`, bottom: `${moreCoords.bottom}px` }}
            className="fixed z-50 w-52 rounded-lg border border-[#323849] bg-[#141822] shadow-2xl p-1.5 space-y-1"
          >
            <button
              type="button"
              onClick={() => {
                onAddBeatMarker();
                setMoreMenuOpen(false);
              }}
              className="w-full flex items-center justify-between px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-cyan-300 cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Flag className="w-3 h-3" />
                {t.tapTempoBtn}
              </span>
              {config.manualBeatMarkers.length > 0 && (
                <span className="font-mono text-[10px]">({config.manualBeatMarkers.length})</span>
              )}
            </button>

            {config.manualBeatMarkers.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onClearBeatMarkers();
                  setMoreMenuOpen(false);
                }}
                className="w-full text-left px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-rose-300 cursor-pointer"
              >
                {t.clearMarkersBtn}
              </button>
            )}

            {audio && (
              <>
                <div className="h-px bg-[#262B38] my-0.5" />
                <button
                  type="button"
                  onClick={() => {
                    onSetTrimStart(currentTime);
                    setMoreMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] font-mono text-gray-200 cursor-pointer"
                >
                  {t.setTrimInBtn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSetTrimEnd(currentTime);
                    setMoreMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] font-mono text-gray-200 cursor-pointer"
                >
                  {t.setTrimOutBtn}
                </button>
              </>
            )}

            {mediaItems.length > 1 && (
              <>
                <div className="h-px bg-[#262B38] my-0.5" />
                <button
                  type="button"
                  onClick={() => {
                    onReverseClips();
                    setMoreMenuOpen(false);
                  }}
                  className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-gray-200 cursor-pointer"
                >
                  <ArrowLeftRight className="w-3 h-3 text-gray-400" />
                  <span>{t.reverseClipsBtn}</span>
                </button>
                {onSortClipsByDate && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onSortClipsByDate('asc');
                        setMoreMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-gray-200 cursor-pointer"
                    >
                      <Calendar className="w-3 h-3 text-gray-400" />
                      <span>{t.timelineSortDateAsc}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSortClipsByDate('desc');
                        setMoreMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-gray-200 cursor-pointer"
                    >
                      <Calendar className="w-3 h-3 text-gray-400" />
                      <span>{t.timelineSortDateDesc}</span>
                    </button>
                  </>
                )}
                {selectedIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      onReorderClip(selectedIndex, selectedIndex - 1);
                      setMoreMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-gray-200 cursor-pointer"
                  >
                    <ChevronLeft className="w-3 h-3" />
                    <span>{t.clipMoveLeftBtn}</span>
                  </button>
                )}
                {selectedIndex >= 0 && selectedIndex < mediaItems.length - 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      onReorderClip(selectedIndex, selectedIndex + 1);
                      setMoreMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-gray-200 cursor-pointer"
                  >
                    <ChevronRight className="w-3 h-3" />
                    <span>{t.clipMoveRightBtn}</span>
                  </button>
                )}
              </>
            )}
            {(onToggleBottomAudioTrack || (hasVideoClips && onMuteAllClipAudio)) && (
              <>
                <div className="h-px bg-[#262B38] my-0.5" />
                {onToggleBottomAudioTrack && (
                  <button
                    type="button"
                    onClick={() => {
                      onToggleBottomAudioTrack(config.showBottomAudioTrack === false);
                      setMoreMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-gray-200 cursor-pointer"
                  >
                    <Volume2 className="w-3 h-3 text-gray-400" />
                    <span>
                      {config.showBottomAudioTrack === false
                        ? t.showBottomAudioTrackBtn
                        : t.hideBottomAudioTrackBtn}
                    </span>
                  </button>
                )}
                {hasVideoClips && onMuteAllClipAudio && (
                  <button
                    type="button"
                    onClick={() => {
                      onMuteAllClipAudio(!allVideoMuted);
                      setMoreMenuOpen(false);
                    }}
                    className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded hover:bg-[#1E2330] text-[11px] text-amber-200 cursor-pointer"
                  >
                    <VolumeX className="w-3 h-3 text-amber-400" />
                    <span>
                      {allVideoMuted ? t.unmuteAllClipAudioBtn : t.muteAllClipAudioBtn}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
