import { useEffect, useRef, useState } from 'react';
import { tFor } from '../i18n';
import type {
  AudioTrackState,
  Language,
  MediaBinItem,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import {
  pruneOrphanedBlobs,
  saveProjectToIDB,
  serializeStudioState,
} from '../utils/projectStorage';

export interface UseProjectAutosaveParams {
  hydratedRef: React.MutableRefObject<boolean>;
  blobKeyMapRef: React.MutableRefObject<Map<string, string>>;
  audioBlobKeyRef: React.MutableRefObject<string | undefined>;
  langRef: React.MutableRefObject<Language>;
  audio: AudioTrackState | null;
  config: StudioConfig;
  mediaBin: MediaBinItem[];
  mediaItems: VisualMediaState[];
  showError: (msg: string) => void;
}

export function useProjectAutosave({
  hydratedRef,
  blobKeyMapRef,
  audioBlobKeyRef,
  langRef,
  audio,
  config,
  mediaBin,
  mediaItems,
  showError,
}: UseProjectAutosaveParams) {
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const autosaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!hydratedRef.current) return;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    setSaveStatus('saving');
    autosaveTimerRef.current = window.setTimeout(async () => {
      try {
        const serialized = serializeStudioState(
          config,
          mediaItems,
          blobKeyMapRef.current,
          audio?.fileName,
          audio?.fileSize,
          audio?.isSyntheticDemo,
          audioBlobKeyRef.current,
          mediaBin
        );
        const res = await saveProjectToIDB(serialized);
        if (!res.ok) {
          setSaveStatus('error');
          showError(res.error || tFor(langRef.current).saveStatusError);
        } else {
          const activeKeys = new Set<string>();
          if (audioBlobKeyRef.current) activeKeys.add(audioBlobKeyRef.current);
          for (const b of mediaBin) {
            const key = b.url ? blobKeyMapRef.current.get(b.url) : undefined;
            if (key) activeKeys.add(key);
          }
          for (const item of mediaItems) {
            const key = item.url ? blobKeyMapRef.current.get(item.url) : undefined;
            if (key) activeKeys.add(key);
          }
          for (const ov of config.overlays) {
            if (ov.kind === 'image') {
              const key =
                (ov.imageUrl ? blobKeyMapRef.current.get(ov.imageUrl) : undefined) ||
                ov.imageBlobKey ||
                `overlay-${ov.id}`;
              activeKeys.add(key);
            }
          }
          await pruneOrphanedBlobs(activeKeys);
          setSaveStatus('saved');
        }
      } catch (err) {
        setSaveStatus('error');
        showError(err instanceof Error ? err.message : tFor(langRef.current).saveStatusError);
      } finally {
        autosaveTimerRef.current = null;
      }
    }, 900);

    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [audio, audioBlobKeyRef, blobKeyMapRef, config, hydratedRef, langRef, mediaBin, mediaItems, showError]);

  return { saveStatus, setSaveStatus };
}
