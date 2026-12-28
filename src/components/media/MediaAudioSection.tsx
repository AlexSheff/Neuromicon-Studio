import {
  Activity,
  Music,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import { AudioTrackState, BeatGridMode, StudioConfig } from '../../types/studio';
import { TrackBeatGrid } from '../../utils/audioAnalyzer';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface MediaAudioSectionProps {
  t: ReturnType<typeof tFor>;
  audio: AudioTrackState | null;
  config: StudioConfig;
  isLoadingAudio: boolean;
  trackBeatGrid: TrackBeatGrid;
  currentTime: number;
  activeBeatGridMode: BeatGridMode;
  activeDisplayBpm: number;
  beatOffsetMs: number;
  downbeatIdx: number;
  beatCalibOpen: boolean;
  setBeatCalibOpen: React.Dispatch<React.SetStateAction<boolean>>;
  audioDragOver: boolean;
  setAudioDragOver: React.Dispatch<React.SetStateAction<boolean>>;
  audioInputRef: React.RefObject<HTMLInputElement | null>;
  tapCount: number;
  formatSec: (sec: number) => string;
  handleAudioDrop: (e: React.DragEvent) => void;
  handleTapTempo: () => void;
  onAudioFile: (file: File) => void;
  onRemoveAudio: () => void;
  onLoadDemoBeat: () => void;
  onSetBeat1AtPlayhead: () => void;
  onReextractAudioBeats: () => void;
  onResetBeatCalibration: () => void;
  onToggleMetronome: () => void;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
}

export function MediaAudioSection({
  t,
  audio,
  config,
  isLoadingAudio,
  trackBeatGrid,
  currentTime,
  activeBeatGridMode,
  activeDisplayBpm,
  beatOffsetMs,
  downbeatIdx,
  beatCalibOpen,
  setBeatCalibOpen,
  audioDragOver,
  setAudioDragOver,
  audioInputRef,
  tapCount,
  formatSec,
  handleAudioDrop,
  handleTapTempo,
  onAudioFile,
  onRemoveAudio,
  onLoadDemoBeat,
  onSetBeat1AtPlayhead,
  onReextractAudioBeats,
  onResetBeatCalibration,
  onToggleMetronome,
  onUpdateConfig,
}: MediaAudioSectionProps) {
  return (
    <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-gray-100 flex items-center gap-1.5">
                  <Music className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>{t.audioSectionTitle}</span>
                </h2>
                {audio && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => audioInputRef.current?.click()}
                      className="text-[11px] font-medium text-amber-400 hover:text-amber-300 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {t.replaceAudio}
                    </button>
                    <button
                      type="button"
                      onClick={onRemoveAudio}
                      title={t.removeAudio}
                      aria-label={t.removeAudio}
                      className="p-1 rounded text-gray-400 hover:text-rose-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>

              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*,video/mp4,video/webm,video/quicktime,.mp3,.wav,.flac,.ogg,.m4a,.mp4,.mov,.webm,.aac"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onAudioFile(f);
                  e.target.value = '';
                }}
              />

              {!audio ? (
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => audioInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') audioInputRef.current?.click();
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setAudioDragOver(true);
                  }}
                  onDragLeave={() => setAudioDragOver(false)}
                  onDrop={handleAudioDrop}
                  className={`rounded-lg border border-dashed p-3.5 text-center cursor-pointer transition-colors ${
                    audioDragOver
                      ? 'border-amber-400 bg-amber-500/10'
                      : 'border-[#323849] bg-[#141821] hover:border-gray-500'
                  }`}
                >
                  <Upload className="w-4 h-4 mx-auto mb-1.5 text-gray-400" aria-hidden="true" />
                  <p className="text-xs font-medium text-gray-200">
                    {isLoadingAudio ? '...' : t.audioDropTitle}
                  </p>
                  <p className="text-[10px] text-gray-500 mt-0.5">{t.audioDropHint}</p>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="rounded-lg border border-[#262B38] bg-[#141821] p-2.5 space-y-1">
                    <p className="text-xs font-semibold text-gray-100 truncate" title={audio.fileName}>
                      {audio.fileName}
                    </p>
                    <p className="text-[10px] text-gray-400 font-mono tabular-nums">
                      {formatSec(audio.duration)} · {(audio.sampleRate / 1000).toFixed(1)} kHz ·{' '}
                      {audio.numberOfChannels}ch
                      {audio.isSyntheticDemo ? ` · ${t.audioSyntheticNote}` : ''}
                    </p>
                  </div>

                  {/* Audio Beat Extraction & Calibration Box */}
                  <div className="rounded-lg border border-cyan-500/30 bg-[#121722] p-2 space-y-2">
                    <div className="flex items-center justify-between gap-1.5">
                      <button
                        type="button"
                        onClick={() => setBeatCalibOpen((v) => !v)}
                        title={t.beatCalibToggleTitle}
                        className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                      >
                        <Activity className="w-3.5 h-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
                        <span className="text-[11px] font-semibold text-cyan-200 truncate">
                          {t.beatCalibTitle}
                        </span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="px-1.5 py-0.5 rounded bg-[#0B0D11] border border-[#262B38] text-[10px] font-mono tabular-nums text-amber-300">
                          {activeDisplayBpm > 0 ? `${activeDisplayBpm} ${t.detectedBpmLabel}` : '—'} ·{' '}
                          {trackBeatGrid.beats.length}
                        </span>
                        <button
                          type="button"
                          onClick={onToggleMetronome}
                          title={t.beatCalibMetronomeHint}
                          aria-pressed={Boolean(config.beatMetronomeEnabled)}
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                            config.beatMetronomeEnabled
                              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                              : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:text-gray-200'
                          }`}
                        >
                          <Volume2 className="w-3 h-3" aria-hidden="true" />
                          <span>{t.beatCalibMetronomeBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setBeatCalibOpen((v) => !v)}
                          title={t.beatCalibToggleTitle}
                          aria-expanded={beatCalibOpen}
                          className={`p-1 rounded border text-[10px] cursor-pointer ${
                            beatCalibOpen
                              ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-200'
                              : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:text-gray-200'
                          }`}
                        >
                          <SlidersHorizontal className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {beatCalibOpen && (
                      <div className="space-y-2 pt-1 border-t border-[#1F2636]">
                        {/* Beat Grid Mode */}
                        <div className="grid grid-cols-3 gap-1">
                          {(
                            [
                              { id: 'auto', label: t.beatCalibModeAuto },
                              { id: 'strict_bpm', label: t.beatCalibModeStrict },
                              { id: 'custom_bpm', label: t.beatCalibModeCustom },
                            ] as { id: BeatGridMode; label: string }[]
                          ).map((gm) => (
                            <button
                              key={gm.id}
                              type="button"
                              onClick={() => {
                                if (gm.id === 'custom_bpm' && (config.manualBpm ?? 0) < 40) {
                                  onUpdateConfig({
                                    beatGridMode: 'custom_bpm',
                                    manualBpm: Math.max(45, Math.min(220, activeDisplayBpm || 120)),
                                  });
                                } else {
                                  onUpdateConfig({ beatGridMode: gm.id });
                                }
                              }}
                              className={`py-1 px-1 rounded border text-[9.5px] font-medium cursor-pointer truncate ${
                                activeBeatGridMode === gm.id
                                  ? 'border-cyan-400/90 bg-cyan-500/20 text-cyan-200'
                                  : 'border-[#262B38] bg-[#0E1016] text-gray-400 hover:border-gray-500 hover:text-gray-200'
                              }`}
                            >
                              {gm.label}
                            </button>
                          ))}
                        </div>

                        {/* Manual BPM / x0.5 / x2 / Tap Tempo */}
                        <div className="flex items-center gap-1">
                          <div className="flex-1 min-w-0">
                            <NumericDraftInput
                              value={activeDisplayBpm > 0 ? activeDisplayBpm : 120}
                              min={45}
                              max={220}
                              step={0.5}
                              decimals={1}
                              ariaLabel={t.beatCalibManualBpmLabel}
                              onCommit={(val) =>
                                onUpdateConfig({
                                  beatGridMode: 'custom_bpm',
                                  manualBpm: Number(val.toFixed(1)),
                                })
                              }
                              className="w-full rounded bg-[#0E1016] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-amber-300"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const base = activeDisplayBpm > 0 ? activeDisplayBpm : 120;
                              const next = Math.max(45, Number((base / 2).toFixed(1)));
                              onUpdateConfig({ beatGridMode: 'custom_bpm', manualBpm: next });
                            }}
                            className="px-1.5 py-1 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/60 text-[10px] font-mono text-gray-300 hover:text-cyan-200 cursor-pointer"
                          >
                            ÷2
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const base = activeDisplayBpm > 0 ? activeDisplayBpm : 120;
                              const next = Math.min(220, Number((base * 2).toFixed(1)));
                              onUpdateConfig({ beatGridMode: 'custom_bpm', manualBpm: next });
                            }}
                            className="px-1.5 py-1 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/60 text-[10px] font-mono text-gray-300 hover:text-cyan-200 cursor-pointer"
                          >
                            ×2
                          </button>
                          <button
                            type="button"
                            onClick={handleTapTempo}
                            title={t.beatCalibTapHint}
                            className={`px-2 py-1 rounded border text-[10px] font-semibold cursor-pointer whitespace-nowrap ${
                              tapCount > 0
                                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                                : 'border-cyan-500/45 bg-cyan-500/12 hover:bg-cyan-500/20 text-cyan-200'
                            }`}
                          >
                            {tapCount > 0 ? `${t.beatCalibTapBtn} (${tapCount})` : t.beatCalibTapBtn}
                          </button>
                        </div>

                        {/* Grid Phase Nudge & Beat 1 Alignment */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px]">
                            <span className="text-gray-400">{t.beatCalibOffsetLabel}</span>
                            <button
                              type="button"
                              onClick={() => onUpdateConfig({ beatOffsetSec: 0 })}
                              className="font-mono tabular-nums text-cyan-300 hover:text-amber-300 cursor-pointer"
                            >
                              {beatOffsetMs >= 0 ? `+${beatOffsetMs}ms` : `${beatOffsetMs}ms`}
                            </button>
                          </div>
                          <div className="grid grid-cols-4 gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateConfig({
                                  beatOffsetSec: Number(
                                    Math.max(-2, (config.beatOffsetSec ?? 0) - 0.02).toFixed(3)
                                  ),
                                })
                              }
                              className="py-1 px-1 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/60 text-[10px] font-mono text-gray-300 cursor-pointer"
                            >
                              -20ms
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateConfig({
                                  beatOffsetSec: Number(
                                    Math.min(2, (config.beatOffsetSec ?? 0) + 0.02).toFixed(3)
                                  ),
                                })
                              }
                              className="py-1 px-1 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/60 text-[10px] font-mono text-gray-300 cursor-pointer"
                            >
                              +20ms
                            </button>
                            <button
                              type="button"
                              onClick={onSetBeat1AtPlayhead}
                              title={`${t.beatCalibSetBeat1Hint} (${Math.max(0, currentTime - config.trimStart).toFixed(2)}s)`}
                              className="py-1 px-1 rounded border border-amber-500/55 bg-amber-500/12 hover:bg-amber-500/25 text-[9.5px] font-semibold text-amber-200 cursor-pointer truncate"
                            >
                              {t.beatCalibSetBeat1Btn}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateConfig({
                                  beatDownbeatShift: (((config.beatDownbeatShift ?? 0) + 1) % 4) as
                                    | 0
                                    | 1
                                    | 2
                                    | 3,
                                })
                              }
                              title={t.beatCalibDownbeatHint}
                              className="py-1 px-1 rounded border border-[#262B38] bg-[#0E1016] hover:border-cyan-500/60 text-[9.5px] font-mono text-cyan-200 cursor-pointer truncate"
                            >
                              {t.beatCalibDownbeatBtn} {downbeatIdx + 1}/4
                            </button>
                          </div>
                        </div>

                        {/* Sensitivity & Extract / Reset */}
                        <div className="space-y-1">
                          <div className="flex justify-between text-[10px]">
                            <span className="text-gray-400">{t.beatCalibSensitivityLabel}</span>
                            <span className="font-mono tabular-nums text-gray-200">
                              {config.beatSensitivity.toFixed(2)}×
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0.6}
                            max={2.2}
                            step={0.05}
                            value={config.beatSensitivity}
                            onChange={(e) =>
                              onUpdateConfig({ beatSensitivity: Number(e.target.value) })
                            }
                            className="w-full studio-slider"
                          />
                        </div>

                        <div className="flex items-center gap-1 pt-0.5">
                          <button
                            type="button"
                            onClick={onReextractAudioBeats}
                            title={t.beatCalibExtractHint}
                            className="flex-1 py-1 px-2 rounded border border-cyan-500/45 bg-cyan-500/12 hover:bg-cyan-500/20 text-[10px] font-medium text-cyan-200 cursor-pointer flex items-center justify-center gap-1"
                          >
                            <Activity className="w-3 h-3" aria-hidden="true" />
                            <span>{t.beatCalibExtractBtn}</span>
                          </button>
                          <button
                            type="button"
                            onClick={onResetBeatCalibration}
                            className="py-1 px-2 rounded border border-[#262B38] bg-[#0E1016] hover:border-gray-500 text-[10px] text-gray-300 cursor-pointer flex items-center gap-1"
                          >
                            <RotateCcw className="w-2.5 h-2.5" aria-hidden="true" />
                            <span>{t.beatCalibResetBtn}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={onLoadDemoBeat}
                disabled={isLoadingAudio}
                className="w-full py-1.5 px-3 rounded-md border border-[#262B38] bg-[#161A24] hover:bg-[#1D2230] text-xs font-medium text-gray-200 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                <span>{t.loadDemoBeat}</span>
              </button>
            </section>
  );
}
