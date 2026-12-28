import type {
  MediaBinItem,
  OverlayLayer,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
import {
  generateDemoAudioBuffer,
  getNormalizedManualClipIntervals,
} from './audioAnalyzer';
import { parseID3Tags } from './id3Parser';
import { DEFAULT_CLIP_TRANSFORM, DEFAULT_STUDIO_CONFIG } from './presets';
import { loadBlobFromIDB, type SerializedProject } from './projectStorage';

export interface RehydratedAudioPayload {
  buffer: AudioBuffer;
  fileName: string;
  fileSize: number;
  metadata: {
    title: string;
    artist: string;
    album: string;
    year: string;
    embeddedCoverUrl?: string;
  };
  isSyntheticDemo: boolean;
  blobKey?: string;
}

export interface RehydrateProjectResult {
  mergedConfig: StudioConfig;
  audioPayload: RehydratedAudioPayload | null;
  shouldClearAudio: boolean;
  mediaBin: MediaBinItem[];
  clips: VisualMediaState[];
  missingBinaryMedia: boolean;
  cancelled: boolean;
}

export interface RehydrateProjectOptions {
  serialized: SerializedProject;
  blobKeyMap: Map<string, string>;
  getAudioContext: () => AudioContext;
  createItemId: () => string;
  isCancelled?: () => boolean;
}

interface CachedVideoMeta {
  duration: number;
  width: number;
  height: number;
  decodedAudio?: AudioBuffer;
}

function loadImageElement(url: string): Promise<HTMLImageElement | null> {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = url;
  });
}

function loadVideoMetadata(video: HTMLVideoElement, url: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    video.onloadedmetadata = () => resolve(true);
    video.onerror = () => resolve(false);
    video.src = url;
  });
}

/**
 * Shared rehydrator for both startup IndexedDB autosave recovery and manual
 * JSON project imports. Caches object URLs, decoded images, and decoded video
 * metadata/audio per blobKey so sliced auto-clips never decode the same asset
 * more than once.
 */
export async function rehydrateSerializedProject({
  serialized,
  blobKeyMap,
  getAudioContext,
  createItemId,
  isCancelled = () => false,
}: RehydrateProjectOptions): Promise<RehydrateProjectResult> {
  let missingBinaryMedia = false;
  const allocatedUrls = new Set<string>();
  const revokeAllocated = (url: string) => {
    blobKeyMap.delete(url);
    allocatedUrls.delete(url);
    URL.revokeObjectURL(url);
  };
  const cleanupAllAllocated = () => {
    for (const url of allocatedUrls) {
      blobKeyMap.delete(url);
      URL.revokeObjectURL(url);
    }
    allocatedUrls.clear();
  };

  // 1. Restore overlay layers
  const restoredOverlays: OverlayLayer[] = [];
  for (const ov of serialized.config.overlays || []) {
    if (isCancelled()) {
      cleanupAllAllocated();
      return {
        mergedConfig: DEFAULT_STUDIO_CONFIG,
        audioPayload: null,
        shouldClearAudio: false,
        mediaBin: [],
        clips: [],
        missingBinaryMedia: false,
        cancelled: true,
      };
    }
    if (ov.kind === 'image') {
      const blobKey = ov.imageBlobKey || `overlay-${ov.id}`;
      const blob = await loadBlobFromIDB(blobKey);
      if (blob) {
        const url = URL.createObjectURL(blob);
        allocatedUrls.add(url);
        blobKeyMap.set(url, blobKey);
        const img = await loadImageElement(url);
        if (img) {
          restoredOverlays.push({
            ...ov,
            imageUrl: url,
            imageBlobKey: blobKey,
            imageElement: img,
          });
        } else {
          revokeAllocated(url);
          missingBinaryMedia = true;
        }
      } else {
        missingBinaryMedia = true;
      }
    } else {
      restoredOverlays.push({ ...ov });
    }
  }

  const isLegacySchema = !serialized.version || serialized.version < 5;
  const mergedConfig: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    ...serialized.config,
    slideshowMode: isLegacySchema
      ? 'manual'
      : serialized.config.slideshowMode || DEFAULT_STUDIO_CONFIG.slideshowMode,
    overlays: restoredOverlays,
    fxOverlays: (serialized.config.fxOverlays || []).map((fx) => ({
      ...fx,
      params: fx.params ? { ...fx.params } : undefined,
    })),
  };

  // 2. Restore audio track
  let audioPayload: RehydratedAudioPayload | null = null;
  let shouldClearAudio = false;
  let coverBlobUrlToRevoke: string | undefined;

  if (serialized.audioMeta) {
    if (serialized.audioMeta.isSyntheticDemo) {
      const demoBuf = await generateDemoAudioBuffer();
      if (!isCancelled()) {
        audioPayload = {
          buffer: demoBuf,
          fileName: serialized.audioMeta.fileName,
          fileSize: serialized.audioMeta.fileSize,
          metadata: {
            title: mergedConfig.titleText,
            artist: mergedConfig.artistText,
            album: mergedConfig.albumText,
            year: '2026',
          },
          isSyntheticDemo: true,
          blobKey: undefined,
        };
      }
    } else if (serialized.audioMeta.blobKey) {
      const audioBlob = await loadBlobFromIDB(serialized.audioMeta.blobKey);
      if (audioBlob) {
        try {
          const arr = await audioBlob.arrayBuffer();
          const id3 = parseID3Tags(arr, serialized.audioMeta.fileName);
          coverBlobUrlToRevoke = id3.coverBlobUrl;
          const ctx = getAudioContext();
          const decoded = await ctx.decodeAudioData(arr.slice(0));
          if (!isCancelled()) {
            audioPayload = {
              buffer: decoded,
              fileName: serialized.audioMeta.fileName,
              fileSize: serialized.audioMeta.fileSize,
              metadata: {
                title: id3.title || mergedConfig.titleText,
                artist: id3.artist || mergedConfig.artistText,
                album: id3.album || mergedConfig.albumText,
                year: id3.year || '',
                embeddedCoverUrl: id3.coverBlobUrl,
              },
              isSyntheticDemo: false,
              blobKey: serialized.audioMeta.blobKey,
            };
          } else if (coverBlobUrlToRevoke && coverBlobUrlToRevoke.startsWith('blob:')) {
            URL.revokeObjectURL(coverBlobUrlToRevoke);
          }
        } catch {
          if (coverBlobUrlToRevoke && coverBlobUrlToRevoke.startsWith('blob:')) {
            URL.revokeObjectURL(coverBlobUrlToRevoke);
          }
          shouldClearAudio = true;
          missingBinaryMedia = true;
        }
      } else {
        shouldClearAudio = true;
        missingBinaryMedia = true;
      }
    } else {
      shouldClearAudio = true;
      missingBinaryMedia = true;
    }
  } else {
    shouldClearAudio = true;
  }

  if (isCancelled()) {
    cleanupAllAllocated();
    return {
      mergedConfig,
      audioPayload: null,
      shouldClearAudio: false,
      mediaBin: [],
      clips: [],
      missingBinaryMedia: false,
      cancelled: true,
    };
  }

  // 3. Restore media library with per-blobKey caches
  const urlByKey = new Map<string, string>();
  const sizeByKey = new Map<string, number>();
  const imageByKey = new Map<string, HTMLImageElement>();
  const videoMetaByKey = new Map<string, CachedVideoMeta>();
  const nextBin: MediaBinItem[] = [];

  for (const sb of serialized.mediaBin || []) {
    if (isCancelled()) break;
    if (!sb.blobKey) continue;
    const blob = await loadBlobFromIDB(sb.blobKey);
    if (!blob) {
      missingBinaryMedia = true;
      continue;
    }
    sizeByKey.set(sb.blobKey, blob.size || sb.fileSize || 0);
    let url = urlByKey.get(sb.blobKey);
    if (!url) {
      url = URL.createObjectURL(blob);
      allocatedUrls.add(url);
      urlByKey.set(sb.blobKey, url);
      blobKeyMap.set(url, sb.blobKey);
    }

    if (sb.kind === 'image') {
      let img = imageByKey.get(sb.blobKey) ?? null;
      if (!img) {
        img = await loadImageElement(url);
        if (img) imageByKey.set(sb.blobKey, img);
      }
      if (img) {
        nextBin.push({
          id: sb.id || `bin-${createItemId()}`,
          kind: 'image',
          fileName: sb.fileName,
          fileSize: blob.size || sb.fileSize,
          createdAtMs: sb.createdAtMs,
          url,
          width: img.naturalWidth || sb.width || 1920,
          height: img.naturalHeight || sb.height || 1080,
          imageElement: img,
          defaultDurationSec: sb.defaultDurationSec || 4.0,
          defaultTransitionOut: sb.defaultTransitionOut,
          roleTag: sb.roleTag,
          visualAnalysis: sb.visualAnalysis,
        });
      } else {
        missingBinaryMedia = true;
      }
    } else {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      const ok = await loadVideoMetadata(video, url);
      if (ok) {
        let decodedBuf: AudioBuffer | undefined;
        try {
          const arr = await blob.arrayBuffer();
          decodedBuf = await getAudioContext().decodeAudioData(arr);
        } catch {
          // Silent video
        }
        const vDur = video.duration || sb.videoDuration || 10;
        const vW = video.videoWidth || sb.width || 1080;
        const vH = video.videoHeight || sb.height || 1920;
        videoMetaByKey.set(sb.blobKey, {
          duration: vDur,
          width: vW,
          height: vH,
          decodedAudio: decodedBuf,
        });
        nextBin.push({
          id: sb.id || `bin-${createItemId()}`,
          kind: 'video',
          fileName: sb.fileName,
          fileSize: blob.size || sb.fileSize,
          createdAtMs: sb.createdAtMs,
          url,
          width: vW,
          height: vH,
          videoDuration: vDur,
          decodedAudioBuffer: decodedBuf,
          defaultDurationSec:
            sb.defaultDurationSec || Number(Math.max(0.5, Math.min(600, vDur)).toFixed(1)),
          defaultSourceStartSec: sb.defaultSourceStartSec,
          defaultSourceEndSec: sb.defaultSourceEndSec,
          defaultPlaybackRate: sb.defaultPlaybackRate,
          defaultTransitionOut: sb.defaultTransitionOut,
          defaultClipAudioMuted: sb.defaultClipAudioMuted,
          roleTag: sb.roleTag,
          visualAnalysis: sb.visualAnalysis,
        });
      } else {
        missingBinaryMedia = true;
      }
    }
  }

  // 4. Restore timeline clips (reusing cached images/video metadata/decoded audio)
  const nextClips: VisualMediaState[] = [];
  for (const sc of serialized.clips || []) {
    if (isCancelled()) break;
    const restoredOverlay = sc.overlayEffect
      ? {
          ...sc.overlayEffect,
          params: sc.overlayEffect.params ? { ...sc.overlayEffect.params } : undefined,
        }
      : undefined;

    if (sc.kind === 'generator') {
      nextClips.push({
        id: sc.id || createItemId(),
        kind: 'generator',
        fileName: sc.fileName,
        url: '',
        width: sc.width || 1920,
        height: sc.height || 1080,
        startSec: sc.startSec,
        durationSec: sc.durationSec || 5,
        sourceStartSec: sc.sourceStartSec || 0,
        playbackRate: sc.playbackRate || 1,
        transitionOut: sc.transitionOut || 'crossfade',
        transitionDurationSec: sc.transitionDurationSec || 0.65,
        generatorId: sc.generatorId || 'galaxy_spiral',
        generatorParams: sc.generatorParams ? { ...sc.generatorParams } : undefined,
        overlayEffect: restoredOverlay,
        transform: sc.transform || { ...DEFAULT_CLIP_TRANSFORM },
        clipAudioVolume: sc.clipAudioVolume ?? 0,
        clipAudioMuted: sc.clipAudioMuted ?? true,
      });
      continue;
    }

    if (!sc.blobKey) {
      missingBinaryMedia = true;
      continue;
    }

    let url = urlByKey.get(sc.blobKey);
    let loadedBlob: Blob | undefined;
    if (!url) {
      loadedBlob = await loadBlobFromIDB(sc.blobKey);
      if (!loadedBlob) {
        missingBinaryMedia = true;
        continue;
      }
      sizeByKey.set(sc.blobKey, loadedBlob.size || sc.fileSize || 0);
      url = URL.createObjectURL(loadedBlob);
      allocatedUrls.add(url);
      urlByKey.set(sc.blobKey, url);
      blobKeyMap.set(url, sc.blobKey);
    }
    const resolvedFileSize = sizeByKey.get(sc.blobKey) || sc.fileSize || undefined;

    if (sc.kind === 'image') {
      let img = imageByKey.get(sc.blobKey) ?? null;
      if (!img) {
        img = await loadImageElement(url);
        if (img) imageByKey.set(sc.blobKey, img);
      }
      if (img) {
        nextClips.push({
          id: sc.id || createItemId(),
          kind: 'image',
          fileName: sc.fileName,
          fileSize: resolvedFileSize,
          createdAtMs: sc.createdAtMs,
          url,
          width: img.naturalWidth || sc.width || 1920,
          height: img.naturalHeight || sc.height || 1080,
          imageElement: img,
          startSec: sc.startSec,
          durationSec: sc.durationSec || 4,
          sourceStartSec: sc.sourceStartSec || 0,
          playbackRate: sc.playbackRate || 1,
          transitionOut: sc.transitionOut || 'crossfade',
          transitionDurationSec: sc.transitionDurationSec || 0.65,
          overlayEffect: restoredOverlay,
          transform: sc.transform || { ...DEFAULT_CLIP_TRANSFORM },
          clipAudioVolume: sc.clipAudioVolume ?? 0,
          clipAudioMuted: sc.clipAudioMuted ?? true,
        });
        if (
          !serialized.mediaBin &&
          !nextBin.some((b) => b.url && blobKeyMap.get(b.url) === sc.blobKey)
        ) {
          nextBin.push({
            id: `bin-${createItemId()}`,
            kind: 'image',
            fileName: sc.fileName,
            fileSize: resolvedFileSize,
            createdAtMs: sc.createdAtMs,
            url,
            width: img.naturalWidth || sc.width || 1920,
            height: img.naturalHeight || sc.height || 1080,
            imageElement: img,
            defaultDurationSec: sc.durationSec || 4.0,
          });
        }
      } else {
        missingBinaryMedia = true;
      }
    } else if (sc.kind === 'video') {
      const video = document.createElement('video');
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'metadata';

      let cachedMeta = videoMetaByKey.get(sc.blobKey);
      let ok = Boolean(cachedMeta);
      if (!cachedMeta) {
        ok = await loadVideoMetadata(video, url);
        if (ok) {
          let decodedBuf: AudioBuffer | undefined;
          try {
            const blob = loadedBlob ?? (await loadBlobFromIDB(sc.blobKey));
            if (blob) {
              if (!sizeByKey.has(sc.blobKey)) {
                sizeByKey.set(sc.blobKey, blob.size || sc.fileSize || 0);
              }
              const arr = await blob.arrayBuffer();
              decodedBuf = await getAudioContext().decodeAudioData(arr);
            }
          } catch {
            // Silent video
          }
          cachedMeta = {
            duration: video.duration || sc.videoDuration || 10,
            width: video.videoWidth || sc.width || 1080,
            height: video.videoHeight || sc.height || 1920,
            decodedAudio: decodedBuf,
          };
          videoMetaByKey.set(sc.blobKey, cachedMeta);
        }
      } else {
        video.src = url;
      }

      if (ok && cachedMeta) {
        const finalVideoFileSize = sizeByKey.get(sc.blobKey) || sc.fileSize || undefined;
        nextClips.push({
          id: sc.id || createItemId(),
          kind: 'video',
          fileName: sc.fileName,
          fileSize: finalVideoFileSize,
          createdAtMs: sc.createdAtMs,
          url,
          width: cachedMeta.width,
          height: cachedMeta.height,
          videoElement: video,
          videoDuration: cachedMeta.duration,
          decodedAudioBuffer: cachedMeta.decodedAudio,
          startSec: sc.startSec,
          durationSec: sc.durationSec || 4,
          sourceStartSec: sc.sourceStartSec || 0,
          playbackRate: sc.playbackRate || 1,
          transitionOut: sc.transitionOut || 'crossfade',
          transitionDurationSec: sc.transitionDurationSec || 0.65,
          overlayEffect: restoredOverlay,
          transform: sc.transform || { ...DEFAULT_CLIP_TRANSFORM },
          clipAudioVolume: sc.clipAudioVolume ?? 0.8,
          clipAudioMuted: sc.clipAudioMuted ?? true,
        });
        if (
          !serialized.mediaBin &&
          !nextBin.some((b) => b.url && blobKeyMap.get(b.url) === sc.blobKey)
        ) {
          nextBin.push({
            id: `bin-${createItemId()}`,
            kind: 'video',
            fileName: sc.fileName,
            fileSize: finalVideoFileSize,
            createdAtMs: sc.createdAtMs,
            url,
            width: cachedMeta.width,
            height: cachedMeta.height,
            videoDuration: cachedMeta.duration,
            decodedAudioBuffer: cachedMeta.decodedAudio,
            defaultDurationSec: Number(
              Math.max(0.5, Math.min(600, cachedMeta.duration)).toFixed(1)
            ),
          });
        }
      } else {
        missingBinaryMedia = true;
      }
    }
  }

  if (isCancelled()) {
    if (audioPayload?.metadata.embeddedCoverUrl?.startsWith('blob:')) {
      URL.revokeObjectURL(audioPayload.metadata.embeddedCoverUrl);
    }
    cleanupAllAllocated();
    return {
      mergedConfig,
      audioPayload: null,
      shouldClearAudio: false,
      mediaBin: [],
      clips: [],
      missingBinaryMedia: false,
      cancelled: true,
    };
  }

  let finalClips = nextClips;
  if (nextClips.length > 0 && mergedConfig.slideshowMode === 'manual') {
    const intervals = getNormalizedManualClipIntervals(nextClips);
    const startMap = new Map(intervals.map((iv) => [iv.id, iv.startSec]));
    finalClips = nextClips.map((c) => ({
      ...c,
      startSec: Number((startMap.get(c.id) ?? 0).toFixed(2)),
    }));
  }

  // Revoke any newly allocated media URLs that did not survive load checks
  const usedUrls = new Set<string>([
    ...nextBin.map((b) => b.url),
    ...finalClips.map((c) => c.url),
  ]);
  for (const createdUrl of urlByKey.values()) {
    if (createdUrl.startsWith('blob:') && !usedUrls.has(createdUrl)) {
      revokeAllocated(createdUrl);
    }
  }

  return {
    mergedConfig,
    audioPayload,
    shouldClearAudio,
    mediaBin: nextBin,
    clips: finalClips,
    missingBinaryMedia,
    cancelled: false,
  };
}
