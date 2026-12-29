import { ArrowLeftRight, Lock, Orbit, Volume2 } from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import {
  AudioTrackState,
  StudioConfig,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../../types/studio';
import { snapTimeToBeat, TimelineClipSegment } from '../../utils/audioAnalyzer';
import {
  CLIP_MOVE_DRAG_THRESHOLD_PX,
  CLIP_TRIM_DRAG_THRESHOLD_PX,
  NARROW_CLIP_HIDE_UNSELECTED_TRIM_PX,
  safeReleasePointerCapture,
  safeSetPointerCapture,
  transitionShortTag,
} from './timelineUtils';

export interface TimelineClipDropPreview {
  pct: number;
  anchoredToPlayhead: boolean;
  gapStartPct?: number;
  gapWidthPct?: number;
  gapDurSec?: number;
}

export interface TimelineClipDragHud {
  clipId: string;
  mode: 'move' | 'left' | 'right';
  startSec: number;
  endSec: number;
  durSec: number;
}

export interface TimelineClipResizeState {
  clipId: string;
  mode: 'move' | 'left' | 'right';
  kind: VisualMediaState['kind'];
  segStartSec: number;
  groupClipIds?: string[];
  groupStartSec?: number;
  groupTotalDurSec?: number;
  origSourceStartSec: number;
  playbackRate: number;
  startX: number;
  startDur: number;
  prevLimitSec: number;
  nextLimitSec: number;
  trackScaleSec: number;
  hasMoved: boolean;
}

interface TimelineClipsTrackProps {
  heightPx: number;
  t: ReturnType<typeof tFor>;
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  clipDuration: number;
  trimBase: number;
  localTime: number;
  playheadPct: number;
  timelineZoom: number;
  seqViewport: { scrollLeft: number; viewWidth: number };
  manualGaps: Array<{ startSec: number; endSec: number; durSec: number }>;
  clipSegments: TimelineClipSegment[];
  visibleClipEntries: Array<{ seg: TimelineClipSegment; idx: number }>;
  relSnapPoints: number[];
  beatGridPoints: number[];
  beatCutTimestamps: number[];
  effectiveSelectedIds: string[];
  selectedFx: TimelineGeneratorOverlay | null;
  transMenu: { clipId: string; coords: { left: number; bottom: number } } | null;
  setTransMenu: React.Dispatch<
    React.SetStateAction<{ clipId: string; coords: { left: number; bottom: number } } | null>
  >;
  dragIndex: number | null;
  setDragIndex: React.Dispatch<React.SetStateAction<number | null>>;
  dragOverIndex: number | null;
  setDragOverIndex: React.Dispatch<React.SetStateAction<number | null>>;
  clipDropPreview: TimelineClipDropPreview | null;
  setClipDropPreview: React.Dispatch<React.SetStateAction<TimelineClipDropPreview | null>>;
  clipDragHud: TimelineClipDragHud | null;
  setClipDragHud: React.Dispatch<React.SetStateAction<TimelineClipDragHud | null>>;
  setSelectedLoopSegIdx: React.Dispatch<React.SetStateAction<number | null>>;
  seqInnerRef: React.RefObject<HTMLDivElement | null>;
  clipResizeRef: React.MutableRefObject<TimelineClipResizeState | null>;
  lastDragMovedRef: React.MutableRefObject<boolean>;
  openAnchoredPopover: (el: HTMLElement | null, widthPx: number) => { left: number; bottom: number };
  closeAllPopovers: () => void;
  onSeqScrubPointerDown: (e: React.PointerEvent) => void;
  jumpToClipStart: (clipId: string) => void;
  onSelectClip: (
    id: string,
    modifiers?: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }
  ) => void;
  onUpdateClip: (id: string, patch: Partial<VisualMediaState>) => void;
  onMoveClipPosition?: (clipId: string, rawStartSec: number, disableSnap?: boolean) => void;
  onMoveClipGroup?: (clipIds: string[], rawTargetStartSec: number) => void;
  onCloseTimelineGap?: (gapStartSec: number, gapEndSec: number) => void;
  onTrimClipLeftEdge?: (
    clipId: string,
    nextStartSec: number,
    nextDurSec: number,
    nextSourceStartSec?: number
  ) => void;
  onDropBinItemToTimeline?: (binItemId: string, atTimeSec: number) => void;
  onDropFilesToTimeline?: (files: File[], atTimeSec: number) => void;
  onVisualFiles: (files: File[]) => void;
  onReorderClip: (fromIndex: number, toIndex: number) => void;
}

export function TimelineClipsTrack({
  heightPx,
  t,
  audio,
  mediaItems,
  config,
  clipDuration,
  trimBase,
  localTime,
  playheadPct,
  timelineZoom,
  seqViewport,
  manualGaps,
  clipSegments,
  visibleClipEntries,
  relSnapPoints,
  beatGridPoints,
  beatCutTimestamps,
  effectiveSelectedIds,
  selectedFx,
  transMenu,
  setTransMenu,
  dragIndex,
  setDragIndex,
  dragOverIndex,
  setDragOverIndex,
  clipDropPreview,
  setClipDropPreview,
  clipDragHud,
  setClipDragHud,
  setSelectedLoopSegIdx,
  seqInnerRef,
  clipResizeRef,
  lastDragMovedRef,
  openAnchoredPopover,
  closeAllPopovers,
  onSeqScrubPointerDown,
  jumpToClipStart,
  onSelectClip,
  onUpdateClip,
  onMoveClipPosition,
  onMoveClipGroup,
  onCloseTimelineGap,
  onTrimClipLeftEdge,
  onDropBinItemToTimeline,
  onDropFilesToTimeline,
  onVisualFiles,
  onReorderClip,
}: TimelineClipsTrackProps) {
                    const isManualMode = config.slideshowMode === 'manual';
                    const resolveDropInfo = (clientX: number) => {
                      const rect = seqInnerRef.current?.getBoundingClientRect();
                      if (!rect || rect.width <= 0) {
                        return {
                          dropSec: localTime,
                          previewPct: playheadPct,
                          anchoredToPlayhead: false,
                        };
                      }
                      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                      const rawSec = Math.max(0, Number((ratio * clipDuration).toFixed(2)));
                      const gapHit = isManualMode
                        ? manualGaps.find(
                            (g) => rawSec >= g.startSec - 0.06 && rawSec <= g.endSec + 0.06
                          )
                        : undefined;
                      if (gapHit) {
                        const clampedGapSec = Math.max(
                          gapHit.startSec,
                          Math.min(Math.max(gapHit.startSec, gapHit.endSec - 0.02), rawSec)
                        );
                        return {
                          dropSec: Number(clampedGapSec.toFixed(2)),
                          previewPct: Math.max(
                            0,
                            Math.min(100, (gapHit.startSec / clipDuration) * 100)
                          ),
                          anchoredToPlayhead: false,
                          gapStartPct: (gapHit.startSec / clipDuration) * 100,
                          gapWidthPct: (gapHit.durSec / clipDuration) * 100,
                          gapDurSec: gapHit.durSec,
                        };
                      }
                      const overExisting =
                        isManualMode &&
                        clipSegments.some(
                          (s) => rawSec > s.startSec + 0.04 && rawSec < s.endSec - 0.04
                        );
                      if (overExisting) {
                        return {
                          dropSec: rawSec,
                          previewPct: playheadPct,
                          anchoredToPlayhead: true,
                        };
                      }
                      let snappedSec = rawSec;
                      if (config.snapToBeats && relSnapPoints.length > 0) {
                        snappedSec = snapTimeToBeat(rawSec, relSnapPoints, 0.22);
                      }
                      const finalSec = Math.max(0, Number(snappedSec.toFixed(2)));
                      return {
                        dropSec: finalSec,
                        previewPct: Math.max(0, Math.min(100, (finalSec / clipDuration) * 100)),
                        anchoredToPlayhead: false,
                      };
                    };

                    return (
                      <div
                        
                        style={{ height: `${heightPx}px` }}
                        onDragOver={(e) => {
                          const hasBin = e.dataTransfer.types.includes('application/x-neuromicon-bin-id');
                          const hasFiles = e.dataTransfer.types.includes('Files');
                          if (!hasBin && !hasFiles) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = 'copy';
                          const info = resolveDropInfo(e.clientX);
                          setClipDropPreview({
                            pct: info.previewPct,
                            anchoredToPlayhead: info.anchoredToPlayhead,
                            gapStartPct: info.gapStartPct,
                            gapWidthPct: info.gapWidthPct,
                            gapDurSec: info.gapDurSec,
                          });
                        }}
                        onDragLeave={(e) => {
                          if (
                            e.currentTarget === e.target ||
                            !e.currentTarget.contains(e.relatedTarget as Node | null)
                          ) {
                            setClipDropPreview(null);
                          }
                        }}
                        onDrop={(e) => {
                          const binId = e.dataTransfer.getData('application/x-neuromicon-bin-id');
                          const files = Array.from(e.dataTransfer.files || []);
                          if (!binId && files.length === 0) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const info = resolveDropInfo(e.clientX);
                          setClipDropPreview(null);
                          if (binId && onDropBinItemToTimeline) {
                            onDropBinItemToTimeline(binId, info.dropSec);
                          } else if (files.length > 0) {
                            if (onDropFilesToTimeline) {
                              onDropFilesToTimeline(files, info.dropSec);
                            } else {
                              onVisualFiles(files);
                            }
                          }
                        }}
                        onPointerDown={(e) => {
                          if (e.target === e.currentTarget) {
                            onSeqScrubPointerDown(e);
                          }
                        }}
                        className={`relative overflow-hidden transition-colors ${
                          clipDropPreview !== null
                            ? 'bg-amber-500/10 ring-1 ring-inset ring-amber-400/70'
                            : 'bg-[#0B0D11]'
                        }`}
                      >
                        {clipDropPreview !== null &&
                          clipDropPreview.gapWidthPct !== undefined &&
                          clipDropPreview.gapStartPct !== undefined && (
                            <div
                              className="absolute top-0 bottom-0 bg-emerald-500/20 border-x border-emerald-400/80 z-[25] pointer-events-none flex items-center justify-center overflow-hidden"
                              style={{
                                left: `${clipDropPreview.gapStartPct}%`,
                                width: `${clipDropPreview.gapWidthPct}%`,
                              }}
                            >
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500 text-zinc-950 text-[8.5px] font-mono font-bold shadow whitespace-nowrap">
                                {t.timelineDropFillGapBadge} {clipDropPreview.gapDurSec?.toFixed(1)}s
                              </span>
                            </div>
                          )}

                        {clipDropPreview !== null && clipDropPreview.gapWidthPct === undefined && (
                          <div
                            className="absolute top-0 bottom-0 w-0.5 bg-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.95)] z-30 pointer-events-none"
                            style={{ left: `${clipDropPreview.pct}%` }}
                          >
                            {clipDropPreview.anchoredToPlayhead && (
                              <span className="absolute top-1 left-1 px-1 py-0.5 rounded bg-amber-500 text-zinc-950 text-[8px] font-mono font-bold shadow whitespace-nowrap">
                                ▶+
                              </span>
                            )}
                          </div>
                        )}

                        {isManualMode &&
                          onCloseTimelineGap &&
                          manualGaps.map((gap) => {
                            const gapLeftPct = (gap.startSec / clipDuration) * 100;
                            const gapWidthPct = Math.max(
                              0,
                              Math.min(100 - gapLeftPct, (gap.durSec / clipDuration) * 100)
                            );
                            if (gapWidthPct < 0.8) return null;
                            return (
                              <button
                                key={`gap-${gap.startSec}-${gap.endSec}`}
                                type="button"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onCloseTimelineGap(gap.startSec, gap.endSec);
                                }}
                                style={{ left: `${gapLeftPct}%`, width: `${gapWidthPct}%` }}
                                title={`${t.timelineCloseGapBtn} (${gap.durSec.toFixed(1)}s)`}
                                className="absolute top-1 bottom-1 border border-dashed border-[#2C3447] hover:border-amber-400/75 bg-[#121620]/55 hover:bg-amber-500/15 rounded-xs z-10 flex items-center justify-center gap-1 text-[8.5px] font-mono text-gray-400 hover:text-amber-200 cursor-pointer transition-colors overflow-hidden px-1"
                              >
                                <ArrowLeftRight className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
                                <span className="truncate">{gap.durSec.toFixed(1)}s</span>
                              </button>
                            );
                          })}

                        {clipSegments.length > 0 ? (
                          visibleClipEntries.map(({ seg, idx }) => {
                            const clip = mediaItems[seg.clipIndex];
                            if (!clip) return null;
                            const segDur = seg.endSec - seg.startSec;
                            const leftPct = Math.max(0, Math.min(100, (seg.startSec / clipDuration) * 100));
                            const widthPct = Math.max(0, Math.min(100 - leftPct, (segDur / clipDuration) * 100));
                            const isSelected = !selectedFx && effectiveSelectedIds.includes(clip.id);
                            const isPlayheadInside =
                              localTime >= seg.startSec && localTime < seg.endSec + 0.001;
                            const isDragOver =
                              dragOverIndex === seg.clipIndex && dragIndex !== seg.clipIndex;
                            const prevSeg = idx > 0 ? clipSegments[idx - 1] : null;
                            const nextSeg = idx < clipSegments.length - 1 ? clipSegments[idx + 1] : null;
                            const isTouchingNext = Boolean(
                              nextSeg && nextSeg.startSec - seg.endSec <= 0.08
                            );
                            const prevLimitSec = prevSeg ? prevSeg.endSec : 0;
                            const nextLimitSec = nextSeg
                              ? nextSeg.startSec
                              : audio
                                ? clipDuration
                                : 3600;
                            const segLeftPct = (seg.endSec / clipDuration) * 100;
                            const activeHud =
                              clipDragHud && clipDragHud.clipId === clip.id ? clipDragHud : null;
                            const approxClipPx =
                              (widthPct / 100) * Math.max(120, seqViewport.viewWidth * timelineZoom);
                            const showTrimHandles =
                              !seg.isLoopRepeat &&
                              (isSelected || approxClipPx >= NARROW_CLIP_HIDE_UNSELECTED_TRIM_PX);

                            return (
                              <React.Fragment key={`${clip.id}-${idx}`}>
                                <div
                                  draggable={!isManualMode && !seg.isLoopRepeat}
                                  onDragStart={() => {
                                    if (!isManualMode) setDragIndex(seg.clipIndex);
                                  }}
                                  onDragOver={(e) => {
                                    if (isManualMode) return;
                                    e.preventDefault();
                                    setDragOverIndex(seg.clipIndex);
                                  }}
                                  onDragLeave={() => setDragOverIndex(null)}
                                  onDrop={(e) => {
                                    if (isManualMode) return;
                                    if (dragIndex !== null && dragIndex !== seg.clipIndex) {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      onReorderClip(dragIndex, seg.clipIndex);
                                    }
                                    setDragIndex(null);
                                    setDragOverIndex(null);
                                  }}
                                  onDragEnd={() => {
                                    setDragIndex(null);
                                    setDragOverIndex(null);
                                  }}
                                  onPointerDown={(e) => {
                                    if (e.button !== 0) return;
                                    if (!isManualMode) return;
                                    e.stopPropagation();
                                    lastDragMovedRef.current = false;
                                    setSelectedLoopSegIdx(null);
                                    if (e.metaKey || e.ctrlKey || e.shiftKey) {
                                      return;
                                    }
                                    const activeGroupIds = effectiveSelectedIds.includes(clip.id)
                                      ? effectiveSelectedIds
                                      : [clip.id];
                                    const groupSegs = clipSegments.filter((s) =>
                                      activeGroupIds.includes(mediaItems[s.clipIndex]?.id || '')
                                    );
                                    const groupStartSec =
                                      groupSegs.length > 0
                                        ? Math.min(...groupSegs.map((s) => s.startSec))
                                        : seg.startSec;
                                    const groupTotalDurSec =
                                      groupSegs.length > 0
                                        ? groupSegs.reduce((sum, s) => sum + (s.endSec - s.startSec), 0)
                                        : segDur;
                                    if (onMoveClipGroup || onMoveClipPosition) {
                                      clipResizeRef.current = {
                                        clipId: clip.id,
                                        mode: 'move',
                                        kind: clip.kind,
                                        segStartSec: seg.startSec,
                                        groupClipIds: activeGroupIds,
                                        groupStartSec,
                                        groupTotalDurSec,
                                        origSourceStartSec: clip.sourceStartSec || 0,
                                        playbackRate: clip.playbackRate || 1,
                                        startX: e.clientX,
                                        startDur: segDur,
                                        prevLimitSec,
                                        nextLimitSec,
                                        trackScaleSec: clipDuration,
                                        hasMoved: false,
                                      };
                                      safeSetPointerCapture(e.currentTarget, e.pointerId);
                                    }
                                  }}
                                  onPointerMove={(e) => {
                                    const drag = clipResizeRef.current;
                                    if (!drag || drag.clipId !== clip.id) return;
                                    if ((e.buttons & 1) === 0) return;
                                    if (drag.mode === 'move' && (onMoveClipGroup || onMoveClipPosition)) {
                                      if (
                                        !drag.hasMoved &&
                                        Math.abs(e.clientX - drag.startX) < CLIP_MOVE_DRAG_THRESHOLD_PX
                                      ) {
                                        return;
                                      }
                                      if (!drag.hasMoved && !effectiveSelectedIds.includes(clip.id)) {
                                        onSelectClip(clip.id);
                                      }
                                      drag.hasMoved = true;
                                      lastDragMovedRef.current = true;
                                      const seqW =
                                        seqInnerRef.current?.getBoundingClientRect().width || 600;
                                      const deltaSec =
                                        ((e.clientX - drag.startX) / seqW) * drag.trackScaleSec;
                                      const baseStart = drag.groupStartSec ?? drag.segStartSec;
                                      const totalDur = drag.groupTotalDurSec ?? drag.startDur;
                                      const proposed = Math.max(0, baseStart + deltaSec);
                                      if (onMoveClipGroup && drag.groupClipIds && drag.groupClipIds.length > 0) {
                                        onMoveClipGroup(drag.groupClipIds, proposed);
                                      } else if (onMoveClipPosition) {
                                        onMoveClipPosition(clip.id, proposed);
                                      }
                                      setClipDragHud({
                                        clipId: clip.id,
                                        mode: 'move',
                                        startSec: Number(proposed.toFixed(1)),
                                        endSec: Number((proposed + totalDur).toFixed(1)),
                                        durSec: Number(totalDur.toFixed(1)),
                                      });
                                    }
                                  }}
                                  onPointerUp={(e) => {
                                    safeReleasePointerCapture(e.currentTarget, e.pointerId);
                                    if (clipResizeRef.current?.clipId === clip.id) {
                                      e.stopPropagation();
                                      const moved = clipResizeRef.current.hasMoved;
                                      lastDragMovedRef.current = moved;
                                      clipResizeRef.current = null;
                                      setClipDragHud(null);
                                      if (moved) {
                                        // Guard against browsers omitting click after pointer-capture drag so next click is never swallowed
                                        window.setTimeout(() => {
                                          lastDragMovedRef.current = false;
                                        }, 0);
                                      }
                                    }
                                  }}
                                  onPointerCancel={(e) => {
                                    safeReleasePointerCapture(e.currentTarget, e.pointerId);
                                    if (clipResizeRef.current?.clipId === clip.id) {
                                      clipResizeRef.current = null;
                                      setClipDragHud(null);
                                    }
                                    lastDragMovedRef.current = false;
                                  }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (lastDragMovedRef.current) {
                                      lastDragMovedRef.current = false;
                                      return;
                                    }
                                    onSelectClip(clip.id, {
                                      shiftKey: e.shiftKey,
                                      metaKey: e.metaKey,
                                      ctrlKey: e.ctrlKey,
                                    });
                                    setSelectedLoopSegIdx(seg.isLoopRepeat ? idx : null);
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    onSelectClip(clip.id);
                                    setSelectedLoopSegIdx(seg.isLoopRepeat ? idx : null);
                                    jumpToClipStart(clip.id);
                                  }}
                                  style={{
                                    left: `${leftPct}%`,
                                    width: `${widthPct}%`,
                                    minWidth: widthPct > 0.05 && leftPct < 99.6 ? '3px' : undefined,
                                  }}
                                  title={`${clip.fileName} · ${seg.startSec.toFixed(1)}s–${seg.endSec.toFixed(1)}s (${segDur.toFixed(1)}s)`}
                                  className={`absolute top-0 bottom-0 border-x border-[#262B38] px-1.5 flex items-center text-left transition-colors group ${
                                    isSelected ? 'overflow-visible' : 'overflow-hidden'
                                  } ${
                                    isManualMode
                                      ? 'cursor-grab active:cursor-grabbing'
                                      : 'cursor-pointer'
                                  } ${
                                    seg.isLoopRepeat
                                      ? 'bg-[#11141C]/80 opacity-85 border-dashed text-gray-400'
                                      : isDragOver
                                        ? 'ring-2 ring-inset ring-amber-400 bg-amber-500/25'
                                        : isSelected
                                          ? 'bg-amber-500/20 text-amber-100 ring-1 ring-inset ring-amber-400 z-[22]'
                                          : clip.locked
                                            ? 'bg-[#12202B] hover:bg-[#162735] text-cyan-100 ring-1 ring-inset ring-cyan-500/45'
                                            : isPlayheadInside
                                              ? 'bg-[#1D2434] text-gray-100'
                                              : 'bg-[#141821] hover:bg-[#191E2A] text-gray-300'
                                  }`}
                                >
                                  <div className="flex items-center gap-1 overflow-hidden w-full h-full pointer-events-none">
                                    <span className="text-[9px] font-mono text-gray-500 shrink-0">
                                      #{seg.clipIndex + 1}
                                    </span>
                                    {clip.locked && (
                                      <Lock
                                        className="w-2.5 h-2.5 text-cyan-300 shrink-0"
                                        aria-hidden="true"
                                      />
                                    )}
                                    {clip.kind === 'image' ? (
                                      <img
                                        src={clip.url}
                                        alt=""
                                        loading="lazy"
                                        decoding="async"
                                        referrerPolicy="no-referrer"
                                        className="w-6 h-6 rounded-xs object-cover shrink-0"
                                      />
                                    ) : clip.kind === 'generator' ? (
                                      <Orbit
                                        className="w-3.5 h-3.5 text-amber-400 shrink-0"
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    <span className="text-[10px] font-medium truncate">
                                      {clip.fileName}
                                    </span>
                                    {seg.isLoopRepeat && (
                                      <span className="px-1 py-0.2 rounded bg-[#0B0D11]/90 border border-[#262B38] text-[8px] font-mono text-amber-300/90 shrink-0">
                                        {t.loopRepeatBadge}
                                      </span>
                                    )}
                                    {clip.overlayEffect && (
                                      <span
                                        title={`${t.clipOverlayTitle}: ${clip.overlayEffect.effect}`}
                                        className="px-1 py-0.2 rounded bg-cyan-500/20 border border-cyan-500/50 text-[8px] font-mono text-cyan-200 shrink-0"
                                      >
                                        FX
                                      </span>
                                    )}
                                    {clip.kind === 'video' && !clip.clipAudioMuted && (
                                      <Volume2 className="w-2.5 h-2.5 text-amber-300 shrink-0" />
                                    )}
                                    <span className="ml-auto mr-1.5 px-1 py-0.5 rounded bg-[#0B0D11]/80 border border-[#262B38] text-[9px] font-mono tabular-nums text-amber-300 shrink-0">
                                      {segDur.toFixed(1)}s
                                    </span>
                                  </div>

                                  {/* Live Edge Trim / Move Readout */}
                                  {activeHud && (
                                    <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 z-30 px-1.5 py-0 rounded bg-[#0B0D11]/95 border border-amber-400/80 text-[8.5px] font-mono tabular-nums text-amber-200 shadow pointer-events-none whitespace-nowrap">
                                      {activeHud.mode === 'left'
                                        ? `In ${activeHud.startSec.toFixed(1)}s · ${activeHud.durSec.toFixed(1)}s`
                                        : activeHud.mode === 'right'
                                          ? `Out ${activeHud.endSec.toFixed(1)}s · ${activeHud.durSec.toFixed(1)}s`
                                          : `${activeHud.startSec.toFixed(1)}–${activeHud.endSec.toFixed(1)}s`}
                                    </span>
                                  )}

                                  {/* Left-Edge Trim Handle */}
                                  {isManualMode && showTrimHandles && (
                                    <div
                                      onPointerDown={(e) => {
                                        if (e.button !== 0) return;
                                        e.stopPropagation();
                                        lastDragMovedRef.current = false;
                                        clipResizeRef.current = {
                                          clipId: clip.id,
                                          mode: 'left',
                                          kind: clip.kind,
                                          segStartSec: seg.startSec,
                                          origSourceStartSec: clip.sourceStartSec || 0,
                                          playbackRate: clip.playbackRate || 1,
                                          startX: e.clientX,
                                          startDur: segDur,
                                          prevLimitSec,
                                          nextLimitSec,
                                          trackScaleSec: clipDuration,
                                          hasMoved: false,
                                        };
                                        safeSetPointerCapture(e.currentTarget, e.pointerId);
                                        onSelectClip(clip.id);
                                      }}
                                      onPointerMove={(e) => {
                                        const drag = clipResizeRef.current;
                                        if (!drag || drag.clipId !== clip.id || drag.mode !== 'left')
                                          return;
                                        if ((e.buttons & 1) === 0) return;
                                        if (
                                          !drag.hasMoved &&
                                          Math.abs(e.clientX - drag.startX) < CLIP_TRIM_DRAG_THRESHOLD_PX
                                        ) {
                                          return;
                                        }
                                        drag.hasMoved = true;
                                        lastDragMovedRef.current = true;
                                        const seqW =
                                          seqInnerRef.current?.getBoundingClientRect().width || 600;
                                        const deltaSec =
                                          ((e.clientX - drag.startX) / seqW) * drag.trackScaleSec;
                                        const fixedEnd = drag.segStartSec + drag.startDur;
                                        const minBound =
                                          config.timelineStretchMode === 'overlap'
                                            ? 0
                                            : drag.prevLimitSec;
                                        let nextStart = Math.max(
                                          minBound,
                                          Math.min(fixedEnd - 0.5, drag.segStartSec + deltaSec)
                                        );
                                        if (config.snapToBeats && beatGridPoints.length > 0) {
                                          const snapThresh = Math.min(
                                            0.16,
                                            Math.max(0.05, (8 / seqW) * drag.trackScaleSec)
                                          );
                                          const snapPool = [
                                            0,
                                            ...beatGridPoints,
                                            ...beatCutTimestamps,
                                            drag.prevLimitSec,
                                          ];
                                          const snapped = snapTimeToBeat(
                                            nextStart,
                                            snapPool,
                                            snapThresh
                                          );
                                          nextStart = Math.max(
                                            minBound,
                                            Math.min(fixedEnd - 0.5, snapped)
                                          );
                                        }
                                        const roundedStart = Number(nextStart.toFixed(2));
                                        const nextDur = Number(
                                          Math.max(0.5, fixedEnd - roundedStart).toFixed(2)
                                        );
                                        const nextSourceStart =
                                          drag.kind === 'video'
                                            ? Math.max(
                                                0,
                                                Number(
                                                  (
                                                    drag.origSourceStartSec +
                                                    (roundedStart - drag.segStartSec) *
                                                      drag.playbackRate
                                                  ).toFixed(2)
                                                )
                                              )
                                            : undefined;
                                        setClipDragHud({
                                          clipId: clip.id,
                                          mode: 'left',
                                          startSec: roundedStart,
                                          endSec: fixedEnd,
                                          durSec: nextDur,
                                        });
                                        if (onTrimClipLeftEdge) {
                                          onTrimClipLeftEdge(
                                            clip.id,
                                            roundedStart,
                                            nextDur,
                                            nextSourceStart
                                          );
                                        } else {
                                          onUpdateClip(clip.id, {
                                            startSec: roundedStart,
                                            durationSec: nextDur,
                                            ...(nextSourceStart !== undefined
                                              ? { sourceStartSec: nextSourceStart }
                                              : {}),
                                          });
                                        }
                                      }}
                                      onPointerUp={(e) => {
                                        e.stopPropagation();
                                        safeReleasePointerCapture(e.currentTarget, e.pointerId);
                                        clipResizeRef.current = null;
                                        lastDragMovedRef.current = false;
                                        setClipDragHud(null);
                                      }}
                                      onPointerCancel={(e) => {
                                        safeReleasePointerCapture(e.currentTarget, e.pointerId);
                                        clipResizeRef.current = null;
                                        lastDragMovedRef.current = false;
                                        setClipDragHud(null);
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      title={t.trimStartHandleAria}
                                      className={`group/trim-l absolute top-0 bottom-0 cursor-ew-resize flex items-center justify-start hover:bg-amber-400/35 transition-colors ${
                                        isSelected
                                          ? '-left-1 w-3 z-30 pl-1'
                                          : 'left-0 w-2 min-w-[5px] z-20 pl-0.5'
                                      }`}
                                    >
                                      <span
                                        className={`w-0.5 h-5 rounded-full transition-all ${
                                          isSelected
                                            ? 'bg-amber-300/95 group-hover/trim-l:w-1 group-hover/trim-l:bg-amber-200 group-hover/trim-l:shadow-[0_0_6px_rgba(245,158,11,0.9)]'
                                            : 'bg-gray-500/45 group-hover:bg-amber-400/80 group-hover/trim-l:w-1 group-hover/trim-l:bg-amber-300'
                                        }`}
                                      />
                                    </div>
                                  )}

                                  {/* Right-Edge Duration Resize Handle (Push/Shift or Overlap downstream clips) */}
                                  {showTrimHandles && (
                                    <div
                                      onPointerDown={(e) => {
                                        if (e.button !== 0) return;
                                        e.stopPropagation();
                                        lastDragMovedRef.current = false;
                                        clipResizeRef.current = {
                                          clipId: clip.id,
                                          mode: 'right',
                                          kind: clip.kind,
                                          segStartSec: seg.startSec,
                                          origSourceStartSec: clip.sourceStartSec || 0,
                                          playbackRate: clip.playbackRate || 1,
                                          startX: e.clientX,
                                          startDur: segDur,
                                          prevLimitSec,
                                          nextLimitSec,
                                          trackScaleSec: clipDuration,
                                          hasMoved: false,
                                        };
                                        safeSetPointerCapture(e.currentTarget, e.pointerId);
                                        onSelectClip(clip.id);
                                      }}
                                      onPointerMove={(e) => {
                                        const drag = clipResizeRef.current;
                                        if (!drag || drag.clipId !== clip.id || drag.mode !== 'right')
                                          return;
                                        if ((e.buttons & 1) === 0) return;
                                        if (
                                          !drag.hasMoved &&
                                          Math.abs(e.clientX - drag.startX) < CLIP_TRIM_DRAG_THRESHOLD_PX
                                        ) {
                                          return;
                                        }
                                        drag.hasMoved = true;
                                        lastDragMovedRef.current = true;
                                        const seqW =
                                          seqInnerRef.current?.getBoundingClientRect().width || 600;
                                        const deltaSec =
                                          ((e.clientX - drag.startX) / seqW) * drag.trackScaleSec;
                                        const maxDur = audio
                                          ? Math.max(0.5, clipDuration - drag.segStartSec)
                                          : Math.max(600, drag.trackScaleSec);
                                        let nextDur = Math.max(
                                          0.5,
                                          Math.min(maxDur, drag.startDur + deltaSec)
                                        );
                                        if (config.snapToBeats) {
                                          const snapThresh = Math.min(
                                            0.16,
                                            Math.max(0.05, (8 / seqW) * drag.trackScaleSec)
                                          );
                                          const proposedEnd = drag.segStartSec + nextDur;
                                          const manRel = config.manualBeatMarkers
                                            .map((m) => Number((m - trimBase).toFixed(3)))
                                            .filter((r) => r >= 0 && r <= clipDuration);
                                          const snapPool = [
                                            ...beatGridPoints,
                                            ...beatCutTimestamps,
                                            ...manRel,
                                            clipDuration,
                                          ];
                                          const snappedEnd = snapTimeToBeat(
                                            proposedEnd,
                                            snapPool,
                                            snapThresh
                                          );
                                          nextDur = Math.max(
                                            0.5,
                                            Math.min(maxDur, snappedEnd - drag.segStartSec)
                                          );
                                        }
                                        const roundedDur = Number(nextDur.toFixed(2));
                                        setClipDragHud({
                                          clipId: clip.id,
                                          mode: 'right',
                                          startSec: drag.segStartSec,
                                          endSec: drag.segStartSec + roundedDur,
                                          durSec: roundedDur,
                                        });
                                        onUpdateClip(clip.id, {
                                          durationSec: roundedDur,
                                        });
                                      }}
                                      onPointerUp={(e) => {
                                        e.stopPropagation();
                                        safeReleasePointerCapture(e.currentTarget, e.pointerId);
                                        clipResizeRef.current = null;
                                        lastDragMovedRef.current = false;
                                        setClipDragHud(null);
                                      }}
                                      onPointerCancel={(e) => {
                                        safeReleasePointerCapture(e.currentTarget, e.pointerId);
                                        clipResizeRef.current = null;
                                        lastDragMovedRef.current = false;
                                        setClipDragHud(null);
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      title={t.trimEndHandleAria}
                                      className={`group/trim-r absolute top-0 bottom-0 cursor-ew-resize flex items-center justify-end hover:bg-amber-400/35 transition-colors ${
                                        isSelected
                                          ? '-right-1 w-3 z-30 pr-1'
                                          : 'right-0 w-2 min-w-[5px] z-20 pr-0.5'
                                      }`}
                                    >
                                      <span
                                        className={`w-0.5 h-5 rounded-full transition-all ${
                                          isSelected
                                            ? 'bg-amber-300/95 group-hover/trim-r:w-1 group-hover/trim-r:bg-amber-200 group-hover/trim-r:shadow-[0_0_6px_rgba(245,158,11,0.9)]'
                                            : 'bg-gray-500/45 group-hover:bg-amber-400/80 group-hover/trim-r:w-1 group-hover/trim-r:bg-amber-300'
                                        }`}
                                      />
                                    </div>
                                  )}
                                </div>

                                {/* Boundary Transition Pill positioned cleanly on top seam so trim handles remain accessible */}
                                {isTouchingNext && mediaItems.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const isSame = transMenu?.clipId === clip.id;
                                      closeAllPopovers();
                                      if (!isSame) {
                                        setTransMenu({
                                          clipId: clip.id,
                                          coords: openAnchoredPopover(e.currentTarget, 224),
                                        });
                                      }
                                    }}
                                    style={{ left: `${segLeftPct}%` }}
                                    title={`${t.clipTransitionLabel}: ${clip.transitionOut}`}
                                    className={`absolute top-0.5 -translate-x-1/2 z-20 px-1 py-0 rounded border text-[7.5px] leading-[13px] font-mono cursor-pointer shadow ${
                                      transMenu?.clipId === clip.id
                                        ? 'bg-amber-500 text-zinc-950 border-amber-300 font-bold'
                                        : 'bg-[#0E1016]/95 border-[#323849] hover:border-amber-400 text-amber-300'
                                    }`}
                                  >
                                    {transitionShortTag(
                                      config.slideshowMode === 'custom_durations' ||
                                        config.slideshowMode === 'manual'
                                        ? clip.transitionOut
                                        : config.transitionType
                                    )}
                                  </button>
                                )}
                              </React.Fragment>
                            );
                          })
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[11px] text-gray-500 px-2 truncate pointer-events-none">
                            {isManualMode ? t.timelineGapHint : t.timelineEmptyHint}
                          </div>
                        )}
                      </div>
                    );
}
