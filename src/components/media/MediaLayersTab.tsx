import { Copy, Download, Layers, Subtitles, Trash2 } from 'lucide-react';
import React from 'react';
import { tFor } from '../../i18n';
import { OverlayLayer, StudioConfig, SubtitleCue } from '../../types/studio';
import { NumericDraftInput } from '../common/NumericDraftInput';

interface MediaLayersTabProps {
  t: ReturnType<typeof tFor>;
  config: StudioConfig;
  srtDraft: string;
  setSrtDraft: React.Dispatch<React.SetStateAction<string>>;
  srtInputRef: React.RefObject<HTMLInputElement | null>;
  overlayImgInputRef: React.RefObject<HTMLInputElement | null>;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onImportSubtitlesText: (raw: string) => void;
  onExportSrt: () => void;
  onAddCueAtPlayhead: () => void;
  onUpdateSubtitleCue: (id: string, patch: Partial<SubtitleCue>) => void;
  onRemoveSubtitleCue: (id: string) => void;
  onAddTextOverlay: () => void;
  onAddImageOverlay: (file: File) => void;
  onUpdateOverlay: (id: string, patch: Partial<OverlayLayer>) => void;
  onRemoveOverlay: (id: string) => void;
}

export function MediaLayersTab({
  t,
  config,
  srtDraft,
  setSrtDraft,
  srtInputRef,
  overlayImgInputRef,
  onUpdateConfig,
  onImportSubtitlesText,
  onExportSrt,
  onAddCueAtPlayhead,
  onUpdateSubtitleCue,
  onRemoveSubtitleCue,
  onAddTextOverlay,
  onAddImageOverlay,
  onUpdateOverlay,
  onRemoveOverlay,
}: MediaLayersTabProps) {
  return (
          <>
            {/* Subtitles (SRT / VTT) */}
            <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-gray-100 flex items-center gap-1.5">
                  <Subtitles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>
                    {t.subtitlesTitle}
                    {config.subtitles.length > 0 ? ` (${config.subtitles.length})` : ''}
                  </span>
                </h2>
              </div>

              <input
                ref={srtInputRef}
                type="file"
                accept=".srt,.vtt,.txt"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    file.text().then((txt) => {
                      onImportSubtitlesText(txt);
                    });
                  }
                  e.target.value = '';
                }}
              />

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => srtInputRef.current?.click()}
                  className="py-1.5 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-gray-500 text-[11px] font-medium text-gray-200 cursor-pointer truncate"
                >
                  {t.importSrtBtn}
                </button>
                <button
                  type="button"
                  onClick={onAddCueAtPlayhead}
                  className="py-1.5 px-2 rounded border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-medium text-amber-300 cursor-pointer truncate"
                >
                  {t.addCueAtPlayheadBtn}
                </button>
              </div>

              <textarea
                rows={2}
                value={srtDraft}
                onChange={(e) => setSrtDraft(e.target.value)}
                onBlur={() => {
                  if (srtDraft.trim()) {
                    onImportSubtitlesText(srtDraft);
                    setSrtDraft('');
                  }
                }}
                placeholder={t.pasteSrtPlaceholder}
                className="w-full rounded bg-[#141821] border border-[#262B38] px-2.5 py-1.5 text-[11px] font-mono text-gray-200 focus:border-amber-500 focus:outline-none"
              />

              <label className="flex items-center justify-between text-xs text-gray-300 cursor-pointer">
                <span>{t.showSubtitlesLabel}</span>
                <input
                  type="checkbox"
                  checked={config.showSubtitles}
                  onChange={(e) => onUpdateConfig({ showSubtitles: e.target.checked })}
                  className="accent-amber-500 w-4 h-4 rounded cursor-pointer"
                />
              </label>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-gray-400">{t.subtitleSizeLabel}</span>
                  <span className="font-mono tabular-nums text-gray-200">
                    {Math.round(config.subtitleSizeScale * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={1.6}
                  step={0.05}
                  value={config.subtitleSizeScale}
                  onChange={(e) => onUpdateConfig({ subtitleSizeScale: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </div>

              {config.subtitles.length > 0 && (
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                  {config.subtitles.map((cue) => (
                    <div
                      key={cue.id}
                      className="rounded border border-[#262B38] bg-[#141821] p-1.5 space-y-1"
                    >
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={cue.text}
                          onChange={(e) => onUpdateSubtitleCue(cue.id, { text: e.target.value })}
                          className="flex-1 min-w-0 bg-transparent text-[11px] text-gray-100 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => onRemoveSubtitleCue(cue.id)}
                          aria-label="Remove subtitle"
                          className="p-0.5 text-gray-500 hover:text-rose-400 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] font-mono tabular-nums text-amber-400/90">
                        <NumericDraftInput
                          value={cue.startSec}
                          min={0}
                          max={3600}
                          step={0.1}
                          decimals={2}
                          onCommit={(nextStart) => {
                            const nextEnd = Math.max(nextStart + 0.2, cue.endSec);
                            onUpdateSubtitleCue(cue.id, {
                              startSec: Number(nextStart.toFixed(2)),
                              endSec: Number(nextEnd.toFixed(2)),
                            });
                          }}
                          className="w-14 rounded bg-[#0E1016] border border-[#262B38] px-1 py-0.5 text-amber-300"
                        />
                        <span className="text-gray-500">→</span>
                        <NumericDraftInput
                          value={cue.endSec}
                          min={Number((cue.startSec + 0.2).toFixed(2))}
                          max={3600}
                          step={0.1}
                          decimals={2}
                          onCommit={(nextEnd) => {
                            const clampedEnd = Math.max(cue.startSec + 0.2, nextEnd);
                            onUpdateSubtitleCue(cue.id, {
                              endSec: Number(clampedEnd.toFixed(2)),
                            });
                          }}
                          className="w-14 rounded bg-[#0E1016] border border-[#262B38] px-1 py-0.5 text-amber-300"
                        />
                        <span className="text-gray-500">s</span>
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={onExportSrt}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400 hover:text-amber-300 cursor-pointer"
                    >
                      <Download className="w-3 h-3" aria-hidden="true" />
                      <span>{t.exportSrtBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateConfig({ subtitles: [] })}
                      className="text-[11px] text-rose-400 hover:text-rose-300 cursor-pointer"
                    >
                      {t.clearSubsBtn}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Overlay Layers */}
            <section className="p-3.5 space-y-2.5">
              <h2 className="text-xs font-semibold text-gray-100 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                <span>
                  {t.overlaysTitle}
                  {config.overlays.length > 0 ? ` (${config.overlays.length})` : ''}
                </span>
              </h2>

              <input
                ref={overlayImgInputRef}
                type="file"
                accept="image/png,image/webp,image/svg+xml,image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onAddImageOverlay(file);
                  e.target.value = '';
                }}
              />

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={onAddTextOverlay}
                  className="py-1.5 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[11px] font-medium text-gray-200 cursor-pointer truncate"
                >
                  {t.addTextOverlayBtn}
                </button>
                <button
                  type="button"
                  onClick={() => overlayImgInputRef.current?.click()}
                  className="py-1.5 px-2 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 text-[11px] font-medium text-gray-200 cursor-pointer truncate"
                >
                  {t.addImageOverlayBtn}
                </button>
              </div>

              {config.overlays.map((ov) => (
                <div
                  key={ov.id}
                  className="rounded border border-[#262B38] bg-[#141821] p-2 space-y-2"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    {ov.kind === 'text' ? (
                      <input
                        type="text"
                        value={ov.text || ''}
                        onChange={(e) => onUpdateOverlay(ov.id, { text: e.target.value })}
                        className="flex-1 min-w-0 rounded bg-[#0E1016] border border-[#262B38] px-2 py-1 text-xs text-gray-100"
                      />
                    ) : (
                      <span className="text-xs text-gray-200 truncate flex-1">{ov.label}</span>
                    )}
                    <button
                      type="button"
                      title={t.overlayDuplicateBtn}
                      aria-label={t.overlayDuplicateBtn}
                      onClick={() => {
                        const copy: OverlayLayer = {
                          ...ov,
                          id: `ov-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                          imageBlobKey:
                            ov.kind === 'image'
                              ? ov.imageBlobKey || `overlay-${ov.id}`
                              : ov.imageBlobKey,
                          xPct: Math.min(0.92, ov.xPct + 0.04),
                          yPct: Math.min(0.92, ov.yPct + 0.04),
                        };
                        onUpdateConfig({ overlays: [...config.overlays, copy] });
                      }}
                      className="p-1 text-gray-400 hover:text-amber-300 cursor-pointer shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveOverlay(ov.id)}
                      aria-label="Remove layer"
                      className="p-1 text-gray-400 hover:text-rose-400 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">X {Math.round(ov.xPct * 100)}%</span>
                      <input
                        type="range"
                        min={0.05}
                        max={0.95}
                        step={0.02}
                        value={ov.xPct}
                        onChange={(e) => onUpdateOverlay(ov.id, { xPct: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">Y {Math.round(ov.yPct * 100)}%</span>
                      <input
                        type="range"
                        min={0.05}
                        max={0.95}
                        step={0.02}
                        value={ov.yPct}
                        onChange={(e) => onUpdateOverlay(ov.id, { yPct: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">{ov.scale.toFixed(1)}×</span>
                      <input
                        type="range"
                        min={0.4}
                        max={2.4}
                        step={0.1}
                        value={ov.scale}
                        onChange={(e) => onUpdateOverlay(ov.id, { scale: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">
                        α {Math.round(ov.opacity * 100)}%
                      </span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={ov.opacity}
                        onChange={(e) => onUpdateOverlay(ov.id, { opacity: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">
                        {t.overlayFadeSecLabel} {(ov.fadeSec ?? 0).toFixed(2)}s
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={ov.fadeSec ?? 0}
                        onChange={(e) => onUpdateOverlay(ov.id, { fadeSec: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#262B38]/60">
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">{t.overlayStartSecLabel}</span>
                      <NumericDraftInput
                        value={ov.startSec}
                        min={0}
                        max={600}
                        step={0.2}
                        decimals={1}
                        allowEmpty
                        placeholder="0"
                        onCommitEmpty={() => onUpdateOverlay(ov.id, { startSec: undefined })}
                        onCommit={(val) => onUpdateOverlay(ov.id, { startSec: Math.max(0, val) })}
                        className="w-full rounded bg-[#0E1016] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-gray-200"
                      />
                    </label>
                    <label className="space-y-0.5 block">
                      <span className="text-[10px] text-gray-400">
                        {t.overlayDurSecLabel}
                      </span>
                      <NumericDraftInput
                        value={ov.durationSec}
                        min={0}
                        max={600}
                        step={0.2}
                        decimals={1}
                        allowEmpty
                        placeholder={t.overlayWholeVideoHint}
                        onCommitEmpty={() => onUpdateOverlay(ov.id, { durationSec: undefined })}
                        onCommit={(val) => {
                          if (val <= 0) {
                            onUpdateOverlay(ov.id, { durationSec: undefined });
                          } else {
                            onUpdateOverlay(ov.id, {
                              startSec: ov.startSec ?? 0,
                              durationSec: Math.max(0.4, val),
                            });
                          }
                        }}
                        className="w-full rounded bg-[#0E1016] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono tabular-nums text-gray-200"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </section>
          </>
  );
}
