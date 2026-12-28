import { useCallback, useEffect } from 'react';
import { tFor } from '../i18n';
import type {
  AudioTrackState,
  Language,
  MediaBinItem,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import { DEFAULT_STUDIO_CONFIG } from '../utils/presets';
import { proceduralShaderEngine } from '../utils/proceduralShaders';
import { rehydrateSerializedProject } from '../utils/projectRehydrator';
import {
  clearProjectIDB,
  loadProjectFromIDB,
  type SerializedProject,
  serializeStudioState,
} from '../utils/projectStorage';
import { collectSnapshotBlobUrls, type HistorySnapshot } from './useStudioHistory';

export interface UseProjectFileIOParams {
  hydratedRef: React.MutableRefObject<boolean>;
  configRef: React.MutableRefObject<StudioConfig>;
  mediaItemsRef: React.MutableRefObject<VisualMediaState[]>;
  mediaBinRef: React.MutableRefObject<MediaBinItem[]>;
  audioRef: React.MutableRefObject<AudioTrackState | null>;
  audioBlobKeyRef: React.MutableRefObject<string | undefined>;
  blobKeyMapRef: React.MutableRefObject<Map<string, string>>;
  monoDataRef: React.MutableRefObject<Float32Array>;
  currentTimeRef: React.MutableRefObject<number>;
  langRef: React.MutableRefObject<Language>;
  pendingBaseSnapshotRef: React.MutableRefObject<HistorySnapshot | null>;
  pastRef: React.MutableRefObject<HistorySnapshot[]>;
  futureRef: React.MutableRefObject<HistorySnapshot[]>;
  priorGenAvoidUrlsRef: React.MutableRefObject<Set<string>>;
  priorGenAvoidRangesRef: React.MutableRefObject<Map<string, Array<[number, number]>>>;
  autoReplaceHistoryRef: React.MutableRefObject<Map<string, string[]>>;
  autoReplaceSlicesRef: React.MutableRefObject<
    Map<string, Map<string, Array<[number, number]>>>
  >;
  applyAudioBufferRef: React.MutableRefObject<
    (
      buffer: AudioBuffer,
      fileName: string,
      fileSize: number,
      metadata: {
        title: string;
        artist: string;
        album: string;
        year: string;
        embeddedCoverUrl?: string;
      },
      isSyntheticDemo: boolean,
      skipReset?: boolean
    ) => void
  >;
  applyAudioBuffer: (
    buffer: AudioBuffer,
    fileName: string,
    fileSize: number,
    metadata: {
      title: string;
      artist: string;
      album: string;
      year: string;
      embeddedCoverUrl?: string;
    },
    isSyntheticDemo: boolean,
    skipReset?: boolean
  ) => void;
  getAudioContext: () => AudioContext;
  createItemId: () => string;
  pushImmediateHistory: () => void;
  syncHistoryFlags: () => void;
  revokeOrphanBlobUrls: (candidateUrls: string[]) => void;
  stopPlayback: () => void;
  showError: (msg: string) => void;
  setConfig: React.Dispatch<React.SetStateAction<StudioConfig>>;
  setMediaBin: React.Dispatch<React.SetStateAction<MediaBinItem[]>>;
  setMediaItems: React.Dispatch<React.SetStateAction<VisualMediaState[]>>;
  setSelectedClipId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedClipIds: React.Dispatch<React.SetStateAction<string[]>>;
  setSelectedFxId: React.Dispatch<React.SetStateAction<string | null>>;
  setAudio: React.Dispatch<React.SetStateAction<AudioTrackState | null>>;
  setGlslError: React.Dispatch<React.SetStateAction<string | null>>;
  setUndoToast: React.Dispatch<React.SetStateAction<string | null>>;
  setCurrentTime: React.Dispatch<React.SetStateAction<number>>;
  setSaveStatus: React.Dispatch<React.SetStateAction<'saved' | 'saving' | 'error'>>;
}

/**
 * Manages startup IndexedDB project hydration, JSON project export/import,
 * and full autosave reset via the shared project rehydrator.
 */
export function useProjectFileIO({
  hydratedRef,
  configRef,
  mediaItemsRef,
  mediaBinRef,
  audioRef,
  audioBlobKeyRef,
  blobKeyMapRef,
  monoDataRef,
  currentTimeRef,
  langRef,
  pendingBaseSnapshotRef,
  pastRef,
  futureRef,
  priorGenAvoidUrlsRef,
  priorGenAvoidRangesRef,
  autoReplaceHistoryRef,
  autoReplaceSlicesRef,
  applyAudioBufferRef,
  applyAudioBuffer,
  getAudioContext,
  createItemId,
  pushImmediateHistory,
  syncHistoryFlags,
  revokeOrphanBlobUrls,
  stopPlayback,
  showError,
  setConfig,
  setMediaBin,
  setMediaItems,
  setSelectedClipId,
  setSelectedClipIds,
  setSelectedFxId,
  setAudio,
  setGlslError,
  setUndoToast,
  setCurrentTime,
  setSaveStatus,
}: UseProjectFileIOParams) {
  // Startup hydration from IndexedDB
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await loadProjectFromIDB();
        if (!saved || cancelled) {
          return;
        }

        const result = await rehydrateSerializedProject({
          serialized: saved,
          blobKeyMap: blobKeyMapRef.current,
          getAudioContext,
          createItemId,
          isCancelled: () => cancelled,
        });
        if (result.cancelled || cancelled) return;

        setConfig(result.mergedConfig);
        if (result.mergedConfig.customGlslCode) {
          const res = proceduralShaderEngine.updateCustomShader(result.mergedConfig.customGlslCode);
          setGlslError(res.error);
        }

        if (result.audioPayload) {
          audioBlobKeyRef.current = result.audioPayload.blobKey;
          applyAudioBufferRef.current(
            result.audioPayload.buffer,
            result.audioPayload.fileName,
            result.audioPayload.fileSize,
            result.audioPayload.metadata,
            result.audioPayload.isSyntheticDemo,
            true
          );
        }

        if (result.mediaBin.length > 0) {
          setMediaBin(result.mediaBin);
        }
        if (result.clips.length > 0) {
          setMediaItems(result.clips);
          setSelectedClipId(result.clips[0].id);
          setSelectedClipIds([result.clips[0].id]);
        }
      } catch {
        // Ignore IDB hydration errors cleanly
      } finally {
        if (!cancelled) {
          hydratedRef.current = true;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    applyAudioBufferRef,
    audioBlobKeyRef,
    blobKeyMapRef,
    createItemId,
    getAudioContext,
    hydratedRef,
    setConfig,
    setGlslError,
    setMediaBin,
    setMediaItems,
    setSelectedClipId,
    setSelectedClipIds,
  ]);

  const handleExportProjectJson = useCallback(() => {
    const serialized = serializeStudioState(
      configRef.current,
      mediaItemsRef.current,
      blobKeyMapRef.current,
      audioRef.current?.fileName,
      audioRef.current?.fileSize,
      audioRef.current?.isSyntheticDemo,
      audioBlobKeyRef.current,
      mediaBinRef.current
    );
    const blob = new Blob([JSON.stringify(serialized, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(configRef.current.titleText || 'neuromicon-project')
      .replace(/[<>:"/\\|?*]/g, '')
      .trim() || 'neuromicon-project'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [audioBlobKeyRef, audioRef, blobKeyMapRef, configRef, mediaBinRef, mediaItemsRef]);

  const handleImportProjectJson = useCallback(
    async (file: File) => {
      try {
        const txt = await file.text();
        const parsed = JSON.parse(txt) as SerializedProject;
        if (!parsed || typeof parsed !== 'object' || !parsed.config) {
          throw new Error('Invalid project JSON');
        }
        stopPlayback();
        pushImmediateHistory();

        const result = await rehydrateSerializedProject({
          serialized: parsed,
          blobKeyMap: blobKeyMapRef.current,
          getAudioContext,
          createItemId,
        });

        setConfig(result.mergedConfig);
        setSelectedFxId(null);
        if (result.mergedConfig.customGlslCode) {
          const res = proceduralShaderEngine.updateCustomShader(result.mergedConfig.customGlslCode);
          setGlslError(res.error);
        }

        if (result.audioPayload) {
          audioBlobKeyRef.current = result.audioPayload.blobKey;
          applyAudioBuffer(
            result.audioPayload.buffer,
            result.audioPayload.fileName,
            result.audioPayload.fileSize,
            result.audioPayload.metadata,
            result.audioPayload.isSyntheticDemo,
            true
          );
        } else if (result.shouldClearAudio) {
          const prevCover = audioRef.current?.metadata.embeddedCoverUrl;
          audioRef.current = null;
          audioBlobKeyRef.current = undefined;
          monoDataRef.current = new Float32Array(0);
          setAudio(null);
          currentTimeRef.current = 0;
          setCurrentTime(0);
          if (prevCover) {
            revokeOrphanBlobUrls([prevCover]);
          }
        }

        priorGenAvoidUrlsRef.current.clear();
        priorGenAvoidRangesRef.current.clear();
        autoReplaceHistoryRef.current.clear();
        autoReplaceSlicesRef.current.clear();
        setMediaBin(result.mediaBin);
        if (result.clips.length > 0) {
          setMediaItems(result.clips);
          setSelectedClipId(result.clips[0].id);
          setSelectedClipIds([result.clips[0].id]);
        } else {
          setMediaItems([]);
          setSelectedClipId(null);
          setSelectedClipIds([]);
        }
        if (result.missingBinaryMedia) {
          showError(tFor(langRef.current).noticeJsonPartialRestore);
        }
      } catch (err) {
        showError(err instanceof Error ? err.message : tFor(langRef.current).errUnsupportedFile);
      }
    },
    [
      applyAudioBuffer,
      audioBlobKeyRef,
      audioRef,
      autoReplaceHistoryRef,
      autoReplaceSlicesRef,
      blobKeyMapRef,
      createItemId,
      currentTimeRef,
      getAudioContext,
      langRef,
      monoDataRef,
      priorGenAvoidRangesRef,
      priorGenAvoidUrlsRef,
      pushImmediateHistory,
      revokeOrphanBlobUrls,
      setAudio,
      setConfig,
      setCurrentTime,
      setGlslError,
      setMediaBin,
      setMediaItems,
      setSelectedClipId,
      setSelectedClipIds,
      setSelectedFxId,
      showError,
      stopPlayback,
    ]
  );

  const handleResetAutosave = useCallback(async () => {
    stopPlayback();
    const allUrls = new Set<string>();
    for (const b of mediaBinRef.current) {
      if (b.url.startsWith('blob:')) allUrls.add(b.url);
    }
    for (const item of mediaItemsRef.current) {
      if (item.kind === 'video' && item.videoElement) item.videoElement.pause();
      if (item.url.startsWith('blob:')) allUrls.add(item.url);
    }
    for (const ov of configRef.current.overlays) {
      if (ov.imageUrl?.startsWith('blob:')) allUrls.add(ov.imageUrl);
    }
    const coverUrl = audioRef.current?.metadata.embeddedCoverUrl;
    if (coverUrl && coverUrl.startsWith('blob:')) allUrls.add(coverUrl);
    collectSnapshotBlobUrls(pendingBaseSnapshotRef.current, allUrls);
    for (const s of pastRef.current) collectSnapshotBlobUrls(s, allUrls);
    for (const s of futureRef.current) collectSnapshotBlobUrls(s, allUrls);
    for (const url of allUrls) {
      URL.revokeObjectURL(url);
    }

    await clearProjectIDB();
    blobKeyMapRef.current.clear();
    audioBlobKeyRef.current = undefined;
    pastRef.current = [];
    futureRef.current = [];
    pendingBaseSnapshotRef.current = null;
    syncHistoryFlags();
    setMediaBin([]);
    setMediaItems([]);
    setSelectedClipId(null);
    setSelectedClipIds([]);
    setSelectedFxId(null);
    setAudio(null);
    monoDataRef.current = new Float32Array(0);
    setConfig(DEFAULT_STUDIO_CONFIG);
    setGlslError(null);
    setUndoToast(null);
    currentTimeRef.current = 0;
    setCurrentTime(0);
    setSaveStatus('saved');
  }, [
    audioBlobKeyRef,
    audioRef,
    blobKeyMapRef,
    configRef,
    currentTimeRef,
    futureRef,
    mediaBinRef,
    mediaItemsRef,
    monoDataRef,
    pastRef,
    pendingBaseSnapshotRef,
    setAudio,
    setConfig,
    setCurrentTime,
    setGlslError,
    setMediaBin,
    setMediaItems,
    setSaveStatus,
    setSelectedClipId,
    setSelectedClipIds,
    setSelectedFxId,
    setUndoToast,
    stopPlayback,
    syncHistoryFlags,
  ]);

  return {
    handleExportProjectJson,
    handleImportProjectJson,
    handleResetAutosave,
  };
}
