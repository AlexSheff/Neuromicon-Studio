import { Orbit } from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import {
  AudioTrackState,
  GeneratorEffectId,
  OverlayLayer,
  StudioConfig,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../../types/studio';
import { snapTimeToBeat, TrackStructureAnalysis } from '../../utils/audioAnalyzer';
import { safeReleasePointerCapture, safeSetPointerCapture } from './timelineUtils';

export interface TimelineOverlaySpan {
  ov: OverlayLayer;
  startSec: number;
  durationSec: number;
}

export interface TimelineFxDragState {
  fxId: string;
  mode: 'move' | 'left' | 'right';
  startX: number;
  origStart: number;
  origDur: number;
  trackScaleSec: number;
}

export interface TimelineOverlayDragState {
  ovId: string;
  mode: 'move' | 'left' | 'right';
  startX: number;
  origStart: number;
  origDur: number;
  trackScaleSec: number;
}

interface TimelineSecondaryTracksProps {
  trackId: 'fx' | 'overlays' | 'audio' | 'subtitles';
  heightPx: number;
  t: ReturnType<typeof tFor>;
  config: StudioConfig;
  audio: AudioTrackState | null;
  clipDuration: number;
  trimBase: number;
  fxOverlays: TimelineGeneratorOverlay[];
  packedFx: { laneByIndex: number[]; laneCount: number };
  selectedClip: VisualMediaState | null;
  selectedFx: TimelineGeneratorOverlay | null;
  overlaySpans: TimelineOverlaySpan[];
  packedOverlays: { laneByIndex: number[]; laneCount: number };
  relSnapPoints: number[];
  songStructure: TrackStructureAnalysis | null;
  beatGridPoints: number[];
  beatDownbeatOffset: number;
  beatCutTimestamps: number[];
  seqInnerRef: React.RefObject<HTMLDivElement | null>;
  seqAudioCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  fxDragRef: React.MutableRefObject<TimelineFxDragState | null>;
  ovDragRef: React.MutableRefObject<TimelineOverlayDragState | null>;
  onAddFxOverlay: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    scope?: 'clip' | 'playhead',
    snapshotGlobalParams?: boolean
  ) => void;
  onSelectFx: (id: string | null) => void;
  onInspectFx: (id: string) => void;
  onUpdateFxOverlay: (id: string, patch: Partial<TimelineGeneratorOverlay>) => void;
  onUpdateOverlay?: (id: string, patch: Partial<OverlayLayer>) => void;
  onSeekAbsolute: (sec: number) => void;
  onToggleBeatMarkerAt: (sec: number) => void;
  onRegenerateSection?: (startSec: number, endSec: number) => void;
  onSeqScrubPointerDown: (e: React.PointerEvent) => void;
  onSeqScrubPointerMove: (e: React.PointerEvent) => void;
}

export function TimelineSecondaryTracks({
  trackId,
  heightPx,
  t,
  config,
  audio,
  clipDuration,
  trimBase,
  fxOverlays,
  packedFx,
  selectedClip,
  selectedFx,
  overlaySpans,
  packedOverlays,
  relSnapPoints,
  songStructure,
  beatGridPoints,
  beatDownbeatOffset,
  beatCutTimestamps,
  seqInnerRef,
  seqAudioCanvasRef,
  fxDragRef,
  ovDragRef,
  onAddFxOverlay,
  onSelectFx,
  onInspectFx,
  onUpdateFxOverlay,
  onUpdateOverlay,
  onSeekAbsolute,
  onToggleBeatMarkerAt,
  onRegenerateSection,
  onSeqScrubPointerDown,
  onSeqScrubPointerMove,
}: TimelineSecondaryTracksProps) {
  if (trackId === 'fx') {
    return (
      <div
        style={{ height: `${heightPx}px` }}
        className="relative overflow-hidden bg-[#090B10] border-t border-[#1E2330]"
      >
        {fxOverlays.length === 0 ? (
          <button
            type="button"
            onClick={() =>
              onAddFxOverlay(
                config.generatorEffect !== 'none'
                  ? (config.generatorEffect as Exclude<GeneratorEffectId, 'none'>)
                  : 'cosmic_particles',
                selectedClip ? 'clip' : 'playhead',
                config.generatorEffect !== 'none'
              )
            }
            className="w-full h-full flex items-center justify-center gap-1.5 text-[10px] text-cyan-300/75 hover:text-cyan-200 hover:bg-cyan-500/8 transition-colors cursor-pointer"
          >
            <Orbit className="w-3 h-3" aria-hidden="true" />
            <span>{t.timelineAddFxEmptyHint}</span>
          </button>
        ) : (
          fxOverlays.map((fx, fxIdx) => {
            const leftPct = Math.max(0, Math.min(99, (fx.startSec / clipDuration) * 100));
            const widthPct = Math.max(
              2,
              Math.min(100 - leftPct, (fx.durationSec / clipDuration) * 100)
            );
            const laneIdx = packedFx.laneByIndex[fxIdx] ?? 0;
            const isSel = selectedFx?.id === fx.id;

            return (
              <div
                key={fx.id}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  onSelectFx(fx.id);
                  fxDragRef.current = {
                    fxId: fx.id,
                    mode: 'move',
                    startX: e.clientX,
                    origStart: fx.startSec,
                    origDur: fx.durationSec,
                    trackScaleSec: clipDuration,
                  };
                  safeSetPointerCapture(e.currentTarget, e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (!fxDragRef.current || fxDragRef.current.fxId !== fx.id) return;
                  if ((e.buttons & 1) === 0) return;
                  const seqW = seqInnerRef.current?.getBoundingClientRect().width || 600;
                  const deltaSec =
                    ((e.clientX - fxDragRef.current.startX) / seqW) *
                    fxDragRef.current.trackScaleSec;
                  const mode = fxDragRef.current.mode;

                  if (mode === 'move') {
                    let nextStart = Math.max(
                      0,
                      Math.min(
                        clipDuration - fxDragRef.current.origDur,
                        fxDragRef.current.origStart + deltaSec
                      )
                    );
                    if (config.snapToBeats && relSnapPoints.length > 0) {
                      nextStart = snapTimeToBeat(nextStart, relSnapPoints, 0.22);
                      nextStart = Math.max(
                        0,
                        Math.min(clipDuration - fxDragRef.current.origDur, nextStart)
                      );
                    }
                    onUpdateFxOverlay(fx.id, {
                      startSec: Number(nextStart.toFixed(2)),
                    });
                  } else if (mode === 'left') {
                    const fixedEnd = fxDragRef.current.origStart + fxDragRef.current.origDur;
                    let nextStart = Math.max(
                      0,
                      Math.min(fixedEnd - 0.4, fxDragRef.current.origStart + deltaSec)
                    );
                    if (config.snapToBeats && relSnapPoints.length > 0) {
                      nextStart = Math.min(
                        fixedEnd - 0.4,
                        snapTimeToBeat(nextStart, relSnapPoints, 0.22)
                      );
                    }
                    onUpdateFxOverlay(fx.id, {
                      startSec: Number(nextStart.toFixed(2)),
                      durationSec: Number((fixedEnd - nextStart).toFixed(2)),
                    });
                  } else if (mode === 'right') {
                    let nextDur = Math.max(
                      0.4,
                      Math.min(
                        clipDuration - fxDragRef.current.origStart,
                        fxDragRef.current.origDur + deltaSec
                      )
                    );
                    if (config.snapToBeats && relSnapPoints.length > 0) {
                      const proposedEnd = fxDragRef.current.origStart + nextDur;
                      const snappedEnd = snapTimeToBeat(proposedEnd, relSnapPoints, 0.22);
                      nextDur = Math.max(
                        0.4,
                        Math.min(
                          clipDuration - fxDragRef.current.origStart,
                          snappedEnd - fxDragRef.current.origStart
                        )
                      );
                    }
                    onUpdateFxOverlay(fx.id, {
                      durationSec: Number(nextDur.toFixed(2)),
                    });
                  }
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  safeReleasePointerCapture(e.currentTarget, e.pointerId);
                  fxDragRef.current = null;
                }}
                onPointerCancel={(e) => {
                  safeReleasePointerCapture(e.currentTarget, e.pointerId);
                  fxDragRef.current = null;
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onInspectFx(fx.id);
                  onSeekAbsolute(trimBase + fx.startSec);
                }}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                  top: `${2 + laneIdx * 24}px`,
                  height: '20px',
                }}
                title={`${fx.name} · ${fx.startSec.toFixed(1)}s → ${(
                  fx.startSec + fx.durationSec
                ).toFixed(1)}s`}
                className={`absolute rounded-xs border px-1.5 flex items-center gap-1 overflow-hidden cursor-grab active:cursor-grabbing transition-colors ${
                  isSel
                    ? 'border-cyan-300 bg-cyan-500/25 text-cyan-50 ring-1 ring-cyan-300/60 z-10'
                    : 'border-cyan-500/45 bg-cyan-500/12 hover:bg-cyan-500/18 text-cyan-200'
                }`}
              >
                <Orbit
                  className="w-2.5 h-2.5 text-cyan-300 shrink-0 pointer-events-none"
                  aria-hidden="true"
                />
                <span className="text-[9.5px] font-medium truncate pointer-events-none">
                  {fx.name}
                </span>
                <span className="ml-auto mr-1 text-[8.5px] font-mono tabular-nums text-cyan-200/80 shrink-0 pointer-events-none">
                  {fx.durationSec.toFixed(1)}s
                </span>

                {/* Left Edge Trim Handle */}
                <div
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    onSelectFx(fx.id);
                    fxDragRef.current = {
                      fxId: fx.id,
                      mode: 'left',
                      startX: e.clientX,
                      origStart: fx.startSec,
                      origDur: fx.durationSec,
                      trackScaleSec: clipDuration,
                    };
                    safeSetPointerCapture(e.currentTarget, e.pointerId);
                  }}
                  onPointerUp={(e) => {
                    e.stopPropagation();
                    safeReleasePointerCapture(e.currentTarget, e.pointerId);
                    fxDragRef.current = null;
                  }}
                  onPointerCancel={(e) => {
                    safeReleasePointerCapture(e.currentTarget, e.pointerId);
                    fxDragRef.current = null;
                  }}
                  className="absolute top-0 left-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-cyan-300/80"
                />

                {/* Right Edge Resize Handle */}
                <div
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    onSelectFx(fx.id);
                    fxDragRef.current = {
                      fxId: fx.id,
                      mode: 'right',
                      startX: e.clientX,
                      origStart: fx.startSec,
                      origDur: fx.durationSec,
                      trackScaleSec: clipDuration,
                    };
                    safeSetPointerCapture(e.currentTarget, e.pointerId);
                  }}
                  onPointerUp={(e) => {
                    e.stopPropagation();
                    safeReleasePointerCapture(e.currentTarget, e.pointerId);
                    fxDragRef.current = null;
                  }}
                  onPointerCancel={(e) => {
                    safeReleasePointerCapture(e.currentTarget, e.pointerId);
                    fxDragRef.current = null;
                  }}
                  className="absolute top-0 right-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-cyan-300/80"
                />
              </div>
            );
          })
        )}
      </div>
    );
  }

  if (trackId === 'overlays') {
    return (
      <div
        style={{ height: `${heightPx}px` }}
        className="relative overflow-hidden bg-[#090C11] border-t border-[#1E2330]"
      >
        {overlaySpans.map((item, ovIdx) => {
          const { ov, startSec, durationSec } = item;
          const leftPct = Math.max(0, Math.min(99, (startSec / clipDuration) * 100));
          const widthPct = Math.max(2, Math.min(100 - leftPct, (durationSec / clipDuration) * 100));
          const laneIdx = packedOverlays.laneByIndex[ovIdx] ?? 0;
          return (
            <div
              key={ov.id}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                if (!onUpdateOverlay) return;
                ovDragRef.current = {
                  ovId: ov.id,
                  mode: 'move',
                  startX: e.clientX,
                  origStart: startSec,
                  origDur: durationSec,
                  trackScaleSec: clipDuration,
                };
                safeSetPointerCapture(e.currentTarget, e.pointerId);
              }}
              onPointerMove={(e) => {
                if (!onUpdateOverlay || !ovDragRef.current || ovDragRef.current.ovId !== ov.id)
                  return;
                if ((e.buttons & 1) === 0) return;
                const seqW = seqInnerRef.current?.getBoundingClientRect().width || 600;
                const deltaSec =
                  ((e.clientX - ovDragRef.current.startX) / seqW) * ovDragRef.current.trackScaleSec;
                if (ovDragRef.current.mode === 'move') {
                  let nextStart = Math.max(
                    0,
                    Math.min(
                      clipDuration - ovDragRef.current.origDur,
                      ovDragRef.current.origStart + deltaSec
                    )
                  );
                  if (config.snapToBeats && relSnapPoints.length > 0) {
                    nextStart = Math.max(
                      0,
                      Math.min(
                        clipDuration - ovDragRef.current.origDur,
                        snapTimeToBeat(nextStart, relSnapPoints, 0.22)
                      )
                    );
                  }
                  onUpdateOverlay(ov.id, {
                    startSec: Number(nextStart.toFixed(2)),
                  });
                } else if (ovDragRef.current.mode === 'left') {
                  const fixedEnd = ovDragRef.current.origStart + ovDragRef.current.origDur;
                  let nextStart = Math.max(
                    0,
                    Math.min(fixedEnd - 0.4, ovDragRef.current.origStart + deltaSec)
                  );
                  if (config.snapToBeats && relSnapPoints.length > 0) {
                    nextStart = Math.min(
                      fixedEnd - 0.4,
                      snapTimeToBeat(nextStart, relSnapPoints, 0.22)
                    );
                  }
                  onUpdateOverlay(ov.id, {
                    startSec: Number(nextStart.toFixed(2)),
                    durationSec: Number((fixedEnd - nextStart).toFixed(2)),
                  });
                } else {
                  let nextDur = Math.max(
                    0.4,
                    Math.min(
                      clipDuration - ovDragRef.current.origStart,
                      ovDragRef.current.origDur + deltaSec
                    )
                  );
                  if (config.snapToBeats && relSnapPoints.length > 0) {
                    const proposedEnd = ovDragRef.current.origStart + nextDur;
                    const snappedEnd = snapTimeToBeat(proposedEnd, relSnapPoints, 0.22);
                    nextDur = Math.max(
                      0.4,
                      Math.min(
                        clipDuration - ovDragRef.current.origStart,
                        snappedEnd - ovDragRef.current.origStart
                      )
                    );
                  }
                  onUpdateOverlay(ov.id, {
                    durationSec: Number(nextDur.toFixed(2)),
                  });
                }
              }}
              onPointerUp={(e) => {
                e.stopPropagation();
                safeReleasePointerCapture(e.currentTarget, e.pointerId);
                ovDragRef.current = null;
              }}
              onPointerCancel={(e) => {
                safeReleasePointerCapture(e.currentTarget, e.pointerId);
                ovDragRef.current = null;
              }}
              onClick={() => onSeekAbsolute(trimBase + startSec)}
              style={{
                left: `${leftPct}%`,
                width: `${widthPct}%`,
                top: `${2 + laneIdx * 22}px`,
                height: '18px',
              }}
              title={`${ov.text || ov.label} · ${startSec.toFixed(1)}s`}
              className="group absolute rounded-xs border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 px-1.5 flex items-center gap-1 overflow-hidden cursor-grab active:cursor-grabbing text-emerald-200"
            >
              <div
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  if (!onUpdateOverlay) return;
                  ovDragRef.current = {
                    ovId: ov.id,
                    mode: 'left',
                    startX: e.clientX,
                    origStart: startSec,
                    origDur: durationSec,
                    trackScaleSec: clipDuration,
                  };
                  safeSetPointerCapture(e.currentTarget, e.pointerId);
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  safeReleasePointerCapture(e.currentTarget, e.pointerId);
                  ovDragRef.current = null;
                }}
                onPointerCancel={(e) => {
                  safeReleasePointerCapture(e.currentTarget, e.pointerId);
                  ovDragRef.current = null;
                }}
                className="absolute top-0 left-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-300/80"
              />
              <span className="text-[9px] font-medium truncate pointer-events-none">
                {ov.text || ov.label}
              </span>
              <div
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.stopPropagation();
                  if (!onUpdateOverlay) return;
                  ovDragRef.current = {
                    ovId: ov.id,
                    mode: 'right',
                    startX: e.clientX,
                    origStart: startSec,
                    origDur: durationSec,
                    trackScaleSec: clipDuration,
                  };
                  safeSetPointerCapture(e.currentTarget, e.pointerId);
                }}
                onPointerUp={(e) => {
                  e.stopPropagation();
                  safeReleasePointerCapture(e.currentTarget, e.pointerId);
                  ovDragRef.current = null;
                }}
                onPointerCancel={(e) => {
                  safeReleasePointerCapture(e.currentTarget, e.pointerId);
                  ovDragRef.current = null;
                }}
                className="absolute top-0 right-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-300/80"
              />
            </div>
          );
        })}
      </div>
    );
  }

  if (trackId === 'audio') {
    return (
      <div
        style={{ height: `${heightPx}px` }}
        onPointerDown={onSeqScrubPointerDown}
        onPointerMove={onSeqScrubPointerMove}
        onDoubleClick={(e) => {
          if (!seqInnerRef.current) return;
          const rect = seqInnerRef.current.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          onToggleBeatMarkerAt(trimBase + ratio * clipDuration);
        }}
        title={t.audioTrackDoubleClickHint}
        className="relative overflow-hidden bg-[#0B0D11] border-t border-[#1E2330] cursor-ew-resize"
      >
        {audio && config.fadeOutSec > 0.1 && (
          <div
            className="absolute top-0 bottom-0 right-0 bg-gradient-to-r from-transparent to-black/75 pointer-events-none"
            style={{
              width: `${Math.min(100, (config.fadeOutSec / clipDuration) * 100)}%`,
            }}
          />
        )}

        <canvas
          ref={seqAudioCanvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none"
        />

        {songStructure &&
          songStructure.segments.length > 0 &&
          songStructure.segments.map((seg, sIdx) => {
            const leftPct = Math.max(0, Math.min(100, (seg.startSec / clipDuration) * 100));
            const endPct = Math.max(leftPct, Math.min(100, (seg.endSec / clipDuration) * 100));
            const wPct = Math.max(0.25, endPct - leftPct);
            const colorCls =
              seg.type === 'drop'
                ? 'bg-rose-500/75'
                : seg.type === 'buildup'
                  ? 'bg-amber-400/75'
                  : seg.type === 'beatless'
                    ? 'bg-indigo-400/70'
                    : seg.type === 'intro'
                      ? 'bg-sky-400/70'
                      : seg.type === 'outro'
                        ? 'bg-slate-400/65'
                        : 'bg-emerald-500/65';
            return (
              <div
                key={`seg-${sIdx}-${seg.type}`}
                className={`group absolute top-0 h-3 ${colorCls} flex items-center justify-center ${
                  onRegenerateSection
                    ? 'pointer-events-auto cursor-pointer hover:brightness-125'
                    : 'pointer-events-none h-[3px]'
                }`}
                style={{ left: `${leftPct}%`, width: `${wPct}%` }}
                title={
                  onRegenerateSection
                    ? `${seg.type.toUpperCase()} (${seg.startSec.toFixed(1)}–${seg.endSec.toFixed(1)}s) · ${t.timelineRegenSection}`
                    : `${seg.type.toUpperCase()} (${seg.startSec.toFixed(1)}–${seg.endSec.toFixed(1)}s)`
                }
                onClick={(e) => {
                  if (!onRegenerateSection) return;
                  e.stopPropagation();
                  onRegenerateSection(seg.startSec, seg.endSec);
                }}
              >
                {onRegenerateSection && wPct >= 5 && (
                  <span className="text-[8px] font-bold uppercase tracking-wider text-zinc-950/90 opacity-85 group-hover:opacity-100 truncate px-0.5 select-none">
                    {seg.type}
                  </span>
                )}
              </div>
            );
          })}

        {beatGridPoints.map((b, idx) => {
          if (b <= 0.02 || b >= clipDuration) return null;
          const isDownbeat = (((idx - beatDownbeatOffset) % 4) + 4) % 4 === 0;
          const strengthVal = songStructure?.beatStrength?.[idx + 1] ?? 0;
          const vocalVal = songStructure?.vocalMelodyFlux?.[idx + 1] ?? 0;
          const isStrongAccent = strengthVal >= 0.74 || vocalVal >= 0.74;
          return (
            <div
              key={`grid-${idx}-${b}`}
              className={`absolute pointer-events-none ${
                isDownbeat
                  ? 'top-0 bottom-0 w-px bg-cyan-400/50'
                  : isStrongAccent
                    ? 'bottom-0 h-3.5 w-px bg-rose-400/65'
                    : 'bottom-0 h-2 w-px bg-gray-400/35'
              }`}
              style={{ left: `${(b / clipDuration) * 100}%` }}
            />
          );
        })}

        {beatCutTimestamps
          .filter((b) => b > 0.05 && b < clipDuration)
          .map((b, idx) => (
            <div
              key={`auto-${idx}-${b}`}
              className="absolute top-0 h-2 w-px bg-amber-400/75 pointer-events-none"
              style={{ left: `${(b / clipDuration) * 100}%` }}
            />
          ))}

        {config.manualBeatMarkers
          .filter((m) => m >= trimBase && m <= trimBase + clipDuration)
          .map((markerSec, idx) => (
            <button
              key={`man-${markerSec}-${idx}`}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onToggleBeatMarkerAt(markerSec);
              }}
              title={`${markerSec.toFixed(2)}s`}
              className="absolute top-0 bottom-0 w-px bg-cyan-400/90 cursor-pointer group z-10"
              style={{
                left: `${((markerSec - trimBase) / clipDuration) * 100}%`,
              }}
            >
              <div className="w-2 h-2 -ml-[3px] bg-cyan-300 group-hover:bg-rose-400 rotate-45 transition-colors" />
            </button>
          ))}
      </div>
    );
  }

  // Subtitles lane
  return (
    <div
      style={{ height: `${heightPx}px` }}
      className="relative overflow-hidden bg-[#0A0C10] border-t border-[#1E2330]"
    >
      {config.subtitles.map((cue) => {
        const relStart = cue.startSec - trimBase;
        const relEnd = cue.endSec - trimBase;
        if (relEnd <= 0 || relStart >= clipDuration) return null;
        const clampedStart = Math.max(0, relStart);
        const clampedEnd = Math.min(clipDuration, relEnd);
        const leftPct = (clampedStart / clipDuration) * 100;
        const widthPct = Math.max(1.5, ((clampedEnd - clampedStart) / clipDuration) * 100);
        return (
          <button
            key={cue.id}
            type="button"
            onClick={() => onSeekAbsolute(cue.startSec)}
            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
            title={cue.text}
            className="absolute top-0.5 bottom-0.5 rounded-xs border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/30 px-1 text-[9px] text-amber-200 truncate text-left cursor-pointer"
          >
            {cue.text}
          </button>
        );
      })}
    </div>
  );
}
