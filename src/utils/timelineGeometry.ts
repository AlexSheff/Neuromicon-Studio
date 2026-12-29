import {
  MediaBinItem,
  SlideTransitionType,
  StudioConfig,
  VisualMediaState,
} from '../types/studio';
export function snapTimeToBeat(
  timeSec: number,
  beatPointsAbs: number[],
  thresholdSec = 0.22
): number {
  let closest = timeSec;
  let bestDist = thresholdSec;
  for (const bp of beatPointsAbs) {
    const d = Math.abs(bp - timeSec);
    if (d < bestDist) {
      bestDist = d;
      closest = bp;
    }
  }
  return closest;
}

export interface TimelineClipSegment {
  clipIndex: number;
  startSec: number;
  endSec: number;
  isLoopRepeat?: boolean;
}

export interface NormalizedClipInterval {
  clipIndex: number;
  id: string;
  startSec: number;
  endSec: number;
  durationSec: number;
}

export function getNormalizedManualClipIntervals(
  mediaItems: VisualMediaState[]
): NormalizedClipInterval[] {
  const result: NormalizedClipInterval[] = [];
  let cursor = 0;
  for (let i = 0; i < mediaItems.length; i++) {
    const clip = mediaItems[i];
    const dur = Math.max(0.4, clip.durationSec || 4);
    const startSec =
      clip.startSec !== undefined && Number.isFinite(clip.startSec)
        ? Math.max(0, clip.startSec)
        : cursor;
    const endSec = startSec + dur;
    cursor = Math.max(cursor, endSec);
    result.push({
      clipIndex: i,
      id: clip.id,
      startSec,
      endSec,
      durationSec: dur,
    });
  }
  result.sort((a, b) => a.startSec - b.startSec || a.clipIndex - b.clipIndex);
  return result;
}

export function getTimelineSpanSec(
  mediaItems: VisualMediaState[],
  config: Pick<StudioConfig, 'slideshowMode'>
): number {
  if (mediaItems.length === 0) return 12;
  if (config.slideshowMode === 'manual') {
    const intervals = getNormalizedManualClipIntervals(mediaItems);
    const maxEnd = intervals.reduce((acc, item) => Math.max(acc, item.endSec), 0);
    return Math.max(0.5, maxEnd);
  }
  const sum = mediaItems.reduce((acc, m) => acc + Math.max(0.5, m.durationSec || 4), 0);
  return Math.max(0.5, sum);
}

/**
 * Finds a non-overlapping [startSec, durationSec] slot for placing a new clip onto a manual timeline
 * without shifting or modifying any existing clips.
 */
export function findManualInsertionSlot(
  mediaItems: VisualMediaState[],
  desiredStartSec: number,
  desiredDurSec: number,
  maxTimelineSec = 3600
): { startSec: number; durationSec: number } {
  const dur = Math.max(0.5, desiredDurSec || 4);
  const clampedDesired = Math.max(0, Math.min(Math.max(0, maxTimelineSec - 0.5), desiredStartSec));
  const others = getNormalizedManualClipIntervals(mediaItems);
  if (others.length === 0) {
    return {
      startSec: Number(clampedDesired.toFixed(2)),
      durationSec: Number(Math.min(dur, Math.max(0.5, maxTimelineSec - clampedDesired)).toFixed(2)),
    };
  }

  const gaps: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const item of others) {
    if (item.startSec > cursor + 0.02) {
      gaps.push({ start: cursor, end: Math.min(maxTimelineSec, item.startSec) });
    }
    cursor = Math.max(cursor, item.endSec);
  }
  if (cursor < maxTimelineSec - 0.02) {
    gaps.push({ start: cursor, end: maxTimelineSec });
  }

  // 1. Check if desiredStartSec falls inside any open gap (>= 0.5s)
  const directGap = gaps.find(
    (g) => clampedDesired >= g.start - 0.02 && clampedDesired <= g.end + 0.02 && g.end - g.start >= 0.5
  );
  if (directGap) {
    const start = Math.max(directGap.start, Math.min(directGap.end - 0.5, clampedDesired));
    const roomAfter = directGap.end - start;
    if (roomAfter >= dur) {
      return { startSec: Number(start.toFixed(2)), durationSec: Number(dur.toFixed(2)) };
    }
    if (directGap.end - directGap.start >= dur) {
      return {
        startSec: Number((directGap.end - dur).toFixed(2)),
        durationSec: Number(dur.toFixed(2)),
      };
    }
    return {
      startSec: Number(start.toFixed(2)),
      durationSec: Number(Math.max(0.5, roomAfter).toFixed(2)),
    };
  }

  // 2. Otherwise search forward (then closest overall) for a gap that fits full duration
  const forwardFull = gaps.find((g) => g.end >= clampedDesired && g.end - g.start >= dur);
  if (forwardFull) {
    const start = Math.max(forwardFull.start, clampedDesired);
    return { startSec: Number(start.toFixed(2)), durationSec: Number(dur.toFixed(2)) };
  }

  const anyFull = gaps.find((g) => g.end - g.start >= dur);
  if (anyFull) {
    return { startSec: Number(anyFull.start.toFixed(2)), durationSec: Number(dur.toFixed(2)) };
  }

  // 3. Fallback: pick largest available gap or clamp cleanly inside maxTimelineSec
  const largestGap = [...gaps].sort((a, b) => b.end - b.start - (a.end - a.start))[0];
  if (largestGap && largestGap.end - largestGap.start >= 0.45) {
    return {
      startSec: Number(largestGap.start.toFixed(2)),
      durationSec: Number(Math.max(0.4, Math.min(dur, largestGap.end - largestGap.start)).toFixed(2)),
    };
  }

  const clampedStart = Math.min(maxTimelineSec, cursor);
  const room = Math.max(0, maxTimelineSec - clampedStart);
  return {
    startSec: Number(clampedStart.toFixed(2)),
    durationSec: Number(Math.min(dur, room).toFixed(2)),
  };
}

/**
 * Computes a collision-free startSec when dragging an existing clip horizontally in manual mode,
 * keeping all other clips stationary.
 */
export function clampManualClipMove(
  mediaItems: VisualMediaState[],
  movingClipId: string,
  desiredStartSec: number,
  maxTimelineSec = 3600,
  beatSnapPoints: number[] = [],
  snapEnabled = false,
  allowMagneticSnap = true
): number {
  const target = mediaItems.find((m) => m.id === movingClipId);
  if (!target) return Math.max(0, desiredStartSec);
  const clipDur = Math.max(0.4, target.durationSec || 4);
  const others = getNormalizedManualClipIntervals(mediaItems).filter((m) => m.id !== movingClipId);

  const windows: { minStart: number; maxStart: number }[] = [];
  const edgeSnapPoints: number[] = [0];
  let cursor = 0;
  for (const item of others) {
    edgeSnapPoints.push(item.startSec, item.endSec);
    const maxAllowedStart = item.startSec - clipDur;
    if (maxAllowedStart >= cursor - 0.005) {
      windows.push({
        minStart: cursor,
        maxStart: Math.max(cursor, maxAllowedStart),
      });
    }
    cursor = Math.max(cursor, item.endSec);
  }
  const finalMax = Math.max(cursor, maxTimelineSec - clipDur);
  windows.push({ minStart: cursor, maxStart: finalMax });

  let bestWin = windows[0];
  let bestDist = Infinity;
  const clampedDesired = Math.max(0, desiredStartSec);
  for (const w of windows) {
    const inside = Math.max(w.minStart, Math.min(w.maxStart, clampedDesired));
    const dist = Math.abs(inside - clampedDesired);
    if (dist < bestDist) {
      bestDist = dist;
      bestWin = w;
    }
  }

  let nextStart = Math.max(bestWin.minStart, Math.min(bestWin.maxStart, clampedDesired));
  const combinedSnaps = snapEnabled
    ? [...beatSnapPoints, ...edgeSnapPoints]
    : edgeSnapPoints;
  if (allowMagneticSnap && combinedSnaps.length > 0) {
    const thresh = snapEnabled ? 0.22 : 0.12;
    const snappedLeft = snapTimeToBeat(nextStart, combinedSnaps, thresh);
    const snappedRight = snapTimeToBeat(nextStart + clipDur, combinedSnaps, thresh) - clipDur;
    const diffLeft = Math.abs(snappedLeft - nextStart);
    const diffRight = Math.abs(snappedRight - nextStart);
    const candidate = diffLeft <= diffRight ? snappedLeft : snappedRight;
    if (candidate >= bestWin.minStart - 0.005 && candidate <= bestWin.maxStart + 0.005) {
      nextStart = Math.max(bestWin.minStart, Math.min(bestWin.maxStart, candidate));
    }
  }

  return Number(nextStart.toFixed(2));
}

/**
 * Updates a clip's duration in manual NLE mode. Shrinking leaves downstream clips in place;
 * extending fills free gaps first and smoothly pushes overlapping downstream clips right
 * so duration edits never overlap or get silently blocked.
 */
export function resizeManualClipDuration(
  mediaItems: VisualMediaState[],
  clipId: string,
  desiredDurationSec: number,
  maxTimelineSec = 3600,
  stretchMode: 'push' | 'overlap' = 'push'
): VisualMediaState[] {
  const intervals = getNormalizedManualClipIntervals(mediaItems);
  const idx = intervals.findIndex((iv) => iv.id === clipId);
  if (idx === -1) return mediaItems;

  const target = intervals[idx];
  const maxAllowedDur = Math.max(0.4, Math.min(600, maxTimelineSec - target.startSec));
  const nextDur = Number(Math.max(0.4, Math.min(maxAllowedDur, desiredDurationSec)).toFixed(2));
  const targetStart = Number(target.startSec.toFixed(2));
  const newEnd = Number((targetStart + nextDur).toFixed(2));

  if (stretchMode === 'overlap') {
    const coverDropIds = new Set<string>();
    const trimPatch = new Map<string, { startSec: number; durationSec: number; sourceShiftSec: number }>();

    for (let i = idx + 1; i < intervals.length; i++) {
      const iv = intervals[i];
      if (iv.startSec >= newEnd - 0.005) break;
      if (iv.endSec <= newEnd + 0.39) {
        coverDropIds.add(iv.id);
      } else {
        const shift = Number((newEnd - iv.startSec).toFixed(2));
        const remDur = Number(Math.max(0.4, iv.endSec - newEnd).toFixed(2));
        trimPatch.set(iv.id, {
          startSec: newEnd,
          durationSec: remDur,
          sourceShiftSec: shift,
        });
      }
    }

    return mediaItems
      .map((m) => {
        if (m.id === clipId) {
          return {
            ...m,
            startSec: targetStart,
            durationSec: nextDur,
          };
        }
        if (coverDropIds.has(m.id)) return null;
        const patch = trimPatch.get(m.id);
        if (patch) {
          const avail = Math.max(0.4, maxTimelineSec - patch.startSec);
          const nextSourceStart =
            m.kind === 'video'
              ? Number(
                  Math.max(
                    0,
                    (m.sourceStartSec || 0) + patch.sourceShiftSec * Math.max(0.25, m.playbackRate || 1)
                  ).toFixed(2)
                )
              : m.sourceStartSec;
          return {
            ...m,
            startSec: patch.startSec,
            durationSec: Number(Math.min(patch.durationSec, avail).toFixed(2)),
            sourceStartSec: nextSourceStart,
          };
        }
        return m;
      })
      .filter((m): m is VisualMediaState => m !== null);
  }

  // Push / Ripple mode: fill downstream gaps first, then smoothly push downstream clips right.
  // Never block stretching of the dragged clip even when the timeline is already full to music end;
  // trailing clips pushed past maxTimelineSec are trimmed/dropped at the end cleanly.
  const startMap = new Map<string, number>();
  let cursor = newEnd;
  for (let i = idx + 1; i < intervals.length; i++) {
    const item = intervals[i];
    if (item.startSec < cursor - 0.001) {
      startMap.set(item.id, cursor);
      cursor = Number((cursor + item.durationSec).toFixed(2));
    } else {
      cursor = Number(Math.max(cursor, item.endSec).toFixed(2));
    }
  }

  return mediaItems
    .map((m) => {
      if (m.id === clipId) {
        return {
          ...m,
          startSec: targetStart,
          durationSec: nextDur,
        };
      }
      const shiftedStart = startMap.get(m.id);
      if (shiftedStart !== undefined) {
        if (shiftedStart >= maxTimelineSec - 0.4) {
          return null;
        }
        const avail = Math.max(0.4, maxTimelineSec - shiftedStart);
        return {
          ...m,
          startSec: shiftedStart,
          durationSec: Number(Math.min(m.durationSec || 4, avail).toFixed(2)),
        };
      }
      return m;
    })
    .filter((m): m is VisualMediaState => m !== null);
}

/**
 * Resolves [sourceStartSec, sourceEndSec] bounds for a Media Library item, honoring explicit user
 * start/end settings or excluding the first/last `excludeEdgeSec` (default 5s) on long videos (>=14s).
 */
export function resolveSafeVideoSourceRange(
  item: Pick<
    MediaBinItem,
    'kind' | 'videoDuration' | 'defaultDurationSec' | 'defaultSourceStartSec' | 'defaultSourceEndSec'
  >,
  excludeEdgeSec = 5
): { sourceStartSec: number; sourceEndSec: number; usableSpanSec: number; rawDurationSec: number } {
  const rawDur = Math.max(0.25, item.videoDuration || item.defaultDurationSec || 10);
  if (item.kind === 'image') {
    return { sourceStartSec: 0, sourceEndSec: rawDur, usableSpanSec: rawDur, rawDurationSec: rawDur };
  }

  const hasExplicitStart = item.defaultSourceStartSec !== undefined;
  const hasExplicitEnd = item.defaultSourceEndSec !== undefined;

  let startSec: number;
  let endSec: number;
  if (hasExplicitStart || hasExplicitEnd) {
    startSec = Math.max(0, Math.min(Math.max(0, rawDur - 0.3), item.defaultSourceStartSec ?? 0));
    endSec = Math.max(
      Math.min(rawDur, startSec + 0.3),
      Math.min(rawDur, item.defaultSourceEndSec ?? rawDur)
    );
  } else if (excludeEdgeSec > 0 && rawDur >= excludeEdgeSec * 2 + 4) {
    startSec = excludeEdgeSec;
    endSec = rawDur - excludeEdgeSec;
  } else {
    startSec = 0;
    endSec = rawDur;
  }

  return {
    sourceStartSec: Number(startSec.toFixed(2)),
    sourceEndSec: Number(endSec.toFixed(2)),
    usableSpanSec: Number(Math.max(0.3, endSec - startSec).toFixed(2)),
    rawDurationSec: Number(rawDur.toFixed(2)),
  };
}

/**
 * Places a dropped Media Library item cleanly into a bounded open gap `[gapStart..gapEnd]`
 * between neighboring clips so only the empty gap is filled (never inserting the whole 30s file
 * or shoving neighbor clips aside).
 */
export function dropBinItemIntoManualGap(
  mediaItems: VisualMediaState[],
  desiredStartSec: number,
  desiredDurSec: number,
  maxTimelineSec = 3600
): { startSec: number; durationSec: number; filledGap: boolean } {
  const dur = Math.max(0.25, desiredDurSec || 4);
  const others = getNormalizedManualClipIntervals(mediaItems);
  if (others.length === 0) {
    const start = Math.max(0, Math.min(Math.max(0, maxTimelineSec - 0.25), desiredStartSec));
    return {
      startSec: Number(start.toFixed(2)),
      durationSec: Number(Math.min(dur, Math.max(0.25, maxTimelineSec - start)).toFixed(2)),
      filledGap: false,
    };
  }

  const gaps: { start: number; end: number; boundedRight: boolean }[] = [];
  let cursor = 0;
  for (const item of others) {
    if (item.startSec > cursor + 0.04) {
      gaps.push({
        start: cursor,
        end: Math.min(maxTimelineSec, item.startSec),
        boundedRight: true,
      });
    }
    cursor = Math.max(cursor, item.endSec);
  }
  if (cursor < maxTimelineSec - 0.04) {
    gaps.push({ start: cursor, end: maxTimelineSec, boundedRight: false });
  }

  const clampedDesired = Math.max(0, Math.min(Math.max(0, maxTimelineSec - 0.25), desiredStartSec));
  const boundedMatch = gaps.find(
    (g) =>
      g.boundedRight &&
      clampedDesired >= g.start - 0.06 &&
      clampedDesired <= g.end + 0.06 &&
      g.end - g.start >= 0.25
  );
  const targetGap =
    boundedMatch ||
    gaps.find(
      (g) => clampedDesired >= g.start - 0.04 && clampedDesired <= g.end + 0.04 && g.end - g.start >= 0.25
    );

  if (targetGap) {
    const gapLen = Number((targetGap.end - targetGap.start).toFixed(2));
    if (targetGap.boundedRight) {
      // Bounded gap between existing clips: never overflow neighbor clips; trim to gap width when
      // clip length >= gap, or place custom shorter duration inside the gap cleanly.
      if (dur >= gapLen - 0.05) {
        return {
          startSec: Number(targetGap.start.toFixed(2)),
          durationSec: Math.max(0.25, gapLen),
          filledGap: true,
        };
      }
      const start = Math.max(
        targetGap.start,
        Math.min(targetGap.end - dur, clampedDesired)
      );
      return {
        startSec: Number(start.toFixed(2)),
        durationSec: Number(Math.max(0.25, Math.min(dur, targetGap.end - start)).toFixed(2)),
        filledGap: true,
      };
    }
    const start = Math.max(targetGap.start, Math.min(targetGap.end - 0.25, clampedDesired));
    return {
      startSec: Number(start.toFixed(2)),
      durationSec: Number(Math.max(0.25, Math.min(dur, targetGap.end - start)).toFixed(2)),
      filledGap: false,
    };
  }

  return {
    ...findManualInsertionSlot(mediaItems, desiredStartSec, dur, maxTimelineSec),
    filledGap: false,
  };
}

/**
 * Closes a specific open gap `[gapStartSec..gapEndSec]` by shifting all clips to its right
 * leftward cleanly (snapped to beats when enabled), optionally auto-adapting clip lengths
 * on beat/bar boundaries to reach `fitToMusicEndSec`.
 */
export function closeManualTimelineGap(
  mediaItems: VisualMediaState[],
  gapStartSec: number,
  gapEndSec: number,
  beatPoints: number[] = [],
  snapEnabled = false,
  fitToMusicEndSec?: number
): VisualMediaState[] {
  const rawShift = Math.max(0, gapEndSec - gapStartSec);
  if (rawShift < 0.04 || mediaItems.length === 0) return mediaItems;

  const intervals = getNormalizedManualClipIntervals(mediaItems);
  let targetStart = gapStartSec;
  if (snapEnabled && beatPoints.length > 0) {
    const snapped = snapTimeToBeat(gapStartSec, [0, ...beatPoints], 0.25);
    if (snapped <= gapEndSec + 0.01 && snapped >= Math.max(0, gapStartSec - 0.35)) {
      targetStart = snapped;
    }
  }
  const shift = Number(Math.max(0, gapEndSec - targetStart).toFixed(2));
  if (shift < 0.04) return mediaItems;

  const shiftedIds = new Set(
    intervals.filter((iv) => iv.startSec >= gapEndSec - 0.04).map((iv) => iv.id)
  );
  const startById = new Map(intervals.map((iv) => [iv.id, iv.startSec]));

  const shifted = mediaItems
    .map((m) => {
      const baseStart = startById.get(m.id) ?? Math.max(0, m.startSec ?? 0);
      if (shiftedIds.has(m.id)) {
        return {
          ...m,
          startSec: Number(Math.max(0, baseStart - shift).toFixed(2)),
        };
      }
      return {
        ...m,
        startSec: Number(baseStart.toFixed(2)),
      };
    })
    .sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));

  const leftUnchanged = shifted.filter((m) => (m.startSec ?? 0) < targetStart - 0.04);
  const rightTail = shifted.filter((m) => (m.startSec ?? 0) >= targetStart - 0.04);

  if (fitToMusicEndSec !== undefined && fitToMusicEndSec > targetStart + 0.5 && rightTail.length > 0) {
    const fittedRight = fitPackedClipsToBeatsAndMusic(
      rightTail,
      beatPoints,
      fitToMusicEndSec,
      targetStart
    );
    return [...leftUnchanged, ...fittedRight];
  }
  return shifted;
}

/**
 * Packs all manual clips left to eliminate all gaps (aligning seams to beats) and optionally
 * adapts clip lengths on beat/bar points to fit `maxTimelineSec` under the music track.
 */
export function closeAllManualGapsAndFitBeats(
  mediaItems: VisualMediaState[],
  beatPoints: number[] = [],
  maxTimelineSec = 3600,
  fitToMusicEnd = true
): VisualMediaState[] {
  if (mediaItems.length === 0) return mediaItems;
  const intervals = getNormalizedManualClipIntervals(mediaItems);
  const byId = new Map(mediaItems.map((m) => [m.id, m]));
  let cursor = 0;
  const packed: VisualMediaState[] = [];

  for (const iv of intervals) {
    const m = byId.get(iv.id);
    if (!m) continue;
    const rawDur = Math.max(0.4, iv.durationSec);
    if (cursor >= maxTimelineSec - 0.4) break;
    const clampedDur = Number(Math.min(rawDur, Math.max(0.4, maxTimelineSec - cursor)).toFixed(2));
    packed.push({
      ...m,
      startSec: Number(cursor.toFixed(2)),
      durationSec: clampedDur,
    });
    cursor = Number((cursor + clampedDur).toFixed(2));
  }

  if (fitToMusicEnd && maxTimelineSec > 0.5 && packed.length > 0) {
    return fitPackedClipsToBeatsAndMusic(packed, beatPoints, maxTimelineSec, 0);
  }
  return packed;
}

/**
 * Gently stretches or quantizes packed timeline clips onto beat boundaries so the timeline
 * ends cleanly at `musicEndSec` without bare audio or off-beat cuts.
 */
function fitPackedClipsToBeatsAndMusic(
  clips: VisualMediaState[],
  beatPoints: number[],
  musicEndSec: number,
  startAnchorSec = 0
): VisualMediaState[] {
  if (clips.length === 0 || musicEndSec <= startAnchorSec + 0.5) return clips;
  const ordered = [...clips].sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));
  const last = ordered[ordered.length - 1];
  const currentEnd = (last.startSec ?? 0) + (last.durationSec || 4);
  if (Math.abs(currentEnd - musicEndSec) <= 0.12 && Math.abs((ordered[0].startSec ?? 0) - startAnchorSec) <= 0.05) {
    return ordered;
  }

  const targetTotalSpan = Math.max(0.4, musicEndSec - startAnchorSec);
  const totalSpan = ordered.reduce((s, c) => s + Math.max(0.4, c.durationSec || 4), 0);
  if (totalSpan <= 0.4) return ordered;

  const scale = targetTotalSpan / totalSpan;
  const grid =
    beatPoints.length >= 2
      ? beatPoints.filter((b) => b > startAnchorSec + 0.15 && b < musicEndSec - 0.15)
      : [];
  let cursor = Number(startAnchorSec.toFixed(2));
  const out: VisualMediaState[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const clip = ordered[i];
    const isLast = i === ordered.length - 1;
    const rawTargetDur = Math.max(0.5, clip.durationSec * scale);
    let endSec = isLast ? musicEndSec : cursor + rawTargetDur;

    if (!isLast && grid.length > 0) {
      const thresh = Math.max(0.35, Math.min(2.0, rawTargetDur * 0.35));
      const snapped = snapTimeToBeat(endSec, grid, thresh);
      if (snapped >= cursor + 0.45 && snapped <= musicEndSec - 0.45 * (ordered.length - 1 - i)) {
        endSec = snapped;
      }
    }
    const dur = Number(Math.max(0.4, endSec - cursor).toFixed(2));
    out.push({
      ...clip,
      startSec: Number(cursor.toFixed(2)),
      durationSec: dur,
    });
    cursor = Number((cursor + dur).toFixed(2));
  }

  return out;
}

/**
 * Moves 1 or more selected clips (`selectedIds`) cleanly across a manual timeline:
 * - Inside open free gaps: slides smoothly as a rigid block with beat/edge snapping.
 * - Across neighboring clips (e.g. packed Auto-Clip timelines): reorders the selected group
 *   around displaced neighbors without collisions or overflowing `maxTimelineSec`.
 */
export function moveManualClipGroup(
  mediaItems: VisualMediaState[],
  selectedIds: string[],
  rawTargetStartSec: number,
  maxTimelineSec = 3600,
  beatSnapPoints: number[] = [],
  snapEnabled = false
): VisualMediaState[] {
  if (selectedIds.length === 0 || mediaItems.length === 0) return mediaItems;
  const selSet = new Set(selectedIds);
  const intervals = getNormalizedManualClipIntervals(mediaItems);
  const byId = new Map(mediaItems.map((m) => [m.id, m]));

  const groupIntervals = intervals.filter((iv) => selSet.has(iv.id));
  if (groupIntervals.length === 0) return mediaItems;
  const otherIntervals = intervals.filter((iv) => !selSet.has(iv.id));

  const groupTotalDur = Number(
    groupIntervals.reduce((acc, iv) => acc + iv.durationSec, 0).toFixed(2)
  );
  const clampedTarget = Math.max(
    0,
    Math.min(Math.max(0, maxTimelineSec - groupTotalDur), rawTargetStartSec)
  );

  // Build free windows where the entire selected group can slide without moving any other clip
  const freeWindows: { minStart: number; maxStart: number }[] = [];
  const edgeSnapPoints: number[] = [0];
  let cursor = 0;
  for (const item of otherIntervals) {
    edgeSnapPoints.push(item.startSec, item.endSec);
    const maxStart = item.startSec - groupTotalDur;
    if (maxStart >= cursor - 0.005) {
      freeWindows.push({ minStart: cursor, maxStart: Math.max(cursor, maxStart) });
    }
    cursor = Math.max(cursor, item.endSec);
  }
  const tailMax = Math.max(cursor, maxTimelineSec - groupTotalDur);
  if (tailMax >= cursor - 0.005) {
    freeWindows.push({ minStart: cursor, maxStart: tailMax });
  }

  // Check if target falls reasonably inside or near an existing free window (preserve original gaps)
  const containingWindow = freeWindows.find(
    (w) => clampedTarget >= w.minStart - 0.25 && clampedTarget <= w.maxStart + 0.25
  );
  if (containingWindow && (groupIntervals.length === 1 || freeWindows.some((w) => w.maxStart > w.minStart + 0.08))) {
    const insideCurWindow = freeWindows.find((w) => {
      const origStart = groupIntervals[0].startSec;
      return origStart >= w.minStart - 0.02 && origStart <= w.maxStart + 0.02;
    });
    if (containingWindow === insideCurWindow || (containingWindow.maxStart - containingWindow.minStart >= 0.05 && otherIntervals.every((o) => clampedTarget + groupTotalDur <= o.startSec + 0.08 || clampedTarget >= o.endSec - 0.08))) {
      let nextStart = Math.max(
        containingWindow.minStart,
        Math.min(containingWindow.maxStart, clampedTarget)
      );
      const combinedSnaps = snapEnabled ? [...beatSnapPoints, ...edgeSnapPoints] : edgeSnapPoints;
      if (combinedSnaps.length > 0) {
        const thresh = snapEnabled ? 0.22 : 0.12;
        const sl = snapTimeToBeat(nextStart, combinedSnaps, thresh);
        const sr = snapTimeToBeat(nextStart + groupTotalDur, combinedSnaps, thresh) - groupTotalDur;
        const cand = Math.abs(sl - nextStart) <= Math.abs(sr - nextStart) ? sl : sr;
        if (cand >= containingWindow.minStart - 0.005 && cand <= containingWindow.maxStart + 0.005) {
          nextStart = Math.max(
            containingWindow.minStart,
            Math.min(containingWindow.maxStart, cand)
          );
        }
      }
      const origStart = groupIntervals[0].startSec;
      const origEnd = Math.max(...groupIntervals.map((giv) => giv.endSec));
      const origSpan = Number((origEnd - origStart).toFixed(2));
      const fitsRigidSpan =
        origSpan <= containingWindow.maxStart + groupTotalDur - containingWindow.minStart + 0.01 &&
        otherIntervals.every(
          (o) => nextStart + origSpan <= o.startSec + 0.005 || nextStart >= o.endSec - 0.005
        );
      const groupStartMap = new Map<string, number>();
      if (fitsRigidSpan) {
        for (const giv of groupIntervals) {
          const offset = giv.startSec - origStart;
          groupStartMap.set(giv.id, Number((nextStart + offset).toFixed(2)));
        }
      } else {
        let gCursor = Number(nextStart.toFixed(2));
        for (const giv of groupIntervals) {
          groupStartMap.set(giv.id, gCursor);
          gCursor = Number((gCursor + giv.durationSec).toFixed(2));
        }
      }
      return mediaItems
        .map((m) => {
          const ns = groupStartMap.get(m.id);
          return ns !== undefined ? { ...m, startSec: ns } : m;
        })
        .sort((a, b) => (a.startSec ?? 0) - (b.startSec ?? 0));
    }
  }

  // Packed / cross-neighbor reorder: insert selected group smoothly before the first neighbor whose midpoint we crossed
  const origGroupStart = groupIntervals[0].startSec;
  const draggingRight = rawTargetStartSec > origGroupStart;
  const refEdge = draggingRight ? rawTargetStartSec + groupTotalDur : rawTargetStartSec;

  let insertBeforeIdx = otherIntervals.length;
  for (let i = 0; i < otherIntervals.length; i++) {
    const mid = otherIntervals[i].startSec + otherIntervals[i].durationSec * 0.5;
    if (refEdge < mid) {
      insertBeforeIdx = i;
      break;
    }
  }

  const reorderedIds = [
    ...otherIntervals.slice(0, insertBeforeIdx).map((iv) => iv.id),
    ...groupIntervals.map((iv) => iv.id),
    ...otherIntervals.slice(insertBeforeIdx).map((iv) => iv.id),
  ];

  const out: VisualMediaState[] = [];
  let packCursor = 0;
  for (const id of reorderedIds) {
    const m = byId.get(id);
    if (!m) continue;
    if (packCursor >= maxTimelineSec - 0.4) break;
    const dur = Math.max(0.4, m.durationSec || 4);
    const clampedDur = Number(Math.min(dur, Math.max(0.4, maxTimelineSec - packCursor)).toFixed(2));
    out.push({
      ...m,
      startSec: Number(packCursor.toFixed(2)),
      durationSec: clampedDur,
    });
    packCursor = Number((packCursor + clampedDur).toFixed(2));
  }
  return out;
}

/**
 * Inserts a new clip into a manual timeline anchored right after `anchorStartSec` (playhead).
 * If an existing clip spans `anchorStartSec` with >= 0.4s to the left, its right tail is trimmed
 * to `anchorStartSec` (no split/duplication) and the new clip starts cleanly at `anchorStartSec`.
 * Any existing clip starting near/after `anchorStartSec` shifts right without overflowing `maxTimelineSec`.
 */
export function insertManualClipAtAnchor(
  mediaItems: VisualMediaState[],
  newClip: VisualMediaState,
  anchorStartSec: number,
  maxTimelineSec = 3600
): VisualMediaState[] {
  const clampedAnchor = Math.max(
    0,
    Math.min(Math.max(0, maxTimelineSec - 0.45), anchorStartSec)
  );
  const startSec = Number(clampedAnchor.toFixed(2));
  const roomForNew = Math.max(0.4, maxTimelineSec - startSec);
  const newDur = Number(
    Math.max(0.4, Math.min(600, roomForNew, newClip.durationSec || 4)).toFixed(2)
  );
  const insertedEnd = Number((startSec + newDur).toFixed(2));

  const placedNewClip: VisualMediaState = {
    ...newClip,
    startSec,
    durationSec: newDur,
  };

  if (mediaItems.length === 0) {
    return [placedNewClip];
  }

  const intervals = getNormalizedManualClipIntervals(mediaItems);
  const patchById = new Map<string, { startSec: number; durationSec?: number }>();
  const dropIds = new Set<string>();
  let downstreamCursor = insertedEnd;

  for (const iv of intervals) {
    if (iv.endSec <= startSec + 0.01) {
      continue;
    }

    if (iv.startSec <= startSec - 0.4) {
      const trimmedDur = Number(Math.max(0.4, startSec - iv.startSec).toFixed(2));
      patchById.set(iv.id, {
        startSec: Number(iv.startSec.toFixed(2)),
        durationSec: trimmedDur,
      });
    } else {
      const nextStart = Number(Math.max(downstreamCursor, iv.startSec).toFixed(2));
      if (nextStart >= maxTimelineSec - 0.4) {
        dropIds.add(iv.id);
      } else {
        const clampedDur = Number(
          Math.max(0.4, Math.min(iv.durationSec, maxTimelineSec - nextStart)).toFixed(2)
        );
        patchById.set(iv.id, {
          startSec: nextStart,
          ...(clampedDur < iv.durationSec - 0.01 ? { durationSec: clampedDur } : {}),
        });
        downstreamCursor = Number((nextStart + clampedDur).toFixed(2));
      }
    }
  }

  const updatedExisting = mediaItems
    .filter((m) => !dropIds.has(m.id))
    .map((m) => {
      const patch = patchById.get(m.id);
      if (!patch) return m;
      return patch.durationSec !== undefined
        ? { ...m, startSec: patch.startSec, durationSec: patch.durationSec }
        : { ...m, startSec: patch.startSec };
    });

  return [...updatedExisting, placedNewClip].sort(
    (a, b) => (a.startSec ?? 0) - (b.startSec ?? 0)
  );
}

/**
 * Computes exact non-overlapping timeline segments for all clips across [0 .. clipDuration].
 */
export function computeClipTimelineSegments(
  mediaItems: VisualMediaState[],
  clipDuration: number,
  config: StudioConfig,
  beatCutTimestamps: number[]
): TimelineClipSegment[] {
  const count = mediaItems.length;
  if (count === 0 || clipDuration <= 0) return [];

  if (config.slideshowMode === 'manual') {
    const intervals = getNormalizedManualClipIntervals(mediaItems);
    const segments: TimelineClipSegment[] = [];
    let prevEnd = 0;
    for (const item of intervals) {
      const startSec = Math.max(prevEnd, item.startSec);
      if (startSec >= clipDuration - 0.005) continue;
      const endSec = Math.min(clipDuration, Math.max(startSec, item.endSec));
      if (endSec - startSec < 0.05) continue;
      segments.push({
        clipIndex: item.clipIndex,
        startSec,
        endSec,
        isLoopRepeat: false,
      });
      prevEnd = endSec;
    }
    return segments;
  }

  if (count === 1 && config.slideshowMode !== 'custom_durations') {
    return [{ clipIndex: 0, startSec: 0, endSec: clipDuration, isLoopRepeat: false }];
  }

  const segments: TimelineClipSegment[] = [];

  if (config.slideshowMode === 'custom_durations') {
    let cursor = 0;
    let step = 0;
    while (cursor < clipDuration - 0.005 && step < 400) {
      const clipIndex = step % count;
      const dur = Math.max(0.4, mediaItems[clipIndex].durationSec || 4);
      const rawEnd = cursor + dur;
      const endSec = clipDuration - rawEnd < 0.01 ? clipDuration : Math.min(clipDuration, rawEnd);
      segments.push({ clipIndex, startSec: cursor, endSec, isLoopRepeat: step >= count });
      cursor = endSec;
      step++;
    }
    return segments;
  }

  if (config.slideshowMode === 'even') {
    const segLen = clipDuration / count;
    for (let i = 0; i < count; i++) {
      segments.push({
        clipIndex: i,
        startSec: i * segLen,
        endSec: i === count - 1 ? clipDuration : (i + 1) * segLen,
        isLoopRepeat: false,
      });
    }
    return segments;
  }

  if (config.slideshowMode === 'fixed') {
    const segLen = Math.max(0.8, config.slideDurationSec);
    let cursor = 0;
    let step = 0;
    while (cursor < clipDuration - 0.01 && step < 400) {
      const endSec = Math.min(clipDuration, cursor + segLen);
      segments.push({
        clipIndex: step % count,
        startSec: cursor,
        endSec,
        isLoopRepeat: step >= count,
      });
      cursor = endSec;
      step++;
    }
    return segments;
  }

  // beat_cut
  for (let i = 0; i < beatCutTimestamps.length; i++) {
    const startSec = beatCutTimestamps[i];
    if (startSec >= clipDuration) break;
    const nextStart =
      i + 1 < beatCutTimestamps.length ? Math.min(clipDuration, beatCutTimestamps[i + 1]) : clipDuration;
    segments.push({
      clipIndex: i % count,
      startSec,
      endSec: nextStart,
      isLoopRepeat: i >= count,
    });
  }
  return segments;
}
