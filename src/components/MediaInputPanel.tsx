import {
  Activity,
  Calendar,
  ChevronDown,
  ChevronUp,
  Eye,
  Film,
  GripVertical,
  Image as ImageIcon,
  Orbit,
  Plus,
  Scissors,
  Search,
  SlidersHorizontal,
  Subtitles,
  Trash2,
  Upload,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { tFor } from '../i18n';
import {
  formatMediaDateFull,
  formatMediaDateShort,
  getMediaSortTimestamp,
} from '../utils/mediaDate';
import { findNearDuplicateGroups } from '../utils/mediaVisualAnalyzer';
import { NumericDraftInput } from './common/NumericDraftInput';
import { VideoThumb } from './common/VideoThumb';
import {
  AudioTrackState,
  BeatGridMode,
  BeatSyncMode,
  GeneratorEffectId,
  Language,
  MediaBinItem,
  MediaRoleTag,
  OverlayLayer,
  SlideTransitionType,
  StudioConfig,
  SubtitleCue,
  SyncAnalysisMode,
  TrimPresetId,
  VisualMediaState,
} from '../types/studio';
import {
  AUTO_CLIP_PRESETS,
  AutoClipGenerateConfig,
  AutoClipPresetId,
  computeTapTempoBpm,
  DEFAULT_AUTO_CLIP_CONFIG,
  getMediaContentSignature,
  getNormalizedManualClipIntervals,
  getTimelineSpanSec,
  MusicalSectionType,
  TrackBeatGrid,
  TrackStructureAnalysis,
} from '../utils/audioAnalyzer';
import { GENERATOR_EFFECTS } from '../utils/presets';
import { MediaPreviewModal } from './MediaPreviewModal';
import { AutoClipGeneratorBox } from './media/AutoClipGeneratorBox';
import { MediaAudioSection } from './media/MediaAudioSection';
import { MediaLayersTab } from './media/MediaLayersTab';
import { MediaTimingTab } from './media/MediaTimingTab';

type MediaPanelTab = 'media' | 'layers' | 'timing';

interface MediaInputPanelProps {
  lang: Language;
  audio: AudioTrackState | null;
  mediaBin: MediaBinItem[];
  mediaItems: VisualMediaState[];
  selectedClipId: string | null;
  config: StudioConfig;
  isLoadingAudio: boolean;
  onAudioFile: (file: File) => void;
  onRemoveAudio: () => void;
  onLoadDemoBeat: () => void;
  onVisualFiles: (files: File[]) => void;
  onAddBinItemToTimeline: (
    binItemId: string,
    options?: { atTimeSec?: number; mode?: 'playhead' | 'end' | 'exact' }
  ) => void;
  onAddAllBinToTimeline: () => void;
  onUpdateBinItem: (
    binItemId: string,
    patch: Partial<MediaBinItem>,
    syncPlacedClips?: boolean
  ) => void;
  onCreateRandomBeatAutoClip: (cfg: AutoClipGenerateConfig) => void;
  onMoveBinItem: (binItemId: string, direction: -1 | 1) => void;
  onReorderBinItem: (sourceId: string, targetId: string, position: 'before' | 'after') => void;
  onSortBin?: (mode: 'date_asc' | 'date_desc' | 'name') => void;
  onAnalyzeVideos?: () => void;
  onStopVideoAnalysis?: () => void;
  videoAnalysisProgress?: { running: boolean; done: number; total: number };
  freshImagesRemaining?: number;
  freshImagesTotal?: number;
  onResetAutoClipCycle?: () => void;
  onRemoveBinItem: (binItemId: string) => void;
  onClearBin: () => void;
  onAddGeneratorScene: (
    effect: Exclude<GeneratorEffectId, 'none'>,
    snapshotGlobalParams?: boolean
  ) => void;
  onSelectClip: (id: string) => void;
  onInspectClip: (id: string) => void;
  onDuplicateClip?: (id: string) => void;
  onReverseClips: () => void;
  onSortClipsByDate?: (direction: 'asc' | 'desc') => void;
  onRemoveVisual: (id: string) => void;
  onClearVisuals: () => void;
  onFitClipsToAudio: () => void;
  onFitTrimToClips: () => void;
  onAutoBeatSyncClips: (
    mode?: BeatSyncMode,
    applyMotionAndTrans?: boolean,
    analysisModeOverride?: SyncAnalysisMode
  ) => void;
  trackBpm: number;
  trackBeatGrid: TrackBeatGrid;
  songStructure: TrackStructureAnalysis | null;
  rawTrackBpm: number;
  currentTime: number;
  onSetBeat1AtPlayhead: () => void;
  onReextractAudioBeats: () => void;
  onResetBeatCalibration: () => void;
  onToggleMetronome: () => void;
  onUseEmbeddedCover: () => void;
  onUpdateConfig: (patch: Partial<StudioConfig>) => void;
  onSelectTrimPreset: (preset: TrimPresetId) => void;
  onPreviewFadeOut: () => void;
  onImportSubtitlesText: (raw: string) => void;
  onExportSrt: () => void;
  onAddCueAtPlayhead: () => void;
  onUpdateSubtitleCue: (id: string, patch: Partial<SubtitleCue>) => void;
  onRemoveSubtitleCue: (id: string) => void;
  onAddTextOverlay: () => void;
  onAddImageOverlay: (file: File) => void;
  onUpdateOverlay: (id: string, patch: Partial<OverlayLayer>) => void;
  onRemoveOverlay: (id: string) => void;
  onResetAutosave: () => void;
  onSeekAbsolute?: (sec: number) => void;
  widthPx?: number;
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function MediaInputPanel({
  lang,
  audio,
  mediaBin,
  mediaItems,
  selectedClipId,
  config,
  isLoadingAudio,
  onAudioFile,
  onRemoveAudio,
  onLoadDemoBeat,
  onVisualFiles,
  onAddBinItemToTimeline,
  onAddAllBinToTimeline,
  onUpdateBinItem,
  onCreateRandomBeatAutoClip,
  onMoveBinItem,
  onReorderBinItem,
  onRemoveBinItem,
  onClearBin,
  onAddGeneratorScene,
  onSelectClip,
  onInspectClip,
  onReverseClips,
  onSortBin,
  onAnalyzeVideos,
  onStopVideoAnalysis,
  videoAnalysisProgress,
  freshImagesRemaining,
  freshImagesTotal,
  onResetAutoClipCycle,
  onSortClipsByDate,
  onRemoveVisual,
  onClearVisuals,
  onFitClipsToAudio,
  onFitTrimToClips,
  onAutoBeatSyncClips,
  trackBpm,
  trackBeatGrid,
  songStructure,
  rawTrackBpm,
  currentTime,
  onSetBeat1AtPlayhead,
  onReextractAudioBeats,
  onResetBeatCalibration,
  onToggleMetronome,
  onUseEmbeddedCover,
  onUpdateConfig,
  onSelectTrimPreset,
  onPreviewFadeOut,
  onImportSubtitlesText,
  onExportSrt,
  onAddCueAtPlayhead,
  onUpdateSubtitleCue,
  onRemoveSubtitleCue,
  onAddTextOverlay,
  onAddImageOverlay,
  onUpdateOverlay,
  onRemoveOverlay,
  onResetAutosave,
  onSeekAbsolute,
  widthPx,
}: MediaInputPanelProps) {
  const t = tFor(lang);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const visualInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);
  const overlayImgInputRef = useRef<HTMLInputElement>(null);
  const panelDragDepthRef = useRef(0);

  const [panelTab, setPanelTab] = useState<MediaPanelTab>('media');
  const [audioDragOver, setAudioDragOver] = useState(false);
  const [visualDragOver, setVisualDragOver] = useState(false);
  const [panelFileDragOver, setPanelFileDragOver] = useState(false);
  const [expandedBinId, setExpandedBinId] = useState<string | null>(null);
  const [previewBinId, setPreviewBinId] = useState<string | null>(null);
  const [draggingBinId, setDraggingBinId] = useState<string | null>(null);
  const [binDropTarget, setBinDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null);
  const [binSearch, setBinSearch] = useState('');
  const [binFilter, setBinFilter] = useState<'all' | 'image' | 'video' | 'unused' | 'duplicates'>('all');
  const [autoClipCfg, setAutoClipCfg] = useState<AutoClipGenerateConfig>(DEFAULT_AUTO_CLIP_CONFIG);
  const [autoSettingsOpen, setAutoSettingsOpen] = useState(false);
  const [variationTake, setVariationTake] = useState(1);
  const [beatCalibOpen, setBeatCalibOpen] = useState(true);
  const tapHistoryRef = useRef<number[]>([]);
  const tapResetTimerRef = useRef<number | null>(null);
  const [tapCount, setTapCount] = useState(0);
  const [genToAdd, setGenToAdd] = useState<Exclude<GeneratorEffectId, 'none'>>('galaxy_spiral');
  const [syncWithMotion, setSyncWithMotion] = useState(true);
  const [srtDraft, setSrtDraft] = useState('');

  useEffect(() => {
    return () => {
      if (tapResetTimerRef.current !== null) {
        window.clearTimeout(tapResetTimerRef.current);
      }
    };
  }, []);

  const handleTapTempo = () => {
    const now = performance.now();
    const prev = tapHistoryRef.current;
    const trimmed =
      prev.length > 0 && now - prev[prev.length - 1] > 2500 ? [now] : [...prev.slice(-8), now];
    tapHistoryRef.current = trimmed;
    setTapCount(trimmed.length);
    if (tapResetTimerRef.current !== null) {
      window.clearTimeout(tapResetTimerRef.current);
    }
    tapResetTimerRef.current = window.setTimeout(() => {
      tapHistoryRef.current = [];
      setTapCount(0);
    }, 2600);
    const measured = computeTapTempoBpm(trimmed);
    if (measured !== null) {
      onUpdateConfig({ beatGridMode: 'custom_bpm', manualBpm: measured });
    }
  };

  const activeBeatGridMode: BeatGridMode = config.beatGridMode ?? 'auto';
  const activeDisplayBpm =
    activeBeatGridMode === 'custom_bpm' && (config.manualBpm ?? 0) >= 40
      ? Number((config.manualBpm as number).toFixed(1))
      : Number((trackBeatGrid.exactBpm || trackBpm || rawTrackBpm || 0).toFixed(1));
  const beatOffsetMs = Math.round((config.beatOffsetSec ?? 0) * 1000);
  const downbeatIdx = ((config.beatDownbeatShift ?? 0) % 4 + 4) % 4;

  const isTimelineFullMusic = useMemo(() => {
    if (!audio || mediaItems.length === 0) return false;
    const clipDuration = Math.max(0.5, config.trimEnd - config.trimStart);
    if (config.slideshowMode === 'manual') {
      const ivs = getNormalizedManualClipIntervals(mediaItems);
      const endSec = ivs.length > 0 ? ivs[ivs.length - 1].endSec : 0;
      return endSec >= clipDuration - 0.45;
    }
    return getTimelineSpanSec(mediaItems, config) >= clipDuration - 0.45;
  }, [audio, config, mediaItems]);

  useEffect(() => {
    if (mediaItems.length === 0 && autoClipCfg.targetMode === 'append') {
      setAutoClipCfg((prev) => ({ ...prev, targetMode: 'replace' }));
    }
  }, [autoClipCfg.targetMode, mediaItems.length]);

  const applyAutoClipPreset = (presetId: AutoClipPresetId) => {
    const found = AUTO_CLIP_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setAutoClipCfg((prev) => ({
      ...prev,
      ...found.config,
      sourceOrder: found.config.sourceOrder ?? prev.sourceOrder ?? 'library',
      targetMode:
        presetId === 'story_order' || (isTimelineFullMusic && prev.targetMode === 'append')
          ? 'replace'
          : prev.targetMode,
      presetId,
    }));
  };

  const handleTriggerAutoClipGenerate = () => {
    const nextSeed = ((variationTake * 2654435761) ^ Date.now()) >>> 0;
    setVariationTake((prev) => prev + 1);
    onCreateRandomBeatAutoClip({
      ...autoClipCfg,
      syncAnalysisMode:
        autoClipCfg.syncAnalysisMode ?? config.syncAnalysisMode ?? 'energy_arrangement',
      arrangementDynamics:
        autoClipCfg.arrangementDynamics ?? config.arrangementDynamics ?? 0.7,
      variationSeed: nextSeed,
    });
  };

  const presetLabel = (id: AutoClipPresetId): string => {
    switch (id) {
      case 'music_story':
        return t.autoPresetMusicStory;
      case 'cinema_flow':
        return t.autoPresetCinemaFlow;
      case 'dynamic_drop':
        return t.autoPresetDynamicDrop;
      case 'cinema_trailer':
        return t.autoPresetCinemaTrailer;
      case 'crescendo_arc':
        return t.autoPresetCrescendo;
      case 'hiphop_groove':
        return t.autoPresetGroove;
      case 'acoustic_breath':
        return t.autoPresetAcoustic;
      case 'shorts_viral':
        return t.autoPresetViral;
      case 'story_order':
        return t.autoPresetStoryOrder;
      case 'remix_shuffle':
        return t.autoPresetRemixShuffle;
      case 'slow_dream':
        return t.autoPresetSlowDream;
      case 'beat_flash':
        return t.autoPresetBeatFlash;
    }
  };

  const sectionLabel = (secType: MusicalSectionType): string => {
    switch (secType) {
      case 'intro':
        return t.sectionIntro;
      case 'beatless':
        return t.sectionBeatless;
      case 'buildup':
        return t.sectionBuildup;
      case 'drop':
        return t.sectionDrop;
      case 'outro':
        return t.sectionOutro;
      case 'verse':
      default:
        return t.sectionVerse;
    }
  };

  const sectionColorClass = (secType: MusicalSectionType): string => {
    switch (secType) {
      case 'intro':
        return 'bg-sky-500/75';
      case 'beatless':
        return 'bg-indigo-500/80';
      case 'buildup':
        return 'bg-amber-400/85';
      case 'drop':
        return 'bg-rose-500/85';
      case 'outro':
        return 'bg-slate-400/75';
      case 'verse':
      default:
        return 'bg-emerald-500/75';
    }
  };

  const selectedClip = mediaItems.find((c) => c.id === selectedClipId) || mediaItems[0] || null;
  const previewAsset = previewBinId
    ? mediaBin.find((b) => b.id === previewBinId) || null
    : null;
  const mediaUsageStats = useMemo(() => {
    const sourceKeys = new Set(mediaBin.map((asset) => getMediaContentSignature(asset)));
    const placementsBySource = new Map<string, number>();
    for (const clip of mediaItems) {
      if (clip.kind !== 'image' && clip.kind !== 'video') continue;
      const key = getMediaContentSignature(clip);
      if (sourceKeys.has(key)) placementsBySource.set(key, (placementsBySource.get(key) ?? 0) + 1);
    }
    const used = placementsBySource.size;
    const clipsPlaced = [...placementsBySource.values()].reduce((sum, count) => sum + count, 0);
    const extraUses = [...placementsBySource.values()].reduce((sum, count) => sum + Math.max(0, count - 1), 0);
    return { total: sourceKeys.size, used, clipsPlaced, extraUses, unused: Math.max(0, sourceKeys.size - used) };
  }, [mediaBin, mediaItems]);

  const nearDuplicateMap = useMemo(() => findNearDuplicateGroups(mediaBin), [mediaBin]);
  const unanalyzedVideoCount = useMemo(
    () => mediaBin.filter((b) => b.kind === 'video' && !b.visualAnalysis).length,
    [mediaBin]
  );

  const timelineClipsByUrl = useMemo(() => {
    const map = new Map<string, VisualMediaState[]>();
    for (const clip of mediaItems) {
      if (!clip.url) continue;
      const list = map.get(clip.url) || [];
      list.push(clip);
      map.set(clip.url, list);
    }
    return map;
  }, [mediaItems]);

  const handleAudioDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    panelDragDepthRef.current = 0;
    setPanelFileDragOver(false);
    setAudioDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onAudioFile(file);
  };

  const handleVisualDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    panelDragDepthRef.current = 0;
    setPanelFileDragOver(false);
    setVisualDragOver(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) onVisualFiles(files);
  };

  const handlePanelDragEnter = (e: React.DragEvent) => {
    if (
      !e.dataTransfer.types.includes('Files') ||
      e.dataTransfer.types.includes('application/x-neuromicon-bin-id')
    ) {
      return;
    }
    panelDragDepthRef.current += 1;
    setPanelFileDragOver(true);
  };

  const handlePanelDragOver = (e: React.DragEvent) => {
    if (
      !e.dataTransfer.types.includes('Files') ||
      e.dataTransfer.types.includes('application/x-neuromicon-bin-id')
    ) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handlePanelDragLeave = (e: React.DragEvent) => {
    if (
      !e.dataTransfer.types.includes('Files') ||
      e.dataTransfer.types.includes('application/x-neuromicon-bin-id')
    ) {
      return;
    }
    panelDragDepthRef.current = Math.max(0, panelDragDepthRef.current - 1);
    if (panelDragDepthRef.current === 0 || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
      panelDragDepthRef.current = 0;
      setPanelFileDragOver(false);
    }
  };

  const handlePanelDrop = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('application/x-neuromicon-bin-id')) return;
    const files = Array.from(e.dataTransfer.files || []);
    panelDragDepthRef.current = 0;
    setPanelFileDragOver(false);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const audioOnly = files.every(
      (f) =>
        f.type.startsWith('audio/') ||
        /\.(mp3|wav|flac|ogg|m4a|aac)$/i.test(f.name)
    );
    if (audioOnly) {
      onAudioFile(files[0]);
    } else {
      onVisualFiles(files);
      setPanelTab('media');
    }
  };

  const trimPresets: { id: TrimPresetId; label: string }[] = [
    { id: 'full', label: t.trimFull },
    { id: 'reels_60', label: t.trimReels },
    { id: 'tiktok_60', label: t.trimTikTok },
    { id: 'shorts_57', label: t.trimShorts },
    { id: 'custom', label: t.trimCustom },
  ];

  const maxDur = audio ? audio.duration : 60;

  return (
    <aside
      id="media-panel"
      style={widthPx ? { ['--panel-w' as string]: `${widthPx}px` } : undefined}
      onDragEnter={handlePanelDragEnter}
      onDragOver={handlePanelDragOver}
      onDragLeave={handlePanelDragLeave}
      onDrop={handlePanelDrop}
      className="relative w-full lg:w-[var(--panel-w,310px)] shrink-0 border-b lg:border-b-0 lg:border-r border-[#262B38] bg-[#10131A] flex flex-col lg:overflow-hidden"
    >
      {panelFileDragOver && (
        <div className="absolute inset-1.5 z-30 rounded-lg border-2 border-dashed border-amber-400 bg-[#10131A]/90 backdrop-blur-sm flex flex-col items-center justify-center p-5 text-center pointer-events-none">
          <Upload className="w-7 h-7 text-amber-400 mb-2 animate-bounce" aria-hidden="true" />
          <p className="text-xs font-semibold text-amber-200 leading-snug">
            {t.binDropZoneOverlay}
          </p>
        </div>
      )}
      {/* Left Panel 3-Tab Header */}
      <div className="p-2 border-b border-[#262B38] bg-[#0E1016] grid grid-cols-3 gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setPanelTab('media')}
          className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            panelTab === 'media'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <ImageIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.mediaTabSources}</span>
        </button>
        <button
          type="button"
          onClick={() => setPanelTab('layers')}
          className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            panelTab === 'layers'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <Subtitles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.mediaTabLayers}</span>
        </button>
        <button
          type="button"
          onClick={() => setPanelTab('timing')}
          className={`flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
            panelTab === 'timing'
              ? 'bg-[#1D2230] text-amber-400'
              : 'text-gray-400 hover:text-gray-200'
          }`}
        >
          <Scissors className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{t.mediaTabTiming}</span>
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#262B38]">
        {panelTab === 'media' && (
          <>
            <MediaAudioSection
              t={t}
              audio={audio}
              config={config}
              isLoadingAudio={isLoadingAudio}
              trackBeatGrid={trackBeatGrid}
              currentTime={currentTime}
              activeBeatGridMode={activeBeatGridMode}
              activeDisplayBpm={activeDisplayBpm}
              beatOffsetMs={beatOffsetMs}
              downbeatIdx={downbeatIdx}
              beatCalibOpen={beatCalibOpen}
              setBeatCalibOpen={setBeatCalibOpen}
              audioDragOver={audioDragOver}
              setAudioDragOver={setAudioDragOver}
              audioInputRef={audioInputRef}
              tapCount={tapCount}
              formatSec={formatSec}
              handleAudioDrop={handleAudioDrop}
              handleTapTempo={handleTapTempo}
              onAudioFile={onAudioFile}
              onRemoveAudio={onRemoveAudio}
              onLoadDemoBeat={onLoadDemoBeat}
              onSetBeat1AtPlayhead={onSetBeat1AtPlayhead}
              onReextractAudioBeats={onReextractAudioBeats}
              onResetBeatCalibration={onResetBeatCalibration}
              onToggleMetronome={onToggleMetronome}
              onUpdateConfig={onUpdateConfig}
            />

            {/* Media Library / Bin (Uploads never auto-shift timeline) */}
            <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-gray-100 flex items-center gap-1.5 min-w-0">
                  <ImageIcon className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {t.mediaBinTitle}
                    {mediaBin.length > 0 ? ` (${mediaBin.length})` : ''}
                  </span>
                </h2>
                <div className="flex items-center gap-2 shrink-0">
                  {mediaBin.length > 1 && (
                    <button
                      type="button"
                      onClick={onAddAllBinToTimeline}
                      className="text-[11px] font-medium text-amber-400 hover:text-amber-300 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {t.binAddAllBtn}
                    </button>
                  )}
                  {mediaBin.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearBin}
                      className="text-[11px] text-gray-400 hover:text-rose-400 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {t.binClearBtn}
                    </button>
                  )}
                </div>
              </div>

              <input
                ref={visualInputRef}
                type="file"
                multiple
                accept="image/*,video/mp4,video/webm,video/quicktime,.mp4,.mov,.webm,.m4v"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (files.length > 0) onVisualFiles(files);
                  e.target.value = '';
                }}
              />

              <div
                role="button"
                tabIndex={0}
                onClick={() => visualInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') visualInputRef.current?.click();
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setVisualDragOver(true);
                }}
                onDragLeave={() => setVisualDragOver(false)}
                onDrop={handleVisualDrop}
                className={`rounded-lg border border-dashed text-center cursor-pointer transition-colors ${
                  mediaBin.length > 0 ? 'p-2' : 'p-3'
                } ${
                  visualDragOver
                    ? 'border-amber-400 bg-amber-500/10'
                    : 'border-[#323849] bg-[#141821] hover:border-gray-500'
                }`}
              >
                {mediaBin.length === 0 ? (
                  <>
                    <Upload className="w-4 h-4 mx-auto mb-1.5 text-gray-400" aria-hidden="true" />
                    <p className="text-xs font-medium text-gray-200">{t.visualDropTitle}</p>
                    <p className="text-[10px] text-gray-500 mt-0.5">{t.binEmptyHint}</p>
                  </>
                ) : (
                  <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-gray-300">
                    <Plus className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                    <span>
                      {t.addMoreVisuals} ({mediaBin.length} {t.mediaCountSuffix})
                    </span>
                  </div>
                )}
              </div>

              {mediaBin.length > 0 && (
                <div className="space-y-1.5">
                  <p className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-gray-400" aria-live="polite">
                    {mediaUsageStats.clipsPlaced > mediaUsageStats.used && (
                      <span className="text-amber-300/90">
                        {mediaUsageStats.clipsPlaced} {t.autoClipClipsPlaced}
                      </span>
                    )}
                    <span>
                      {mediaUsageStats.clipsPlaced > mediaUsageStats.used ? '· ' : ''}
                      {mediaUsageStats.used}/{mediaUsageStats.total} {t.autoClipSourcesUsed}
                    </span>
                    <span>· {mediaUsageStats.extraUses} {t.autoClipExtraUses}</span>
                    <span>· {mediaUsageStats.unused} {t.autoClipUnusedSources}</span>
                  </p>
                  {mediaBin.length > 1 && onSortBin && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-[10px] text-gray-500 mr-0.5 inline-flex items-center gap-1">
                        <Calendar className="w-2.5 h-2.5" aria-hidden="true" />
                        {t.binSortLabel}:
                      </span>
                      {(
                        [
                          { id: 'date_asc', label: t.binSortDateAsc },
                          { id: 'date_desc', label: t.binSortDateDesc },
                          { id: 'name', label: t.binSortName },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => onSortBin(opt.id)}
                          className="px-1.5 py-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-amber-500/60 hover:text-amber-300 text-[10px] text-gray-300 transition-colors cursor-pointer"
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Search, filter chips & lightweight video motion analysis */}
                  <div className="space-y-1.5 pt-0.5">
                    <div className="relative">
                      <Search
                        className="w-3 h-3 text-gray-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={binSearch}
                        onChange={(e) => setBinSearch(e.target.value)}
                        placeholder={t.binSearchPlaceholder}
                        className="w-full pl-6 pr-2 py-1 rounded border border-[#262B38] bg-[#141821] text-[10.5px] text-gray-200 placeholder:text-gray-500 focus:outline-none focus:border-amber-500/60"
                      />
                    </div>
                    <div className="flex items-center flex-wrap gap-1">
                      {(
                        [
                          { id: 'all', label: t.binFilterAll },
                          { id: 'image', label: t.binFilterPhotos },
                          { id: 'video', label: t.binFilterVideos },
                          { id: 'unused', label: t.binFilterUnused },
                          ...(nearDuplicateMap.size > 0
                            ? [{ id: 'duplicates' as const, label: `${t.binFilterDuplicates} (${nearDuplicateMap.size})` }]
                            : []),
                        ] as const
                      ).map((flt) => (
                        <button
                          key={flt.id}
                          type="button"
                          onClick={() => setBinFilter(flt.id)}
                          className={`px-1.5 py-0.5 rounded border text-[9.5px] transition-colors cursor-pointer ${
                            binFilter === flt.id
                              ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                              : 'border-[#262B38] bg-[#141821] text-gray-400 hover:text-gray-200'
                          }`}
                        >
                          {flt.label}
                        </button>
                      ))}
                      {(unanalyzedVideoCount > 0 || videoAnalysisProgress?.running) && onAnalyzeVideos && (
                        videoAnalysisProgress?.running ? (
                          <button
                            type="button"
                            onClick={onStopVideoAnalysis}
                            className="ml-auto px-1.5 py-0.5 rounded border border-cyan-500/50 bg-cyan-500/15 text-[9.5px] text-cyan-200 cursor-pointer"
                          >
                            {t.binAnalyzingProgress} {videoAnalysisProgress.done}/{videoAnalysisProgress.total} · {t.binAnalyzeStopBtn}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={onAnalyzeVideos}
                            className="ml-auto inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[9.5px] text-cyan-300 cursor-pointer"
                          >
                            <Activity className="w-2.5 h-2.5" aria-hidden="true" />
                            <span>{t.binAnalyzeBtn} ({unanalyzedVideoCount})</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
              )}

              {audio?.metadata.embeddedCoverUrl && (
                <button
                  type="button"
                  onClick={onUseEmbeddedCover}
                  className="w-full py-1.5 px-2.5 rounded-md border border-[#262B38] bg-[#161A24] hover:bg-[#1D2230] text-[11px] font-medium text-amber-300 transition-colors cursor-pointer"
                >
                  {t.addCoverToBinBtn}
                </button>
              )}

              {mediaBin.length > 0 && (
                <div className="space-y-2">
                  <p className="text-[10px] text-gray-400 leading-tight">{t.binDragHint}</p>
                  <div className="space-y-1.5">
                    {(() => {
                      const query = binSearch.trim().toLowerCase();
                      const filteredBin = mediaBin.filter((item) => {
                        if (query && !item.fileName.toLowerCase().includes(query)) return false;
                        if (binFilter === 'image' && item.kind !== 'image') return false;
                        if (binFilter === 'video' && item.kind !== 'video') return false;
                        if (binFilter === 'unused' && (timelineClipsByUrl.get(item.url)?.length ?? 0) > 0) {
                          return false;
                        }
                        if (binFilter === 'duplicates' && !nearDuplicateMap.has(item.id)) return false;
                        return true;
                      });
                      if (filteredBin.length === 0) {
                        return (
                          <p className="text-[10px] text-gray-500 py-2 text-center">
                            {t.binFilterNoResults}
                          </p>
                        );
                      }
                      return filteredBin.map((asset, binIdx) => {
                      const placedClips = timelineClipsByUrl.get(asset.url) || [];
                      const isUsed = placedClips.length > 0;
                      const isSelectedAsset = Boolean(selectedClip && selectedClip.url === asset.url);
                      const isExpanded = expandedBinId === asset.id;
                      const isDropBefore = binDropTarget?.id === asset.id && binDropTarget.position === 'before';
                      const isDropAfter = binDropTarget?.id === asset.id && binDropTarget.position === 'after';
                      const maxV = Math.max(0.5, asset.videoDuration || asset.defaultDurationSec || 10);
                      return (
                        <div
                          key={asset.id}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData('application/x-neuromicon-bin-id', asset.id);
                            e.dataTransfer.effectAllowed = 'copyMove';
                            setDraggingBinId(asset.id);
                          }}
                          onDragEnd={() => {
                            setDraggingBinId(null);
                            setBinDropTarget(null);
                          }}
                          onDragOver={(e) => {
                            if (!draggingBinId || draggingBinId === asset.id) return;
                            e.preventDefault();
                            e.stopPropagation();
                            const rect = e.currentTarget.getBoundingClientRect();
                            const pos = e.clientY < rect.top + rect.height * 0.5 ? 'before' : 'after';
                            if (binDropTarget?.id !== asset.id || binDropTarget?.position !== pos) {
                              setBinDropTarget({ id: asset.id, position: pos });
                            }
                          }}
                          onDrop={(e) => {
                            if (!draggingBinId || draggingBinId === asset.id) return;
                            e.preventDefault();
                            e.stopPropagation();
                            const pos =
                              binDropTarget?.id === asset.id ? binDropTarget.position : 'after';
                            onReorderBinItem(draggingBinId, asset.id, pos);
                            setDraggingBinId(null);
                            setBinDropTarget(null);
                          }}
                          className={`rounded-md border transition-colors ${
                            draggingBinId === asset.id
                              ? 'opacity-50 border-amber-400'
                              : isSelectedAsset
                                ? 'border-amber-400/80 bg-amber-500/10'
                                : isUsed
                                  ? 'border-emerald-500/45 bg-emerald-950/15 hover:border-emerald-400/75'
                                  : 'border-[#262B38] bg-[#141821] hover:border-amber-500/55'
                          } ${
                            isDropBefore
                              ? 'border-t-2 border-t-amber-400'
                              : isDropAfter
                                ? 'border-b-2 border-b-amber-400'
                                : ''
                          }`}
                        >
                          <div className="p-1.5 flex items-center gap-1.5 cursor-grab active:cursor-grabbing group">
                            <GripVertical
                              className="w-3 h-3 text-gray-500 group-hover:text-amber-300 shrink-0"
                              aria-hidden="true"
                            />
                            {mediaBin.length > 1 && (
                              <div
                                className="flex flex-col -my-0.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  disabled={binIdx === 0}
                                  onClick={() => onMoveBinItem(asset.id, -1)}
                                  aria-label={t.binMoveUpAria}
                                  title={t.binMoveUpAria}
                                  className="text-gray-500 hover:text-amber-300 disabled:opacity-25 disabled:pointer-events-none cursor-pointer leading-none p-0.2"
                                >
                                  <ChevronUp className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={binIdx === mediaBin.length - 1}
                                  onClick={() => onMoveBinItem(asset.id, 1)}
                                  aria-label={t.binMoveDownAria}
                                  title={t.binMoveDownAria}
                                  className="text-gray-500 hover:text-amber-300 disabled:opacity-25 disabled:pointer-events-none cursor-pointer leading-none p-0.2"
                                >
                                  <ChevronDown className="w-2.5 h-2.5" />
                                </button>
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPreviewBinId(asset.id);
                              }}
                              title={t.binPreviewBtn}
                              className="w-9 h-9 rounded bg-black/50 overflow-hidden shrink-0 border border-[#262B38] hover:border-amber-400 flex items-center justify-center relative cursor-pointer"
                            >
                              {asset.kind === 'image' ? (
                                <img
                                  src={asset.url}
                                  alt={asset.fileName}
                                  loading="lazy"
                                  decoding="async"
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover pointer-events-none"
                                />
                              ) : (
                                <VideoThumb
                                  fileName={asset.fileName}
                                  fileSize={asset.fileSize}
                                  width={asset.width}
                                  height={asset.height}
                                  videoDuration={asset.videoDuration}
                                  url={asset.url}
                                  seekSec={asset.defaultSourceStartSec ?? 0.2}
                                  className="w-full h-full object-cover pointer-events-none"
                                />
                              )}
                            </button>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1 min-w-0">
                                <p
                                  className="text-[11px] font-medium text-gray-100 truncate"
                                  title={asset.fileName}
                                >
                                  {asset.fileName}
                                </p>
                              </div>
                              <div className="text-[9.5px] text-gray-400 font-mono tabular-nums flex flex-wrap items-center gap-1 mt-0.5">
                                {asset.kind === 'video' && (
                                  <Film className="w-2.5 h-2.5 text-amber-400 shrink-0" aria-hidden="true" />
                                )}
                                <span className="text-amber-300">{asset.defaultDurationSec.toFixed(1)}s</span>
                                {asset.kind === 'video' &&
                                  ((asset.defaultSourceStartSec ?? 0) > 0.05 ||
                                    (asset.defaultSourceEndSec ?? maxV) < maxV - 0.05) && (
                                    <span className="text-cyan-300">
                                      [{(asset.defaultSourceStartSec ?? 0).toFixed(1)}–{(asset.defaultSourceEndSec ?? maxV).toFixed(1)}s]
                                    </span>
                                  )}
                                {(() => {
                                  const ts = getMediaSortTimestamp(asset);
                                  if (ts === undefined) return null;
                                  return (
                                    <span
                                      className="text-gray-500"
                                      title={formatMediaDateFull(ts, lang)}
                                    >
                                      {formatMediaDateShort(ts, lang)}
                                    </span>
                                  );
                                })()}
                                {asset.roleTag && (
                                  <span
                                    className={`px-1 rounded text-[9px] font-sans font-semibold border ${
                                      asset.roleTag === 'hide'
                                        ? 'border-zinc-600 bg-zinc-700/40 text-zinc-400'
                                        : asset.roleTag === 'hero'
                                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                                          : asset.roleTag === 'drop'
                                            ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
                                            : 'border-sky-500/50 bg-sky-500/15 text-sky-300'
                                    }`}
                                  >
                                    {asset.roleTag === 'hero'
                                      ? t.roleTagHero
                                      : asset.roleTag === 'intro'
                                        ? t.roleTagIntro
                                        : asset.roleTag === 'drop'
                                          ? t.roleTagDrop
                                          : asset.roleTag === 'outro'
                                            ? t.roleTagOutro
                                            : t.roleTagHide}
                                  </span>
                                )}
                                {asset.kind === 'video' && asset.visualAnalysis && (
                                  <span
                                    className="text-cyan-400/90"
                                    title={t.binMotionLabel}
                                  >
                                    {Math.round(asset.visualAnalysis.motionEnergy * 100)}%
                                  </span>
                                )}
                                {asset.visualAnalysis?.isFlatOrBlack && (
                                  <span className="px-1 rounded border border-amber-500/50 bg-amber-500/10 text-[9px] font-sans text-amber-300">
                                    {t.binFlatBadge}
                                  </span>
                                )}
                                {nearDuplicateMap.has(asset.id) && (
                                  <span className="px-1 rounded border border-rose-500/50 bg-rose-500/10 text-[9px] font-sans text-rose-300">
                                    {t.binDupBadge}
                                  </span>
                                )}
                                {isUsed && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectClip(placedClips[0].id);
                                      onInspectClip(placedClips[0].id);
                                    }}
                                    className="px-1 py-0.2 rounded bg-emerald-500/20 border border-emerald-500/45 text-[9px] font-sans font-semibold text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
                                  >
                                    {t.binUsedBadge}
                                    {placedClips.length > 1 ? ` ×${placedClips.length}` : ''}
                                  </button>
                                )}
                              </div>
                            </div>
                            <div
                              className="flex items-center gap-0.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => setPreviewBinId(asset.id)}
                                title={t.binPreviewBtn}
                                aria-label={t.binPreviewBtn}
                                className="p-1 rounded text-gray-400 hover:text-cyan-300 cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedBinId((prev) => (prev === asset.id ? null : asset.id))
                                }
                                title={t.binFileSettingsBtn}
                                aria-label={t.binFileSettingsBtn}
                                className={`p-1 rounded cursor-pointer ${
                                  isExpanded
                                    ? 'text-amber-300 bg-amber-500/15'
                                    : 'text-gray-400 hover:text-amber-300'
                                }`}
                              >
                                <SlidersHorizontal className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onAddBinItemToTimeline(asset.id, { mode: 'playhead' })}
                                title={t.binPlaceAtPlayhead}
                                className="px-1.5 py-0.5 rounded border border-[#262B38] bg-[#0E1016] hover:border-amber-500/70 text-[10px] font-medium text-amber-300 cursor-pointer whitespace-nowrap"
                              >
                                +
                              </button>
                              <button
                                type="button"
                                onClick={() => onRemoveBinItem(asset.id)}
                                aria-label={t.binRemoveAssetAria}
                                title={t.binRemoveAssetAria}
                                className="p-0.5 text-gray-500 hover:text-rose-400 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>

                          {/* Expandable Inline File Settings */}
                          {isExpanded && (
                            <div
                              className="px-2 pb-2 pt-1.5 border-t border-[#262B38]/80 bg-[#0E1016]/70 space-y-2"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {/* 1-click story role tag for smart auto-editing */}
                              <div className="flex flex-wrap gap-1">
                                {(
                                  [
                                    { id: undefined, label: t.roleTagNone },
                                    { id: 'hero', label: t.roleTagHero },
                                    { id: 'intro', label: t.roleTagIntro },
                                    { id: 'drop', label: t.roleTagDrop },
                                    { id: 'outro', label: t.roleTagOutro },
                                    { id: 'hide', label: t.roleTagHide },
                                  ] as Array<{ id: MediaRoleTag | undefined; label: string }>
                                ).map((rt) => {
                                  const active = asset.roleTag === rt.id;
                                  return (
                                    <button
                                      key={rt.id ?? 'none'}
                                      type="button"
                                      onClick={() => onUpdateBinItem(asset.id, { roleTag: rt.id }, false)}
                                      className={`px-1.5 py-0.5 rounded border text-[9.5px] transition-colors cursor-pointer ${
                                        active
                                          ? 'border-amber-500/70 bg-amber-500/20 text-amber-300 font-semibold'
                                          : 'border-[#262B38] bg-[#141821] text-gray-400 hover:text-gray-200'
                                      }`}
                                    >
                                      {rt.label}
                                    </button>
                                  );
                                })}
                              </div>
                              {asset.kind === 'video' ? (
                                <>
                                  <div className="grid grid-cols-3 gap-1.5">
                                    <label className="space-y-0.5 block">
                                      <span className="text-[9.5px] text-gray-400 block">
                                        {t.binRangeStartLabel}
                                      </span>
                                      <NumericDraftInput
                                        value={asset.defaultSourceStartSec ?? 0}
                                        min={0}
                                        max={Math.max(0, (asset.defaultSourceEndSec ?? maxV) - 0.4)}
                                        step={0.5}
                                        decimals={1}
                                        ariaLabel={t.binRangeStartLabel}
                                        onCommit={(val) => {
                                          const curEnd = asset.defaultSourceEndSec ?? maxV;
                                          onUpdateBinItem(
                                            asset.id,
                                            {
                                              defaultSourceStartSec: val,
                                              defaultDurationSec: Math.min(
                                                asset.defaultDurationSec,
                                                Number(Math.max(0.4, curEnd - val).toFixed(1))
                                              ),
                                            },
                                            false
                                          );
                                        }}
                                        className="w-full rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono text-gray-100"
                                      />
                                    </label>

                                    <label className="space-y-0.5 block">
                                      <span className="text-[9.5px] text-gray-400 block">
                                        {t.binRangeEndLabel}
                                      </span>
                                      <NumericDraftInput
                                        value={asset.defaultSourceEndSec ?? maxV}
                                        min={Math.min(maxV, (asset.defaultSourceStartSec ?? 0) + 0.4)}
                                        max={Number(maxV.toFixed(1))}
                                        step={0.5}
                                        decimals={1}
                                        ariaLabel={t.binRangeEndLabel}
                                        onCommit={(val) => {
                                          const curStart = asset.defaultSourceStartSec ?? 0;
                                          onUpdateBinItem(
                                            asset.id,
                                            {
                                              defaultSourceEndSec: val,
                                              defaultDurationSec: Math.min(
                                                asset.defaultDurationSec,
                                                Number(Math.max(0.4, val - curStart).toFixed(1))
                                              ),
                                            },
                                            false
                                          );
                                        }}
                                        className="w-full rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono text-gray-100"
                                      />
                                    </label>

                                    <label className="space-y-0.5 block">
                                      <span className="text-[9.5px] text-gray-400 block">
                                        {t.clipDurationLabel}
                                      </span>
                                      <NumericDraftInput
                                        value={asset.defaultDurationSec}
                                        min={0.4}
                                        max={Math.max(0.4, (asset.defaultSourceEndSec ?? maxV) - (asset.defaultSourceStartSec ?? 0))}
                                        step={0.5}
                                        decimals={1}
                                        ariaLabel={t.clipDurationLabel}
                                        onCommit={(val) =>
                                          onUpdateBinItem(
                                            asset.id,
                                            { defaultDurationSec: Number(val.toFixed(1)) },
                                            false
                                          )
                                        }
                                        className="w-full rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono text-amber-300"
                                      />
                                    </label>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-1">
                                    {maxV >= 12.5 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const s = 5;
                                          const e = Number((maxV - 5).toFixed(1));
                                          onUpdateBinItem(
                                            asset.id,
                                            {
                                              defaultSourceStartSec: s,
                                              defaultSourceEndSec: e,
                                              defaultDurationSec: Math.min(
                                                asset.defaultDurationSec,
                                                Number(Math.max(0.5, e - s).toFixed(1))
                                              ),
                                            },
                                            false
                                          );
                                        }}
                                        className="px-1.5 py-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[9.5px] font-mono text-cyan-200 cursor-pointer"
                                      >
                                        {t.binEdgeTrim5sBtn}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onUpdateBinItem(
                                          asset.id,
                                          {
                                            defaultSourceStartSec: 0,
                                            defaultSourceEndSec: Number(maxV.toFixed(1)),
                                            defaultDurationSec: Number(Math.max(0.5, Math.min(600, maxV)).toFixed(1)),
                                          },
                                          false
                                        )
                                      }
                                      className="px-1.5 py-0.5 rounded border border-[#262B38] bg-[#141821] hover:border-gray-500 text-[9.5px] text-gray-300 cursor-pointer"
                                    >
                                      {t.binFullRangeBtn}
                                    </button>
                                    {[2, 4, 6, 8, 12].map((sec) => (
                                      <button
                                        key={sec}
                                        type="button"
                                        onClick={() => {
                                          const span = Math.max(
                                            0.5,
                                            (asset.defaultSourceEndSec ?? maxV) - (asset.defaultSourceStartSec ?? 0)
                                          );
                                          onUpdateBinItem(
                                            asset.id,
                                            { defaultDurationSec: Number(Math.min(sec, span).toFixed(1)) },
                                            false
                                          );
                                        }}
                                        className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono cursor-pointer ${
                                          Math.abs(asset.defaultDurationSec - sec) < 0.05
                                            ? 'border-amber-400/80 bg-amber-500/15 text-amber-200'
                                            : 'border-[#262B38] bg-[#141821] text-gray-300 hover:border-gray-500'
                                        }`}
                                      >
                                        {sec}s
                                      </button>
                                    ))}
                                  </div>
                                </>
                              ) : (
                                <div className="grid grid-cols-2 gap-1.5">
                                  <label className="space-y-0.5 block">
                                    <span className="text-[9.5px] text-gray-400 block">
                                      {t.clipDurationLabel}
                                    </span>
                                    <NumericDraftInput
                                      value={asset.defaultDurationSec}
                                      min={0.4}
                                      max={600}
                                      step={0.5}
                                      decimals={1}
                                      ariaLabel={t.clipDurationLabel}
                                      onCommit={(val) =>
                                        onUpdateBinItem(asset.id, { defaultDurationSec: val }, false)
                                      }
                                      className="w-full rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono text-amber-300"
                                    />
                                  </label>

                                  <label className="space-y-0.5 block">
                                    <span className="text-[9.5px] text-gray-400 block">
                                      {t.clipTransitionLabel}
                                    </span>
                                    <select
                                      value={asset.defaultTransitionOut ?? 'crossfade'}
                                      onChange={(e) =>
                                        onUpdateBinItem(
                                          asset.id,
                                          {
                                            defaultTransitionOut: e.target.value as SlideTransitionType,
                                          },
                                          false
                                        )
                                      }
                                      className="w-full rounded bg-[#141821] border border-[#262B38] px-1 py-0.5 text-[10.5px] text-gray-100"
                                    >
                                      <option value="crossfade">{t.transitionCrossfade}</option>
                                      <option value="zoom_cross">{t.transitionZoomCross}</option>
                                      <option value="wipe_right">{t.transitionWipeRight}</option>
                                      <option value="dip_black">{t.transitionDipBlack}</option>
                                      <option value="slide">{t.transitionSlide}</option>
                                      <option value="cut">{t.transitionCut}</option>
                                    </select>
                                  </label>
                                </div>
                              )}

                              {asset.kind === 'video' && (
                                <div className="grid grid-cols-2 gap-1.5 items-center">
                                  <label className="space-y-0.5 block">
                                    <span className="text-[9.5px] text-gray-400 block">
                                      {t.clipSpeedLabel}
                                    </span>
                                    <select
                                      value={asset.defaultPlaybackRate ?? 1.0}
                                      onChange={(e) =>
                                        onUpdateBinItem(
                                          asset.id,
                                          { defaultPlaybackRate: Number(e.target.value) },
                                          false
                                        )
                                      }
                                      className="w-full rounded bg-[#141821] border border-[#262B38] px-1.5 py-0.5 text-[11px] font-mono text-gray-100"
                                    >
                                      {[0.25, 0.35, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((spd) => (
                                        <option key={spd} value={spd}>
                                          {spd}×
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label className="flex items-center gap-1.5 text-[10.5px] text-gray-300 cursor-pointer pt-3">
                                    <input
                                      type="checkbox"
                                      checked={asset.defaultClipAudioMuted ?? Boolean(audio)}
                                      onChange={(e) =>
                                        onUpdateBinItem(
                                          asset.id,
                                          { defaultClipAudioMuted: e.target.checked },
                                          false
                                        )
                                      }
                                      className="accent-amber-500 w-3.5 h-3.5 rounded cursor-pointer"
                                    />
                                    <span>{t.clipMuteLabel}</span>
                                  </label>
                                </div>
                              )}

                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => onAddBinItemToTimeline(asset.id, { mode: 'end' })}
                                  className="px-2 py-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[10px] font-medium text-cyan-200 cursor-pointer"
                                >
                                  {t.binPlaceAtEnd}
                                </button>
                                {isUsed && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateBinItem(
                                        asset.id,
                                        {
                                          defaultDurationSec: asset.defaultDurationSec,
                                          defaultSourceStartSec: asset.defaultSourceStartSec,
                                          defaultSourceEndSec: asset.defaultSourceEndSec,
                                          defaultPlaybackRate: asset.defaultPlaybackRate,
                                          defaultTransitionOut: asset.defaultTransitionOut,
                                          defaultClipAudioMuted: asset.defaultClipAudioMuted,
                                        },
                                        true
                                      )
                                    }
                                    className="px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-[10px] font-medium text-emerald-200 cursor-pointer"
                                  >
                                    {t.binApplyPlacedBtn}
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    });
                    })()}
                  </div>

                  <AutoClipGeneratorBox
                    t={t}
                    audio={audio}
                    mediaBin={mediaBin}
                    mediaItems={mediaItems}
                    config={config}
                    songStructure={songStructure}
                    currentTime={currentTime}
                    activeDisplayBpm={activeDisplayBpm}
                    autoClipCfg={autoClipCfg}
                    setAutoClipCfg={setAutoClipCfg}
                    autoSettingsOpen={autoSettingsOpen}
                    setAutoSettingsOpen={setAutoSettingsOpen}
                    variationTake={variationTake}
                    isTimelineFullMusic={isTimelineFullMusic}
                    applyAutoClipPreset={applyAutoClipPreset}
                    handleTriggerAutoClipGenerate={handleTriggerAutoClipGenerate}
                    presetLabel={presetLabel}
                    sectionLabel={sectionLabel}
                    sectionColorClass={sectionColorClass}
                    onUpdateConfig={onUpdateConfig}
                    onSeekAbsolute={onSeekAbsolute}
                    freshImagesRemaining={freshImagesRemaining}
                    freshImagesTotal={freshImagesTotal}
                    nearDuplicateCount={nearDuplicateMap.size}
                    onResetAutoClipCycle={
                      onResetAutoClipCycle
                        ? () => {
                            setVariationTake(1);
                            onResetAutoClipCycle();
                          }
                        : undefined
                    }
                  />
                </div>
              )}
            </section>

            {/* Generative 3D/Shader Scenes Quick-Add */}
            <section className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold text-gray-100 flex items-center gap-1.5 min-w-0">
                  <Orbit className="w-3.5 h-3.5 text-amber-400 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t.binScenesTitle}</span>
                </h2>
                {mediaItems.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearVisuals}
                    className="text-[11px] text-gray-400 hover:text-rose-400 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {t.clearVisuals}
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <select
                    value={genToAdd}
                    onChange={(e) =>
                      setGenToAdd(e.target.value as Exclude<GeneratorEffectId, 'none'>)
                    }
                    aria-label={t.clipGeneratorSceneLabel}
                    className="flex-1 min-w-0 rounded-md bg-[#141821] border border-[#262B38] px-2 py-1.5 text-xs text-gray-100 focus:border-amber-500 focus:outline-none"
                  >
                    {GENERATOR_EFFECTS.filter((g) => g.id !== 'none').map((g) => (
                      <option key={g.id} value={g.id}>
                        {lang === 'ru' ? g.nameRu : g.nameEn}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => onAddGeneratorScene(genToAdd)}
                    className="py-1.5 px-2.5 rounded-md border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-300 transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Orbit className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{t.addSelectedGenBtn}</span>
                  </button>
                </div>

                {config.generatorEffect !== 'none' && (
                  <button
                    type="button"
                    onClick={() =>
                      onAddGeneratorScene(
                        config.generatorEffect as Exclude<GeneratorEffectId, 'none'>,
                        true
                      )
                    }
                    className="w-full py-1.5 px-2.5 rounded-md border border-[#262B38] bg-[#141821] hover:border-amber-500/50 text-[11px] font-medium text-gray-300 hover:text-amber-300 transition-colors cursor-pointer truncate"
                  >
                    {t.addActiveFxSceneBtn}
                  </button>
                )}
              </div>
            </section>
          </>
        )}

        {panelTab === 'layers' && (
          <MediaLayersTab
            t={t}
            config={config}
            srtDraft={srtDraft}
            setSrtDraft={setSrtDraft}
            srtInputRef={srtInputRef}
            overlayImgInputRef={overlayImgInputRef}
            onUpdateConfig={onUpdateConfig}
            onImportSubtitlesText={onImportSubtitlesText}
            onExportSrt={onExportSrt}
            onAddCueAtPlayhead={onAddCueAtPlayhead}
            onUpdateSubtitleCue={onUpdateSubtitleCue}
            onRemoveSubtitleCue={onRemoveSubtitleCue}
            onAddTextOverlay={onAddTextOverlay}
            onAddImageOverlay={onAddImageOverlay}
            onUpdateOverlay={onUpdateOverlay}
            onRemoveOverlay={onRemoveOverlay}
          />
        )}

        {panelTab === 'timing' && (
          <MediaTimingTab
            t={t}
            audio={audio}
            mediaItems={mediaItems}
            config={config}
            trackBpm={trackBpm}
            maxDur={maxDur}
            trimPresets={trimPresets}
            syncWithMotion={syncWithMotion}
            setSyncWithMotion={setSyncWithMotion}
            formatSec={formatSec}
            onUpdateConfig={onUpdateConfig}
            onReverseClips={onReverseClips}
            onSortClipsByDate={onSortClipsByDate}
            onFitClipsToAudio={onFitClipsToAudio}
            onFitTrimToClips={onFitTrimToClips}
            onAutoBeatSyncClips={onAutoBeatSyncClips}
            onSelectTrimPreset={onSelectTrimPreset}
            onPreviewFadeOut={onPreviewFadeOut}
            onResetAutosave={onResetAutosave}
          />
        )}
      </div>

      {previewAsset && (
        <MediaPreviewModal
          key={previewAsset.id}
          lang={lang}
          asset={previewAsset}
          placedCount={(timelineClipsByUrl.get(previewAsset.url) || []).length}
          hasMasterAudio={Boolean(audio)}
          onClose={() => setPreviewBinId(null)}
          onSaveDefaults={onUpdateBinItem}
          onPlaceOnTimeline={(binId, mode) => onAddBinItemToTimeline(binId, { mode })}
        />
      )}
    </aside>
  );
}
