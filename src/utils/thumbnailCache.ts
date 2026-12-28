/**
 * Lightweight IndexedDB + in-memory thumbnail cache for media library cards.
 * Keeps video library browsing decoder-free across reloads by persisting tiny
 * JPEG thumbnails (~2–5 KB each) in a dedicated database without altering the
 * project autosave schema.
 */

const THUMB_DB_NAME = 'neuromicon_thumbs_db';
const THUMB_DB_VERSION = 1;
const THUMB_STORE = 'thumbs';
const MAX_MEM_ENTRIES = 320;
const MAX_IDB_ENTRIES = 400;

interface ThumbRecord {
  dataUrl: string;
  ts: number;
}

const memCache = new Map<string, string>();
let idbDisabled = false;

// Sequential capture queue (concurrency = 1) so video libraries never open
// dozens of hardware WebMediaPlayer decoders simultaneously.
const videoThumbQueue: Array<() => Promise<void>> = [];
let videoThumbRunning = false;

function pumpVideoThumbQueue(): void {
  if (videoThumbRunning) return;
  const next = videoThumbQueue.shift();
  if (!next) return;
  videoThumbRunning = true;
  next()
    .catch(() => {})
    .finally(() => {
      videoThumbRunning = false;
      if (videoThumbQueue.length > 0) {
        pumpVideoThumbQueue();
      }
    });
}

export function buildThumbnailCacheKey(meta: {
  kind: 'image' | 'video';
  fileName: string;
  fileSize?: number;
  width?: number;
  height?: number;
  videoDuration?: number;
}): string {
  const size = Math.max(0, Math.round(meta.fileSize || 0));
  const w = Math.max(0, Math.round(meta.width || 0));
  const h = Math.max(0, Math.round(meta.height || 0));
  const dur = meta.kind === 'video' ? (meta.videoDuration || 0).toFixed(1) : '0';
  return `${meta.kind}:${meta.fileName}:${size}:${w}x${h}:${dur}`;
}

export function getMemoryThumbnail(key: string): string | null {
  return memCache.get(key) ?? null;
}

function setMemoryThumbnail(key: string, dataUrl: string): void {
  if (memCache.size >= MAX_MEM_ENTRIES) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
  }
  memCache.set(key, dataUrl);
}

function openThumbDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (idbDisabled || typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(THUMB_DB_NAME, THUMB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(THUMB_STORE)) {
        db.createObjectStore(THUMB_STORE);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
      };
      resolve(db);
    };
    req.onerror = () => {
      idbDisabled = true;
      reject(req.error || new Error('Thumb DB open failed'));
    };
  });
}

export async function getCachedThumbnail(key: string): Promise<string | null> {
  const fromMem = memCache.get(key);
  if (fromMem) return fromMem;
  try {
    const db = await openThumbDB();
    try {
      const rec = await new Promise<ThumbRecord | undefined>((resolve, reject) => {
        const tx = db.transaction(THUMB_STORE, 'readonly');
        const req = tx.objectStore(THUMB_STORE).get(key);
        req.onsuccess = () => resolve(req.result as ThumbRecord | undefined);
        req.onerror = () => reject(req.error);
      });
      if (rec && typeof rec.dataUrl === 'string' && rec.dataUrl.startsWith('data:image/')) {
        setMemoryThumbnail(key, rec.dataUrl);
        return rec.dataUrl;
      }
      return null;
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  } catch {
    return null;
  }
}

export async function setCachedThumbnail(key: string, dataUrl: string): Promise<void> {
  if (!dataUrl.startsWith('data:image/')) return;
  setMemoryThumbnail(key, dataUrl);
  try {
    const db = await openThumbDB();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(THUMB_STORE, 'readwrite');
        const store = tx.objectStore(THUMB_STORE);
        const record: ThumbRecord = { dataUrl, ts: Date.now() };
        store.put(record, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      // Opportunistically prune oldest entries only when cache grows past limit
      if (Math.random() < 0.08) {
        await pruneThumbnailCache(db);
      }
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  } catch {
    // Best-effort cache write
  }
}

async function pruneThumbnailCache(db: IDBDatabase): Promise<void> {
  try {
    const entries: Array<{ key: IDBValidKey; ts: number }> = [];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(THUMB_STORE, 'readonly');
      const req = tx.objectStore(THUMB_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          resolve();
          return;
        }
        const val = cursor.value as Partial<ThumbRecord> | undefined;
        entries.push({ key: cursor.key, ts: typeof val?.ts === 'number' ? val.ts : 0 });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
    if (entries.length <= MAX_IDB_ENTRIES) return;
    entries.sort((a, b) => a.ts - b.ts);
    const removeCount = entries.length - Math.floor(MAX_IDB_ENTRIES * 0.85);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(THUMB_STORE, 'readwrite');
      const store = tx.objectStore(THUMB_STORE);
      for (let i = 0; i < removeCount; i++) {
        store.delete(entries[i].key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore pruning errors
  }
}

function captureDrawableThumbnail(
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  maxDim = 112
): string | null {
  if (srcW <= 0 || srcH <= 0 || typeof document === 'undefined') return null;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(16, Math.round(srcW * scale));
  const h = Math.max(16, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  try {
    ctx.drawImage(source, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    return null;
  }
}

export function requestVideoThumbnail(
  cacheKey: string,
  videoUrl: string,
  seekSec = 0.2,
  maxDim = 112
): Promise<string | null> {
  const fromMem = memCache.get(cacheKey);
  if (fromMem) return Promise.resolve(fromMem);

  return getCachedThumbnail(cacheKey).then((cached) => {
    if (cached) return cached;
    return new Promise<string | null>((resolve) => {
      videoThumbQueue.push(async () => {
        const already = memCache.get(cacheKey);
        if (already) {
          resolve(already);
          return;
        }
        if (!videoUrl || typeof document === 'undefined') {
          resolve(null);
          return;
        }
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        if (videoUrl.startsWith('http')) {
          video.crossOrigin = 'anonymous';
        }
        let dataUrl: string | null = null;

        try {
          await new Promise<void>((done) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timer);
              done();
            };
            const timer = window.setTimeout(finish, 3500);
            video.onloadedmetadata = () => {
              const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
              const target = Math.max(0, Math.min(dur - 0.05, seekSec));
              if (target <= 0.04) {
                if (video.readyState >= 2) finish();
                else video.onloadeddata = finish;
              } else {
                video.onseeked = finish;
                try {
                  video.currentTime = target;
                } catch {
                  finish();
                }
              }
            };
            video.onerror = finish;
            video.src = videoUrl;
          });

          if (video.videoWidth > 0 && video.videoHeight > 0) {
            dataUrl = captureDrawableThumbnail(video, video.videoWidth, video.videoHeight, maxDim);
            if (dataUrl) {
              await setCachedThumbnail(cacheKey, dataUrl);
            }
          }
        } catch {
          dataUrl = null;
        } finally {
          try {
            video.pause();
            video.removeAttribute('src');
            video.load();
          } catch {
            // ignore decoder cleanup error
          }
        }
        resolve(dataUrl);
      });
      pumpVideoThumbQueue();
    });
  });
}

export function clearMemoryThumbnailCache(): void {
  memCache.clear();
}
