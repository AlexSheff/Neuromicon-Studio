import { useCallback, useEffect, useRef, useState } from 'react';
import { MediaBinItem, MediaVisualAnalysis } from '../types/studio';
import { resolveSafeVideoSourceRange } from '../utils/audioAnalyzer';
import { analyzeImageElement, analyzeVideoUrl } from '../utils/mediaVisualAnalyzer';

export interface MediaAnalysisProgress {
  running: boolean;
  done: number;
  total: number;
}

/**
 * Lightweight local media analysis queue (zero AI calls, zero extra dependencies).
 * - Decoded images are analyzed immediately on a tiny 32x32 canvas (<1 ms each).
 * - Videos are analyzed sequentially (concurrency = 1, 96x54 sparse frames) only on user trigger
 *   to respect minimal system requirements, and can be canceled at any moment.
 */
export function useMediaVisualAnalysis(
  mediaBin: MediaBinItem[],
  onSaveAnalysis: (binItemId: string, analysis: MediaVisualAnalysis) => void
) {
  const [progress, setProgress] = useState<MediaAnalysisProgress>({
    running: false,
    done: 0,
    total: 0,
  });
  const abortRef = useRef<AbortController | null>(null);
  const attemptedImgIdsRef = useRef<Set<string>>(new Set());
  const onSaveRef = useRef(onSaveAnalysis);
  onSaveRef.current = onSaveAnalysis;

  // Automatically compute lightweight 64x64 image metrics, quality score & perceptual hashes
  useEffect(() => {
    const ids = new Set(mediaBin.map((b) => b.id));
    for (const oldId of attemptedImgIdsRef.current) {
      if (!ids.has(oldId)) attemptedImgIdsRef.current.delete(oldId);
    }

    const pending = mediaBin.filter(
      (b) =>
        b.kind === 'image' &&
        !b.visualAnalysis &&
        b.imageElement &&
        b.imageElement.complete &&
        !attemptedImgIdsRef.current.has(b.id)
    );
    if (pending.length === 0) return;

    let cancelled = false;
    let timer = 0;
    const processNextBatch = (offset: number) => {
      if (cancelled) return;
      const batch = pending.slice(offset, offset + 24);
      if (batch.length === 0) return;
      for (const item of batch) {
        attemptedImgIdsRef.current.add(item.id);
        const analysis = item.imageElement ? analyzeImageElement(item.imageElement) : undefined;
        if (analysis) {
          onSaveRef.current(item.id, analysis);
        }
      }
      if (offset + 24 < pending.length) {
        timer = window.setTimeout(() => processNextBatch(offset + 24), 24);
      }
    };

    timer = window.setTimeout(() => processNextBatch(0), 40);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mediaBin]);

  const stopAnalysis = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setProgress({ running: false, done: 0, total: 0 });
  }, []);

  const analyzePendingVideos = useCallback(async (items: MediaBinItem[]) => {
    abortRef.current?.abort();
    const queue = items.filter((b) => b.kind === 'video' && !b.visualAnalysis && b.url);
    if (queue.length === 0) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ running: true, done: 0, total: queue.length });

    let done = 0;
    for (const item of queue) {
      if (controller.signal.aborted) break;
      const safe = resolveSafeVideoSourceRange(item, 0);
      const analysis = await analyzeVideoUrl(
        item.url,
        item.videoDuration ?? item.defaultDurationSec ?? 10,
        [safe.sourceStartSec, safe.sourceEndSec],
        controller.signal
      );
      if (controller.signal.aborted) break;
      if (analysis) {
        onSaveRef.current(item.id, analysis);
      }
      done++;
      setProgress({ running: true, done, total: queue.length });
    }

    if (abortRef.current === controller) {
      abortRef.current = null;
      setProgress({ running: false, done: 0, total: 0 });
    }
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  return {
    analysisProgress: progress,
    analyzePendingVideos,
    stopAnalysis,
  };
}
