import {
  AlertTriangle,
  Download,
  FileText,
  HardDriveDownload,
  Layers,
} from 'lucide-react';
import { tFor } from '../../i18n';
import {
  AudioTrackState,
  ExportAspectMode,
  MediaBinItem,
  StudioConfig,
  VisualMediaState,
} from '../../types/studio';
import { runExportPreflightCheck } from '../../utils/exportPreflight';
import { ExportCapabilityReport } from '../../utils/videoExporter';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface ExportInspectorTabProps {
  t: ReturnType<typeof tFor>;
  audio: AudioTrackState | null;
  mediaBin: MediaBinItem[];
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  dims: { width: number; height: number; aspectLabel: string };
  clipDuration: number;
  canExport: boolean;
  capabilities: ExportCapabilityReport | null;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onStartExport: () => void;
  onStartStreamExport?: () => void;
  onStartBatchExport: () => void;
  onDownloadMetadataTxt: () => void;
}

export function ExportInspectorTab({
  t,
  audio,
  mediaBin,
  mediaItems,
  config,
  dims,
  clipDuration,
  canExport,
  capabilities,
  onUpdateConfig,
  onStartExport,
  onStartStreamExport,
  onStartBatchExport,
  onDownloadMetadataTxt,
}: ExportInspectorTabProps) {
  return (
          <>
            <div className="space-y-2">
              <span className="text-xs font-semibold text-gray-200 block">{t.aspectModeLabel}</span>
              <div className="space-y-1.5">
                {(
                  [
                    { id: 'auto', tag: dims.aspectLabel, label: `${t.aspectAuto} → ${dims.width}×${dims.height}` },
                    { id: '16:9', tag: '16:9', label: t.aspect169 },
                    { id: '9:16', tag: '9:16', label: t.aspect916 },
                    { id: '4:5', tag: '4:5', label: t.aspect45 },
                    { id: '1:1', tag: '1:1', label: t.aspect11 },
                    { id: '4k_16:9', tag: '4K', label: t.aspect4k169 },
                    { id: '4k_9:16', tag: '4K', label: t.aspect4k916 },
                    { id: 'custom', tag: 'Custom', label: t.aspectCustom },
                  ] as { id: ExportAspectMode; tag: string; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateConfig({ aspectMode: opt.id })}
                    className={`w-full text-left px-3 py-2 rounded-md border text-xs font-medium transition-colors cursor-pointer flex items-center justify-between ${
                      config.aspectMode === opt.id
                        ? 'border-amber-500 bg-amber-500/12 text-amber-300'
                        : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    <span className="font-mono text-[11px] text-gray-400 shrink-0 ml-2">
                      {opt.tag}
                    </span>
                  </button>
                ))}
              </div>

              {config.aspectMode === 'custom' && (
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <label className="space-y-1 block">
                    <span className="text-[11px] text-gray-400 block">{t.customWidthLabel}</span>
                    <NumericDraftInput
                      value={config.customWidth}
                      min={320}
                      max={4096}
                      step={2}
                      decimals={0}
                      onCommit={(val) => {
                        const rounded = Math.max(320, Math.min(4096, Math.round(val)));
                        onUpdateConfig({ customWidth: rounded - (rounded % 2) });
                      }}
                      className="w-full rounded-md bg-[#141821] border border-[#262B38] px-2.5 py-1.5 text-xs font-mono tabular-nums text-gray-100"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] text-gray-400 block">{t.customHeightLabel}</span>
                    <NumericDraftInput
                      value={config.customHeight}
                      min={320}
                      max={4096}
                      step={2}
                      decimals={0}
                      onCommit={(val) => {
                        const rounded = Math.max(320, Math.min(4096, Math.round(val)));
                        onUpdateConfig({ customHeight: rounded - (rounded % 2) });
                      }}
                      className="w-full rounded-md bg-[#141821] border border-[#262B38] px-2.5 py-1.5 text-xs font-mono tabular-nums text-gray-100"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-semibold text-gray-200 block">{t.fpsLabel}</span>
              <div className="grid grid-cols-2 gap-1.5">
                {([30, 60] as const).map((fps) => (
                  <button
                    key={fps}
                    type="button"
                    onClick={() => onUpdateConfig({ fps })}
                    className={`py-2 rounded-md border text-xs font-mono tabular-nums cursor-pointer ${
                      config.fps === fps
                        ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                        : 'border-[#262B38] bg-[#141821] text-gray-300'
                    }`}
                  >
                    {fps} fps
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-gray-300">{t.bitrateLabel}</span>
                <span className="font-mono tabular-nums text-gray-200">{config.bitrateMbps} Mbps</span>
              </div>
              <input
                type="range"
                min={4}
                max={40}
                step={2}
                value={config.bitrateMbps}
                onChange={(e) => onUpdateConfig({ bitrateMbps: Number(e.target.value) })}
                className="w-full studio-slider"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-gray-300">{t.audioGainLabel}</span>
                <span className="font-mono tabular-nums text-gray-200">
                  {Math.round(config.audioGain * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.5}
                step={0.05}
                value={config.audioGain}
                onChange={(e) => onUpdateConfig({ audioGain: Number(e.target.value) })}
                className="w-full studio-slider"
              />
            </div>

            <div className="rounded-lg border border-[#262B38] bg-[#141821] divide-y divide-[#262B38] text-xs">
              <div className="px-3 py-2 font-semibold text-gray-200">{t.exportSummaryTitle}</div>
              <div className="px-3 py-2 flex justify-between">
                <span className="text-gray-400">{t.aspectModeLabel}</span>
                <span className="font-mono tabular-nums text-gray-100">
                  {dims.width}×{dims.height} ({dims.aspectLabel})
                </span>
              </div>
              <div className="px-3 py-2 flex justify-between">
                <span className="text-gray-400">{t.trimSectionTitle}</span>
                <span className="font-mono tabular-nums text-gray-100">
                  {clipDuration.toFixed(1)}s ({config.fadeOutSec.toFixed(1)}s fade)
                </span>
              </div>
              <div className="px-3 py-2 flex justify-between">
                <span className="text-gray-400">{t.fpsLabel}</span>
                <span className="font-mono tabular-nums text-gray-100">
                  {config.fps} fps · {config.bitrateMbps} Mbps
                </span>
              </div>
              {capabilities && (
                <div className="px-3 py-2 flex justify-between gap-2">
                  <span className="text-gray-400 shrink-0">{t.preflightEngineLabel}</span>
                  <span
                    className={`font-mono text-right truncate ${
                      capabilities.isFallback ? 'text-amber-300' : 'text-emerald-300'
                    }`}
                  >
                    {capabilities.label}
                  </span>
                </div>
              )}
            </div>

            {capabilities?.isFallback && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t.preflightFallbackNote}</span>
              </div>
            )}

            {(dims.width * dims.height > 2_500_000 || clipDuration * config.fps > 3000) && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  {t.largeExportRamWarning.replace(
                    '{frames}',
                    String(Math.ceil(clipDuration * config.fps))
                  )}
                </span>
              </div>
            )}

            {(() => {
              const report = runExportPreflightCheck(mediaItems, mediaBin, config, {
                hasMasterAudio: Boolean(audio),
                clipDurationSec: clipDuration,
              });
              if (report.issues.length === 0) {
                return (
                  <div className="rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-[10.5px] text-emerald-300">
                    {t.preflightTitle}: {t.preflightOk}
                  </div>
                );
              }
              const issueLabel = (code: string): string => {
                switch (code) {
                  case 'empty_timeline':
                    return t.preflightEmpty;
                  case 'timeline_gaps':
                    return t.preflightGaps;
                  case 'low_res_upscale':
                    return t.preflightLowRes;
                  case 'aspect_mismatch':
                    return t.preflightAspect;
                  case 'adjacent_repeat':
                    return t.preflightAdjRepeat;
                  case 'duplicate_bin_assets':
                    return t.preflightDupBin;
                  case 'unmuted_clip_audio':
                    return t.preflightUnmutedAudio;
                  case 'flat_or_black_media':
                    return t.preflightFlatMedia;
                  default:
                    return code;
                }
              };
              return (
                <div className="rounded-md border border-[#262B38] bg-[#141821] px-2.5 py-2 space-y-1">
                  <p className="text-[10.5px] font-semibold text-gray-200">{t.preflightTitle}</p>
                  <ul className="space-y-0.5">
                    {report.issues.map((issue) => (
                      <li
                        key={issue.code}
                        className={`text-[10px] flex items-center justify-between gap-2 ${
                          issue.severity === 'error'
                            ? 'text-rose-300'
                            : issue.severity === 'warning'
                              ? 'text-amber-300'
                              : 'text-gray-400'
                        }`}
                      >
                        <span className="truncate">{issueLabel(issue.code)}</span>
                        <span className="font-mono tabular-nums shrink-0">
                          {issue.detail ? `${issue.count} (${issue.detail})` : issue.count}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}

            {!canExport ? (
              <p className="text-xs text-amber-400/90">{t.needAudioAlert}</p>
            ) : !audio ? (
              <p className="text-xs text-cyan-300/90">{t.clipNoAudioNote}</p>
            ) : null}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={onStartExport}
                disabled={!canExport}
                className="w-full py-2.5 px-4 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-zinc-950 transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>{t.exportVideoBtn}</span>
              </button>

              {capabilities?.supportsStreaming && onStartStreamExport && (
                <button
                  type="button"
                  onClick={onStartStreamExport}
                  disabled={!canExport}
                  className="w-full py-2 px-4 rounded-md border border-emerald-500/50 bg-emerald-500/10 hover:bg-emerald-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-emerald-300 transition-colors flex items-center justify-center gap-2 cursor-pointer"
                >
                  <HardDriveDownload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t.streamExportBtn}</span>
                </button>
              )}

              <button
                type="button"
                onClick={onStartBatchExport}
                disabled={!canExport}
                className="w-full py-2 px-4 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-amber-300 transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t.batchExportBtn}</span>
              </button>

              <button
                type="button"
                onClick={onDownloadMetadataTxt}
                disabled={!canExport}
                className="w-full py-2 px-4 rounded-md border border-[#262B38] bg-[#141821] hover:border-gray-500 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-medium text-gray-200 transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-gray-400" aria-hidden="true" />
                <span>{t.exportMetaTxtBtn}</span>
              </button>
            </div>
          </>
  );
}
