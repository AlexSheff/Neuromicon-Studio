import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AudioTrackState,
  ExportAspectMode,
  ExportProgressState,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import {
  exportStudioVideo,
  probeExportCapabilities,
  resolveExportDimensions,
} from '../utils/videoExporter';

export const IDLE_EXPORT_STATE: ExportProgressState = {
  phase: 'idle',
  currentFrame: 0,
  totalFrames: 0,
  elapsedMs: 0,
  encoderLabel: '',
  outputFormat: 'mp4',
};

export interface UseExportJobParams {
  audio: AudioTrackState | null;
  mediaItems: VisualMediaState[];
  config: StudioConfig;
  stopPlayback: () => void;
  resyncPreviewAfterExport: () => void;
}

export function useExportJob({
  audio,
  mediaItems,
  config,
  stopPlayback,
  resyncPreviewAfterExport,
}: UseExportJobParams) {
  const [exportState, setExportState] = useState<ExportProgressState>(IDLE_EXPORT_STATE);
  const exportAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      exportAbortRef.current?.abort();
    };
  }, []);

  const handleStartExport = useCallback(async () => {
    if (!audio && mediaItems.length === 0) return;
    stopPlayback();

    if (exportState.outputUrl) {
      URL.revokeObjectURL(exportState.outputUrl);
    }

    const abortController = new AbortController();
    exportAbortRef.current = abortController;
    let lastEncoderLabel = 'Encoder';

    try {
      const finalState = await exportStudioVideo({
        audio,
        mediaItems,
        config,
        abortSignal: abortController.signal,
        onProgress: (prog) => {
          if (prog.encoderLabel) lastEncoderLabel = prog.encoderLabel;
          setExportState(prog);
        },
      });
      setExportState(finalState);
    } catch (err) {
      setExportState({
        phase: 'error',
        currentFrame: 0,
        totalFrames: 0,
        elapsedMs: 0,
        encoderLabel: lastEncoderLabel,
        outputFormat: 'mp4',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    } finally {
      resyncPreviewAfterExport();
    }
  }, [audio, config, exportState.outputUrl, mediaItems, resyncPreviewAfterExport, stopPlayback]);

  const handleStartStreamExport = useCallback(async () => {
    if (!audio && mediaItems.length === 0) return;
    const picker = (
      window as unknown as {
        showSaveFilePicker?: (opts?: {
          suggestedName?: string;
          types?: Array<{ description?: string; accept: Record<string, string[]> }>;
        }) => Promise<FileSystemFileHandle>;
      }
    ).showSaveFilePicker;
    if (!picker) {
      handleStartExport();
      return;
    }

    const dims = resolveExportDimensions(
      config.aspectMode,
      mediaItems,
      config.customWidth,
      config.customHeight
    );
    const caps = await probeExportCapabilities(
      dims.width,
      dims.height,
      config.fps,
      config.bitrateMbps,
      audio?.sampleRate || 48000,
      Math.min(2, audio?.numberOfChannels || 2)
    );
    if (caps.engine === 'mediarecorder') {
      handleStartExport();
      return;
    }

    const ext = caps.container;
    const safeTitle =
      (config.titleText || 'neuromicon-video').replace(/[<>:"/\\|?*]/g, '').trim() ||
      'neuromicon-video';

    let fileHandle: FileSystemFileHandle;
    try {
      fileHandle = await picker({
        suggestedName: `${safeTitle}_${dims.width}x${dims.height}.${ext}`,
        types: [
          ext === 'mp4'
            ? { description: 'MP4 Video', accept: { 'video/mp4': ['.mp4'] } }
            : { description: 'WebM Video', accept: { 'video/webm': ['.webm'] } },
        ],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      handleStartExport();
      return;
    }

    stopPlayback();
    if (exportState.outputUrl) {
      URL.revokeObjectURL(exportState.outputUrl);
    }

    const abortController = new AbortController();
    exportAbortRef.current = abortController;
    let lastEncoderLabel = 'Stream Encoder';

    try {
      const finalState = await exportStudioVideo({
        audio,
        mediaItems,
        config,
        fileHandle,
        abortSignal: abortController.signal,
        onProgress: (prog) => {
          if (prog.encoderLabel) lastEncoderLabel = prog.encoderLabel;
          setExportState(prog);
        },
      });
      setExportState(finalState);
    } catch (err) {
      setExportState({
        phase: 'error',
        currentFrame: 0,
        totalFrames: 0,
        elapsedMs: 0,
        encoderLabel: lastEncoderLabel,
        outputFormat: ext,
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    } finally {
      resyncPreviewAfterExport();
    }
  }, [
    audio,
    config,
    exportState.outputUrl,
    handleStartExport,
    mediaItems,
    resyncPreviewAfterExport,
    stopPlayback,
  ]);

  const handleStartBatchExport = useCallback(async () => {
    if (!audio && mediaItems.length === 0) return;
    stopPlayback();

    if (exportState.outputUrl) {
      URL.revokeObjectURL(exportState.outputUrl);
    }

    const abortController = new AbortController();
    exportAbortRef.current = abortController;
    const aspects: ExportAspectMode[] = ['16:9', '9:16', '1:1'];
    let lastState: ExportProgressState = IDLE_EXPORT_STATE;

    try {
      for (let i = 0; i < aspects.length; i++) {
        if (abortController.signal.aborted) break;
        const aspect = aspects[i];
        const batchConfig: StudioConfig = { ...config, aspectMode: aspect };
        const result = await exportStudioVideo({
          audio,
          mediaItems,
          config: batchConfig,
          abortSignal: abortController.signal,
          batchContext: { index: i + 1, total: aspects.length, label: aspect },
          onProgress: (prog) => setExportState(prog),
        });
        lastState = result;
        if (result.phase === 'cancelled' || result.phase === 'error') {
          setExportState(result);
          return;
        }
        if (result.phase === 'complete' && result.outputUrl) {
          const a = document.createElement('a');
          a.href = result.outputUrl;
          a.download = result.outputFileName || `neuromicon-${aspect}.${result.outputFormat}`;
          a.click();
          if (i < aspects.length - 1) {
            const urlToRevoke = result.outputUrl;
            setTimeout(() => URL.revokeObjectURL(urlToRevoke), 1500);
          }
        }
      }
      setExportState(lastState);
    } catch (err) {
      setExportState({
        phase: 'error',
        currentFrame: 0,
        totalFrames: 0,
        elapsedMs: 0,
        encoderLabel: 'Batch Encoder',
        outputFormat: 'mp4',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
    } finally {
      resyncPreviewAfterExport();
    }
  }, [audio, config, exportState.outputUrl, mediaItems, resyncPreviewAfterExport, stopPlayback]);

  const handleCancelExport = useCallback(() => {
    exportAbortRef.current?.abort();
  }, []);

  const handleCloseExportModal = useCallback(() => {
    if (exportState.outputUrl) {
      URL.revokeObjectURL(exportState.outputUrl);
    }
    setExportState(IDLE_EXPORT_STATE);
  }, [exportState.outputUrl]);

  return {
    exportState,
    setExportState,
    exportAbortRef,
    handleStartExport,
    handleStartStreamExport,
    handleStartBatchExport,
    handleCancelExport,
    handleCloseExportModal,
  };
}
