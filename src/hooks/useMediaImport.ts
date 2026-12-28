import { useCallback, useRef, useState } from 'react';
import { tFor } from '../i18n';
import type {
  AudioTrackState,
  Language,
  MediaBinItem,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import {
  buildMonoAudioData,
  computeWaveformPeaks,
  generateDemoAudioBuffer,
} from '../utils/audioAnalyzer';
import { parseID3Tags } from '../utils/id3Parser';
import { resolveMediaCreatedAtMs } from '../utils/mediaDate';
import { classifyMediaError } from '../utils/mediaErrors';
import { saveBlobToIDB } from '../utils/projectStorage';

export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MB guard

export interface AutoPlaceOptions {
  atTimeSec?: number;
  mode?: 'playhead' | 'end' | 'exact';
}

export interface UseMediaImportParams {
  lang: Language;
  langRef: React.MutableRefObject<Language>;
  configRef: React.MutableRefObject<StudioConfig>;
  audioRef: React.MutableRefObject<AudioTrackState | null>;
  audioBlobKeyRef: React.MutableRefObject<string | undefined>;
  blobKeyMapRef: React.MutableRefObject<Map<string, string>>;
  mediaBinRef: React.MutableRefObject<MediaBinItem[]>;
  mediaItemsRef: React.MutableRefObject<VisualMediaState[]>;
  monoDataRef: React.MutableRefObject<Float32Array>;
  currentTimeRef: React.MutableRefObject<number>;
  getAudioContext: () => AudioContext;
  createItemId: () => string;
  stopPlayback: () => void;
  pushImmediateHistory: () => void;
  queueDebouncedHistory: () => void;
  placeBinItemOnTimeline: (item: MediaBinItem, options?: AutoPlaceOptions) => void;
  showError: (msg: string) => void;
  showUndoToast: (msg: string) => void;
  setAudio: React.Dispatch<React.SetStateAction<AudioTrackState | null>>;
  setConfig: React.Dispatch<React.SetStateAction<StudioConfig>>;
  setMediaBin: React.Dispatch<React.SetStateAction<MediaBinItem[]>>;
  setMediaItems: React.Dispatch<React.SetStateAction<VisualMediaState[]>>;
  setCurrentTime: React.Dispatch<React.SetStateAction<number>>;
  setSaveStatus: React.Dispatch<React.SetStateAction<'saved' | 'saving' | 'error'>>;
}

/**
 * Handles audio/visual file validation, metadata/ID3 extraction, decoding,
 * IndexedDB blob persistence, and safe object URL cleanup during media ingest.
 */
export function useMediaImport({
  lang,
  langRef,
  configRef,
  audioRef,
  audioBlobKeyRef,
  blobKeyMapRef,
  mediaBinRef,
  mediaItemsRef,
  monoDataRef,
  currentTimeRef,
  getAudioContext,
  createItemId,
  stopPlayback,
  pushImmediateHistory,
  queueDebouncedHistory,
  placeBinItemOnTimeline,
  showError,
  showUndoToast,
  setAudio,
  setConfig,
  setMediaBin,
  setMediaItems,
  setCurrentTime,
  setSaveStatus,
}: UseMediaImportParams) {
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);

  const ingestVisualAssetFromUrl = useCallback(
    (
      url: string,
      fileName: string,
      kind: 'image' | 'video',
      blobKey?: string,
      isSharedUrl = false,
      sourceBlob?: Blob,
      autoPlace?: AutoPlaceOptions,
      batchUpload = false,
      createdAtMs?: number
    ) => {
      if (blobKey) {
        blobKeyMapRef.current.set(url, blobKey);
      }
      const binId = `bin-${createItemId()}`;
      const recordHistory = batchUpload ? queueDebouncedHistory : pushImmediateHistory;
      if (kind === 'image') {
        const img = new Image();
        img.onload = () => {
          const newBinItem: MediaBinItem = {
            id: binId,
            kind: 'image',
            fileName,
            fileSize: sourceBlob?.size,
            createdAtMs,
            url,
            width: img.naturalWidth,
            height: img.naturalHeight,
            imageElement: img,
            defaultDurationSec: 4.0,
          };
          recordHistory();
          const nextBinImg = [...mediaBinRef.current, newBinItem];
          mediaBinRef.current = nextBinImg;
          setMediaBin(nextBinImg);
          if (autoPlace) {
            setTimeout(() => {
              placeBinItemOnTimeline(newBinItem, autoPlace);
            }, 0);
          }
        };
        img.onerror = () => {
          if (!isSharedUrl && url.startsWith('blob:')) {
            blobKeyMapRef.current.delete(url);
            URL.revokeObjectURL(url);
          }
          const classified = classifyMediaError({
            fileName,
            kind: 'image',
            fileSize: sourceBlob?.size,
            lang,
          });
          console.error('[media] Image decode failed:', classified.code, fileName);
          showError(classified.formatted);
        };
        img.src = url;
      } else {
        const video = document.createElement('video');
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'metadata';
        video.onloadedmetadata = () => {
          const vDur = video.duration || 10;
          const newBinItem: MediaBinItem = {
            id: binId,
            kind: 'video',
            fileName,
            fileSize: sourceBlob?.size,
            createdAtMs,
            url,
            width: video.videoWidth || 1080,
            height: video.videoHeight || 1920,
            videoDuration: vDur,
            defaultDurationSec: Number(Math.max(0.5, Math.min(600, vDur)).toFixed(1)),
          };
          recordHistory();
          const nextBinVid = [...mediaBinRef.current, newBinItem];
          mediaBinRef.current = nextBinVid;
          setMediaBin(nextBinVid);
          if (autoPlace) {
            setTimeout(() => {
              placeBinItemOnTimeline(newBinItem, autoPlace);
            }, 0);
          }
          if (sourceBlob) {
            sourceBlob
              .arrayBuffer()
              .then((arr) => getAudioContext().decodeAudioData(arr))
              .then((decoded) => {
                setMediaBin((prev) =>
                  prev.map((b) =>
                    b.id === binId ? { ...b, decodedAudioBuffer: decoded } : b
                  )
                );
                setMediaItems((prev) =>
                  prev.map((m) =>
                    m.url === url && !m.decodedAudioBuffer
                      ? { ...m, decodedAudioBuffer: decoded }
                      : m
                  )
                );
              })
              .catch(() => {
                // Silent video or unsupported audio track; skip cleanly
              });
          }
        };
        video.onerror = () => {
          if (!isSharedUrl && url.startsWith('blob:')) {
            blobKeyMapRef.current.delete(url);
            URL.revokeObjectURL(url);
          }
          const classified = classifyMediaError({
            fileName,
            kind: 'video',
            mediaErrorCode: video.error?.code,
            fileSize: sourceBlob?.size,
            lang,
          });
          console.error('[media] Video load failed:', classified.code, fileName, video.error);
          showError(classified.formatted);
        };
        video.src = url;
      }
    },
    [
      blobKeyMapRef,
      createItemId,
      getAudioContext,
      lang,
      mediaBinRef,
      placeBinItemOnTimeline,
      pushImmediateHistory,
      queueDebouncedHistory,
      setMediaBin,
      setMediaItems,
      showError,
    ]
  );

  const applyAudioBuffer = useCallback(
    (
      buffer: AudioBuffer,
      fileName: string,
      fileSize: number,
      meta: AudioTrackState['metadata'],
      isSyntheticDemo: boolean,
      preserveRestoredConfig = false
    ) => {
      stopPlayback();

      const prevCover = audioRef.current?.metadata.embeddedCoverUrl;
      if (
        prevCover &&
        prevCover.startsWith('blob:') &&
        prevCover !== meta.embeddedCoverUrl &&
        !mediaItemsRef.current.some((m) => m.url === prevCover) &&
        !mediaBinRef.current.some((b) => b.url === prevCover)
      ) {
        URL.revokeObjectURL(prevCover);
      }

      const mono = buildMonoAudioData(buffer);
      monoDataRef.current = mono;
      const peaks = computeWaveformPeaks(mono, 1200);

      const newAudio: AudioTrackState = {
        fileName,
        fileSize,
        buffer,
        duration: buffer.duration,
        sampleRate: buffer.sampleRate,
        numberOfChannels: buffer.numberOfChannels,
        waveformPeaks: peaks,
        isSyntheticDemo,
        metadata: meta,
      };

      setAudio(newAudio);
      currentTimeRef.current = 0;
      setCurrentTime(0);

      if (!preserveRestoredConfig) {
        const nextTrimEnd =
          configRef.current.trimPreset === 'reels_60' ||
          configRef.current.trimPreset === 'tiktok_60'
            ? Math.min(buffer.duration, 60)
            : configRef.current.trimPreset === 'shorts_57'
              ? Math.min(buffer.duration, 57)
              : buffer.duration;
        const maxSpan = Math.max(0.5, Number(nextTrimEnd.toFixed(2)));

        setConfig((prev) => ({
          ...prev,
          titleText: meta.title || prev.titleText,
          artistText: meta.artist || (isSyntheticDemo ? 'Neuromicon' : ''),
          albumText: meta.album || (meta.year ? `Release · ${meta.year}` : ''),
          trimStart: 0,
          trimEnd: Number(nextTrimEnd.toFixed(2)),
          beatGridMode: 'auto',
          manualBpm: 0,
          beatOffsetSec: 0,
          beatDownbeatShift: 0,
        }));

        // Mute already-placed video clip audio tracks & clamp manual clips within music length
        if (mediaItemsRef.current.length > 0) {
          setMediaItems((prev) =>
            prev
              .filter(
                (m) => configRef.current.slideshowMode !== 'manual' || (m.startSec ?? 0) < maxSpan - 0.35
              )
              .map((m) => {
                const start = m.startSec ?? 0;
                const clampedDur =
                  configRef.current.slideshowMode === 'manual'
                    ? Number(Math.max(0.4, Math.min(m.durationSec, maxSpan - start)).toFixed(2))
                    : m.durationSec;
                return {
                  ...m,
                  durationSec: clampedDur,
                  clipAudioMuted: m.kind === 'video' ? true : m.clipAudioMuted,
                  clipAudioVolume: m.kind === 'video' ? 0 : m.clipAudioVolume,
                };
              })
          );
        }

        // Add embedded audio cover to Media Library (never auto-inserting onto the timeline)
        if (
          meta.embeddedCoverUrl &&
          !mediaBinRef.current.some((b) => b.url === meta.embeddedCoverUrl)
        ) {
          ingestVisualAssetFromUrl(
            meta.embeddedCoverUrl,
            `${fileName} (Cover)`,
            'image',
            undefined,
            true
          );
        }
      }
    },
    [
      audioRef,
      configRef,
      currentTimeRef,
      ingestVisualAssetFromUrl,
      mediaBinRef,
      mediaItemsRef,
      monoDataRef,
      setAudio,
      setConfig,
      setCurrentTime,
      setMediaItems,
      stopPlayback,
    ]
  );

  const applyAudioBufferRef = useRef(applyAudioBuffer);
  applyAudioBufferRef.current = applyAudioBuffer;

  const handleRemoveAudio = useCallback(() => {
    stopPlayback();
    const prevCover = audioRef.current?.metadata.embeddedCoverUrl;
    if (
      prevCover &&
      prevCover.startsWith('blob:') &&
      !mediaItemsRef.current.some((m) => m.url === prevCover) &&
      !mediaBinRef.current.some((b) => b.url === prevCover)
    ) {
      URL.revokeObjectURL(prevCover);
    }
    pushImmediateHistory();
    audioBlobKeyRef.current = undefined;
    monoDataRef.current = new Float32Array(0);
    setAudio(null);
    setConfig((prev) => ({
      ...prev,
      trimStart: 0,
      trimEnd: 60,
      trimPreset: 'full',
    }));
    currentTimeRef.current = 0;
    setCurrentTime(0);
  }, [
    audioBlobKeyRef,
    audioRef,
    currentTimeRef,
    mediaBinRef,
    mediaItemsRef,
    monoDataRef,
    pushImmediateHistory,
    setAudio,
    setConfig,
    setCurrentTime,
    stopPlayback,
  ]);

  const handleAudioFile = useCallback(
    async (file: File) => {
      if (!file || file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
        const classified = classifyMediaError({
          fileName: file?.name || '',
          kind: 'audio',
          fileSize: file?.size ?? 0,
          maxBytes: MAX_UPLOAD_BYTES,
          lang,
        });
        showError(classified.formatted);
        return;
      }
      setIsLoadingAudio(true);
      let parsedCoverUrl: string | undefined;
      try {
        const arrayBuf = await file.arrayBuffer();
        const id3 = parseID3Tags(arrayBuf, file.name);
        parsedCoverUrl = id3.coverBlobUrl;
        const ctx = getAudioContext();
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));

        const audioKey = `audio-${createItemId()}`;
        audioBlobKeyRef.current = audioKey;
        saveBlobToIDB(audioKey, file).then((res) => {
          if (!res.ok) {
            setSaveStatus('error');
            showError(res.error || tFor(langRef.current).saveStatusError);
          }
        });

        applyAudioBuffer(
          decoded,
          file.name,
          file.size,
          {
            title: id3.title || file.name.replace(/\.[^.]+$/, ''),
            artist: id3.artist || '',
            album: id3.album || '',
            year: id3.year || '',
            embeddedCoverUrl: id3.coverBlobUrl,
          },
          false
        );
      } catch (err) {
        if (parsedCoverUrl && parsedCoverUrl.startsWith('blob:')) {
          URL.revokeObjectURL(parsedCoverUrl);
        }
        const classified = classifyMediaError({
          fileName: file.name,
          kind: 'audio',
          mimeType: file.type,
          fileSize: file.size,
          error: err,
          lang,
        });
        console.error('[media] Failed to decode audio file:', classified.code, err);
        showError(classified.formatted);
      } finally {
        setIsLoadingAudio(false);
      }
    },
    [applyAudioBuffer, audioBlobKeyRef, createItemId, getAudioContext, lang, langRef, setSaveStatus, showError]
  );

  const handleUseClipAudioAsMaster = useCallback(
    (clipId: string) => {
      const clip = mediaItemsRef.current.find((m) => m.id === clipId);
      if (!clip?.decodedAudioBuffer) return;
      pushImmediateHistory();
      audioBlobKeyRef.current = undefined;
      // Mute clip element audio so it doesn't double-play alongside the extracted master track
      setMediaItems((prev) =>
        prev.map((m) => (m.id === clipId ? { ...m, clipAudioMuted: true } : m))
      );
      applyAudioBuffer(
        clip.decodedAudioBuffer,
        clip.fileName,
        0,
        {
          title: clip.fileName.replace(/\.[^.]+$/, ''),
          artist: '',
          album: '',
          year: '',
        },
        false
      );
      showUndoToast(tFor(langRef.current).clipAudioExtractedToast);
    },
    [applyAudioBuffer, audioBlobKeyRef, langRef, mediaItemsRef, pushImmediateHistory, setMediaItems, showUndoToast]
  );

  const handleLoadDemoBeat = useCallback(async () => {
    setIsLoadingAudio(true);
    try {
      const demoBuf = await generateDemoAudioBuffer();
      audioBlobKeyRef.current = undefined;
      applyAudioBuffer(
        demoBuf,
        'Midnight Resonance (122 BPM Synth).wav',
        demoBuf.length * 4,
        {
          title: 'Midnight Resonance',
          artist: 'Neuromicon',
          album: 'Studio Master · 2026',
          year: '2026',
        },
        true
      );
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLoadingAudio(false);
    }
  }, [applyAudioBuffer, audioBlobKeyRef, showError]);

  const handleVisualFiles = useCallback(
    (files: File[], autoPlaceAtSec?: number) => {
      let placedFirst = false;
      const isBatchUpload = files.length > 1;
      const validEntries: Array<{
        file: File;
        isVideo: boolean;
        url: string;
        blobKey: string;
        autoPlace?: AutoPlaceOptions;
      }> = [];
      for (const file of files) {
        if (!file || file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
          const classified = classifyMediaError({
            fileName: file?.name || '',
            kind: 'visual',
            mimeType: file?.type,
            fileSize: file?.size ?? 0,
            maxBytes: MAX_UPLOAD_BYTES,
            lang,
          });
          showError(classified.formatted);
          continue;
        }
        const isVideo = file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v)$/i.test(file.name);
        const isImage =
          file.type.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif)$/i.test(file.name);
        if (!isVideo && !isImage) {
          const classified = classifyMediaError({
            fileName: file.name,
            kind: 'visual',
            mimeType: file.type,
            fileSize: file.size,
            lang,
          });
          showError(classified.formatted);
          continue;
        }
        const url = URL.createObjectURL(file);
        const blobKey = `clip-${createItemId()}`;
        blobKeyMapRef.current.set(url, blobKey);
        saveBlobToIDB(blobKey, file).then((res) => {
          if (!res.ok) {
            setSaveStatus('error');
            showError(res.error || tFor(langRef.current).saveStatusError);
          }
        });
        const autoPlace =
          autoPlaceAtSec !== undefined
            ? !placedFirst
              ? ({ atTimeSec: autoPlaceAtSec, mode: 'exact' } as const)
              : ({ mode: 'end' } as const)
            : undefined;
        placedFirst = true;
        validEntries.push({ file, isVideo, url, blobKey, autoPlace });
      }
      if (validEntries.length === 0) return;
      void Promise.all(
        validEntries.map((entry) =>
          resolveMediaCreatedAtMs(entry.file, entry.file.name).then((createdAtMs) => ({
            entry,
            createdAtMs,
          }))
        )
      ).then((resolved) => {
        for (const { entry, createdAtMs } of resolved) {
          ingestVisualAssetFromUrl(
            entry.url,
            entry.file.name,
            entry.isVideo ? 'video' : 'image',
            entry.blobKey,
            false,
            entry.file,
            entry.autoPlace,
            isBatchUpload,
            createdAtMs
          );
        }
      });
    },
    [blobKeyMapRef, createItemId, ingestVisualAssetFromUrl, lang, langRef, setSaveStatus, showError]
  );

  const handleDropFilesToTimeline = useCallback(
    (files: File[], atTimeSec: number) => {
      handleVisualFiles(files, atTimeSec);
    },
    [handleVisualFiles]
  );

  return {
    isLoadingAudio,
    ingestVisualAssetFromUrl,
    applyAudioBuffer,
    applyAudioBufferRef,
    handleRemoveAudio,
    handleAudioFile,
    handleUseClipAudioAsMaster,
    handleLoadDemoBeat,
    handleVisualFiles,
    handleDropFilesToTimeline,
  };
}
