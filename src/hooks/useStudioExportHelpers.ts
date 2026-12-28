import { useCallback } from 'react';
import { tFor } from '../i18n';
import { AudioTrackState, Language, StudioConfig, VisualMediaState } from '../types/studio';
import { analyzeAudioAtTime, resolveActiveSlideshowSlice } from '../utils/audioAnalyzer';
import { renderStudioFrame } from '../utils/canvasRenderer';
import { formatSrtTime } from '../utils/subtitleParser';
import { buildSocialMetadataText, resolveExportDimensions } from '../utils/videoExporter';
import { TimelineBounds } from './usePlaybackTransport';

export interface UseStudioExportHelpersParams {
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  configRef: { current: StudioConfig };
  mediaItemsRef: { current: VisualMediaState[] };
  audioRef: { current: AudioTrackState | null };
  currentTimeRef: { current: number };
  monoDataRef: { current: Float32Array };
  reducedMotionRef: { current: boolean };
  langRef: { current: Language };
  beatCutTimestamps: number[];
  getEffectiveTimelineBounds: (
    cfg: StudioConfig,
    items: VisualMediaState[],
    aud: AudioTrackState | null
  ) => TimelineBounds;
  getCachedClipMono: (buffer: AudioBuffer) => Float32Array;
  showUndoToast: (msg: string) => void;
}

export function useStudioExportHelpers({
  audio,
  mediaItems,
  config,
  configRef,
  mediaItemsRef,
  audioRef,
  currentTimeRef,
  monoDataRef,
  reducedMotionRef,
  langRef,
  beatCutTimestamps,
  getEffectiveTimelineBounds,
  getCachedClipMono,
  showUndoToast,
}: UseStudioExportHelpersParams) {
  const handleDownloadMetadataTxt = useCallback(() => {
    if (!audio && mediaItems.length === 0) return;
    const dims = resolveExportDimensions(
      config.aspectMode,
      mediaItems,
      config.customWidth,
      config.customHeight
    );
    const clipDurationOverride = audio
      ? undefined
      : getEffectiveTimelineBounds(config, mediaItems, null).clipDuration;
    const content = buildSocialMetadataText(config, audio, dims, clipDurationOverride);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(config.titleText || 'track').replace(/[<>:"/\\|?*]/g, '')}_description.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [audio, config, getEffectiveTimelineBounds, mediaItems]);

  const handleSnapshotPng = useCallback(() => {
    const cfg = configRef.current;
    const dims = resolveExportDimensions(
      cfg.aspectMode,
      mediaItemsRef.current,
      cfg.customWidth,
      cfg.customHeight
    );
    const snapCanvas = document.createElement('canvas');
    snapCanvas.width = dims.width;
    snapCanvas.height = dims.height;
    const ctx = snapCanvas.getContext('2d');
    if (!ctx) return;

    const bounds = getEffectiveTimelineBounds(cfg, mediaItemsRef.current, audioRef.current);
    const clipDuration = bounds.clipDuration;
    const absTime = currentTimeRef.current;
    const localTime = Math.max(0, Math.min(clipDuration, absTime - bounds.trimBase));

    let analysisMono = monoDataRef.current;
    let analysisSampleRate = audioRef.current?.sampleRate || 48000;
    let analysisTime = absTime;
    if (!audioRef.current && analysisMono.length === 0 && mediaItemsRef.current.length > 0) {
      const slice = resolveActiveSlideshowSlice(
        mediaItemsRef.current,
        localTime,
        clipDuration,
        cfg,
        beatCutTimestamps
      );
      const activeClip =
        slice.activeIndex !== null ? mediaItemsRef.current[slice.activeIndex] : undefined;
      if (
        activeClip?.decodedAudioBuffer &&
        !activeClip.clipAudioMuted &&
        activeClip.clipAudioVolume > 0.01
      ) {
        analysisMono = getCachedClipMono(activeClip.decodedAudioBuffer);
        analysisSampleRate = activeClip.decodedAudioBuffer.sampleRate;
        const vDur = activeClip.videoDuration || activeClip.decodedAudioBuffer.duration || 1;
        analysisTime =
          (activeClip.sourceStartSec + slice.slideLocalTime * (activeClip.playbackRate || 1)) %
          Math.max(0.1, vDur);
      }
    }

    const metrics = analyzeAudioAtTime(
      analysisMono,
      analysisSampleRate,
      analysisTime,
      cfg.beatSensitivity,
      undefined,
      cfg.visualizerSmoothing,
      1 / 30
    );

    renderStudioFrame({
      ctx,
      width: dims.width,
      height: dims.height,
      localTime,
      absTime,
      clipDuration,
      metrics,
      config: cfg,
      mediaItems: mediaItemsRef.current,
      beatCutTimestamps,
      reducedMotion: reducedMotionRef.current,
      isExport: true,
    });

    snapCanvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeTitle =
        (cfg.titleText || 'neuromicon-frame').replace(/[<>:"/\\|?*]/g, '').trim() ||
        'neuromicon-frame';
      a.download = `${safeTitle}_${dims.width}x${dims.height}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showUndoToast(`${tFor(langRef.current).snapshotSavedNotice} (${dims.width}×${dims.height})`);
    }, 'image/png');
  }, [
    audioRef,
    beatCutTimestamps,
    configRef,
    currentTimeRef,
    getCachedClipMono,
    getEffectiveTimelineBounds,
    langRef,
    mediaItemsRef,
    monoDataRef,
    reducedMotionRef,
    showUndoToast,
  ]);

  const handleExportSrt = useCallback(() => {
    const subs = configRef.current.subtitles;
    if (subs.length === 0) return;
    const srtBody = subs
      .map(
        (cue, idx) =>
          `${idx + 1}\n${formatSrtTime(cue.startSec)} --> ${formatSrtTime(cue.endSec)}\n${cue.text}\n`
      )
      .join('\n');
    const blob = new Blob([srtBody], { type: 'application/x-subrip;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle =
      (configRef.current.titleText || 'subtitles').replace(/[<>:"/\\|?*]/g, '').trim() ||
      'subtitles';
    a.download = `${safeTitle}.srt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [configRef]);

  return {
    handleDownloadMetadataTxt,
    handleSnapshotPng,
    handleExportSrt,
  };
}
