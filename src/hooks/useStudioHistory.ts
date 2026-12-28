import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AudioTrackState,
  MediaBinItem,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import { DEFAULT_CLIP_TRANSFORM } from '../utils/presets';

export const MAX_HISTORY_STEPS = 30;

export interface HistorySnapshot {
  config: StudioConfig;
  mediaBin: MediaBinItem[];
  mediaItems: VisualMediaState[];
  selectedClipId: string | null;
  selectedClipIds: string[];
  selectedFxId: string | null;
}

export function collectSnapshotBlobUrls(
  snap: HistorySnapshot | null | undefined,
  out: Set<string>
): void {
  if (!snap) return;
  for (const b of snap.mediaBin) {
    if (b.url.startsWith('blob:')) out.add(b.url);
  }
  for (const item of snap.mediaItems) {
    if (item.url.startsWith('blob:')) out.add(item.url);
  }
  for (const ov of snap.config.overlays) {
    if (ov.imageUrl?.startsWith('blob:')) out.add(ov.imageUrl);
  }
}

export function cloneSnapshot(
  config: StudioConfig,
  mediaBin: MediaBinItem[],
  mediaItems: VisualMediaState[],
  selectedClipId: string | null,
  selectedClipIds: string[],
  selectedFxId: string | null
): HistorySnapshot {
  return {
    config: {
      ...config,
      subtitles: config.subtitles.map((s) => ({ ...s })),
      overlays: config.overlays.map((o) => ({ ...o })),
      manualBeatMarkers: [...config.manualBeatMarkers],
      fxOverlays: (config.fxOverlays || []).map((fx) => ({
        ...fx,
        params: fx.params ? { ...fx.params } : undefined,
      })),
    },
    mediaBin: mediaBin.map((b) => ({ ...b })),
    mediaItems: mediaItems.map((m) => ({
      ...m,
      transform: { ...(m.transform || DEFAULT_CLIP_TRANSFORM) },
      generatorParams: m.generatorParams ? { ...m.generatorParams } : undefined,
      overlayEffect: m.overlayEffect
        ? {
            ...m.overlayEffect,
            params: m.overlayEffect.params ? { ...m.overlayEffect.params } : undefined,
          }
        : undefined,
    })),
    selectedClipId,
    selectedClipIds: [...selectedClipIds],
    selectedFxId,
  };
}

export interface UseStudioHistoryParams {
  configRef: React.MutableRefObject<StudioConfig>;
  mediaBinRef: React.MutableRefObject<MediaBinItem[]>;
  mediaItemsRef: React.MutableRefObject<VisualMediaState[]>;
  selectedClipIdRef: React.MutableRefObject<string | null>;
  selectedClipIdsRef: React.MutableRefObject<string[]>;
  selectedFxIdRef: React.MutableRefObject<string | null>;
  audioRef: React.MutableRefObject<AudioTrackState | null>;
  blobKeyMapRef: React.MutableRefObject<Map<string, string>>;
  setConfig: React.Dispatch<React.SetStateAction<StudioConfig>>;
  setMediaBin: React.Dispatch<React.SetStateAction<MediaBinItem[]>>;
  setMediaItems: React.Dispatch<React.SetStateAction<VisualMediaState[]>>;
  setSelectedClipId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedClipIds: React.Dispatch<React.SetStateAction<string[]>>;
  setSelectedFxId: React.Dispatch<React.SetStateAction<string | null>>;
}

export function useStudioHistory({
  configRef,
  mediaBinRef,
  mediaItemsRef,
  selectedClipIdRef,
  selectedClipIdsRef,
  selectedFxIdRef,
  audioRef,
  blobKeyMapRef,
  setConfig,
  setMediaBin,
  setMediaItems,
  setSelectedClipId,
  setSelectedClipIds,
  setSelectedFxId,
}: UseStudioHistoryParams) {
  const [historyFlags, setHistoryFlags] = useState({ canUndo: false, canRedo: false });
  const pastRef = useRef<HistorySnapshot[]>([]);
  const futureRef = useRef<HistorySnapshot[]>([]);
  const pendingBaseSnapshotRef = useRef<HistorySnapshot | null>(null);
  const historyDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (historyDebounceRef.current !== null) {
        window.clearTimeout(historyDebounceRef.current);
        historyDebounceRef.current = null;
      }
    };
  }, []);

  const syncHistoryFlags = useCallback(() => {
    setHistoryFlags({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  }, []);

  const collectActiveAndHistoryBlobUrls = useCallback((): Set<string> => {
    const active = new Set<string>();
    for (const b of mediaBinRef.current) {
      if (b.url.startsWith('blob:')) active.add(b.url);
    }
    for (const item of mediaItemsRef.current) {
      if (item.url.startsWith('blob:')) active.add(item.url);
    }
    for (const ov of configRef.current.overlays) {
      if (ov.imageUrl?.startsWith('blob:')) active.add(ov.imageUrl);
    }
    const coverUrl = audioRef.current?.metadata.embeddedCoverUrl;
    if (coverUrl && coverUrl.startsWith('blob:')) active.add(coverUrl);
    collectSnapshotBlobUrls(pendingBaseSnapshotRef.current, active);
    for (const s of pastRef.current) collectSnapshotBlobUrls(s, active);
    for (const s of futureRef.current) collectSnapshotBlobUrls(s, active);
    return active;
  }, [audioRef, configRef, mediaBinRef, mediaItemsRef]);

  const revokeOrphanBlobUrls = useCallback(
    (candidates: Iterable<string>) => {
      const keep = collectActiveAndHistoryBlobUrls();
      const seen = new Set<string>();
      for (const url of candidates) {
        if (!url.startsWith('blob:') || seen.has(url) || keep.has(url)) continue;
        seen.add(url);
        blobKeyMapRef.current.delete(url);
        URL.revokeObjectURL(url);
      }
    },
    [blobKeyMapRef, collectActiveAndHistoryBlobUrls]
  );

  const pushImmediateHistory = useCallback(() => {
    if (historyDebounceRef.current !== null) {
      window.clearTimeout(historyDebounceRef.current);
      historyDebounceRef.current = null;
    }
    if (pendingBaseSnapshotRef.current) {
      pastRef.current.push(pendingBaseSnapshotRef.current);
      pendingBaseSnapshotRef.current = null;
    }
    pastRef.current.push(
      cloneSnapshot(
        configRef.current,
        mediaBinRef.current,
        mediaItemsRef.current,
        selectedClipIdRef.current,
        selectedClipIdsRef.current,
        selectedFxIdRef.current
      )
    );
    const discardedUrls = new Set<string>();
    if (pastRef.current.length > MAX_HISTORY_STEPS) {
      collectSnapshotBlobUrls(pastRef.current.shift(), discardedUrls);
    }
    for (const fut of futureRef.current) {
      collectSnapshotBlobUrls(fut, discardedUrls);
    }
    futureRef.current = [];
    if (discardedUrls.size > 0) {
      revokeOrphanBlobUrls(discardedUrls);
    }
    syncHistoryFlags();
  }, [
    configRef,
    mediaBinRef,
    mediaItemsRef,
    revokeOrphanBlobUrls,
    selectedClipIdRef,
    selectedClipIdsRef,
    selectedFxIdRef,
    syncHistoryFlags,
  ]);

  const queueDebouncedHistory = useCallback(() => {
    if (!pendingBaseSnapshotRef.current) {
      pendingBaseSnapshotRef.current = cloneSnapshot(
        configRef.current,
        mediaBinRef.current,
        mediaItemsRef.current,
        selectedClipIdRef.current,
        selectedClipIdsRef.current,
        selectedFxIdRef.current
      );
    }
    if (historyDebounceRef.current !== null) {
      window.clearTimeout(historyDebounceRef.current);
    }
    historyDebounceRef.current = window.setTimeout(() => {
      if (pendingBaseSnapshotRef.current) {
        pastRef.current.push(pendingBaseSnapshotRef.current);
        pendingBaseSnapshotRef.current = null;
        const discardedUrls = new Set<string>();
        if (pastRef.current.length > MAX_HISTORY_STEPS) {
          collectSnapshotBlobUrls(pastRef.current.shift(), discardedUrls);
        }
        for (const fut of futureRef.current) {
          collectSnapshotBlobUrls(fut, discardedUrls);
        }
        futureRef.current = [];
        if (discardedUrls.size > 0) {
          revokeOrphanBlobUrls(discardedUrls);
        }
        syncHistoryFlags();
      }
      historyDebounceRef.current = null;
    }, 450);
  }, [
    configRef,
    mediaBinRef,
    mediaItemsRef,
    revokeOrphanBlobUrls,
    selectedClipIdRef,
    selectedClipIdsRef,
    selectedFxIdRef,
    syncHistoryFlags,
  ]);

  const handleUndo = useCallback(() => {
    if (historyDebounceRef.current !== null) {
      window.clearTimeout(historyDebounceRef.current);
      historyDebounceRef.current = null;
    }
    if (pendingBaseSnapshotRef.current) {
      pastRef.current.push(pendingBaseSnapshotRef.current);
      pendingBaseSnapshotRef.current = null;
    }
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(
      cloneSnapshot(
        configRef.current,
        mediaBinRef.current,
        mediaItemsRef.current,
        selectedClipIdRef.current,
        selectedClipIdsRef.current,
        selectedFxIdRef.current
      )
    );
    setConfig(prev.config);
    setMediaBin(prev.mediaBin);
    setMediaItems(prev.mediaItems);
    setSelectedClipId(prev.selectedClipId);
    setSelectedClipIds(prev.selectedClipIds);
    setSelectedFxId(prev.selectedFxId);
    syncHistoryFlags();
  }, [
    configRef,
    mediaBinRef,
    mediaItemsRef,
    selectedClipIdRef,
    selectedClipIdsRef,
    selectedFxIdRef,
    setConfig,
    setMediaBin,
    setMediaItems,
    setSelectedClipId,
    setSelectedClipIds,
    setSelectedFxId,
    syncHistoryFlags,
  ]);

  const handleRedo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(
      cloneSnapshot(
        configRef.current,
        mediaBinRef.current,
        mediaItemsRef.current,
        selectedClipIdRef.current,
        selectedClipIdsRef.current,
        selectedFxIdRef.current
      )
    );
    setConfig(next.config);
    setMediaBin(next.mediaBin);
    setMediaItems(next.mediaItems);
    setSelectedClipId(next.selectedClipId);
    setSelectedClipIds(next.selectedClipIds);
    setSelectedFxId(next.selectedFxId);
    syncHistoryFlags();
  }, [
    configRef,
    mediaBinRef,
    mediaItemsRef,
    selectedClipIdRef,
    selectedClipIdsRef,
    selectedFxIdRef,
    setConfig,
    setMediaBin,
    setMediaItems,
    setSelectedClipId,
    setSelectedClipIds,
    setSelectedFxId,
    syncHistoryFlags,
  ]);

  return {
    historyFlags,
    pastRef,
    futureRef,
    pendingBaseSnapshotRef,
    syncHistoryFlags,
    pushImmediateHistory,
    queueDebouncedHistory,
    handleUndo,
    handleRedo,
    revokeOrphanBlobUrls,
    collectActiveAndHistoryBlobUrls,
  };
}
