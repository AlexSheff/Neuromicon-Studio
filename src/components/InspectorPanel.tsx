import {
  Download,
  Orbit,
  Sliders,
  SlidersHorizontal,
  Type,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { tFor } from '../i18n';
import { ClipInspectorTab } from './inspector/ClipInspectorTab';
import { EffectsInspectorTab } from './inspector/EffectsInspectorTab';
import { ExportInspectorTab } from './inspector/ExportInspectorTab';
import { GeneratorInspectorTab } from './inspector/GeneratorInspectorTab';
import { TypographyInspectorTab } from './inspector/TypographyInspectorTab';
import {
  AudioTrackState,
  ClipGeneratorParams,
  ClipTransform,
  GeneratorEffectId,
  InspectorTab,
  Language,
  LutPresetId,
  MediaBinItem,
  MediaColorFilter,
  OverlayBlendMode,
  SlideTransitionType,
  StudioConfig,
  TimelineGeneratorOverlay,
  VisualMediaState,
} from '../types/studio';
import { DEFAULT_CLIP_TRANSFORM } from '../utils/presets';
import {
  ExportCapabilityReport,
  probeExportCapabilities,
  resolveExportDimensions,
} from '../utils/videoExporter';

interface InspectorPanelProps {
  lang: Language;
  activeTab: InspectorTab;
  audio: AudioTrackState | null;
  mediaBin?: MediaBinItem[];
  mediaItems: VisualMediaState[];
  selectedClipId: string | null;
  selectedFxId: string | null;
  config: StudioConfig;
  glslError: string | null;
  onChangeTab: (tab: InspectorTab) => void;
  onSelectClip: (id: string) => void;
  onSelectFx: (id: string | null) => void;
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
  onAddFxOverlay: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    target?: 'clip' | 'playhead',
    snapshotGlobalParams?: boolean
  ) => void;
  onUpdateFxOverlay: (id: string, patch: Partial<TimelineGeneratorOverlay>) => void;
  onDuplicateFxOverlay: (id: string) => void;
  onRemoveFxOverlay: (id: string) => void;
  onFitFxToSelectedClip: (fxId: string) => void;
  onApplyMoodPreset: (patch: Partial<StudioConfig>) => void;
  onResetGenerator: () => void;
  onCompileCustomGlsl: () => void;
  onStartExport: () => void;
  onStartStreamExport?: () => void;
  onStartBatchExport: () => void;
  onDownloadMetadataTxt: () => void;
  onUseClipAudioAsMaster?: (clipId: string) => void;
  onMuteAllClipAudio?: (muted: boolean) => void;
  widthPx?: number;
}

export function InspectorPanel({
  lang,
  activeTab,
  audio,
  mediaBin = [],
  mediaItems,
  selectedClipId,
  selectedFxId,
  config,
  glslError,
  onChangeTab,
  onSelectClip,
  onSelectFx,
  onUpdateClip,
  onMoveClipPosition,
  onApplyClipOverlay,
  onMoveClipOverlayToFxTrack,
  onDuplicateClip,
  onAutoReplaceClip,
  onRemoveVisual,
  onSetClipTransition,
  onUpdateConfig,
  onAddFxOverlay,
  onUpdateFxOverlay,
  onDuplicateFxOverlay,
  onRemoveFxOverlay,
  onFitFxToSelectedClip,
  onApplyMoodPreset,
  onResetGenerator,
  onCompileCustomGlsl,
  onStartExport,
  onStartStreamExport,
  onStartBatchExport,
  onDownloadMetadataTxt,
  onUseClipAudioAsMaster,
  onMuteAllClipAudio,
  widthPx,
}: InspectorPanelProps) {
  const t = tFor(lang);
  const dims = resolveExportDimensions(
    config.aspectMode,
    mediaItems,
    config.customWidth,
    config.customHeight
  );
  const rawClipsTotal = mediaItems.reduce((acc, m) => acc + Math.max(0.5, m.durationSec || 4), 0);
  const clipDuration = audio
    ? Math.max(0.5, config.trimEnd - config.trimStart)
    : mediaItems.length > 0
      ? Math.max(0.5, rawClipsTotal)
      : 12;
  const canExport = Boolean(audio) || mediaItems.length > 0;
  const [capabilities, setCapabilities] = useState<ExportCapabilityReport | null>(null);

  useEffect(() => {
    if (activeTab !== 'export') return;
    let cancelled = false;
    probeExportCapabilities(
      dims.width,
      dims.height,
      config.fps,
      config.bitrateMbps,
      audio?.sampleRate || 48000,
      Math.min(2, audio?.numberOfChannels || 2)
    ).then((rep) => {
      if (!cancelled) setCapabilities(rep);
    });
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    dims.width,
    dims.height,
    config.fps,
    config.bitrateMbps,
    audio?.sampleRate,
    audio?.numberOfChannels,
  ]);

  const selectedClip = mediaItems.find((c) => c.id === selectedClipId) || mediaItems[0] || null;
  const clipTransform: ClipTransform = selectedClip?.transform || DEFAULT_CLIP_TRANSFORM;
  const clipGenParams: ClipGeneratorParams = selectedClip?.generatorParams || {};
  const fxOverlays = config.fxOverlays || [];
  const selectedFx = selectedFxId ? fxOverlays.find((fx) => fx.id === selectedFxId) || null : null;

  const updateSelectedTransform = (patch: Partial<ClipTransform>) => {
    if (!selectedClip) return;
    onUpdateClip(selectedClip.id, {
      transform: { ...clipTransform, ...patch },
    });
  };

  const updateSelectedGenParams = (patch: Partial<ClipGeneratorParams>) => {
    if (!selectedClip) return;
    onUpdateClip(selectedClip.id, {
      generatorParams: { ...clipGenParams, ...patch },
    });
  };

  const updateClipOverlayParams = (patch: Partial<ClipGeneratorParams>) => {
    if (!selectedClip || !selectedClip.overlayEffect) return;
    onUpdateClip(selectedClip.id, {
      overlayEffect: {
        ...selectedClip.overlayEffect,
        params: { ...(selectedClip.overlayEffect.params || {}), ...patch },
      },
    });
  };

  const updateSelectedFxParams = (patch: Partial<ClipGeneratorParams>) => {
    if (!selectedFx) return;
    onUpdateFxOverlay(selectedFx.id, {
      params: { ...(selectedFx.params || {}), ...patch },
    });
  };

  const colorFilters: { id: MediaColorFilter; label: string }[] = [
    { id: 'none', label: t.filterNone },
    { id: 'bw', label: t.filterBw },
    { id: 'warm_film', label: t.filterWarm },
    { id: 'cool_noir', label: t.filterCool },
    { id: 'high_contrast', label: t.filterContrast },
  ];

  const lutPresets: { id: LutPresetId; label: string }[] = [
    { id: 'none', label: t.lutNone },
    { id: 'teal_orange', label: t.lutTealOrange },
    { id: 'cyber_magenta', label: t.lutCyberMagenta },
    { id: 'vintage_gold', label: t.lutVintageGold },
    { id: 'deep_ocean', label: t.lutDeepOcean },
    { id: 'bleach_bypass', label: t.lutBleachBypass },
    { id: 'crimson_noir', label: t.lutCrimsonNoir },
    { id: 'sunset_amber', label: t.lutSunsetAmber },
  ];

  const isCinemaPresetActive = (patch: Partial<StudioConfig>): boolean =>
    Object.entries(patch).every(([key, val]) => {
      const cur = config[key as keyof StudioConfig];
      if (typeof val === 'number' && typeof cur === 'number') {
        return Math.abs(cur - val) < 0.015;
      }
      return cur === val;
    });

  return (
    <aside
      id="inspector-panel"
      style={widthPx ? { ['--insp-w' as string]: `${widthPx}px` } : undefined}
      className="w-full lg:w-[var(--insp-w,340px)] shrink-0 border-t lg:border-t-0 lg:border-l border-[#262B38] bg-[#10131A] flex flex-col lg:overflow-hidden"
    >
      {/* 5-Tab Bar */}
      <div className="p-1.5 border-b border-[#262B38] bg-[#0E1016] grid grid-cols-5 gap-1 shrink-0">
        <button
          type="button"
          onClick={() => onChangeTab('clip')}
          className={`flex flex-col xl:flex-row items-center justify-center gap-1 py-1.5 px-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'clip'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.tabClip}</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('effects')}
          className={`flex flex-col xl:flex-row items-center justify-center gap-1 py-1.5 px-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'effects'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <Sliders className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.tabEffects}</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('generator')}
          className={`flex flex-col xl:flex-row items-center justify-center gap-1 py-1.5 px-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'generator'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <Orbit className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.tabGenerator}</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('typography')}
          className={`flex flex-col xl:flex-row items-center justify-center gap-1 py-1.5 px-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'typography'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <Type className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.tabTypography}</span>
        </button>
        <button
          type="button"
          onClick={() => onChangeTab('export')}
          className={`flex flex-col xl:flex-row items-center justify-center gap-1 py-1.5 px-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
            activeTab === 'export'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.tabExport}</span>
        </button>
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        {activeTab === 'clip' && (
          <ClipInspectorTab
            lang={lang}
            t={t}
            mediaItems={mediaItems}
            config={config}
            selectedClip={selectedClip}
            clipTransform={clipTransform}
            clipGenParams={clipGenParams}
            updateSelectedTransform={updateSelectedTransform}
            updateSelectedGenParams={updateSelectedGenParams}
            updateClipOverlayParams={updateClipOverlayParams}
            isCinemaPresetActive={isCinemaPresetActive}
            onChangeTab={onChangeTab}
            onSelectClip={onSelectClip}
            onUpdateClip={onUpdateClip}
            onMoveClipPosition={onMoveClipPosition}
            onApplyClipOverlay={onApplyClipOverlay}
            onMoveClipOverlayToFxTrack={onMoveClipOverlayToFxTrack}
            onDuplicateClip={onDuplicateClip}
            onAutoReplaceClip={onAutoReplaceClip}
            onRemoveVisual={onRemoveVisual}
            onSetClipTransition={onSetClipTransition}
            onUpdateConfig={onUpdateConfig}
            onApplyMoodPreset={onApplyMoodPreset}
            onUseClipAudioAsMaster={onUseClipAudioAsMaster}
            onMuteAllClipAudio={onMuteAllClipAudio}
          />
        )}

        {activeTab === 'effects' && (
          <EffectsInspectorTab
            lang={lang}
            t={t}
            config={config}
            colorFilters={colorFilters}
            lutPresets={lutPresets}
            isCinemaPresetActive={isCinemaPresetActive}
            onUpdateConfig={onUpdateConfig}
            onApplyMoodPreset={onApplyMoodPreset}
          />
        )}

        {activeTab === 'generator' && (
          <GeneratorInspectorTab
            lang={lang}
            t={t}
            mediaItems={mediaItems}
            config={config}
            glslError={glslError}
            clipDuration={clipDuration}
            selectedClip={selectedClip}
            fxOverlays={fxOverlays}
            selectedFx={selectedFx}
            updateSelectedFxParams={updateSelectedFxParams}
            onSelectFx={onSelectFx}
            onApplyClipOverlay={onApplyClipOverlay}
            onUpdateConfig={onUpdateConfig}
            onAddFxOverlay={onAddFxOverlay}
            onUpdateFxOverlay={onUpdateFxOverlay}
            onDuplicateFxOverlay={onDuplicateFxOverlay}
            onRemoveFxOverlay={onRemoveFxOverlay}
            onFitFxToSelectedClip={onFitFxToSelectedClip}
            onResetGenerator={onResetGenerator}
            onCompileCustomGlsl={onCompileCustomGlsl}
          />
        )}

        {activeTab === 'typography' && (
          <TypographyInspectorTab
            lang={lang}
            t={t}
            config={config}
            onUpdateConfig={onUpdateConfig}
          />
        )}

        {activeTab === 'export' && (
          <ExportInspectorTab
            t={t}
            audio={audio}
            mediaBin={mediaBin}
            mediaItems={mediaItems}
            config={config}
            dims={dims}
            clipDuration={clipDuration}
            canExport={canExport}
            capabilities={capabilities}
            onUpdateConfig={onUpdateConfig}
            onStartExport={onStartExport}
            onStartStreamExport={onStartStreamExport}
            onStartBatchExport={onStartBatchExport}
            onDownloadMetadataTxt={onDownloadMetadataTxt}
          />
        )}
      </div>
    </aside>
  );
}
