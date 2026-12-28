import {
  ArrowLeftRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Crosshair,
  Layers,
  Lock,
  Magnet,
  Maximize2,
  Minus,
  MoreHorizontal,
  Orbit,
  Plus,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlock,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import {
  AudioTrackState,
  BeatSyncMode,
  OverlayBlendMode,
  SlideTransitionType,
  SlideshowMode,
  StudioConfig,
  SyncAnalysisMode,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../../types/studio';
import { TimelineClipSegment } from '../../utils/audioAnalyzer';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface TimelineToolbarProps {
  t: ReturnType<typeof tFor>;
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  clipDuration: number;
  collapsed: boolean;
  setCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  followPlayhead: boolean;
  setFollowPlayhead: React.Dispatch<React.SetStateAction<boolean>>;
  timelineZoom: number;
  manualGaps: Array<{ startSec: number; endSec: number; durSec: number }>;
  selectedClip: VisualMediaState | null;
  selectedClipId: string | null;
  effectiveSelectedIds: string[];
  selectedFx: TimelineGeneratorOverlay | null;
  selectedIndex: number;
  selectedLoopSegIdx: number | null;
  setSelectedLoopSegIdx: React.Dispatch<React.SetStateAction<number | null>>;
  activeLoopSeg: TimelineClipSegment | null;
  beatSyncMotion: boolean;
  beatSyncOpen: boolean;
  setBeatSyncOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setBeatSyncCoords: React.Dispatch<React.SetStateAction<{ left: number; bottom: number } | null>>;
  genMenuOpen: boolean;
  setGenMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setGenCoords: React.Dispatch<React.SetStateAction<{ left: number; bottom: number } | null>>;
  moreMenuOpen: boolean;
  setMoreMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setMoreCoords: React.Dispatch<React.SetStateAction<{ left: number; bottom: number } | null>>;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  genBtnRef: React.RefObject<HTMLButtonElement | null>;
  beatSyncBtnRef: React.RefObject<HTMLDivElement | null>;
  moreBtnRef: React.RefObject<HTMLButtonElement | null>;
  trackBpm: number;
  transitionOptions: Array<{ id: SlideTransitionType; label: string }>;
  openAnchoredPopover: (el: HTMLElement | null, widthPx: number) => { left: number; bottom: number };
  closeAllPopovers: () => void;
  applyAnchoredZoom: (nextZoom: number, anchorClientX?: number) => void;
  jumpScrollToPlayhead: () => void;
  setClipDuration: (clipId: string, rawDur: number) => void;
  onSelectClip: (
    id: string,
    modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }
  ) => void;
  onInspectClip: (id: string) => void;
  onInspectFx: (id: string) => void;
  onUpdateClip: (id: string, patch: Partial<VisualMediaState>) => void;
  onCloseAllGaps?: (fitBeatsAndMusic?: boolean) => void;
  onSplitClipAtPlayhead: () => void;
  onDuplicateClip: (id: string) => void;
  onAutoReplaceClip?: (id: string) => void;
  onRippleDeleteSelected: () => void;
  onSetClipTransition: (id: string, tr: SlideTransitionType, applyAll?: boolean) => void;
  onMaterializeLoopSegment?: (segIdx: number) => void;
  onAutoBeatSyncClips: (
    mode?: BeatSyncMode,
    applyMotionAndTrans?: boolean,
    analysisModeOverride?: SyncAnalysisMode
  ) => void;
  onUpdateFxOverlay: (id: string, patch: Partial<TimelineGeneratorOverlay>) => void;
  onDuplicateFxOverlay: (id: string) => void;
  onFitFxToSelectedClip: (fxId: string) => void;
  onToggleSnapToBeats: () => void;
  onToggleAutoRipple?: () => void;
  onToggleStretchMode?: () => void;
  onChangeSlideshowMode?: (mode: SlideshowMode) => void;
}

export function TimelineToolbar({
  t,
  audio,
  mediaItems,
  config,
  clipDuration,
  collapsed,
  setCollapsed,
  followPlayhead,
  setFollowPlayhead,
  timelineZoom,
  manualGaps,
  selectedClip,
  selectedClipId,
  effectiveSelectedIds,
  selectedFx,
  selectedIndex,
  selectedLoopSegIdx,
  setSelectedLoopSegIdx,
  activeLoopSeg,
  beatSyncMotion,
  beatSyncOpen,
  setBeatSyncOpen,
  setBeatSyncCoords,
  genMenuOpen,
  setGenMenuOpen,
  setGenCoords,
  moreMenuOpen,
  setMoreMenuOpen,
  setMoreCoords,
  fileInputRef,
  genBtnRef,
  beatSyncBtnRef,
  moreBtnRef,
  trackBpm,
  transitionOptions,
  openAnchoredPopover,
  closeAllPopovers,
  applyAnchoredZoom,
  jumpScrollToPlayhead,
  setClipDuration,
  onSelectClip,
  onInspectClip,
  onInspectFx,
  onUpdateClip,
  onCloseAllGaps,
  onSplitClipAtPlayhead,
  onDuplicateClip,
  onAutoReplaceClip,
  onRippleDeleteSelected,
  onSetClipTransition,
  onMaterializeLoopSegment,
  onAutoBeatSyncClips,
  onUpdateFxOverlay,
  onDuplicateFxOverlay,
  onFitFxToSelectedClip,
  onToggleSnapToBeats,
  onToggleAutoRipple,
  onToggleStretchMode,
  onChangeSlideshowMode,
}: TimelineToolbarProps) {
  return (
      <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1.5 border-b border-[#1E2330]">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          {/* Collapse / Expand Timeline */}
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? t.timelineExpandBtn : t.timelineCollapseBtn}
            aria-label={collapsed ? t.timelineExpandBtn : t.timelineCollapseBtn}
            className="p-1 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-gray-300 cursor-pointer transition-colors"
          >
            {collapsed ? (
              <ChevronUp className="w-3.5 h-3.5 text-amber-400" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-gray-400" />
            )}
          </button>

          {/* Add Media */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[11px] font-medium text-gray-200 cursor-pointer transition-colors whitespace-nowrap"
          >
            <Plus className="w-3 h-3 text-amber-400" aria-hidden="true" />
            <span>{t.timelineAddMediaBtn}</span>
          </button>

          {/* Add Generator Portal Trigger */}
          <button
            ref={genBtnRef}
            type="button"
            onClick={() => {
              const nextOpen = !genMenuOpen;
              closeAllPopovers();
              if (nextOpen) {
                setGenCoords(openAnchoredPopover(genBtnRef.current, 320));
                setGenMenuOpen(true);
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-cyan-500/50 bg-cyan-500/12 hover:bg-cyan-500/20 text-[11px] font-semibold text-cyan-200 cursor-pointer transition-colors whitespace-nowrap"
          >
            <Orbit className="w-3 h-3 text-cyan-300" aria-hidden="true" />
            <span>+ {t.timelineAddGenBtn}</span>
            <ChevronDown className="w-3 h-3 opacity-80" aria-hidden="true" />
          </button>

          <div className="h-4 w-px bg-[#262B38] mx-0.5 hidden sm:block" aria-hidden="true" />

          {/* Dynamic Contextual Selection Bar: Selected FX Overlay OR Selected Clip */}
          {selectedFx ? (
            <div className="inline-flex items-center gap-1 rounded border border-cyan-500/50 bg-cyan-500/10 px-2 py-0.5">
              <Layers className="w-3 h-3 text-cyan-300 shrink-0" aria-hidden="true" />
              <span className="text-[11px] font-semibold text-cyan-200 max-w-[115px] truncate">
                {selectedFx.name}
              </span>
              <select
                value={selectedFx.blend}
                onChange={(e) =>
                  onUpdateFxOverlay(selectedFx.id, { blend: e.target.value as OverlayBlendMode })
                }
                aria-label={t.generatorModeLabel}
                className="bg-[#0B0D11] border border-[#262B38] rounded px-1 py-0.5 text-[10px] text-gray-200 cursor-pointer"
              >
                <option value="screen">{t.overlayBlendScreen}</option>
                <option value="lighter">{t.overlayBlendLighter}</option>
                <option value="soft-light">{t.overlayBlendSoft}</option>
              </select>
              <button
                type="button"
                onClick={() =>
                  onUpdateFxOverlay(selectedFx.id, {
                    durationSec: Math.max(0.4, Number((selectedFx.durationSec - 0.5).toFixed(2))),
                  })
                }
                aria-label={t.trimMinusHalfAria}
                className="p-0.5 rounded hover:bg-[#1E2330] text-gray-300 cursor-pointer"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="text-[11px] font-mono tabular-nums text-cyan-200 px-0.5">
                {selectedFx.durationSec.toFixed(1)}s
              </span>
              <button
                type="button"
                onClick={() =>
                  onUpdateFxOverlay(selectedFx.id, {
                    durationSec: Math.min(
                      clipDuration,
                      Number((selectedFx.durationSec + 0.5).toFixed(2))
                    ),
                  })
                }
                aria-label={t.trimPlusHalfAria}
                className="p-0.5 rounded hover:bg-[#1E2330] text-gray-300 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
              </button>
              {selectedClip && (
                <button
                  type="button"
                  onClick={() => onFitFxToSelectedClip(selectedFx.id)}
                  className="px-1.5 py-0.5 rounded bg-[#0B0D11] border border-[#262B38] hover:border-cyan-400 text-[10px] text-cyan-200 cursor-pointer whitespace-nowrap"
                >
                  {t.fxSnapToClipBtn}
                </button>
              )}
              <button
                type="button"
                onClick={() => onInspectFx(selectedFx.id)}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0B0D11] border border-[#262B38] hover:border-amber-500/60 text-[10px] font-medium text-gray-200 cursor-pointer"
              >
                <SlidersHorizontal className="w-2.5 h-2.5" aria-hidden="true" />
                <span className="hidden md:inline">{t.inspectClipBtn}</span>
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1 rounded border border-[#262B38] bg-[#141821] px-1.5 py-0.5">
              <button
                type="button"
                disabled={mediaItems.length <= 1}
                onClick={() => {
                  if (mediaItems.length === 0) return;
                  const prevIdx = (selectedIndex - 1 + mediaItems.length) % mediaItems.length;
                  onSelectClip(mediaItems[prevIdx].id);
                }}
                title={t.timelinePrevClip}
                aria-label={t.timelinePrevClip}
                className="p-0.5 text-gray-400 hover:text-amber-300 disabled:opacity-30 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>

              <select
                value={selectedClip?.id || ''}
                disabled={mediaItems.length === 0}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (nextId) onSelectClip(nextId);
                }}
                aria-label={t.timelineSelectedClipLabel}
                className="bg-transparent text-[11px] font-medium text-gray-100 focus:outline-none max-w-[115px] sm:max-w-[155px] truncate cursor-pointer disabled:opacity-40"
              >
                {mediaItems.length === 0 ? (
                  <option value="" className="bg-[#141821]">
                    {t.timelineNoClipsOption}
                  </option>
                ) : (
                  mediaItems.map((m, idx) => (
                    <option key={m.id} value={m.id} className="bg-[#141821] text-gray-100">
                      #{idx + 1} {m.fileName} ({m.durationSec.toFixed(1)}s)
                    </option>
                  ))
                )}
              </select>

              <button
                type="button"
                disabled={mediaItems.length <= 1}
                onClick={() => {
                  if (mediaItems.length === 0) return;
                  const nextIdx = (selectedIndex + 1) % mediaItems.length;
                  onSelectClip(mediaItems[nextIdx].id);
                }}
                title={t.timelineNextClip}
                aria-label={t.timelineNextClip}
                className="p-0.5 text-gray-400 hover:text-amber-300 disabled:opacity-30 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>

              {selectedClip && (
                <>
                  <div className="h-3.5 w-px bg-[#262B38] mx-0.5" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => setClipDuration(selectedClip.id, selectedClip.durationSec - 0.5)}
                    aria-label={t.trimMinusHalfAria}
                    className="p-0.5 rounded hover:bg-[#1E2330] text-gray-300 hover:text-amber-300 cursor-pointer"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <NumericDraftInput
                    value={selectedClip.durationSec}
                    min={0.5}
                    max={120}
                    step={0.5}
                    decimals={1}
                    onCommit={(val) => setClipDuration(selectedClip.id, val)}
                    ariaLabel={t.clipDurationLabel}
                    className="w-11 bg-[#0B0D11] border border-[#262B38] focus:border-amber-500 rounded px-1 py-0.5 text-center text-[11px] font-mono tabular-nums text-amber-300 focus:outline-none"
                  />
                  <span className="text-[10px] font-mono text-gray-500">s</span>
                  <button
                    type="button"
                    onClick={() => setClipDuration(selectedClip.id, selectedClip.durationSec + 0.5)}
                    aria-label={t.trimPlusHalfAria}
                    className="p-0.5 rounded hover:bg-[#1E2330] text-gray-300 hover:text-amber-300 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                  </button>

                  {/* Quick Outgoing Transition selector right on bar */}
                  {mediaItems.length > 1 && (
                    <select
                      value={
                        config.slideshowMode === 'custom_durations' || config.slideshowMode === 'manual'
                          ? selectedClip.transitionOut
                          : config.transitionType
                      }
                      onChange={(e) =>
                        onSetClipTransition(
                          selectedClip.id,
                          e.target.value as SlideTransitionType,
                          false
                        )
                      }
                      aria-label={t.clipTransitionLabel}
                      title={t.clipTransitionLabel}
                      className="hidden sm:inline-block bg-[#0B0D11] border border-[#262B38] rounded px-1 py-0.5 text-[10px] text-amber-200 cursor-pointer max-w-[82px]"
                    >
                      {transitionOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  )}

                  {activeLoopSeg && selectedLoopSegIdx !== null && onMaterializeLoopSegment && (
                    <button
                      type="button"
                      onClick={() => {
                        onMaterializeLoopSegment(selectedLoopSegIdx);
                        setSelectedLoopSegIdx(null);
                      }}
                      title={t.loopSegmentNotice}
                      className="px-1.5 py-0.5 rounded border border-amber-500/60 bg-amber-500/15 hover:bg-amber-500/25 text-[10px] font-semibold text-amber-200 cursor-pointer whitespace-nowrap"
                    >
                      {t.materializeLoopBtn}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onUpdateClip(selectedClip.id, { locked: !selectedClip.locked })}
                    title={selectedClip.locked ? t.clipUnlockBtn : t.clipLockBtn}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium cursor-pointer transition-colors ${
                      selectedClip.locked
                        ? 'bg-cyan-500/20 border-cyan-400/75 text-cyan-200'
                        : 'bg-[#0B0D11] border-[#262B38] hover:border-cyan-500/60 text-gray-300 hover:text-cyan-200'
                    }`}
                  >
                    {selectedClip.locked ? (
                      <Lock className="w-2.5 h-2.5" aria-hidden="true" />
                    ) : (
                      <Unlock className="w-2.5 h-2.5" aria-hidden="true" />
                    )}
                    <span className="hidden lg:inline">
                      {selectedClip.locked ? t.clipLockedBadge : t.clipLockBtn}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onInspectClip(selectedClip.id)}
                    title={t.inspectClipBtn}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0B0D11] border border-[#262B38] hover:border-amber-500/60 text-[10px] font-medium text-gray-300 hover:text-amber-300 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-2.5 h-2.5" aria-hidden="true" />
                    <span className="hidden md:inline">{t.inspectClipBtn}</span>
                  </button>
                  {effectiveSelectedIds.length > 1 && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/45 text-[10px] font-mono text-amber-200 whitespace-nowrap">
                      {effectiveSelectedIds.length} {t.timelineSelectedCount}
                    </span>
                  )}
                </>
              )}
            </div>
          )}

          {/* Core NLE Edit Tools */}
          {!selectedFx && onAutoReplaceClip && (
            <button
              type="button"
              onClick={() => {
                const targetId = selectedClipId || mediaItems[0]?.id;
                if (targetId) onAutoReplaceClip(targetId);
              }}
              disabled={mediaItems.length === 0}
              title={t.autoReplaceClipTitle}
              aria-label={t.autoReplaceClipBtn}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#262B38] bg-[#141821] hover:border-cyan-500/60 hover:text-cyan-200 disabled:opacity-35 text-[11px] font-medium text-gray-200 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3 h-3 text-cyan-400" aria-hidden="true" />
              <span className="hidden lg:inline">{t.autoReplaceClipBtn}</span>
            </button>
          )}

          {!selectedFx && (
            <button
              type="button"
              onClick={onSplitClipAtPlayhead}
              disabled={mediaItems.length === 0}
              title={`${t.splitClipBtn} (S)`}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 disabled:opacity-35 text-[11px] font-medium text-gray-200 cursor-pointer transition-colors"
            >
              <Scissors className="w-3 h-3 text-amber-400" aria-hidden="true" />
              <span className="hidden xl:inline">{t.splitClipBtn}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (selectedFx) {
                onDuplicateFxOverlay(selectedFx.id);
              } else {
                const targetId = selectedClipId || mediaItems[0]?.id;
                if (targetId) onDuplicateClip(targetId);
              }
            }}
            disabled={!selectedFx && mediaItems.length === 0}
            title={`${t.duplicateClipLabel} (Ctrl+D)`}
            aria-label={t.duplicateClipLabel}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 disabled:opacity-35 text-[11px] font-medium text-gray-200 cursor-pointer transition-colors"
          >
            <Copy className="w-3 h-3 text-gray-300" aria-hidden="true" />
            <span className="hidden xl:inline">{t.duplicateSelectedBtn}</span>
          </button>

          <button
            type="button"
            onClick={onRippleDeleteSelected}
            disabled={!selectedFx && !selectedClipId && mediaItems.length === 0}
            title={`${t.rippleDeleteBtn} (Del)`}
            aria-label={t.rippleDeleteBtn}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#262B38] bg-[#141821] hover:border-rose-500/60 disabled:opacity-35 text-[11px] font-medium text-gray-200 cursor-pointer transition-colors"
          >
            <Trash2 className="w-3 h-3 text-rose-400" aria-hidden="true" />
            <span className="hidden xl:inline">{t.rippleDeleteBtn}</span>
          </button>
        </div>

        {/* Right Side Controls: Timing Mode + Auto Beat Sync + Snap + Zoom + Auto-Follow + More */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {onChangeSlideshowMode && (
            <select
              value={config.slideshowMode}
              onChange={(e) => onChangeSlideshowMode(e.target.value as SlideshowMode)}
              title={t.slideshowModeLabel}
              aria-label={t.slideshowModeLabel}
              className={`rounded border px-1.5 py-1 text-[11px] font-medium cursor-pointer focus:outline-none ${
                config.slideshowMode === 'manual'
                  ? 'border-cyan-500/45 bg-cyan-500/10 text-cyan-200'
                  : 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              }`}
            >
              <option value="manual" className="bg-[#141821] text-gray-100">
                {t.slideshowManual}
              </option>
              <option value="custom_durations" className="bg-[#141821] text-gray-100">
                {t.slideshowCustom}
              </option>
              <option value="even" className="bg-[#141821] text-gray-100">
                {t.slideshowEven}
              </option>
              <option value="fixed" className="bg-[#141821] text-gray-100">
                {t.slideshowFixed}
              </option>
              <option value="beat_cut" className="bg-[#141821] text-gray-100">
                {t.slideshowBeatCut}
              </option>
            </select>
          )}

          {audio && (
            <div ref={beatSyncBtnRef} className="inline-flex rounded border border-amber-500/55 bg-amber-500/15 overflow-hidden">
              <button
                type="button"
                onClick={() =>
                  onAutoBeatSyncClips('fit_track', beatSyncMotion, 'energy_arrangement')
                }
                disabled={mediaItems.length === 0}
                title={t.autoBeatSyncHint}
                className="inline-flex items-center gap-1 px-2 py-1 hover:bg-amber-500/25 disabled:opacity-35 text-[11px] font-semibold text-amber-300 cursor-pointer transition-colors whitespace-nowrap"
              >
                <Sparkles className="w-3 h-3" aria-hidden="true" />
                <span>{t.autoBeatSyncBtn}</span>
                {trackBpm > 0 && (
                  <span className="font-mono text-[10px] text-amber-200/90 hidden xl:inline">
                    · {trackBpm}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  const nextOpen = !beatSyncOpen;
                  closeAllPopovers();
                  if (nextOpen) {
                    setBeatSyncCoords(openAnchoredPopover(beatSyncBtnRef.current, 260));
                    setBeatSyncOpen(true);
                  }
                }}
                aria-label={t.beatSyncTitle}
                className="px-1 border-l border-amber-500/35 hover:bg-amber-500/25 text-amber-300 cursor-pointer"
              >
                <ChevronDown className="w-3 h-3" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onToggleSnapToBeats}
            title={t.snapBeatsLabel}
            aria-label={t.snapBeatsLabel}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
              config.snapToBeats
                ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
            }`}
          >
            <Magnet className="w-3 h-3" aria-hidden="true" />
            <span className="hidden lg:inline">{t.snapBeatsLabel}</span>
          </button>

          {onToggleStretchMode && config.slideshowMode === 'manual' && (
            <button
              type="button"
              onClick={onToggleStretchMode}
              title={t.timelineStretchModeTitle}
              aria-label={t.timelineStretchModeTitle}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors ${
                config.timelineStretchMode === 'overlap'
                  ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-200'
                  : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-amber-500/50'
              }`}
            >
              <ArrowLeftRight className="w-3 h-3" aria-hidden="true" />
              <span className="hidden xl:inline">
                {config.timelineStretchMode === 'overlap'
                  ? t.timelineStretchOverlapLabel
                  : t.timelineStretchPushLabel}
              </span>
            </button>
          )}

          {onToggleAutoRipple && config.slideshowMode === 'manual' && (
            <button
              type="button"
              onClick={onToggleAutoRipple}
              title={t.timelineAutoShiftFitTitle}
              aria-label={t.timelineAutoShiftFitTitle}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                config.autoRippleOnDelete !== false
                  ? 'border-emerald-500/55 bg-emerald-500/15 text-emerald-200'
                  : 'border-[#262B38] bg-[#141821] text-gray-400 hover:border-gray-500'
              }`}
            >
              <span>{t.timelineAutoShiftFitLabel}</span>
            </button>
          )}

          {onCloseAllGaps && config.slideshowMode === 'manual' && manualGaps.length > 0 && (
            <button
              type="button"
              onClick={() => onCloseAllGaps(true)}
              title={t.timelineCloseAllGapsBtn}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/55 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] font-medium text-amber-200 cursor-pointer transition-colors whitespace-nowrap"
            >
              <span>{t.timelineCloseAllGapsBtn}</span>
              <span className="font-mono text-[10px] opacity-85">({manualGaps.length})</span>
            </button>
          )}

          {/* Zoom + Follow Controls */}
          {!collapsed && (
            <div className="flex items-center gap-1 pl-1 border-l border-[#262B38]">
              <button
                type="button"
                onClick={() => setFollowPlayhead((f) => !f)}
                title={t.timelineFollowPlayhead}
                aria-label={t.timelineFollowPlayhead}
                className={`p-1 rounded border cursor-pointer transition-colors ${
                  followPlayhead
                    ? 'border-cyan-500/60 bg-cyan-500/15 text-cyan-300'
                    : 'border-[#262B38] bg-[#141821] text-gray-400 hover:text-gray-200'
                }`}
              >
                <Crosshair className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => applyAnchoredZoom(timelineZoom - 0.5)}
                disabled={timelineZoom <= 1}
                title={t.timelineZoomOut}
                aria-label={t.timelineZoomOut}
                className="p-0.5 rounded border border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500 disabled:opacity-35 cursor-pointer"
              >
                <ZoomOut className="w-3 h-3" />
              </button>
              <input
                type="range"
                min={1}
                max={16}
                step={0.5}
                value={timelineZoom}
                onChange={(e) => applyAnchoredZoom(Number(e.target.value))}
                className="w-14 studio-slider"
                aria-label={t.timelineZoomLabel}
              />
              <button
                type="button"
                onClick={() => applyAnchoredZoom(timelineZoom + 0.5)}
                disabled={timelineZoom >= 16}
                title={t.timelineZoomIn}
                aria-label={t.timelineZoomIn}
                className="p-0.5 rounded border border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500 disabled:opacity-35 cursor-pointer"
              >
                <ZoomIn className="w-3 h-3" />
              </button>
              <span className="text-[10px] font-mono tabular-nums text-gray-300 w-7 text-right">
                {timelineZoom}×
              </span>
              {timelineZoom > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => applyAnchoredZoom(1)}
                    title={t.timelineFitAll}
                    className="px-1 py-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/50 text-[10px] text-gray-300 cursor-pointer"
                  >
                    1×
                  </button>
                  <button
                    type="button"
                    onClick={jumpScrollToPlayhead}
                    title={t.timelineJumpPlayhead}
                    aria-label={t.timelineJumpPlayhead}
                    className="p-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/50 text-amber-300 cursor-pointer"
                  >
                    <Maximize2 className="w-3 h-3" />
                  </button>
                </>
              )}
            </div>
          )}

          {/* More Overflow Trigger (Portal Menu) */}
          <button
            ref={moreBtnRef}
            type="button"
            onClick={() => {
              const nextOpen = !moreMenuOpen;
              closeAllPopovers();
              if (nextOpen) {
                setMoreCoords(openAnchoredPopover(moreBtnRef.current, 210));
                setMoreMenuOpen(true);
              }
            }}
            title={t.timelineMoreBtn}
            aria-label={t.timelineMoreBtn}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#262B38] bg-[#141821] hover:border-gray-500 text-[11px] font-medium text-gray-300 cursor-pointer transition-colors"
          >
            <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            {config.manualBeatMarkers.length > 0 && (
              <span className="font-mono text-[10px] text-cyan-300">
                {config.manualBeatMarkers.length}
              </span>
            )}
          </button>
        </div>
      </div>
  );
}
