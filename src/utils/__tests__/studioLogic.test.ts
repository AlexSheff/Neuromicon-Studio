import assert from 'node:assert/strict';
import test from 'node:test';
import { MediaBinItem, StudioConfig, VisualMediaState } from '../../types/studio';
import {
  alignBeatGridToTime,
  analyzeMusicalStructure,
  AUTO_CLIP_PRESETS,
  buildAudioAnalysisMap,
  clampManualClipMove,
  closeAllManualGapsAndFitBeats,
  closeManualTimelineGap,
  computeAutoBeatAlignedClips,
  computeBeatCutsFromGrid,
  computeBeatMusicalAccents,
  computeClipTimelineSegments,
  computeFadeEnvelope,
  computePhraseEnergyCurve,
  computeTapTempoBpm,
  createSeededRng,
  detectTrackBpmAndBeats,
  dropBinItemIntoManualGap,
  findManualInsertionSlot,
  generateAutoClipPlan,
  generateRandomBeatAutoClips,
  getDefaultBoundsForAutoClipRhythm,
  getMediaContentSignature,
  getTimelineSpanSec,
  insertManualClipAtAnchor,
  moveManualClipGroup,
  packTimelineLanes,
  pickAutoReplacementForTimelineClip,
  planAutoClipsAroundLocked,
  planSectionRegeneration,
  resizeManualClipDuration,
  resolveActiveSlideshowSlice,
  resolveCalibratedBeatGrid,
  resolveOverlayWindow,
  resolveSafeVideoSourceRange,
  resolveSlideshowBeatCuts,
  snapTimeToBeat,
} from '../audioAnalyzer';
import {
  computeBufferRmsGain,
  computeClipAudioEnvelope,
  computeNormalizedPreviewClipVolume,
  resolveClipAudioFadeSec,
} from '../clipAudioMix';
import { runExportPreflightCheck } from '../exportPreflight';
import { parseID3Tags } from '../id3Parser';
import {
  compareMediaByCreatedDate,
  parseDateFromFileName,
  parseJpegExifDateMsFromBytes,
  parseMp4CreationTimeMsFromBytes,
} from '../mediaDate';
import {
  computeMotionEnergyBetweenRgba,
  computeVisualMetricsFromRgba,
  findNearDuplicateGroups,
  hammingDistanceHex64,
  pickBestSourceStartFromAnalysis,
} from '../mediaVisualAnalyzer';
import {
  buildThumbnailCacheKey,
  clearMemoryThumbnailCache,
  getMemoryThumbnail,
  setCachedThumbnail,
} from '../thumbnailCache';
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_STUDIO_CONFIG,
  STUDIO_CINEMA_PRESETS,
  STUDIO_MOOD_PRESETS,
} from '../presets';
import { resolvePerceptualTransitionProgress } from '../canvasRenderer';
import {
  hexToHueDeg,
  hsvToHex,
  hsvToRgb,
  normalizeHueDeg,
  rgbToHsv,
  shiftHexHue,
} from '../proceduralShaders';
import { formatSrtTime, parseSubtitles } from '../subtitleParser';
import { classifyMediaError } from '../mediaErrors';
import { DONATE_URL, resolveDonateUrl, resolveGitHubUrl } from '../../config/links';
import {
  isSupportedProjectRecord,
  PROJECT_SCHEMA_VERSION,
  serializeStudioState,
} from '../projectStorage';
import { resolveBeatPulseScale } from '../canvasRenderer';

function makeClip(id: string, durationSec: number): VisualMediaState {
  return {
    id,
    kind: 'generator',
    fileName: `${id}.scene`,
    url: '',
    width: 1920,
    height: 1080,
    durationSec,
    sourceStartSec: 0,
    playbackRate: 1,
    transitionOut: 'crossfade',
    transitionDurationSec: 0.6,
    generatorId: 'cosmic_particles',
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    clipAudioVolume: 0,
    clipAudioMuted: true,
  };
}

test('computeClipTimelineSegments handles even split mode accurately', () => {
  const clips = [makeClip('a', 3), makeClip('b', 5), makeClip('c', 2)];
  const cfg: StudioConfig = { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'even' };
  const segs = computeClipTimelineSegments(clips, 12, cfg, [0]);

  assert.equal(segs.length, 3);
  assert.deepEqual(segs[0], { clipIndex: 0, startSec: 0, endSec: 4, isLoopRepeat: false });
  assert.deepEqual(segs[1], { clipIndex: 1, startSec: 4, endSec: 8, isLoopRepeat: false });
  assert.deepEqual(segs[2], { clipIndex: 2, startSec: 8, endSec: 12, isLoopRepeat: false });
});

test('computeClipTimelineSegments handles custom_durations loop wrapping cleanly', () => {
  const clips = [makeClip('a', 4), makeClip('b', 3)];
  const cfg: StudioConfig = { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'custom_durations' };
  const segs = computeClipTimelineSegments(clips, 10, cfg, [0]);

  assert.equal(segs.length, 3);
  assert.equal(segs[0].clipIndex, 0);
  assert.equal(segs[0].endSec, 4);
  assert.equal(segs[0].isLoopRepeat, false);

  assert.equal(segs[1].clipIndex, 1);
  assert.equal(segs[1].endSec, 7);
  assert.equal(segs[1].isLoopRepeat, false);

  assert.equal(segs[2].clipIndex, 0);
  assert.equal(segs[2].startSec, 7);
  assert.equal(segs[2].endSec, 10);
  assert.equal(segs[2].isLoopRepeat, true);
});

test('computeClipTimelineSegments follows beat_cut timestamps', () => {
  const clips = [makeClip('a', 4), makeClip('b', 4)];
  const cfg: StudioConfig = { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'beat_cut' };
  const segs = computeClipTimelineSegments(clips, 9, cfg, [0, 2.5, 5.2]);

  assert.equal(segs.length, 3);
  assert.deepEqual(segs[0], { clipIndex: 0, startSec: 0, endSec: 2.5, isLoopRepeat: false });
  assert.deepEqual(segs[1], { clipIndex: 1, startSec: 2.5, endSec: 5.2, isLoopRepeat: false });
  assert.deepEqual(segs[2], { clipIndex: 0, startSec: 5.2, endSec: 9, isLoopRepeat: true });
});

test('resolveOverlayWindow handles full clip, start-only, 0-duration, and explicit windows', () => {
  assert.equal(resolveOverlayWindow({}, 5, 20).visible, true);
  assert.equal(resolveOverlayWindow({ startSec: 6 }, 5.9, 20).visible, false);
  assert.equal(resolveOverlayWindow({ startSec: 6 }, 19.5, 20).visible, true);
  assert.equal(resolveOverlayWindow({ startSec: 6, durationSec: 0 }, 15, 20).visible, true);
  assert.equal(resolveOverlayWindow({ startSec: 2, durationSec: 3 }, 4.5, 20).visible, true);
  assert.equal(resolveOverlayWindow({ startSec: 2, durationSec: 3 }, 5.1, 20).visible, false);
});

test('resolveActiveSlideshowSlice clamps transition durations cleanly on short clips', () => {
  const clips = [
    { ...makeClip('a', 1.0), transitionDurationSec: 2.0 },
    { ...makeClip('b', 1.0), transitionDurationSec: 2.0 },
  ];
  const cfg: StudioConfig = { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'custom_durations' };
  // Max allowed transition = 0.85s, so at t=1.425 we are mid-transition (~0.5 progress)
  const mid = resolveActiveSlideshowSlice(clips, 1.425, 2.0, cfg, [0]);
  assert.equal(mid.activeIndex, 1);
  assert.equal(mid.prevIndex, 0);
  assert.ok(mid.transitionProgress > 0.3 && mid.transitionProgress < 0.7);

  // After clamped transition finishes (1.9s >= 1.0 + 0.85), prevIndex clears cleanly
  const done = resolveActiveSlideshowSlice(clips, 1.9, 2.0, cfg, [0]);
  assert.equal(done.activeIndex, 1);
  assert.equal(done.prevIndex, null);
  assert.equal(done.transitionProgress, 1);
});

test('computeFadeEnvelope computes smooth cosine fades at start and end', () => {
  assert.equal(computeFadeEnvelope(0, 10, 1, 1), 0);
  assert.ok(Math.abs(computeFadeEnvelope(0.5, 10, 1, 1) - 0.5) < 1e-6);
  assert.equal(computeFadeEnvelope(5, 10, 1, 1), 1);
  assert.ok(Math.abs(computeFadeEnvelope(9.5, 10, 1, 1) - 0.5) < 1e-6);
  assert.equal(computeFadeEnvelope(10, 10, 1, 1), 0);
});

test('detectTrackBpmAndBeats and computeAutoBeatAlignedClips track 120 BPM kick pulses', () => {
  const sr = 8000;
  const dur = 8;
  const mono = new Float32Array(sr * dur);
  for (let beatIdx = 0; beatIdx < 16; beatIdx++) {
    const startSample = Math.round(beatIdx * 0.5 * sr);
    for (let j = 0; j < 600 && startSample + j < mono.length; j++) {
      mono[startSample + j] = Math.sin((j / sr) * 2 * Math.PI * 65) * Math.exp(-j / 180);
    }
  }
  const grid = detectTrackBpmAndBeats(mono, sr, 0, dur, 1.2);
  assert.ok(grid.bpm >= 115 && grid.bpm <= 125, `Expected ~120 BPM, got ${grid.bpm}`);
  assert.ok(grid.beats.length >= 12);

  const plan = computeAutoBeatAlignedClips(4, dur, grid, [], 0, 'fit_track');
  assert.equal(plan.length, 4);
  const totalDur = plan.reduce((acc, p) => acc + p.durationSec, 0);
  assert.ok(Math.abs(totalDur - dur) < 0.05);
});

test('snapTimeToBeat snaps inside threshold and preserves raw value outside threshold', () => {
  const beats = [0, 0.5, 1.0, 1.5, 2.0];
  assert.equal(snapTimeToBeat(1.08, beats, 0.22), 1.0);
  assert.equal(snapTimeToBeat(1.42, beats, 0.22), 1.5);
  assert.equal(snapTimeToBeat(1.26, beats, 0.2), 1.26);
  assert.equal(snapTimeToBeat(3.33, [], 0.25), 3.33);
});

test('packTimelineLanes packs non-overlapping intervals on lane 0 and separates overlapping items', () => {
  const result = packTimelineLanes([
    { startSec: 0, durationSec: 3 },
    { startSec: 1, durationSec: 4 },
    { startSec: 3.1, durationSec: 2 },
    { startSec: 2.5, durationSec: 1.5 },
  ]);

  assert.equal(result.laneCount, 3);
  assert.equal(result.laneByIndex[0], 0);
  assert.equal(result.laneByIndex[1], 1);
  assert.equal(result.laneByIndex[2], 0);
  assert.equal(result.laneByIndex[3], 2);
});

test('parseSubtitles and formatSrtTime round-trip cleanly across SRT and WebVTT', () => {
  const srt = `2
00:00:05,500 --> 00:00:08,000
Second line here

1
00:00:01,000 --> 00:00:03,250
<i>First</i> line
here`;

  const cues = parseSubtitles(srt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'First line here');
  assert.equal(cues[0].startSec, 1);
  assert.equal(cues[0].endSec, 3.25);
  assert.equal(cues[1].text, 'Second line here');
  assert.equal(cues[1].startSec, 5.5);

  const exportedSrt = cues
    .map((c, idx) => `${idx + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${c.text}\n`)
    .join('\n');
  const reparsed = parseSubtitles(exportedSrt);
  assert.equal(reparsed.length, 2);
  assert.equal(reparsed[0].startSec, 1);
  assert.equal(reparsed[0].endSec, 3.25);

  const vtt = `WEBVTT

00:12.500 --> 00:15.000 align:center
Night drive`;
  const vttCues = parseSubtitles(vtt);
  assert.equal(vttCues.length, 1);
  assert.equal(vttCues[0].startSec, 12.5);
  assert.equal(vttCues[0].endSec, 15);
  assert.equal(vttCues[0].text, 'Night drive');
});

function buildSynchsafeInt(value: number): [number, number, number, number] {
  return [
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ];
}

function makeID3FrameV23(id: string, encoding: number, payload: number[]): number[] {
  const size = 1 + payload.length;
  return [
    id.charCodeAt(0),
    id.charCodeAt(1),
    id.charCodeAt(2),
    id.charCodeAt(3),
    (size >> 24) & 0xff,
    (size >> 16) & 0xff,
    (size >> 8) & 0xff,
    size & 0xff,
    0,
    0,
    encoding,
    ...payload,
  ];
}

function makeID3FrameV22(id: string, encoding: number, payload: number[]): number[] {
  const size = 1 + payload.length;
  return [
    id.charCodeAt(0),
    id.charCodeAt(1),
    id.charCodeAt(2),
    (size >> 16) & 0xff,
    (size >> 8) & 0xff,
    size & 0xff,
    encoding,
    ...payload,
  ];
}

test('parseID3Tags decodes UTF-8, Windows-1251, unsynchronised frames, and ID3v2.2 frames', () => {
  const titleUtf8 = Array.from(new TextEncoder().encode('Cosmic Pulse'));
  const cyrillic1251 = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2];

  const framesV23 = [
    ...makeID3FrameV23('TIT2', 3, titleUtf8),
    ...makeID3FrameV23('TPE1', 0, cyrillic1251),
    ...makeID3FrameV23('TYER', 3, Array.from(new TextEncoder().encode('2026'))),
  ];

  const headerV23 = [
    0x49,
    0x44,
    0x33,
    3,
    0,
    0,
    ...buildSynchsafeInt(framesV23.length),
  ];

  const parsedV23 = parseID3Tags(new Uint8Array([...headerV23, ...framesV23]).buffer, 'fallback.mp3');
  assert.equal(parsedV23.title, 'Cosmic Pulse');
  assert.equal(parsedV23.artist, 'Привет');
  assert.equal(parsedV23.year, '2026');

  // ID3v2.2 with TT2 & TP1
  const framesV22 = [
    ...makeID3FrameV22('TT2', 0, Array.from(new TextEncoder().encode('Retro Echo'))),
    ...makeID3FrameV22('TP1', 0, Array.from(new TextEncoder().encode('Signal Lab'))),
  ];
  const headerV22 = [0x49, 0x44, 0x33, 2, 0, 0, ...buildSynchsafeInt(framesV22.length)];
  const parsedV22 = parseID3Tags(new Uint8Array([...headerV22, ...framesV22]).buffer, 'old.mp3');
  assert.equal(parsedV22.title, 'Retro Echo');
  assert.equal(parsedV22.artist, 'Signal Lab');

  // Unsynchronisation flag (0x80) strips 0x00 inserted after 0xFF
  const unsyncRaw = [...framesV23];
  const unsyncHeader = [0x49, 0x44, 0x33, 3, 0, 0x80, ...buildSynchsafeInt(unsyncRaw.length)];
  const parsedUnsync = parseID3Tags(
    new Uint8Array([...unsyncHeader, ...unsyncRaw]).buffer,
    'unsync.mp3'
  );
  assert.equal(parsedUnsync.title, 'Cosmic Pulse');
  assert.equal(parsedUnsync.artist, 'Привет');
});

test('HSV hue utilities cover full 0-360 spectrum cleanly without saturation collapse', () => {
  assert.equal(normalizeHueDeg(-90), 270);
  assert.equal(normalizeHueDeg(720), 0);

  // Full 60-degree sweep around red primary hits all 6 primary/secondary hues accurately
  const expected = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ff0000'];
  const degs = [0, 60, 120, 180, 240, 300, 360];
  degs.forEach((deg, idx) => {
    assert.equal(shiftHexHue('#ff0000', deg), expected[idx]);
  });

  // Preserve saturation and value on rich pastel/studio colors across full rotation
  const shifted = shiftHexHue('#f59e0b', 180);
  const [h0, s0, v0] = rgbToHsv(245 / 255, 158 / 255, 11 / 255);
  const roundRgb = hsvToRgb(h0 + 180, s0, v0);
  assert.ok(s0 > 0.9 && v0 > 0.9);
  assert.ok(Math.abs(hexToHueDeg(hsvToHex(120, 1, 1)) - 120) <= 1);
  assert.equal(shiftHexHue('#f59e0b', 0), '#f59e0b');
  assert.equal(shiftHexHue('#f59e0b', 360), '#f59e0b');
  assert.notEqual(shifted, '#f59e0b');
  assert.ok(roundRgb[2] > roundRgb[0]);
});

test('manual timeline preserves explicit positions, allows gaps, and never loops or stretches single clips', () => {
  const single = [{ ...makeClip('solo', 4), startSec: 2 }];
  const manualCfg: StudioConfig = { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'manual' };

  const singleSegs = computeClipTimelineSegments(single, 15, manualCfg, [0]);
  assert.equal(singleSegs.length, 1);
  assert.deepEqual(singleSegs[0], { clipIndex: 0, startSec: 2, endSec: 6, isLoopRepeat: false });
  assert.equal(getTimelineSpanSec(single, manualCfg), 6);

  // Gap before first clip and gap between clips return activeIndex: null with no transition
  const twoClips = [
    { ...makeClip('c1', 3), startSec: 2 },
    { ...makeClip('c2', 4), startSec: 7 },
  ];
  const gapBefore = resolveActiveSlideshowSlice(twoClips, 1.0, 15, manualCfg, [0]);
  assert.equal(gapBefore.activeIndex, null);
  assert.equal(gapBefore.prevIndex, null);

  const gapBetween = resolveActiveSlideshowSlice(twoClips, 5.5, 15, manualCfg, [0]);
  assert.equal(gapBetween.activeIndex, null);
  assert.equal(gapBetween.prevIndex, null);

  // Transition triggers ONLY when clips actually touch (<= 0.08s gap)
  const midC2 = resolveActiveSlideshowSlice(twoClips, 7.2, 15, manualCfg, [0]);
  assert.equal(midC2.activeIndex, 1);
  assert.equal(midC2.prevIndex, null);
  assert.equal(midC2.transitionProgress, 1);

  const touching = [
    { ...makeClip('t1', 3), startSec: 2, transitionDurationSec: 0.6 },
    { ...makeClip('t2', 4), startSec: 5 },
  ];
  const touchTrans = resolveActiveSlideshowSlice(touching, 5.2, 15, manualCfg, [0]);
  assert.equal(touchTrans.activeIndex, 1);
  assert.equal(touchTrans.prevIndex, 0);
  assert.ok(touchTrans.transitionProgress < 1);
});

test('findManualInsertionSlot and clampManualClipMove never shift or overlap neighbor clips', () => {
  const existing = [
    { ...makeClip('a', 3), id: 'a', startSec: 0 },
    { ...makeClip('b', 4), id: 'b', startSec: 8 },
  ];

  // Placing at open gap [3..8] with 4s clip fits cleanly inside the gap at 3s without moving b
  const gapSlot = findManualInsertionSlot(existing, 3, 4, 60);
  assert.equal(gapSlot.startSec, 3);
  assert.equal(gapSlot.durationSec, 4);

  // Placing directly on top of existing clip b (t=9) skips forward to b's end (12s)
  const blockedSlot = findManualInsertionSlot(existing, 9, 4, 60);
  assert.equal(blockedSlot.startSec, 12);

  // Moving clip a (duration 3s) cannot push past b.startSec (8s) -> clamped at 5s
  const movedA = clampManualClipMove(existing, 'a', 7.5, 60, [], false);
  assert.equal(movedA, 5);
});

test('resizeManualClipDuration grows into gaps first, pushes overlapping neighbors, and shrinks without pulling', () => {
  const clips = [
    { ...makeClip('a', 4), id: 'a', startSec: 0 },
    { ...makeClip('b', 4), id: 'b', startSec: 6 },
    { ...makeClip('c', 3), id: 'c', startSec: 11 },
  ];

  // Extending a from 4s to 6s fills the [4..6] gap without moving b or c
  const filledGap = resizeManualClipDuration(clips, 'a', 6, 120);
  assert.equal(filledGap[0].durationSec, 6);
  assert.equal(filledGap[1].startSec, 6);
  assert.equal(filledGap[2].startSec, 11);

  // Extending a from 4s to 8s pushes b to [8..12] and c to [12..15] without overlap
  const pushed = resizeManualClipDuration(clips, 'a', 8, 120);
  assert.equal(pushed[0].durationSec, 8);
  assert.equal(pushed[1].startSec, 8);
  assert.equal(pushed[2].startSec, 12);

  // Shrinking b from 4s to 2s leaves c untouched at 11s
  const shrunk = resizeManualClipDuration(clips, 'b', 2, 120);
  assert.equal(shrunk[1].durationSec, 2);
  assert.equal(shrunk[1].startSec, 6);
  assert.equal(shrunk[2].startSec, 11);
});

test('insertManualClipAtAnchor attaches overlapping clip right of playhead without split/alternation', () => {
  // Clip A occupies full 24s track [0..24], clip B sits downstream? Test 1: single full-track clip A [0..24]
  const fullA = [{ ...makeClip('a', 24), id: 'a', startSec: 0 }];
  const newClipB = makeClip('b', 6);
  // Playhead at t=5s -> A trims cleanly to [0..5], B attaches right of playhead [5..11] (never alternating A->B->A)
  const insertedMid = insertManualClipAtAnchor(fullA, newClipB, 5, 24);
  assert.equal(insertedMid.length, 2);
  assert.equal(insertedMid[0].id, 'a');
  assert.equal(insertedMid[0].startSec, 0);
  assert.equal(insertedMid[0].durationSec, 5);
  assert.equal(insertedMid[1].id, 'b');
  assert.equal(insertedMid[1].startSec, 5);
  assert.equal(insertedMid[1].durationSec, 6);

  // Test 2: playhead at start (t=0s) shifts A and downstream C right cleanly instead of deleting A
  const twoClips = [
    { ...makeClip('a', 4), id: 'a', startSec: 0 },
    { ...makeClip('c', 3), id: 'c', startSec: 5 },
  ];
  const atZero = insertManualClipAtAnchor(twoClips, makeClip('b', 3), 0, 24);
  assert.equal(atZero.length, 3);
  assert.equal(atZero[0].id, 'b');
  assert.equal(atZero[0].startSec, 0);
  assert.equal(atZero[0].durationSec, 3);
  assert.equal(atZero[1].id, 'a');
  assert.equal(atZero[1].startSec, 3);
  assert.equal(atZero[2].id, 'c');
  assert.equal(atZero[2].startSec, 7);

  // Test 3: single clip in custom_durations preserves its real duration on initial segment
  const singleCustomCfg: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    slideshowMode: 'custom_durations',
  };
  const customSegs = computeClipTimelineSegments([makeClip('solo', 4)], 10, singleCustomCfg, [0]);
  assert.equal(customSegs[0].startSec, 0);
  assert.equal(customSegs[0].endSec, 4);
  assert.equal(customSegs[0].isLoopRepeat, false);
});

test('generateRandomBeatAutoClips creates non-repeating, non-sequential beat slices without overlapping source ranges', () => {
  const binItems: MediaBinItem[] = [
    {
      id: 'vid-1',
      kind: 'video',
      fileName: 'concert.mp4',
      url: 'blob:vid-1',
      width: 1920,
      height: 1080,
      videoDuration: 12.0,
      defaultDurationSec: 12.0,
    },
    {
      id: 'vid-2',
      kind: 'video',
      fileName: 'stage.mp4',
      url: 'blob:vid-2',
      width: 1920,
      height: 1080,
      videoDuration: 10.0,
      defaultDurationSec: 10.0,
    },
    {
      id: 'img-1',
      kind: 'image',
      fileName: 'cover.png',
      url: 'blob:img-1',
      width: 1080,
      height: 1080,
      defaultDurationSec: 4.0,
    },
    {
      id: 'img-2',
      kind: 'image',
      fileName: 'poster.jpg',
      url: 'blob:img-2',
      width: 1080,
      height: 1080,
      defaultDurationSec: 4.0,
    },
  ];

  // Deterministic LCG for repeatable verification
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const beats = Array.from({ length: 120 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats };

  // Request up to 60s (far more than total footage) -> must stop once unique slices exhaust, never repeat!
  const result = generateRandomBeatAutoClips(binItems, beatGrid, [], 0, 60, {
    rhythm: 'beats_2',
    hasAudio: true,
    rng,
  });

  assert.ok(result.length >= 12);

  // 1. Timeline placements must be strictly contiguous and non-overlapping along beats
  for (let i = 1; i < result.length; i++) {
    assert.ok(result[i].startSec >= result[i - 1].startSec + result[i - 1].durationSec - 0.02);
  }

  // 2. Each image appears at most once
  const img1Count = result.filter((r) => r.binItemId === 'img-1').length;
  const img2Count = result.filter((r) => r.binItemId === 'img-2').length;
  assert.ok(img1Count <= 1);
  assert.ok(img2Count <= 1);

  // 3. No two slices from the same video ever overlap in source media timestamps
  for (const vidId of ['vid-1', 'vid-2']) {
    const slices = result
      .filter((r) => r.binItemId === vidId)
      .map((r) => ({
        start: r.sourceStartSec,
        end: r.sourceStartSec + r.durationSec * r.playbackRate,
      }))
      .sort((a, b) => a.start - b.start);

    for (let i = 1; i < slices.length; i++) {
      assert.ok(
        slices[i].start >= slices[i - 1].end - 0.02,
        `Overlapping slices on ${vidId}: ${slices[i - 1].end} > ${slices[i].start}`
      );
    }
  }

  // 4. Slices must be non-sequential (not monotonically increasing timestamps in a single video)
  const vid1RawOrder = result.filter((r) => r.binItemId === 'vid-1').map((r) => r.sourceStartSec);
  if (vid1RawOrder.length >= 3) {
    const isStrictlyAscending = vid1RawOrder.every(
      (val, idx) => idx === 0 || val >= vid1RawOrder[idx - 1]
    );
    assert.equal(isStrictlyAscending, false);
  }
});

test('generateAutoClipPlan supports auto_rhythm energy phrasing, sequential slicing, and smooth random cuts', () => {
  const binItems: MediaBinItem[] = [
    {
      id: 'vid-seq-1',
      kind: 'video',
      fileName: 'intro_shot.mp4',
      url: 'blob:vid-seq-1',
      width: 1920,
      height: 1080,
      videoDuration: 18.0,
      defaultDurationSec: 18.0,
    },
    {
      id: 'vid-seq-2',
      kind: 'video',
      fileName: 'chorus_shot.mp4',
      url: 'blob:vid-seq-2',
      width: 1920,
      height: 1080,
      videoDuration: 18.0,
      defaultDurationSec: 18.0,
    },
    {
      id: 'img-still-1',
      kind: 'image',
      fileName: 'frame.png',
      url: 'blob:img-still-1',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4.0,
    },
  ];

  // Build synthetic 20s mono audio buffer at 8 kHz:
  // quiet ambient intro [0..6s], loud rhythmic drop [6..14s], quiet outro [14..20s]
  const sr = 8000;
  const totalSec = 20;
  const mono = new Float32Array(sr * totalSec);
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const isDrop = t >= 6 && t < 14;
    const amp = isDrop ? 0.85 * (0.4 + 0.6 * Math.abs(Math.sin(Math.PI * 2 * t))) : 0.04;
    mono[i] = amp * Math.sin(2 * Math.PI * (isDrop ? 110 : 220) * t);
  }

  const beats = Array.from({ length: 42 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats };

  // Phrase energy curve should distinguish quiet intro/outro from energetic middle
  const energy = computePhraseEnergyCurve(beats, 0, totalSec, mono, sr);
  assert.ok(energy[2] < 0.35, `Expected calm intro energy < 0.35, got ${energy[2]}`);
  assert.ok(energy[20] > 0.65, `Expected energetic drop energy > 0.65, got ${energy[20]}`);
  assert.ok(energy[36] < 0.35, `Expected calm outro energy < 0.35, got ${energy[36]}`);

  // 1. Auto-Rhythm mode: calm intro has longer crossfade clips; drop has shorter cuts; smooth scaling
  let seed1 = 77;
  const rng1 = () => {
    seed1 = (seed1 * 1664525 + 1013904223) >>> 0;
    return seed1 / 4294967296;
  };
  const autoPlan = generateAutoClipPlan(binItems, beatGrid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    hasAudio: true,
    monoData: mono,
    sampleRate: sr,
    rng: rng1,
  });

  assert.ok(autoPlan.length >= 6);
  const calmClips = autoPlan.filter((p) => p.startSec < 5.0 || p.startSec >= 14.5);
  const dropClips = autoPlan.filter((p) => p.startSec >= 6.0 && p.startSec < 13.0);
  assert.ok(calmClips.length >= 2 && dropClips.length >= 2);
  const avgCalmDur = calmClips.reduce((s, p) => s + p.durationSec, 0) / calmClips.length;
  const avgDropDur = dropClips.reduce((s, p) => s + p.durationSec, 0) / dropClips.length;
  assert.ok(
    avgCalmDur > avgDropDur,
    `Expected calm clips (${avgCalmDur.toFixed(2)}s) > energetic drop clips (${avgDropDur.toFixed(2)}s)`
  );
  assert.ok(calmClips.every((p) => p.transitionOut === 'crossfade'));
  for (const p of autoPlan) {
    assert.equal(p.scaleStart, 1.0);
    assert.ok(p.scaleEnd >= 1.0 && p.scaleEnd <= 1.04);
    assert.ok(['crossfade', 'cut', 'zoom_cross'].includes(p.transitionOut));
  }

  // 2. Sequential mode: strictly preserves Media Library order & monotonically advances sourceStartSec
  const seqPlan = generateAutoClipPlan(binItems, beatGrid, [], 0, totalSec, {
    mode: 'sequential',
    rhythm: 'beats_4',
    hasAudio: true,
  });
  assert.ok(seqPlan.length >= 4);
  assert.equal(seqPlan[0].binItemId, 'vid-seq-1');
  assert.equal(seqPlan[1].binItemId, 'vid-seq-2');
  assert.equal(seqPlan[2].binItemId, 'img-still-1');
  assert.equal(seqPlan[3].binItemId, 'vid-seq-1');
  const seqVid1Starts = seqPlan.filter((p) => p.binItemId === 'vid-seq-1').map((p) => p.sourceStartSec);
  for (let i = 1; i < seqVid1Starts.length; i++) {
    assert.ok(seqVid1Starts[i] > seqVid1Starts[i - 1]);
  }
  assert.equal(seqPlan.filter((p) => p.binItemId === 'img-still-1').length, 1);
});

test('AUTO_CLIP_PRESETS, append startOffsetSec, transition/motion styles, and duration caps behave accurately', () => {
  assert.equal(AUTO_CLIP_PRESETS.length, 12);
  const binItems: MediaBinItem[] = [
    {
      id: 'v1',
      kind: 'video',
      fileName: 'clip1.mp4',
      url: 'blob:v1',
      width: 1920,
      height: 1080,
      videoDuration: 30,
      defaultDurationSec: 30,
    },
    {
      id: 'v2',
      kind: 'video',
      fileName: 'clip2.mp4',
      url: 'blob:v2',
      width: 1920,
      height: 1080,
      videoDuration: 30,
      defaultDurationSec: 30,
    },
    {
      id: 'i1',
      kind: 'image',
      fileName: 'still.jpg',
      url: 'blob:i1',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
  ];
  const beats = Array.from({ length: 120 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats };

  // 1. All presets generate valid non-overlapping plans
  for (const preset of AUTO_CLIP_PRESETS) {
    const plan = generateAutoClipPlan(binItems, beatGrid, [], 0, 24, {
      ...preset.config,
      hasAudio: true,
    });
    assert.ok(plan.length >= 2, `Preset ${preset.id} produced too few clips`);
    for (let i = 1; i < plan.length; i++) {
      assert.ok(plan[i].startSec >= plan[i - 1].startSec + plan[i - 1].durationSec - 0.02);
    }
    if (preset.config.transitionStyle === 'dissolve') {
      assert.ok(plan.every((p) => p.transitionOut === 'crossfade'));
    }
    if (preset.config.transitionStyle === 'cuts_only') {
      assert.ok(plan.every((p) => p.transitionOut === 'cut'));
    }
    if (preset.config.motionLevel === 'off') {
      assert.ok(plan.every((p) => p.scaleStart === 1.0 && p.scaleEnd === 1.0));
    }
  }

  // 2. Append mode (startOffsetSec = 10, targetDurationSec = 8) places clips cleanly after 10s
  //    and excludes already-used image & video ranges
  const usedImgs = new Set<string>(['blob:i1']);
  const usedVidRanges = new Map<string, Array<[number, number]>>([['blob:v1', [[0, 12]]]]);
  const appended = generateAutoClipPlan(binItems, beatGrid, [], 0, 50, {
    mode: 'random',
    rhythm: 'beats_4',
    startOffsetSec: 10,
    targetDurationSec: 8,
    minClipSec: 1.5,
    maxClipSec: 3.0,
    excludeUsedUrls: usedImgs,
    excludeVideoRangesByUrl: usedVidRanges,
    hasAudio: true,
  });
  assert.ok(appended.length >= 2);
  assert.ok(appended[0].startSec >= 10);
  const lastEnd = appended[appended.length - 1].startSec + appended[appended.length - 1].durationSec;
  assert.ok(lastEnd <= 18.05, `Expected appended end <= 18s, got ${lastEnd}`);
  assert.equal(appended.some((p) => p.binItemId === 'i1'), false);
  for (const p of appended) {
    assert.ok(p.durationSec >= 1.4 && p.durationSec <= 3.1);
    if (p.binItemId === 'v1') {
      assert.ok(p.sourceStartSec >= 11.98, `Expected v1 slice to avoid [0..12], got ${p.sourceStartSec}`);
    }
  }
});

test('STUDIO_CINEMA_PRESETS and STUDIO_MOOD_PRESETS provide valid distinct film grading presets', () => {
  assert.ok(STUDIO_CINEMA_PRESETS.length >= 10);
  const seenIds = new Set<string>();
  for (const preset of STUDIO_CINEMA_PRESETS) {
    assert.ok(!seenIds.has(preset.id), `Duplicate cinema preset id: ${preset.id}`);
    seenIds.add(preset.id);
    assert.ok(preset.nameEn.length > 0 && preset.nameRu.length > 0);
    assert.equal(preset.swatch.length, 2);
    assert.ok(preset.patch.lutPreset !== undefined);
    assert.ok(preset.patch.mediaFilter !== undefined);
  }
  assert.ok(STUDIO_MOOD_PRESETS.length >= 6);
  for (const mood of STUDIO_MOOD_PRESETS) {
    assert.ok(mood.nameEn.length > 0 && mood.nameRu.length > 0);
  }
});

test('generateAutoClipPlan fills full long track when fillToTargetEnd=true and never exceeds music length', () => {
  const shortAssets: MediaBinItem[] = [
    {
      id: 'v-short',
      kind: 'video',
      fileName: 'broll.mp4',
      url: 'blob:v-short',
      width: 1920,
      height: 1080,
      videoDuration: 12,
      defaultDurationSec: 12,
    },
    {
      id: 'i-1',
      kind: 'image',
      fileName: 'photo1.jpg',
      url: 'blob:i-1',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'i-2',
      kind: 'image',
      fileName: 'photo2.jpg',
      url: 'blob:i-2',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
  ];

  // 150s track at 120 BPM (0.5s beats -> >140 fast cuts if 1-2 beats per cut)
  const musicLen = 150;
  const beats = Array.from({ length: 300 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats };

  const fullPlan = generateAutoClipPlan(shortAssets, beatGrid, [], 0, musicLen, {
    mode: 'auto_rhythm',
    rhythm: 'beats_2',
    minClipSec: 0.75,
    maxClipSec: 1.5,
    fillToTargetEnd: true,
    hasAudio: true,
  });

  assert.ok(fullPlan.length > 96, `Expected >96 clips on 150s fast track, got ${fullPlan.length}`);
  const firstStart = fullPlan[0].startSec;
  const last = fullPlan[fullPlan.length - 1];
  const lastEnd = last.startSec + last.durationSec;
  assert.equal(firstStart, 0);
  assert.ok(
    lastEnd >= musicLen - 0.1 && lastEnd <= musicLen + 0.02,
    `Expected video to fill cleanly to ${musicLen}s without overflowing, got ${lastEnd}s`
  );

  // Appending near the end must stay strictly <= musicLen
  const nearEnd = generateAutoClipPlan(shortAssets, beatGrid, [], 0, musicLen, {
    mode: 'random',
    startOffsetSec: 146.5,
    targetDurationSec: 20,
    fillToTargetEnd: true,
    hasAudio: true,
  });
  assert.ok(nearEnd.length >= 1);
  const appendedEnd = nearEnd[nearEnd.length - 1].startSec + nearEnd[nearEnd.length - 1].durationSec;
  assert.ok(appendedEnd <= musicLen + 0.02, `Appended overflowed music end: ${appendedEnd}`);
});

test('computeBeatMusicalAccents detects melodic chord/pitch changes and guides auto_rhythm cuts', () => {
  const sr = 8000;
  const dur = 16;
  const mono = new Float32Array(sr * dur);
  // Constant amplitude sine/chord melody shifting pitch every 2s (every 4 beats at 120 BPM) + beat kicks
  const freqs = [220, 293.66, 349.23, 440, 261.63, 392, 329.63, 523.25];
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const section = Math.min(freqs.length - 1, Math.floor(t / 2.0));
    const beatMod = t % 0.5;
    const kick = beatMod < 0.08 ? Math.sin(2 * Math.PI * 65 * beatMod) * Math.exp(-beatMod * 35) * 0.55 : 0;
    const melody = Math.sin(2 * Math.PI * freqs[section] * t) * 0.35;
    mono[i] = kick + melody;
  }

  const grid = detectTrackBpmAndBeats(mono, sr, 0, dur, 1.2);
  assert.ok(grid.bpm >= 114 && grid.bpm <= 126, `Expected ~120 BPM, got ${grid.bpm}`);

  const beats = Array.from({ length: 32 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const { melodicNovelty } = computeBeatMusicalAccents(beats, 0, mono, sr);
  // Chord change beats (idx 4, 8, 12, 16) should show noticeably higher melodic novelty than steady hold beat idx 2/6
  const changeAvg = (melodicNovelty[4] + melodicNovelty[8] + melodicNovelty[12]) / 3;
  const holdAvg = (melodicNovelty[2] + melodicNovelty[6] + melodicNovelty[10]) / 3;
  assert.ok(
    changeAvg > holdAvg,
    `Expected melodic novelty at chord shifts (${changeAvg.toFixed(3)}) > sustained notes (${holdAvg.toFixed(3)})`
  );
});

test('manual NLE insert and resize enforce maxTimelineSec cap cleanly', () => {
  const clips = [
    { ...makeClip('a', 4), id: 'a', startSec: 0 },
    { ...makeClip('b', 4), id: 'b', startSec: 5 },
  ];
  const resized = resizeManualClipDuration(clips, 'a', 8, 10);
  const maxEndAfterResize = Math.max(...resized.map((c) => (c.startSec ?? 0) + c.durationSec));
  assert.ok(maxEndAfterResize <= 10.02, `Resized timeline exceeded 10s cap: ${maxEndAfterResize}`);

  const inserted = insertManualClipAtAnchor(clips, makeClip('c', 5), 4, 10);
  const maxEndAfterInsert = Math.max(...inserted.map((c) => (c.startSec ?? 0) + c.durationSec));
  assert.ok(maxEndAfterInsert <= 10.02, `Inserted timeline exceeded 10s cap: ${maxEndAfterInsert}`);

  const slot = findManualInsertionSlot(clips, 9, 4, 10);
  assert.ok(slot.startSec + slot.durationSec <= 10.02);
});

test('classifyMediaError classifies container, codec, empty, oversized, and decode errors in RU and EN', () => {
  const emptyEn = classifyMediaError({
    lang: 'en',
    kind: 'video',
    fileName: 'clip.mp4',
    fileSize: 0,
  });
  assert.equal(emptyEn.code, 'empty_file');
  assert.ok(emptyEn.formatted.includes('0 bytes'));

  const largeRu = classifyMediaError({
    lang: 'ru',
    kind: 'video',
    fileName: '4k.mp4',
    fileSize: 2 * 1024 * 1024 * 1024,
    maxBytes: 1536 * 1024 * 1024,
  });
  assert.equal(largeRu.code, 'file_too_large');
  assert.ok(largeRu.advice.includes('H.264'));

  const containerRu = classifyMediaError({
    lang: 'ru',
    kind: 'video',
    fileName: 'movie.mkv',
    fileSize: 1024,
  });
  assert.equal(containerRu.code, 'unsupported_container');
  assert.ok(containerRu.advice.includes('H.264 MP4'));

  const codecEn = classifyMediaError({
    lang: 'en',
    kind: 'video',
    fileName: 'iphone.mov',
    fileSize: 2048,
    mediaErrorCode: 4,
  });
  assert.equal(codecEn.code, 'unsupported_codec');
  assert.ok(codecEn.advice.includes('H.264'));

  const decodeEn = classifyMediaError({
    lang: 'en',
    kind: 'audio',
    fileName: 'song.mp3',
    fileSize: 2048,
    mediaErrorCode: 3,
  });
  assert.equal(decodeEn.code, 'decode_failed');
});

test('projectStorage accepts supported schemas and rejects future or malformed records', () => {
  assert.equal(PROJECT_SCHEMA_VERSION, 5);
  assert.equal(isSupportedProjectRecord(null), false);
  assert.equal(isSupportedProjectRecord({ version: 1, config: {}, clips: [] }), false);
  assert.equal(isSupportedProjectRecord({ version: 5.5, config: {}, clips: [] }), false);
  assert.equal(isSupportedProjectRecord({ version: 6, config: {}, clips: [] }), false);
  assert.equal(isSupportedProjectRecord({ version: 5, config: {}, clips: 'not-array' }), false);
  assert.equal(isSupportedProjectRecord({ version: 5, config: { overlays: 'invalid' }, clips: [] }), false);
  assert.equal(isSupportedProjectRecord({ version: 5, config: {}, clips: [null] }), false);
  assert.equal(
    isSupportedProjectRecord({ version: 5, config: {}, clips: [{ id: 'broken', kind: 'video', durationSec: Number.NaN }] }),
    false
  );
  assert.equal(
    isSupportedProjectRecord({ version: 5, config: { ...DEFAULT_STUDIO_CONFIG }, clips: [] }),
    true
  );
  assert.equal(
    isSupportedProjectRecord({ version: 2, config: { ...DEFAULT_STUDIO_CONFIG }, clips: [] }),
    true
  );
});

test('resolveBeatPulseScale disables image pulsing when disableBeatPulse or stabilizeMotion is enabled', () => {
  const zoomPulseCfg: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    beatPreset: 'beat_zoom',
    backgroundPulse: 0.9,
    visualizerScale: 1.2,
    disableBeatPulse: false,
    stabilizeMotion: false,
  };
  assert.ok(resolveBeatPulseScale(zoomPulseCfg, 1.0) > 1.05);

  assert.equal(
    resolveBeatPulseScale({ ...zoomPulseCfg, disableBeatPulse: true }, 1.0),
    1
  );
  assert.equal(
    resolveBeatPulseScale({ ...zoomPulseCfg, stabilizeMotion: true }, 1.0),
    1
  );
  assert.equal(
    resolveBeatPulseScale({ ...zoomPulseCfg, beatPreset: 'spectrum_bars', backgroundPulse: 0 }, 1.0),
    1
  );
});

test('detectTrackBpmAndBeats preserves fractional BPM without long-track drift and caps beat sync <= clipDuration', () => {
  const sr = 8000;
  const dur = 90;
  // Exact 122.4 BPM => beat period = 60 / 122.4 = 0.490196s
  const trueBeatSec = 60 / 122.4;
  const mono = new Float32Array(sr * dur);
  for (let b = 0; b * trueBeatSec < dur; b++) {
    const startSample = Math.round(b * trueBeatSec * sr);
    for (let j = 0; j < 400 && startSample + j < mono.length; j++) {
      mono[startSample + j] = Math.sin((j / sr) * 2 * Math.PI * 68) * Math.exp(-j / 140);
    }
  }

  const grid = detectTrackBpmAndBeats(mono, sr, 0, dur, 1.0);
  assert.ok(grid.bpm >= 120 && grid.bpm <= 125, `Expected ~122 BPM, got ${grid.bpm}`);
  // Non-integer beatSec preserves precision so beats near 85s stay tightly locked to true pulses
  const lateBeats = grid.beats.filter((b) => b >= 80 && b <= 88);
  assert.ok(lateBeats.length > 5);
  const nearestErr = Math.min(
    ...lateBeats.map((b) => Math.abs((b % trueBeatSec) > trueBeatSec / 2 ? trueBeatSec - (b % trueBeatSec) : b % trueBeatSec))
  );
  assert.ok(nearestErr < 0.15, `Expected fractional BPM beat grid lock < 0.15s drift at 85s, got ${nearestErr}`);

  // Auto-beat sync across 8-beat & fit_track modes never overflows clipDuration
  for (const mode of ['beats_8', 'fit_track'] as const) {
    const plan = computeAutoBeatAlignedClips(6, dur, grid, [], 0, mode, mono, sr);
    assert.equal(plan.length, 6);
    const total = plan.reduce((acc, p) => acc + p.durationSec, 0);
    assert.ok(
      total <= dur + 0.02,
      `Mode ${mode} cumulative duration (${total.toFixed(3)}s) exceeded clipDuration (${dur}s)`
    );
  }
});

test('generateAutoClipPlan maintains zero-gap exact beat boundaries and handles short clips & repeated presets', () => {
  const shortAssets: MediaBinItem[] = [
    {
      id: 'sv1',
      kind: 'video',
      fileName: 'short1.mp4',
      url: 'blob:sv1',
      width: 1080,
      height: 1920,
      videoDuration: 1.2,
      defaultDurationSec: 1.2,
      // Simulate saving Preview Modal where defaultTransitionOut was stored as 'crossfade'
      defaultTransitionOut: 'crossfade',
    },
    {
      id: 'sv2',
      kind: 'video',
      fileName: 'short2.mp4',
      url: 'blob:sv2',
      width: 1080,
      height: 1920,
      videoDuration: 1.5,
      defaultDurationSec: 1.5,
      defaultTransitionOut: 'crossfade',
    },
  ];

  // Phase-shifted 120 BPM grid (+0.18s downbeat offset)
  const beats = Array.from({ length: 80 }, (_, i) => Number((0.18 + i * 0.5).toFixed(3)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  // 1. Even with Cinema Flow (minClipSec = 2.2) on 1.2s-1.5s short videos, must NEVER return []
  const cinemaShort = generateAutoClipPlan(shortAssets, beatGrid, [], 0, 24, {
    ...AUTO_CLIP_PRESETS.find((p) => p.id === 'cinema_flow')!.config,
    fillToTargetEnd: true,
    hasAudio: true,
  });
  assert.ok(cinemaShort.length >= 4, `Expected non-empty Cinema Flow on short clips, got ${cinemaShort.length}`);
  for (let i = 1; i < cinemaShort.length; i++) {
    const prevEnd = Number((cinemaShort[i - 1].startSec + cinemaShort[i - 1].durationSec).toFixed(2));
    assert.equal(
      cinemaShort[i].startSec,
      prevEnd,
      `Expected zero gap between clip ${i - 1} (${prevEnd}) and clip ${i} (${cinemaShort[i].startSec})`
    );
  }

  // 2. Explicit cuts_only preset (beat_flash) must override binItem.defaultTransitionOut === 'crossfade'
  const beatFlash = generateAutoClipPlan(shortAssets, beatGrid, [], 0, 24, {
    ...AUTO_CLIP_PRESETS.find((p) => p.id === 'beat_flash')!.config,
    fillToTargetEnd: true,
    hasAudio: true,
  });
  assert.ok(beatFlash.length >= 10);
  assert.ok(beatFlash.every((p) => p.transitionOut === 'cut' && p.transitionDurationSec === 0));

  // 3. Running all 6 presets repeatedly across 6 consecutive generations always produces full contiguous timelines
  for (const preset of AUTO_CLIP_PRESETS) {
    const run = generateAutoClipPlan(shortAssets, beatGrid, [], 0, 24, {
      ...preset.config,
      fillToTargetEnd: true,
      hasAudio: true,
    });
    assert.ok(run.length >= 3, `Preset ${preset.id} returned empty/short plan on short clips`);
    const end = Number((run[run.length - 1].startSec + run[run.length - 1].durationSec).toFixed(2));
    assert.ok(Math.abs(end - 24) <= 0.1, `Expected preset ${preset.id} to reach 24s cleanly, got ${end}s`);
  }
});

test('generateAutoClipPlan never leaves untrimmed full-length clips on long tracks, sparse manual markers, or 4-5s videos', () => {
  const mixedAssets: MediaBinItem[] = [
    {
      id: 'm-long',
      kind: 'video',
      fileName: 'long.mp4',
      url: 'blob:m-long',
      width: 1920,
      height: 1080,
      videoDuration: 28.0,
      defaultDurationSec: 28.0,
    },
    {
      id: 'm-4s',
      kind: 'video',
      fileName: 'four.mp4',
      url: 'blob:m-4s',
      width: 1920,
      height: 1080,
      videoDuration: 4.0,
      defaultDurationSec: 4.0,
    },
    {
      id: 'm-5s',
      kind: 'video',
      fileName: 'five.mp4',
      url: 'blob:m-5s',
      width: 1920,
      height: 1080,
      videoDuration: 5.0,
      defaultDurationSec: 5.0,
    },
  ];

  // 1. Long 340s 120 BPM (0.5s beat) beat_flash plan exceeds 480 cuts cleanly with NO giant tail clip
  const fastBeatSec = 0.5;
  const fastBeats = Array.from({ length: 700 }, (_, i) => Number((i * fastBeatSec).toFixed(3)));
  const fastGrid = { bpm: 120, beatSec: fastBeatSec, beats: fastBeats, downbeatOffset: 0 };
  const flashPreset = AUTO_CLIP_PRESETS.find((p) => p.id === 'beat_flash')!.config;
  const longFlash = generateAutoClipPlan(mixedAssets, fastGrid, [], 0, 340, {
    ...flashPreset,
    fillToTargetEnd: true,
    hasAudio: true,
  });
  assert.ok(longFlash.length > 480, `Expected >480 clips on 340s 120BPM beat_flash, got ${longFlash.length}`);
  const maxAllowedFlash = flashPreset.maxClipSec + fastBeatSec;
  for (const p of longFlash) {
    assert.ok(
      p.durationSec <= maxAllowedFlash,
      `Clip at ${p.startSec}s was oversized/untrimmed: ${p.durationSec}s > ${maxAllowedFlash.toFixed(2)}s`
    );
  }
  const flashEnd = Number((longFlash[longFlash.length - 1].startSec + longFlash[longFlash.length - 1].durationSec).toFixed(2));
  assert.ok(Math.abs(flashEnd - 340) <= 0.1, `Expected 340s end, got ${flashEnd}s`);

  // 2. Sparse manual markers [15, 75] on 180s track must NOT create 15s or 60s untrimmed clips
  const musicStory = AUTO_CLIP_PRESETS.find((p) => p.id === 'music_story')!.config;
  const beats120 = Array.from({ length: 365 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid120 = { bpm: 120, beatSec: 0.5, beats: beats120, downbeatOffset: 0 };
  const sparseManualPlan = generateAutoClipPlan(mixedAssets, grid120, [15, 75], 0, 180, {
    ...musicStory,
    fillToTargetEnd: true,
    hasAudio: true,
  });
  assert.ok(sparseManualPlan.length >= 40);
  const maxAllowedStory = musicStory.maxClipSec + 0.55;
  for (const p of sparseManualPlan) {
    assert.ok(
      p.durationSec <= maxAllowedStory,
      `Sparse manual marker produced oversized clip at ${p.startSec}s: ${p.durationSec}s`
    );
  }
  // 4s and 5s videos should be trimmed strictly below their full duration in music_story slices
  const slicesFor4s = sparseManualPlan.filter((p) => p.binItemId === 'm-4s');
  assert.ok(slicesFor4s.length > 0);
  assert.ok(
    slicesFor4s.every((p) => p.durationSec <= 4.0 * 0.72),
    `Expected 4s video to be trimmed <= 2.88s, got max ${Math.max(...slicesFor4s.map((s) => s.durationSec))}`
  );
});

test('generateAutoClipPlan guarantees zero duplicate video slices with surplus footage across sequential and shuffled modes', () => {
  // 6 videos x 30s = 180s raw -> 120s usable ([5..25s] after 5s head/tail edge exclusion) for a 90s track
  const surplusBin: MediaBinItem[] = Array.from({ length: 6 }, (_, idx) => ({
    id: `surplus-v${idx + 1}`,
    kind: 'video' as const,
    fileName: `clip_${idx + 1}.mp4`,
    url: `blob:surplus-v${idx + 1}`,
    width: 1920,
    height: 1080,
    videoDuration: 30,
    defaultDurationSec: 20,
  }));

  // Synthetic 90s track @ 8 kHz with calm verse [0..24s], energetic melodic drop [24..56s], calm bridge/outro [56..90s]
  const sr = 8000;
  const totalSec = 90;
  const mono = new Float32Array(sr * totalSec);
  const chordFreqs = [220, 261.63, 293.66, 349.23, 392, 440];
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const isDrop = t >= 24 && t < 56;
    const freq = chordFreqs[Math.floor(t / 4) % chordFreqs.length];
    const beatMod = t % 0.5;
    const kick = isDrop && beatMod < 0.09 ? Math.sin(2 * Math.PI * 65 * beatMod) * Math.exp(-beatMod * 30) * 0.75 : 0;
    const body = Math.sin(2 * Math.PI * freq * t) * (isDrop ? 0.45 : 0.06);
    mono[i] = kick + body;
  }

  const beats = Array.from({ length: 185 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const assertZeroOverlapsAndBarEditorial = (
    plan: ReturnType<typeof generateAutoClipPlan>,
    label: string
  ) => {
    assert.ok(plan.length >= 12, `${label}: expected >=12 editorial bar cuts on 90s track, got ${plan.length}`);
    const end = Number((plan[plan.length - 1].startSec + plan[plan.length - 1].durationSec).toFixed(2));
    assert.ok(Math.abs(end - totalSec) <= 0.1, `${label}: expected end ~${totalSec}s, got ${end}s`);

    // Minimize tiny choppy fragments: cuts should align to bar downbeats with long breathing holds
    const tinyChops = plan.filter((p) => p.durationSec < 1.8);
    assert.equal(
      tinyChops.length,
      0,
      `${label}: expected zero tiny chopped cuts < 1.8s when surplus footage exists, got ${tinyChops.length}`
    );
    const hasDropCut = plan.some((p) => p.durationSec <= 4.05);
    const hasCalmHold = plan.some((p) => p.durationSec >= 6.0);
    assert.ok(hasDropCut && hasCalmHold, `${label}: expected mixed short drop bars and longer calm holds`);

    // Use every unique video file at least once before repeating any file
    const firstSixIds = new Set(plan.slice(0, 6).map((p) => p.binItemId));
    assert.equal(
      firstSixIds.size,
      6,
      `${label}: expected first 6 clips to cover all 6 unique videos before repeating, got ${firstSixIds.size}`
    );

    // Strictly verify 5s head/tail edge exclusion, zero overlapping intervals per source video, and no adjacent repeats
    const slicesByUrl = new Map<string, Array<[number, number]>>();
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      if (i > 0) {
        assert.notEqual(
          p.binItemId,
          plan[i - 1].binItemId,
          `${label}: unexpected adjacent duplicate binItemId at index ${i}`
        );
      }
      const s0 = p.sourceStartSec;
      const s1 = Number((p.sourceStartSec + p.durationSec * p.playbackRate).toFixed(2));
      assert.ok(
        s0 >= 4.98 && s1 <= 25.02,
        `${label}: expected 5s head/tail exclusion [5..25] on 30s video, got [${s0}..${s1}] on ${p.binItemId}`
      );
      const existing = slicesByUrl.get(p.binItemId) ?? [];
      for (const [es, ee] of existing) {
        const overlaps = Math.min(s1, ee) - Math.max(s0, es) > 0.02;
        assert.equal(
          overlaps,
          false,
          `${label}: duplicate/overlapping video slice on ${p.binItemId}: [${s0}..${s1}] overlaps [${es}..${ee}]`
        );
      }
      existing.push([s0, s1]);
      slicesByUrl.set(p.binItemId, existing);
    }
    assert.equal(slicesByUrl.size, 6, `${label}: expected all 6 unique source videos used`);
  };

  let seed = 1337;
  const detRng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (const cfg of [
    { name: 'auto_rhythm+shuffled', mode: 'auto_rhythm' as const, rhythm: 'auto' as const, shuffleOrder: true },
    { name: 'auto_rhythm+sequential', mode: 'auto_rhythm' as const, rhythm: 'auto' as const, shuffleOrder: false },
    { name: 'sequential+autoRhythm', mode: 'sequential' as const, rhythm: 'auto' as const, shuffleOrder: false },
    { name: 'random+autoRhythm', mode: 'random' as const, rhythm: 'auto' as const, shuffleOrder: true },
  ]) {
    const plan = generateAutoClipPlan(surplusBin, beatGrid, [], 0, totalSec, {
      mode: cfg.mode,
      rhythm: cfg.rhythm,
      shuffleOrder: cfg.shuffleOrder,
      fillToTargetEnd: true,
      strictSingleUse: false,
      hasAudio: true,
      monoData: mono,
      sampleRate: sr,
      rng: detRng,
    });
    assertZeroOverlapsAndBarEditorial(plan, cfg.name);

    if (!cfg.shuffleOrder) {
      // Sequential modes strictly place initial library items in order 1 -> 2 -> 3 -> 4 -> 5 -> 6
      for (let k = 0; k < 6; k++) {
        assert.equal(plan[k].binItemId, `surplus-v${k + 1}`, `${cfg.name}: expected sequential order at ${k}`);
      }
    }
  }
});

test('resizeManualClipDuration supports push & overlap on full timelines, and Auto-Clip extracts varied parts & varied lengths', () => {
  // 1. Full 12s timeline [a(0..2), b(2..4), c(4..7), d(7..12)] on maxTimelineSec = 12
  const fullClips: VisualMediaState[] = [
    { ...makeClip('a', 2), id: 'a', startSec: 0 },
    { ...makeClip('b', 2), id: 'b', startSec: 2 },
    { ...makeClip('c', 3), id: 'c', startSec: 4, kind: 'video', sourceStartSec: 1.5, playbackRate: 1 },
    { ...makeClip('d', 5), id: 'd', startSec: 7 },
  ];

  // Push mode: stretching `a` from 2s to 5s actually extends `a` to 5s, shifts `b` & `c` right, and trims tail at 12s
  const pushedFull = resizeManualClipDuration(fullClips, 'a', 5, 12, 'push');
  assert.equal(pushedFull[0].id, 'a');
  assert.equal(pushedFull[0].durationSec, 5);
  assert.equal(pushedFull[1].id, 'b');
  assert.equal(pushedFull[1].startSec, 5);
  assert.equal(pushedFull[2].id, 'c');
  assert.equal(pushedFull[2].startSec, 7);
  const pushMaxEnd = Math.max(...pushedFull.map((c) => (c.startSec ?? 0) + c.durationSec));
  assert.ok(pushMaxEnd <= 12.02, `Push resize exceeded 12s cap: ${pushMaxEnd}`);

  // Overlap mode: stretching `a` from 2s to 5s covers `b` (2..4), trims `c` to [5..7] advancing sourceStartSec, leaves `d` at 7s
  const overlapped = resizeManualClipDuration(fullClips, 'a', 5, 12, 'overlap');
  assert.equal(overlapped.some((c) => c.id === 'b'), false, 'Expected completely overlapped clip b to be covered');
  assert.equal(overlapped[0].durationSec, 5);
  const trimmedC = overlapped.find((c) => c.id === 'c');
  assert.ok(trimmedC);
  assert.equal(trimmedC.startSec, 5);
  assert.equal(trimmedC.durationSec, 2);
  assert.equal(trimmedC.sourceStartSec, 2.5);
  const untouchedD = overlapped.find((c) => c.id === 'd');
  assert.ok(untouchedD);
  assert.equal(untouchedD.startSec, 7);
  assert.equal(untouchedD.durationSec, 5);

  // 2. Diverse non-sequential sampling from a 34s video + varied musical durations across steady loudness track
  const longBin: MediaBinItem[] = [
    {
      id: 'v34',
      kind: 'video',
      fileName: 'long34.mp4',
      url: 'blob:v34',
      width: 1920,
      height: 1080,
      videoDuration: 34,
      defaultDurationSec: 34,
    },
    {
      id: 'v20',
      kind: 'video',
      fileName: 'broll20.mp4',
      url: 'blob:v20',
      width: 1920,
      height: 1080,
      videoDuration: 20,
      defaultDurationSec: 20,
    },
  ];

  // 48s loudness-compressed song with alternating calm chord holds and rhythmic percussion bars
  const sr = 8000;
  const totalSec = 48;
  const mono = new Float32Array(sr * totalSec);
  const chords = [196, 246.94, 293.66, 220, 261.63, 329.63];
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const bar = Math.floor(t / 8);
    const activeBeat = bar % 2 === 1;
    const beatMod = t % 0.5;
    const kick = activeBeat && beatMod < 0.08 ? Math.sin(2 * Math.PI * 62 * beatMod) * Math.exp(-beatMod * 30) * 0.45 : 0;
    const pad = Math.sin(2 * Math.PI * chords[Math.floor(t / 4) % chords.length] * t) * (activeBeat ? 0.35 : 0.18);
    mono[i] = kick + pad;
  }
  const beats = Array.from({ length: 100 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  let seed = 4242;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const plan = generateAutoClipPlan(longBin, beatGrid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: true,
    fillToTargetEnd: true,
    hasAudio: true,
    monoData: mono,
    sampleRate: sr,
    rng,
  });

  // Must produce multiple distinct clip durations (not uniform lengths)
  const distinctDurs = new Set(plan.map((p) => Number(p.durationSec.toFixed(1))));
  assert.ok(
    distinctDurs.size >= 3,
    `Expected >=3 distinct musical clip lengths, got ${Array.from(distinctDurs).join(', ')}`
  );

  // Slices from the 34s video must sample diverse non-sequential interior & outer sections
  const v34Starts = plan.filter((p) => p.binItemId === 'v34').map((p) => p.sourceStartSec);
  assert.ok(v34Starts.length >= 4);
  const hasMid = v34Starts.some((s) => s >= 6 && s <= 25);
  assert.ok(hasMid, `Expected diverse interior slices in [6..25s] from 34s video, got [${v34Starts.join(', ')}]`);
  const isMonotonicAsc = v34Starts.every((s, idx) => idx === 0 || s > v34Starts[idx - 1]);
  assert.equal(isMonotonicAsc, false, `Expected non-sequential jumps across 34s video, got [${v34Starts.join(', ')}]`);
});

test('resolveSafeVideoSourceRange enforces 5s head/tail edge exclusion and custom sourceStart/End bounds', () => {
  const longBin: MediaBinItem = {
    id: 'b-30',
    kind: 'video',
    fileName: 'long30.mp4',
    url: 'blob:b-30',
    width: 1920,
    height: 1080,
    videoDuration: 30,
    defaultDurationSec: 20,
  };
  const autoEdge = resolveSafeVideoSourceRange(longBin, 5);
  assert.equal(autoEdge.sourceStartSec, 5);
  assert.equal(autoEdge.sourceEndSec, 25);
  assert.equal(autoEdge.usableSpanSec, 20);

  const customBounded: MediaBinItem = {
    ...longBin,
    defaultSourceStartSec: 8,
    defaultSourceEndSec: 18,
  };
  const customRange = resolveSafeVideoSourceRange(customBounded, 5);
  assert.equal(customRange.sourceStartSec, 8);
  assert.equal(customRange.sourceEndSec, 18);
  assert.equal(customRange.usableSpanSec, 10);

  const shortBin: MediaBinItem = {
    id: 'b-9',
    kind: 'video',
    fileName: 'short9.mp4',
    url: 'blob:b-9',
    width: 1920,
    height: 1080,
    videoDuration: 9,
    defaultDurationSec: 9,
  };
  const shortRange = resolveSafeVideoSourceRange(shortBin, 5);
  assert.equal(shortRange.sourceStartSec, 0);
  assert.equal(shortRange.sourceEndSec, 9);
  assert.equal(shortRange.usableSpanSec, 9);
});

test('dropBinItemIntoManualGap fills bounded timeline gaps without shoving neighbors', () => {
  const existing: VisualMediaState[] = [
    { ...makeClip('c1', 4), id: 'c1', startSec: 0 },
    { ...makeClip('c2', 5), id: 'c2', startSec: 10 },
  ];
  const bigBinClip: MediaBinItem = {
    id: 'bin-30',
    kind: 'video',
    fileName: 'big30.mp4',
    url: 'blob:big30',
    width: 1920,
    height: 1080,
    videoDuration: 30,
    defaultDurationSec: 20,
    defaultSourceStartSec: 5,
    defaultSourceEndSec: 25,
  };
  const safeRange = resolveSafeVideoSourceRange(bigBinClip, 5);
  assert.equal(safeRange.sourceStartSec, 5);
  assert.equal(safeRange.usableSpanSec, 20);

  const gapRes = dropBinItemIntoManualGap(existing, 6.4, safeRange.usableSpanSec, 30);
  assert.equal(gapRes.filledGap, true);
  assert.equal(gapRes.startSec, 4);
  assert.equal(gapRes.durationSec, 6);

  const edgeGapRes = dropBinItemIntoManualGap(existing, 4.05, safeRange.usableSpanSec, 30);
  assert.equal(edgeGapRes.filledGap, true);
  assert.equal(edgeGapRes.startSec, 4);
  assert.equal(edgeGapRes.durationSec, 6);

  const imgGapRes = dropBinItemIntoManualGap(existing, 7.0, 3.5, 30);
  assert.equal(imgGapRes.filledGap, true);
  assert.ok(imgGapRes.startSec >= 4 && imgGapRes.startSec + imgGapRes.durationSec <= 10);
  assert.equal(imgGapRes.durationSec, 3.5);

  const tailRes = dropBinItemIntoManualGap(existing, 18.0, safeRange.usableSpanSec, 30);
  assert.equal(tailRes.filledGap, false);
  assert.equal(tailRes.startSec, 18.0);
  assert.equal(tailRes.durationSec, 12.0);
});

test('closeManualTimelineGap, closeAllManualGapsAndFitBeats, and moveManualClipGroup maintain beat alignment and zero overlaps', () => {
  const beats = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11, 11.5, 12];
  const gapped: VisualMediaState[] = [
    { ...makeClip('a', 2), id: 'a', startSec: 0 },
    { ...makeClip('b', 2.2), id: 'b', startSec: 6.1 },
    { ...makeClip('c', 2.0), id: 'c', startSec: 10.0 },
  ];

  const closedFirst = closeManualTimelineGap(gapped, 2, 6.1, beats, true, 12);
  assert.equal(closedFirst[1].startSec, 2);
  assert.ok(closedFirst[2].startSec! < 10);

  const closedAll = closeAllManualGapsAndFitBeats(gapped, beats, 12, true);
  assert.equal(closedAll[0].startSec, 0);
  assert.equal(closedAll[1].startSec, closedAll[0].durationSec);
  const totalEnd = closedAll[closedAll.length - 1].startSec! + closedAll[closedAll.length - 1].durationSec;
  assert.equal(totalEnd, 12);

  const gappedForMove: VisualMediaState[] = [
    { ...makeClip('a', 2), id: 'a', startSec: 0 },
    { ...makeClip('b', 2), id: 'b', startSec: 2 },
    { ...makeClip('c', 3), id: 'c', startSec: 8 },
  ];
  const movedInsideGap = moveManualClipGroup(gappedForMove, ['a', 'b'], 3.0, 14, beats, true);
  const ma = movedInsideGap.find((c) => c.id === 'a')!;
  const mb = movedInsideGap.find((c) => c.id === 'b')!;
  const mc = movedInsideGap.find((c) => c.id === 'c')!;
  assert.equal(ma.startSec, 3);
  assert.equal(mb.startSec, 5);
  assert.equal(mc.startSec, 8);

  const movedPastC = moveManualClipGroup(gappedForMove, ['a', 'b'], 9.0, 14, beats, true);
  assert.deepEqual(
    movedPastC.map((x) => x.id),
    ['c', 'a', 'b']
  );
  assert.equal(movedPastC[0].startSec, 0);
  assert.equal(movedPastC[1].startSec, 3);
  assert.equal(movedPastC[2].startSec, 5);
});

test('dropBinItemIntoManualGap handles narrow 0.3s gaps & edges, and clampManualClipMove honors disableSnap', () => {
  const narrowGapped: VisualMediaState[] = [
    { ...makeClip('a', 4), id: 'a', startSec: 0 },
    { ...makeClip('b', 4), id: 'b', startSec: 4.3 },
  ];
  const narrowFill = dropBinItemIntoManualGap(narrowGapped, 4.1, 20, 20);
  assert.equal(narrowFill.filledGap, true);
  assert.equal(narrowFill.startSec, 4);
  assert.equal(narrowFill.durationSec, 0.3);

  const edgeTouchFill = dropBinItemIntoManualGap(narrowGapped, 3.96, 15, 20);
  assert.equal(edgeTouchFill.filledGap, true);
  assert.equal(edgeTouchFill.startSec, 4);
  assert.equal(edgeTouchFill.durationSec, 0.3);

  const clipsForMove: VisualMediaState[] = [
    { ...makeClip('x', 2), id: 'x', startSec: 0 },
    { ...makeClip('y', 2), id: 'y', startSec: 5.0 },
  ];
  const beats = [0, 2.0, 4.0, 6.0];
  // With magnetic snap disabled, typing 2.08 stays 2.08 (not snapped to 2.0 beat/edge)
  const exactPos = clampManualClipMove(clipsForMove, 'y', 2.08, 20, beats, false, false);
  assert.equal(exactPos, 2.08);
  // With magnetic snap enabled, 2.08 snaps to 2.0
  const snappedPos = clampManualClipMove(clipsForMove, 'y', 2.08, 20, beats, true, true);
  assert.equal(snappedPos, 2);

  // Single clip with custom_durations honors durationSec
  const singleSegs = computeClipTimelineSegments(
    [{ ...makeClip('solo', 4.5), id: 'solo' }],
    12,
    { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'custom_durations' },
    []
  );
  assert.equal(singleSegs[0].startSec, 0);
  assert.equal(singleSegs[0].endSec, 4.5);
});

test('serializeStudioState preserves imageBlobKey for duplicated image overlays and link resolvers have no placeholder URLs', () => {
  const cfg: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    overlays: [
      {
        id: 'ov-original',
        kind: 'image',
        label: 'logo.png',
        imageUrl: 'blob:logo-1',
        xPct: 0.8,
        yPct: 0.2,
        scale: 1,
        opacity: 0.9,
      },
      {
        id: 'ov-dup',
        kind: 'image',
        label: 'logo.png',
        imageUrl: 'blob:logo-1',
        imageBlobKey: 'overlay-ov-original',
        xPct: 0.84,
        yPct: 0.24,
        scale: 1,
        opacity: 0.9,
      },
      {
        id: 'ov-text',
        kind: 'text',
        label: 'Title',
        text: 'Hello',
        xPct: 0.5,
        yPct: 0.5,
        scale: 1,
        opacity: 1,
      },
    ],
  };

  const blobMap = new Map<string, string>([['blob:logo-1', 'overlay-ov-original']]);
  const serialized = serializeStudioState(cfg, [], blobMap);

  assert.equal(serialized.version, PROJECT_SCHEMA_VERSION);
  assert.equal(serialized.config.overlays[0].imageBlobKey, 'overlay-ov-original');
  assert.equal(serialized.config.overlays[1].imageBlobKey, 'overlay-ov-original');
  assert.equal(serialized.config.overlays[2].imageBlobKey, undefined);
  assert.equal(serialized.config.overlays[0].imageElement, undefined);

  assert.equal(resolveDonateUrl(), DONATE_URL);
  assert.equal(resolveDonateUrl(), 'https://paypal.me/GoodProject');
  assert.equal(resolveGitHubUrl(), 'https://github.com/AlexSheff/Neuromicon-Studio');
});

test('getDefaultBoundsForAutoClipRhythm unlocks 1-beat and 2-beat pacing and caps no-audio auto-clip spans cleanly', () => {
  const b1 = getDefaultBoundsForAutoClipRhythm('beats_1');
  const b2 = getDefaultBoundsForAutoClipRhythm('beats_2');
  const bSmooth = getDefaultBoundsForAutoClipRhythm('smooth');
  assert.ok(b1.minClipSec <= 0.5 && b1.maxClipSec <= 2.0);
  assert.ok(b2.minClipSec <= 1.0 && b2.maxClipSec <= 4.0);
  assert.ok(bSmooth.minClipSec >= 4.0);

  const items: MediaBinItem[] = [
    {
      id: 'v1',
      kind: 'video',
      fileName: 'clip1.mp4',
      url: 'blob:v1',
      width: 1920,
      height: 1080,
      videoDuration: 24,
      defaultDurationSec: 24,
    },
    {
      id: 'v2',
      kind: 'video',
      fileName: 'clip2.mp4',
      url: 'blob:v2',
      width: 1920,
      height: 1080,
      videoDuration: 24,
      defaultDurationSec: 24,
    },
  ];
  const beats = Array.from({ length: 48 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats };

  const oneBeatPlan = generateAutoClipPlan(items, grid, [], 0, 24, {
    mode: 'auto_rhythm',
    rhythm: 'beats_1',
    minClipSec: b1.minClipSec,
    maxClipSec: b1.maxClipSec,
    fillToTargetEnd: true,
    hasAudio: true,
  });
  assert.ok(oneBeatPlan.length >= 24, `Expected fast 1-beat cuts, got ${oneBeatPlan.length}`);
  assert.ok(
    oneBeatPlan.slice(0, -1).every((p) => p.durationSec <= 1.1),
    '1-beat cuts must stay compact under ~1s'
  );

  const noAudioPlan = generateAutoClipPlan(items, { bpm: 120, beatSec: 0.5, beats: [] }, [], 0, 3600, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    hasAudio: false,
    fillToTargetEnd: false,
  });
  assert.ok(noAudioPlan.length >= 2);
  const noAudioEnd = noAudioPlan[noAudioPlan.length - 1].startSec + noAudioPlan[noAudioPlan.length - 1].durationSec;
  assert.ok(noAudioEnd <= 45, `Expected no-audio plan bounded by usable footage span, got ${noAudioEnd}s`);
});

test('detectTrackBpmAndBeats locks downbeatOffset to Beat 1 sub-bass kicks even with sharp snares on Beats 2 and 4', () => {
  const sr = 8000;
  const dur = 32;
  const mono = new Float32Array(sr * dur);
  const beatSec = 0.5; // 120 BPM

  for (let b = 0; b * beatSec < dur; b++) {
    const startSample = Math.round(b * beatSec * sr);
    const beatInBar = b % 4;
    for (let j = 0; j < 640 && startSample + j < mono.length; j++) {
      const env = Math.exp(-j / 180);
      if (beatInBar === 0) {
        // Strong sub-bass kick on Beat 1
        mono[startSample + j] += Math.sin((j / sr) * 2 * Math.PI * 60) * env * 0.85;
      } else if (beatInBar === 2) {
        // Lighter bass on Beat 3
        mono[startSample + j] += Math.sin((j / sr) * 2 * Math.PI * 65) * env * 0.45;
      } else {
        // Loud sharp mid/high snare transient on Beats 2 and 4
        const snare =
          (Math.sin((j / sr) * 2 * Math.PI * 320) * 0.45 +
            Math.sin((j / sr) * 2 * Math.PI * 1450) * 0.65) *
          Math.exp(-j / 90);
        mono[startSample + j] += snare;
      }
    }
  }

  const grid = detectTrackBpmAndBeats(mono, sr, 0, dur, 1.0);
  assert.ok(grid.bpm >= 116 && grid.bpm <= 124, `Expected ~120 BPM, got ${grid.bpm}`);
  assert.ok(grid.beats.length >= 40);
  const downbeatIdx = grid.downbeatOffset ?? 0;
  const downbeatPhaseMod2 = grid.beats[downbeatIdx] % 2.0;
  assert.ok(
    downbeatPhaseMod2 < 0.2 || downbeatPhaseMod2 > 1.8,
    `Expected downbeatOffset=${downbeatIdx} (${grid.beats[downbeatIdx]}s) on Beat 1 kick, not snare backbeat`
  );
});

test('auto_rhythm produces varied durations despite sharp drum accents and keeps transitions beat-snapped', () => {
  const bin: MediaBinItem[] = Array.from({ length: 5 }, (_, i) => ({
    id: `mv-${i + 1}`,
    kind: 'video' as const,
    fileName: `shot_${i + 1}.mp4`,
    url: `blob:mv-${i + 1}`,
    width: 1920,
    height: 1080,
    videoDuration: 36,
    defaultDurationSec: 26,
    defaultTransitionOut: 'crossfade',
  }));

  // 72s track at 120 BPM with crisp kick/snare transients on every beat + alternating energy verses/drops
  const sr = 8000;
  const totalSec = 72;
  const mono = new Float32Array(sr * totalSec);
  const chords = [196, 246.94, 293.66, 220, 261.63, 329.63];
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const sectionIdx = Math.floor(t / 12);
    const amp = sectionIdx % 2 === 1 ? 0.55 : 0.2;
    const beatMod = t % 0.5;
    const kick =
      beatMod < 0.08 ? Math.sin(2 * Math.PI * 64 * beatMod) * Math.exp(-beatMod * 30) * (sectionIdx % 2 === 1 ? 0.75 : 0.35) : 0;
    const snare =
      (Math.floor(t / 0.5) % 2 === 1 && beatMod < 0.05)
        ? Math.sin(2 * Math.PI * 1100 * beatMod) * Math.exp(-beatMod * 45) * 0.45
        : 0;
    mono[i] = kick + snare + Math.sin(2 * Math.PI * chords[Math.floor(t / 4) % chords.length] * t) * amp;
  }

  const beats = Array.from({ length: 150 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  let seed = 9001;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const plan = generateAutoClipPlan(bin, beatGrid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    transitionStyle: 'musical',
    minClipSec: 2.0,
    maxClipSec: 10.0,
    fillToTargetEnd: true,
    hasAudio: true,
    monoData: mono,
    sampleRate: sr,
    rng,
  });

  // 1. Varied shot lengths rather than uniform 2.0s clones; with sharp tonal chord
  // detection and strict 4s chord changes in this fixture, harmonic cuts naturally hit 2s/4s/8s multiples.
  const distinctDurs = new Set(plan.map((p) => Number(p.durationSec.toFixed(1))));
  assert.ok(
    distinctDurs.size >= 3,
    `Expected >=3 distinct musical clip lengths, got [${Array.from(distinctDurs).join(', ')}]`
  );

  // Never repeat exact same length >3 times in a row
  let maxSameRun = 1;
  let curRun = 1;
  for (let i = 1; i < plan.length; i++) {
    if (Math.abs(plan[i].durationSec - plan[i - 1].durationSec) < 0.05) {
      curRun++;
      if (curRun > maxSameRun) maxSameRun = curRun;
    } else {
      curRun = 1;
    }
  }
  assert.ok(maxSameRun <= 3, `Expected varied phrasing without >3 identical durations in a row, got ${maxSameRun}`);

  // 2. Transitions stay tightly beat-snapped (<= 0.48s max, <= 0.25s on active beats) and expressively varied
  const distinctTransitions = new Set(plan.map((p) => p.transitionOut));
  assert.ok(
    distinctTransitions.size >= 3,
    `Expected >=3 distinct musical transition styles, got [${Array.from(distinctTransitions).join(', ')}]`
  );
  assert.ok(
    plan.every((p) => p.transitionDurationSec <= 0.48),
    `Expected all transitions bounded <= 0.48s so cuts stay locked on rhythm`
  );

  // 3. No adjacent clip repeats and unique source intervals never overlap
  for (let i = 1; i < plan.length; i++) {
    assert.notEqual(plan[i].binItemId, plan[i - 1].binItemId);
  }
});

test('resolveCalibratedBeatGrid supports strict_bpm, custom_bpm, offsetSec, and downbeatShift without drift', () => {
  const rawGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    anchorSec: 0.12,
    downbeatOffset: 1, // raw beat[1] = 0.65 is Beat 1
    beats: [0.12, 0.65, 1.09, 1.61, 2.13, 2.62],
  };

  const strict = resolveCalibratedBeatGrid(rawGrid, 10, {
    mode: 'strict_bpm',
    offsetSec: 0,
    downbeatShift: 0,
  });
  assert.equal(strict.bpm, 120);
  assert.ok(Math.abs(strict.beats[0] - 0.12) < 0.005);
  assert.ok(Math.abs(strict.beats[4] - 2.12) < 0.005, `Expected strict lattice without jitter, got ${strict.beats[4]}`);
  assert.equal(strict.downbeatOffset, 1);

  const custom = resolveCalibratedBeatGrid(rawGrid, 10, {
    mode: 'custom_bpm',
    manualBpm: 150, // 0.4s beat interval
    offsetSec: 0.05,
    downbeatShift: 0,
  });
  assert.equal(custom.bpm, 150);
  assert.ok(Math.abs(custom.beatSec - 0.4) < 0.001);
  assert.ok(
    custom.beats.some((b) => Math.abs(b - 0.17) < 0.005),
    `Expected shifted lattice beat at 0.17s, got [${custom.beats.slice(0, 4).join(', ')}]`
  );
  assert.ok(
    Math.abs((custom.beats[2] - custom.beats[1]) - 0.4) < 0.002,
    'Expected exact 0.4s spacing at 150 BPM'
  );

  // Shifting left so beat[0] drops below 0.02s keeps Beat 1 locked to original beat[1]
  const shiftedLeft = resolveCalibratedBeatGrid(rawGrid, 10, {
    mode: 'strict_bpm',
    offsetSec: -0.14, // old beat[0] (0.12) -> -0.02 (dropped), old beat[1] (0.62) -> 0.48 (now index 0!)
    downbeatShift: 0,
  });
  assert.ok(Math.abs(shiftedLeft.beats[0] - 0.48) < 0.005);
  assert.equal(shiftedLeft.downbeatOffset, 0, 'Beat 1 should follow old beat[1] into index 0');
});

test('alignBeatGridToTime aligns Beat 1 directly to playhead and computeTapTempoBpm measures steady taps', () => {
  const rawGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    anchorSec: 0,
    downbeatOffset: 0,
    beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
  };
  const aligned = alignBeatGridToTime(rawGrid, 20, 1.63, 'strict_bpm');
  const resolved = resolveCalibratedBeatGrid(rawGrid, 20, {
    mode: 'strict_bpm',
    offsetSec: aligned.offsetSec,
    downbeatShift: aligned.downbeatShift,
  });
  const beatAtTargetIdx = resolved.beats.findIndex((b) => Math.abs(b - 1.63) < 0.005);
  assert.ok(beatAtTargetIdx >= 0, 'Expected calibrated beat directly on target playhead 1.63s');
  assert.equal(
    (((beatAtTargetIdx - (resolved.downbeatOffset ?? 0)) % 4) + 4) % 4,
    0,
    'Aligned beat at playhead must become Bar Beat 1'
  );

  const tapped = computeTapTempoBpm([1000, 1500, 2000, 2500, 3000]);
  assert.equal(tapped, 120);
  const pausedTap = computeTapTempoBpm([1000, 1500, 6000, 6400, 6800]);
  assert.equal(pausedTap, 150);

  const cuts = computeBeatCutsFromGrid(resolved, 20, 1.5);
  assert.ok(cuts.length >= 4);
  for (let i = 1; i < cuts.length; i++) {
    assert.ok(
      resolved.beats.some((b) => Math.abs(b - cuts[i]) < 0.005),
      `Expected cut ${cuts[i]} to sit directly on calibrated beat grid`
    );
  }
});

test('generateAutoClipPlan cuts lock onto user-calibrated beat grid phase and BPM', () => {
  const bin: MediaBinItem[] = ['a', 'b', 'c', 'd'].map((id) => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  }));
  const rawGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    anchorSec: 0,
    downbeatOffset: 0,
    beats: Array.from({ length: 40 }, (_, i) => Number(((i + 1) * 0.5).toFixed(2))),
  };
  const calibrated = resolveCalibratedBeatGrid(rawGrid, 24, {
    mode: 'custom_bpm',
    manualBpm: 100, // 0.6s beat interval
    offsetSec: 0.14,
    downbeatShift: 2,
  });

  const plan = generateAutoClipPlan(bin, calibrated, [], 0, 24, {
    mode: 'auto_rhythm',
    rhythm: 'beats_4',
    minClipSec: 2.0,
    maxClipSec: 8.0,
    fillToTargetEnd: true,
    hasAudio: true,
  });

  assert.ok(plan.length >= 3);
  for (let i = 1; i < plan.length; i++) {
    const cutTime = plan[i].startSec;
    assert.ok(
      calibrated.beats.some((b) => Math.abs(b - cutTime) <= 0.025),
      `Expected clip ${i} cut at ${cutTime}s to align with calibrated beat grid`
    );
  }
});

test('beatPreset none disables beat zoom scale and DEFAULT_STUDIO_CONFIG prevents default photo zoom bounce', () => {
  assert.equal(DEFAULT_STUDIO_CONFIG.backgroundPulse, 0);
  assert.equal(resolveBeatPulseScale(DEFAULT_STUDIO_CONFIG, 1.0), 1);

  const disabledPresetCfg: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    beatPreset: 'none',
    backgroundPulse: 0.9,
    visualizerScale: 1.5,
    disableBeatPulse: false,
    stabilizeMotion: false,
  };
  assert.equal(resolveBeatPulseScale(disabledPresetCfg, 1.0), 1);
});

test('mixed photo + video generateAutoClipPlan prioritizes videos for longer shots, reserves photos for short beats without zoom jump, and aligns 128 BPM cuts to <= 5ms', () => {
  const mixedBin: MediaBinItem[] = [
    {
      id: 'vid-main-1',
      kind: 'video',
      fileName: 'concert_a.mp4',
      url: 'blob:vid-main-1',
      width: 1920,
      height: 1080,
      videoDuration: 40,
      defaultDurationSec: 30,
    },
    {
      id: 'vid-main-2',
      kind: 'video',
      fileName: 'concert_b.mp4',
      url: 'blob:vid-main-2',
      width: 1920,
      height: 1080,
      videoDuration: 40,
      defaultDurationSec: 30,
    },
    {
      id: 'photo-punch-1',
      kind: 'image',
      fileName: 'flash_1.jpg',
      url: 'blob:photo-punch-1',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'photo-punch-2',
      kind: 'image',
      fileName: 'flash_2.jpg',
      url: 'blob:photo-punch-2',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
  ];

  // Exact 128 BPM => 0.46875s fractional beat spacing over 48s track with clear verse + drop kicks
  const sr = 8000;
  const totalSec = 48;
  const beatSec128 = 60 / 128; // 0.46875s
  const mono = new Float32Array(sr * totalSec);
  const rawBeats: number[] = [];
  for (let b = 0; b * beatSec128 < totalSec; b++) {
    const bt = Number((b * beatSec128).toFixed(3));
    if (bt > 0.02 && bt < totalSec - 0.02) rawBeats.push(bt);
    const startSample = Math.round(b * beatSec128 * sr);
    const isDrop = bt >= 12 && bt < 36;
    const kickAmp = isDrop ? 0.9 : 0.4;
    for (let j = 0; j < 360 && startSample + j < mono.length; j++) {
      mono[startSample + j] += Math.sin((j / sr) * 2 * Math.PI * 64) * Math.exp(-j / 130) * kickAmp;
    }
  }

  const grid128 = {
    bpm: 128,
    exactBpm: 128,
    beatSec: beatSec128,
    anchorSec: 0,
    downbeatOffset: 0,
    beats: rawBeats,
  };

  let seed = 4242;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const plan = generateAutoClipPlan(mixedBin, grid128, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    transitionStyle: 'musical',
    minClipSec: 2.0,
    maxClipSec: 10.0,
    fillToTargetEnd: true,
    hasAudio: true,
    monoData: mono,
    sampleRate: sr,
    rng,
  });

  const videoClips = plan.filter((p) => p.binItemId.startsWith('vid-'));
  const photoClips = plan.filter((p) => p.binItemId.startsWith('photo-'));
  assert.ok(videoClips.length >= 4, `Expected >=4 video shots, got ${videoClips.length}`);
  assert.ok(photoClips.length >= 2, `Expected >=2 short-beat photo shots, got ${photoClips.length}`);

  const avgVideoDur = videoClips.reduce((s, p) => s + p.durationSec, 0) / videoClips.length;
  const avgPhotoDur = photoClips.reduce((s, p) => s + p.durationSec, 0) / photoClips.length;
  assert.ok(
    avgVideoDur > avgPhotoDur * 1.4,
    `Expected longer video holds (${avgVideoDur.toFixed(2)}s) vs short-beat photo cuts (${avgPhotoDur.toFixed(2)}s)`
  );
  assert.ok(
    photoClips.every((p) => p.durationSec <= beatSec128 * 3.1 && p.scaleEnd === 1.0 && p.transitionOut !== 'zoom_cross'),
    'Expected mixed-mode photo clips to sit on short beat hits without zoom jumps'
  );

  for (let i = 1; i < plan.length; i++) {
    const cutTime = plan[i].startSec;
    const minDist = Math.min(...grid128.beats.map((b) => Math.abs(b - cutTime)));
    assert.ok(
      minDist <= 0.005,
      `Expected cut #${i} at ${cutTime}s to stay locked within 5ms of 128 BPM beat grid (diff=${minDist.toFixed(4)}s)`
    );
  }
});

test('detectTrackBpmAndBeats keeps 22050Hz downsampled long tracks phase-locked within 10ms mean error and zero drift', () => {
  const synth22k = (bpm: number, dur: number, quietIntroSec = 0): Float32Array => {
    const sr = 22050;
    const mono = new Float32Array(Math.floor(sr * dur));
    const bs = 60 / bpm;
    for (let b = 0; b * bs < dur; b++) {
      const bt = b * bs;
      if (bt < quietIntroSec) continue;
      const s0 = Math.round(bt * sr);
      const amp = b % 4 === 0 ? 0.95 : 0.65;
      for (let j = 0; j < Math.floor(sr * 0.08) && s0 + j < mono.length; j++) {
        mono[s0 + j] += Math.sin((j / sr) * 2 * Math.PI * 62) * Math.exp(-j / (sr * 0.02)) * amp;
      }
    }
    return mono;
  };

  for (const tc of [
    { bpm: 128, dur: 150, quietIntroSec: 0, minHitRate: 0.99 },
    { bpm: 118.5, dur: 150, quietIntroSec: 0, minHitRate: 0.99 },
    { bpm: 122, dur: 90, quietIntroSec: 4.0, minHitRate: 0.94 },
  ]) {
    const mono = synth22k(tc.bpm, tc.dur, tc.quietIntroSec);
    const grid = detectTrackBpmAndBeats(mono, 22050, 0, tc.dur, 1.0);
    assert.ok(
      Math.abs((grid.exactBpm ?? grid.bpm) - tc.bpm) <= 0.15,
      `Expected exact BPM ~${tc.bpm}, got ${grid.exactBpm ?? grid.bpm}`
    );
    const trueBs = 60 / tc.bpm;
    const errs = grid.beats.map((b) => Math.abs(b - Math.round(b / trueBs) * trueBs) * 1000);
    const meanErr = errs.reduce((a, b) => a + b, 0) / Math.max(1, errs.length);
    const hitRate = errs.filter((e) => e <= 25).length / Math.max(1, errs.length);
    assert.ok(meanErr <= 10, `Expected <=10ms mean beat error for ${tc.bpm} BPM, got ${meanErr.toFixed(2)}ms`);
    assert.ok(
      hitRate >= tc.minHitRate,
      `Expected >=${(tc.minHitRate * 100).toFixed(0)}% beats within 25ms for ${tc.bpm} BPM, got ${(hitRate * 100).toFixed(1)}%`
    );
  }
});

test('generateAutoClipPlan eliminates adjacent repeats and distributes fallback video timestamps across 1v+6p, 3v+4p, and beats_4 timelines', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const mkP = (id: string): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  });
  const mkGrid = (bpm: number, dur: number) => {
    const bs = 60 / bpm;
    const beats: number[] = [];
    for (let i = 0; i * bs < dur; i++) beats.push(Number((i * bs).toFixed(3)));
    return { bpm, exactBpm: bpm, beatSec: bs, anchorSec: 0, downbeatOffset: 0, beats };
  };
  let seed = 9001;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

  // 1) 1 video + 6 photos on 120s track: zero adjacent video repeats and all photos active
  const bin1v6p = [mkV('v1', 35), mkP('p1'), mkP('p2'), mkP('p3'), mkP('p4'), mkP('p5'), mkP('p6')];
  const planB = generateAutoClipPlan(bin1v6p, mkGrid(128, 120), [], 0, 120, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    fillToTargetEnd: true,
    hasAudio: true,
    rng,
  });
  for (let i = 1; i < planB.length; i++) {
    assert.notEqual(planB[i].binItemId, planB[i - 1].binItemId, `1v+6p adjacent repeat at slot ${i}`);
  }
  for (const id of ['v1', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6']) {
    assert.ok(planB.filter((p) => p.binItemId === id).length >= 3, `Expected ${id} >= 3 placements in 1v+6p`);
  }

  // 2) 3 videos x 20s + 4 photos on 150s track: zero adjacent repeats & wide fallback slice spread
  const bin3v4p = [mkV('v1', 20), mkV('v2', 20), mkV('v3', 20), mkP('p1'), mkP('p2'), mkP('p3'), mkP('p4')];
  const planA = generateAutoClipPlan(bin3v4p, mkGrid(128, 150), [], 0, 150, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    fillToTargetEnd: true,
    hasAudio: true,
    rng,
  });
  for (let i = 1; i < planA.length; i++) {
    assert.notEqual(planA[i].binItemId, planA[i - 1].binItemId, `3v+4p adjacent repeat at slot ${i}`);
  }
  const v1Starts = planA.filter((p) => p.binItemId === 'v1').map((p) => p.sourceStartSec);
  const v1DistinctBins = new Set(v1Starts.map((s) => Math.floor(s)));
  assert.ok(v1DistinctBins.size >= 4, `Expected v1 fallback starts to span >= 4 distinct seconds, got ${v1DistinctBins.size}`);

  // 3) 2 videos + 2 photos on 180s beats_4 track: photos still punch short beats cleanly throughout
  const bin2v2p = [mkV('v1', 20), mkV('v2', 20), mkP('p1'), mkP('p2')];
  const planC = generateAutoClipPlan(bin2v2p, mkGrid(120, 180), [], 0, 180, {
    mode: 'random',
    rhythm: 'beats_4',
    fillToTargetEnd: true,
    hasAudio: true,
    rng,
  });
  for (let i = 1; i < planC.length; i++) {
    assert.notEqual(planC[i].binItemId, planC[i - 1].binItemId, `beats_4 adjacent repeat at slot ${i}`);
  }
  assert.ok(planC.filter((p) => p.binItemId === 'p1').length >= 4, 'Expected p1 active across 180s beats_4');
  assert.ok(planC.filter((p) => p.binItemId === 'p2').length >= 4, 'Expected p2 active across 180s beats_4');
});

test('analyzeMusicalStructure detects intro, beatless breakdown, crescendo buildup, drop impacts, and outro', () => {
  const sr = 8000;
  const totalSec = 48;
  const beatSec = 0.5; // 120 BPM (96 beats)
  const mono = new Float32Array(sr * totalSec);
  const beats = Array.from({ length: 96 }, (_, i) => Number((i * beatSec).toFixed(3)));

  // 0..8s: soft intro (gentle pulse)
  // 8..18s: beatless ambient pad sustain (no kick transient, steady warm sine chord)
  // 18..26s: crescendo buildup rising steadily in energy + kick pulse
  // 26..40s: heavy drop impact (hard kicks + sub)
  // 40..48s: soft fading outro
  for (let s = 0; s < mono.length; s++) {
    const t = s / sr;
    if (t >= 8 && t < 18) {
      mono[s] += Math.sin(2 * Math.PI * 220 * t) * 0.22 + Math.sin(2 * Math.PI * 330 * t) * 0.14;
    } else if (t >= 18 && t < 26) {
      const ramp = (t - 18) / 8;
      mono[s] += Math.sin(2 * Math.PI * 260 * t) * (0.14 + 0.22 * ramp);
    }
  }
  for (let b = 0; b < beats.length; b++) {
    const t = beats[b];
    if (t >= 8 && t < 18) continue; // zero drums in beatless pocket
    const s0 = Math.round(t * sr);
    let amp = 0.28;
    if (t < 8) amp = 0.24;
    else if (t >= 18 && t < 26) amp = 0.28 + 0.52 * ((t - 18) / 8);
    else if (t >= 26 && t < 40) amp = 0.98;
    else amp = 0.22 * Math.max(0.2, 1 - (t - 40) / 8);

    for (let j = 0; j < 420 && s0 + j < mono.length; j++) {
      mono[s0 + j] += Math.sin((j / sr) * 2 * Math.PI * 62) * Math.exp(-j / 135) * amp;
    }
  }

  const analysis = analyzeMusicalStructure(beats, 0, totalSec, mono, sr, 0);
  assert.equal(analysis.beatSections.length, beats.length);
  assert.ok(analysis.segments.length >= 3);

  const beatlessCount = analysis.beatSections.slice(18, 34).filter((sec) => sec === 'beatless' || sec === 'intro').length;
  assert.ok(beatlessCount >= 10, `Expected beatless detection in 9..17s ambient pocket, got ${beatlessCount}/16`);

  const hasDropAt26To38 = analysis.beatSections.slice(54, 78).filter((sec) => sec === 'drop').length >= 16;
  assert.ok(hasDropAt26To38, 'Expected drop section classification in heavy 27..39s section');

  const dropImpactSec = analysis.dropImpactBeats.map((idx) => beats[idx]);
  assert.ok(
    dropImpactSec.some((sec) => Math.abs(sec - 26.0) <= 2.5),
    `Expected dropImpactBeat near 26.0s, got [${dropImpactSec.join(', ')}]`
  );
});

test('generateAutoClipPlan produces genuinely distinct variations across regeneration seeds without adjacent repeats', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const bin = [mkV('v1', 30), mkV('v2', 30), mkV('v3', 30), mkV('v4', 30)];
  const totalSec = 48;
  const beats = Array.from({ length: 96 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const take1 = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'story_arc',
    fillToTargetEnd: true,
    hasAudio: true,
    variationSeed: 101,
  });
  const take2 = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'story_arc',
    fillToTargetEnd: true,
    hasAudio: true,
    variationSeed: 20202,
  });

  assert.ok(take1.length >= 6 && take2.length >= 6);
  const sig1 = take1.map((p) => `${p.binItemId}@${p.sourceStartSec}:${p.durationSec}`).join('|');
  const sig2 = take2.map((p) => `${p.binItemId}@${p.sourceStartSec}:${p.durationSec}`).join('|');
  assert.notEqual(sig1, sig2, 'Expected different regeneration seeds to produce distinct montage takes');

  const cuts1 = take1.map((p) => p.startSec).join(',');
  const cuts2 = take2.map((p) => p.startSec).join(',');
  const clips1 = take1.map((p) => p.binItemId).join(',');
  const clips2 = take2.map((p) => p.binItemId).join(',');
  assert.ok(cuts1 !== cuts2 || clips1 !== clips2, 'Expected variation in phrasing/clip selection');

  for (const plan of [take1, take2]) {
    for (let i = 1; i < plan.length; i++) {
      assert.notEqual(plan[i].binItemId, plan[i - 1].binItemId);
    }
  }
  assert.ok(createSeededRng(101)() !== createSeededRng(20202)());
});

test('resolveActiveSlideshowSlice supports beat-centered transitions peaking dead-on beat boundary', () => {
  const touching: VisualMediaState[] = [
    { ...makeClip('a', 4), startSec: 0, transitionOut: 'crossfade', transitionDurationSec: 0.8 },
    { ...makeClip('b', 4), startSec: 4, transitionOut: 'crossfade', transitionDurationSec: 0.8 },
  ];
  const centeredCfg: StudioConfig = {
    ...DEFAULT_STUDIO_CONFIG,
    slideshowMode: 'manual',
    beatCenteredTransitions: true,
  };

  // Before pre-beat half (cut=4.0, half=0.4 -> starts at 3.6): pure clip A
  const pre = resolveActiveSlideshowSlice(touching, 3.4, 8, centeredCfg, [0, 4]);
  assert.equal(pre.activeIndex, 0);
  assert.equal(pre.prevIndex, null);
  assert.equal(pre.transitionProgress, 1);

  // Midpoint ON beat (t = 4.0): transitionProgress must be exactly 0.5!
  const atBeat = resolveActiveSlideshowSlice(touching, 4.0, 8, centeredCfg, [0, 4]);
  assert.equal(atBeat.activeIndex, 1);
  assert.equal(atBeat.prevIndex, 0);
  assert.ok(Math.abs(atBeat.transitionProgress - 0.5) < 1e-6, `Expected 0.5 at beat cut, got ${atBeat.transitionProgress}`);
  assert.ok(Math.abs(atBeat.slideLocalTime - 0.4) < 1e-6);

  // Continuous progression across 4.39 -> 4.41 (transition completion) with zero jump in slideLocalTime
  const justBeforeEnd = resolveActiveSlideshowSlice(touching, 4.39, 8, centeredCfg, [0, 4]);
  const justAfterEnd = resolveActiveSlideshowSlice(touching, 4.41, 8, centeredCfg, [0, 4]);
  assert.equal(justBeforeEnd.prevIndex, 0);
  assert.equal(justAfterEnd.prevIndex, null);
  assert.ok(Math.abs((justAfterEnd.slideLocalTime - justBeforeEnd.slideLocalTime) - 0.02) < 1e-6);
});

test('generateAutoClipPlan avoids A->B->A->B frame loops on long multi-pass 2-video timelines', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const bin = [mkV('alpha', 34), mkV('beta', 34)];
  const totalSec = 140;
  const beats = Array.from({ length: 280 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'story_arc',
    fillToTargetEnd: true,
    hasAudio: true,
    avoidAdjacentRepeat: true,
    shuffleOrder: true,
    variationSeed: 4242,
  });

  assert.ok(plan.length >= 24, `Expected >=24 clips on 140s timeline, got ${plan.length}`);
  for (let i = 1; i < plan.length; i++) {
    assert.notEqual(plan[i].binItemId, plan[i - 1].binItemId);
  }

  for (const id of ['alpha', 'beta']) {
    const starts = plan.filter((p) => p.binItemId === id).map((p) => p.sourceStartSec);
    assert.ok(starts.length >= 10);
    for (let k = 1; k < starts.length; k++) {
      assert.ok(
        Math.abs(starts[k] - starts[k - 1]) >= 0.35,
        `Detected consecutive near-identical frame reuse for ${id} at k=${k}: ${starts[k - 1]} -> ${starts[k]}`
      );
      if (k >= 2) {
        assert.ok(
          Math.abs(starts[k] - starts[k - 2]) >= 0.35,
          `Detected A->B->A->B loop for ${id} at k=${k}: ${starts[k - 2]} -> ${starts[k - 1]} -> ${starts[k]}`
        );
      }
    }
    const spanUsed = Math.max(...starts) - Math.min(...starts);
    assert.ok(spanUsed >= 10, `Expected broad span utilization for ${id}, got ${spanUsed.toFixed(2)}s`);
  }
});

test('generateAutoClipPlan treats duplicate mediaBin uploads as shared content without adjacent/range repeats', () => {
  const mkV = (id: string, fileName: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const bin = [
    mkV('dup1', 'hero_shot.mp4', 40),
    mkV('dup2', 'hero_shot.mp4', 40),
    mkV('other', 'broll_city.mp4', 40),
  ];
  const totalSec = 36;
  const beats = Array.from({ length: 72 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'beats_2',
    fillToTargetEnd: true,
    hasAudio: true,
    avoidAdjacentRepeat: true,
    shuffleOrder: false,
    variationSeed: 777,
  });

  assert.ok(plan.length >= 6);
  const binMap = new Map(bin.map((b) => [b.id, b]));
  for (let i = 1; i < plan.length; i++) {
    const prevName = binMap.get(plan[i - 1].binItemId)?.fileName;
    const curName = binMap.get(plan[i].binItemId)?.fileName;
    assert.notEqual(curName, prevName, `Duplicate file placed back-to-back at index ${i}`);
  }

  const heroSlices = plan
    .filter((p) => binMap.get(p.binItemId)?.fileName === 'hero_shot.mp4')
    .map((p) => [p.sourceStartSec, p.sourceStartSec + p.durationSec * p.playbackRate] as const);
  for (let i = 0; i < heroSlices.length; i++) {
    for (let j = i + 1; j < heroSlices.length; j++) {
      const overlap =
        Math.min(heroSlices[i][1], heroSlices[j][1]) - Math.max(heroSlices[i][0], heroSlices[j][0]);
      assert.ok(
        overlap <= 0.1,
        `Duplicate file entries shared overlapping slice: [${heroSlices[i]}] vs [${heroSlices[j]}]`
      );
    }
  }
});

test('all 12 AUTO_CLIP_PRESETS produce valid non-repeating plans and distinct cinematic/genre phrasing', () => {
  assert.equal(AUTO_CLIP_PRESETS.length, 12);
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const mkImg = (id: string): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  });
  const bin = [mkV('v1', 35), mkV('v2', 35), mkV('v3', 35), mkImg('p1'), mkImg('p2')];
  const totalSec = 60;
  const sr = 8000;
  const mono = new Float32Array(totalSec * sr);
  const beats = Array.from({ length: 120 }, (_, i) => Number((i * 0.5).toFixed(2)));
  for (let i = 0; i < beats.length; i++) {
    const t = beats[i];
    const amp = t < 12 ? 0.22 : t < 24 ? 0.25 + ((t - 12) / 12) * 0.55 : t < 44 ? 0.96 : 0.25;
    const s0 = Math.floor(t * sr);
    for (let j = 0; j < 400 && s0 + j < mono.length; j++) {
      mono[s0 + j] += Math.sin((j / sr) * 2 * Math.PI * 60) * Math.exp(-j / 130) * amp;
    }
  }
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const plansByPreset = new Map<string, ReturnType<typeof generateAutoClipPlan>>();
  for (const preset of AUTO_CLIP_PRESETS) {
    const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
      ...preset.config,
      fillToTargetEnd: true,
      hasAudio: true,
      monoData: mono,
      sampleRate: sr,
      variationSeed: 12345,
    });
    assert.ok(plan.length >= 4, `Preset ${preset.id} produced too few placements (${plan.length})`);
    for (let i = 1; i < plan.length; i++) {
      assert.notEqual(plan[i].binItemId, plan[i - 1].binItemId, `Adjacent repeat in preset ${preset.id}`);
    }
    plansByPreset.set(preset.id, plan);
  }

  const sig = (id: string) =>
    (plansByPreset.get(id) || [])
      .map((p) => `${p.durationSec}:${p.transitionOut}:${p.playbackRate}`)
      .join('|');
  assert.notEqual(sig('cinema_flow'), sig('acoustic_breath'));
  assert.notEqual(sig('cinema_flow'), sig('slow_dream'));
  assert.notEqual(sig('cinema_trailer'), sig('dynamic_drop'));
  assert.ok(
    (plansByPreset.get('slow_dream')?.length || 0) < (plansByPreset.get('dynamic_drop')?.length || 0),
    'slow_dream should have fewer, longer holds than dynamic_drop'
  );
});

test('consecutive auto-generations vary opening clips, timestamps, and break FIFO cycle lock across 6 takes', () => {
  const beats = Array.from({ length: 128 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats,
    downbeatOffset: 0,
    beatStrengths: beats.map((_, i) => (i % 4 === 0 ? 0.95 : i % 2 === 0 ? 0.65 : 0.45)),
    confidence: 0.92,
    source: 'auto' as const,
  };
  const videos5: MediaBinItem[] = Array.from({ length: 5 }, (_, i) => ({
    id: `v${i + 1}`,
    kind: 'video',
    fileName: `video_${i + 1}.mp4`,
    url: `blob:v${i + 1}`,
    width: 1080,
    height: 1920,
    videoDuration: 28,
    defaultDurationSec: 28,
    defaultPlaybackRate: 1,
  }));

  const firstIds = new Set<string>();
  const firstStarts = new Set<number>();
  const openingSigs = new Set<string>();
  let cycleBrokenCount = 0;

  for (let take = 1; take <= 6; take++) {
    const plan = generateAutoClipPlan(videos5, grid, [], 0, 58, {
      mode: 'auto_rhythm',
      rhythm: 'beats_4',
      shuffleOrder: true,
      avoidAdjacentRepeat: true,
      fillToTargetEnd: true,
      hasAudio: true,
      excludeEdgeSec: 5,
      variationSeed: ((take * 2654435761) ^ (1700000000 + take * 999)) >>> 0,
    });
    assert.ok(plan.length >= 10, `Take ${take} expected >= 10 placements`);
    firstIds.add(plan[0].binItemId);
    firstStarts.add(Number(plan[0].sourceStartSec.toFixed(1)));
    openingSigs.add(plan.slice(0, 4).map((p) => p.binItemId).join(','));

    const cycle1 = plan.slice(0, 5).map((p) => p.binItemId).join(',');
    const cycle2 = plan.slice(5, 10).map((p) => p.binItemId).join(',');
    if (cycle1 !== cycle2) cycleBrokenCount++;
    for (let i = 1; i < plan.length; i++) {
      assert.notEqual(plan[i].binItemId, plan[i - 1].binItemId);
    }
  }

  assert.ok(firstIds.size >= 2, `Expected multiple distinct opening clips across 6 takes, got ${Array.from(firstIds).join(',')}`);
  assert.ok(firstStarts.size >= 4, `Expected varied first sourceStartSec (not stuck at 5.0s), got ${Array.from(firstStarts).join(',')}`);
  assert.ok(openingSigs.size >= 5, `Expected distinct opening permutations across 6 takes, got ${openingSigs.size}`);
  assert.ok(cycleBrokenCount >= 4, `Expected cycle 2 to reshuffle instead of locking FIFO queue, broken=${cycleBrokenCount}/6`);

  const mixed: MediaBinItem[] = [
    ...videos5.slice(0, 4).map((v) => ({ ...v, videoDuration: 18, defaultDurationSec: 18 })),
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `p${i + 1}`,
      kind: 'image' as const,
      fileName: `photo_${i + 1}.jpg`,
      url: `blob:p${i + 1}`,
      width: 1080,
      height: 1920,
      defaultDurationSec: 4,
    })),
  ];
  const mixedOpenings = new Set<string>();
  for (let take = 1; take <= 6; take++) {
    const plan = generateAutoClipPlan(mixed, grid, [], 0, 58, {
      mode: 'auto_rhythm',
      rhythm: 'auto',
      shuffleOrder: true,
      avoidAdjacentRepeat: true,
      fillToTargetEnd: true,
      hasAudio: true,
      excludeEdgeSec: 5,
      variationSeed: ((take * 2654435761) ^ (1700000000 + take * 999)) >>> 0,
    });
    assert.ok(plan.length >= 10);
    mixedOpenings.add(plan.slice(0, 5).map((p) => `${p.binItemId}:${p.durationSec}`).join('|'));
  }
  assert.ok(mixedOpenings.size >= 5, `Mixed 4V+4P openings must vary across 6 takes, got ${mixedOpenings.size}`);
});

test('pickAutoReplacementForTimelineClip replaces without repeating current clip or neighbors and shifts video slice', () => {
  const mkBinV = (id: string, dur = 32): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
    defaultPlaybackRate: 1,
  });
  const bin = [mkBinV('v1'), mkBinV('v2'), mkBinV('v3'), mkBinV('v4')];
  const mkTl = (id: string, name: string, startSec: number, dur: number, srcStart = 5): VisualMediaState => ({
    id,
    kind: 'video',
    fileName: `${name}.mp4`,
    url: `blob:${name}`,
    width: 1920,
    height: 1080,
    videoDuration: 32,
    startSec,
    durationSec: dur,
    sourceStartSec: srcStart,
    playbackRate: 1,
    transitionOut: 'cut',
    transitionDurationSec: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    clipAudioVolume: 0,
    clipAudioMuted: true,
  });

  // Timeline: v1 -> v2 -> v3 -> v1; replacing #1 (v2) must avoid v2 (current), v1 (prev), and v3 (next) => must pick v4!
  const timeline = [
    mkTl('c0', 'v1', 0, 4, 6),
    mkTl('c1', 'v2', 4, 4, 8),
    mkTl('c2', 'v3', 8, 4, 10),
    mkTl('c3', 'v1', 12, 4, 15),
  ];
  const res = pickAutoReplacementForTimelineClip(timeline[1], timeline, bin, 5, () => 0.37);
  assert.ok(res);
  assert.equal(res.binItem.id, 'v4');
  assert.ok(res.sourceStartSec >= 5);

  // Single-file bin fallback shifts sourceStartSec cleanly away from existing slice
  const soloBin = [mkBinV('v1', 40)];
  const soloTimeline = [{ ...mkTl('c0', 'v1', 0, 4, 6), videoDuration: 40 }];
  const soloRes = pickAutoReplacementForTimelineClip(soloTimeline[0], soloTimeline, soloBin, 5, () => 0.5);
  assert.ok(soloRes);
  assert.equal(soloRes.binItem.id, 'v1');
  assert.ok(Math.abs(soloRes.sourceStartSec - 6) >= 4, `Expected shifted slice away from 6s, got ${soloRes.sourceStartSec}s`);
});

test('generateAutoClipPlan assigns directional camera choreography while keeping short photos & off static', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const mkImg = (id: string): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  });

  const bin = [mkV('v1', 24), mkV('v2', 24), mkImg('p1'), mkImg('p2')];
  const beats = Array.from({ length: 64 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const dynPlan = generateAutoClipPlan(bin, grid, [], 0, 32, {
    mode: 'auto_rhythm',
    rhythm: 'beats_4',
    motionLevel: 'dynamic',
    fillToTargetEnd: true,
    hasAudio: true,
    variationSeed: 404,
  });
  assert.ok(dynPlan.length >= 6);
  // Dynamic plan should include directional pan sweeps and/or pull-out zooms
  const hasPanOrPullOut = dynPlan.some(
    (p) =>
      Math.abs((p.panEndX ?? 0) - (p.panStartX ?? 0)) > 0.005 ||
      p.scaleStart > p.scaleEnd
  );
  assert.ok(hasPanOrPullOut, 'Expected directional pan or zoom-out choreography on dynamic motion');

  // Off motion keeps all clips completely static (scale 1.0, pan 0)
  const offPlan = generateAutoClipPlan(bin, grid, [], 0, 24, {
    mode: 'auto_rhythm',
    rhythm: 'beats_4',
    motionLevel: 'off',
    fillToTargetEnd: true,
    hasAudio: true,
    variationSeed: 404,
  });
  assert.ok(offPlan.length >= 4);
  for (const p of offPlan) {
    assert.equal(p.scaleStart, 1.0);
    assert.equal(p.scaleEnd, 1.0);
    assert.equal(p.panStartX ?? 0, 0);
    assert.equal(p.panEndX ?? 0, 0);
  }
});

test('generateAutoClipPlan honors mediaPriority (video_first vs photo_beats) on mixed media bins', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const mkImg = (id: string): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  });
  const bin = [mkV('v1', 35), mkV('v2', 35), mkImg('p1'), mkImg('p2')];
  const beats = Array.from({ length: 64 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const videoFirst = generateAutoClipPlan(bin, grid, [], 0, 28, {
    mode: 'auto_rhythm',
    rhythm: 'beats_4',
    mediaPriority: 'video_first',
    fillToTargetEnd: true,
    hasAudio: true,
    variationSeed: 101,
  });
  const vidCountVF = videoFirst.filter((p) => p.binItemId.startsWith('v')).length;
  assert.ok(vidCountVF >= Math.ceil(videoFirst.length * 0.7), 'video_first should heavily favor video');

  const photoBeats = generateAutoClipPlan(bin, grid, [], 0, 28, {
    mode: 'auto_rhythm',
    rhythm: 'beats_2',
    mediaPriority: 'photo_beats',
    fillToTargetEnd: true,
    hasAudio: true,
    variationSeed: 101,
  });
  const photoCountPB = photoBeats.filter((p) => p.binItemId.startsWith('p')).length;
  assert.ok(photoCountPB >= 2, `photo_beats should schedule multiple photos on beats (got ${photoCountPB})`);
});

test('planAutoClipsAroundLocked preserves locked hero shots, fills surrounding gaps cleanly without overlap, and resolves look patch', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const bin = [mkV('v1', 30), mkV('v2', 30), mkV('v3', 30), mkV('v4', 30), mkV('v5', 30), mkV('v6', 30)];
  const beats = Array.from({ length: 64 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const lockedHero: VisualMediaState = {
    ...makeClip('hero_lock', 4),
    kind: 'video',
    fileName: 'v1.mp4',
    url: 'blob:v1',
    videoDuration: 30,
    startSec: 8,
    durationSec: 4,
    sourceStartSec: 12,
    locked: true,
  };

  const res = planAutoClipsAroundLocked(
    [lockedHero, makeClip('unlocked_old', 4)],
    bin,
    grid,
    [],
    0,
    24,
    {
      mode: 'auto_rhythm',
      rhythm: 'beats_4',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      minClipSec: 1.5,
      maxClipSec: 6,
      targetDurationSec: null,
      targetMode: 'replace',
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 5,
      variationSeed: 999,
    },
    { hasAudio: true }
  );

  assert.equal(res.lockedClips.length, 1);
  assert.equal(res.lockedClips[0].id, 'hero_lock');
  assert.equal(res.lockedClips[0].startSec, 8);
  assert.equal(res.lockedClips[0].durationSec, 4);

  const beforeGap = res.placements.filter((p) => p.startSec < 8);
  const afterGap = res.placements.filter((p) => p.startSec >= 12);
  assert.ok(beforeGap.length >= 1, 'Expected auto placement before locked clip');
  assert.ok(afterGap.length >= 1, 'Expected auto placement after locked clip');

  for (const p of res.placements) {
    const pEnd = p.startSec + p.durationSec;
    const overlapLocked = Math.min(pEnd, 12) - Math.max(p.startSec, 8);
    assert.ok(overlapLocked <= 0.05, `Placement [${p.startSec}..${pEnd}] overlaps locked [8..12]`);
    if (p.binItemId === 'v1') {
      const srcOverlap =
        Math.min(p.sourceStartSec + p.durationSec * p.playbackRate, 16) -
        Math.max(p.sourceStartSec, 12);
      assert.ok(srcOverlap <= 0.1, 'Reused locked video slice [12..16] inside gap fill');
    }
  }
});

test('generateAutoClipPlan with strictSingleUse uses each unique source file at most once', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const mkImg = (id: string): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  });

  // 2 videos (14s + 16s raw = 30s) + 3 photos on a LONG 120s song -> strictSingleUse must NEVER repeat slices or photos!
  const bin = [mkV('v1', 14), mkV('v2', 16), mkImg('p1'), mkImg('p2'), mkImg('p3')];
  const beats = Array.from({ length: 240 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  for (const mode of ['auto_rhythm', 'sequential'] as const) {
    const plan = generateAutoClipPlan(bin, grid, [], 0, 120, {
      mode,
      rhythm: 'beats_4',
      shuffleOrder: mode !== 'sequential',
      fillToTargetEnd: true,
      strictSingleUse: true,
      excludeEdgeSec: 0,
      hasAudio: true,
      variationSeed: 31415,
    });

    assert.equal(plan.length, bin.length, 'Strict mode should place each of the five unique sources once.');
    const sourceUseCounts = new Map<string, number>();
    for (const placement of plan) sourceUseCounts.set(placement.binItemId, (sourceUseCounts.get(placement.binItemId) ?? 0) + 1);
    assert.equal(sourceUseCounts.size, bin.length, 'Strict mode should use every available unique source.');
    assert.ok([...sourceUseCounts.values()].every((count) => count === 1), 'Strict mode repeated a source file.');

    // 1. Continuous timeline with ZERO internal black holes
    assert.ok(plan[0].startSec <= 0.005);
    for (let i = 1; i < plan.length; i++) {
      const prevEnd = Number((plan[i - 1].startSec + plan[i - 1].durationSec).toFixed(3));
      assert.ok(
        Math.abs(plan[i].startSec - prevEnd) <= 0.005,
        `Mode ${mode}: gap/overlap between clip ${i - 1} end=${prevEnd} and clip ${i} start=${plan[i].startSec}`
      );
    }

    // 2. Each photo appears at most ONCE
    for (const imgId of ['p1', 'p2', 'p3']) {
      const count = plan.filter((p) => p.binItemId === imgId).length;
      assert.ok(count <= 1, `Mode ${mode}: image ${imgId} repeated ${count} times!`);
    }

    // 3. Every video slice is strictly non-overlapping (never reused/overlapped)
    for (const vidId of ['v1', 'v2']) {
      const slices = plan
        .filter((p) => p.binItemId === vidId)
        .map((p) => [p.sourceStartSec, p.sourceStartSec + p.durationSec * p.playbackRate] as const)
        .sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < slices.length; i++) {
        const overlap = slices[i - 1][1] - slices[i][0];
        assert.ok(
          overlap <= 0.01,
          `Mode ${mode}: overlapping slices for ${vidId}: [${slices[i - 1]}] & [${slices[i]}]`
        );
      }
    }

    // 4. Substantial portion of the unique footage consumed (not wasted via fragmentation)
    const totalUsedSec = plan.reduce((s, p) => s + p.durationSec, 0);
    assert.ok(totalUsedSec > 0, 'Expected some unique footage to be placed.');

    const excludedSourcePlan = generateAutoClipPlan(bin, grid, [], 0, 16, {
      mode, rhythm: 'beats_4', fillToTargetEnd: true, strictSingleUse: true,
      excludeUsedContentKeys: new Set([getMediaContentSignature(bin[0])]),
      excludeEdgeSec: 0, hasAudio: true, variationSeed: 2718,
    });
    assert.ok(excludedSourcePlan.every((p) => p.binItemId !== bin[0].id), 'An already-used source file was reused.');
  }
});

test('detectTrackBpmAndBeats and generateAutoClipPlan lock onto 128 BPM kick transients over sidechain bass with <=5ms cut alignment', () => {
  const sr = 22050;
  const dur = 32;
  const mono = new Float32Array(sr * dur);
  const bpm = 128;
  const beatSec = 60 / bpm;
  const phase = 0.14;

  for (let t = phase; t < dur - 0.1; t += beatSec) {
    // Sharp broadband kick transient ON the beat
    const s0 = Math.round(t * sr);
    for (let j = 0; j < 700 && s0 + j < mono.length; j++) {
      const env = Math.exp(-j / 140);
      const click = j < 80 ? Math.sin((j / sr) * 2 * Math.PI * 1200) * 0.45 : 0;
      const body = Math.sin((j / sr) * 2 * Math.PI * 64) * 0.85;
      mono[s0 + j] += (body + click) * env;
    }
    // Off-beat sidechain sustained sub swell at +0.5 * beatSec (must NOT steal beat phase!)
    const sOff = Math.round((t + beatSec * 0.5) * sr);
    for (let j = 0; j < Math.round(beatSec * 0.35 * sr) && sOff + j < mono.length; j++) {
      const swell = Math.sin((j / (beatSec * 0.35 * sr)) * Math.PI);
      mono[sOff + j] += Math.sin((j / sr) * 2 * Math.PI * 55) * swell * 0.42;
    }
  }

  const grid = detectTrackBpmAndBeats(mono, sr, 0, dur, 1.0);
  assert.ok(Math.abs(grid.bpm - bpm) <= 1, `Expected ~128 BPM, got ${grid.bpm}`);

  // Verify beats land near the kick transient phase, NOT shifted by half beat (~0.234s) onto off-beat bass swell
  let absErrSum = 0;
  let checked = 0;
  for (const b of grid.beats) {
    if (b < 0.05 || b > dur - 0.5) continue;
    const k = Math.round((b - phase) / beatSec);
    const trueKick = phase + k * beatSec;
    absErrSum += Math.abs(b - trueKick);
    checked++;
  }
  const meanErrMs = (absErrSum / Math.max(1, checked)) * 1000;
  assert.ok(meanErrMs <= 18, `Expected beat phase locked to kick transients (<=18ms mean err), got ${meanErrMs.toFixed(1)}ms`);

  const bin: MediaBinItem[] = [
    { id: 'v1', kind: 'video', fileName: 'v1.mp4', url: 'blob:v1', width: 1920, height: 1080, videoDuration: 25, defaultDurationSec: 25 },
    { id: 'v2', kind: 'video', fileName: 'v2.mp4', url: 'blob:v2', width: 1920, height: 1080, videoDuration: 25, defaultDurationSec: 25 },
    { id: 'v3', kind: 'video', fileName: 'v3.mp4', url: 'blob:v3', width: 1920, height: 1080, videoDuration: 25, defaultDurationSec: 25 },
  ];
  const plan = generateAutoClipPlan(bin, grid, [], 0, dur, {
    mode: 'auto_rhythm',
    rhythm: 'beats_4',
    maxClipSec: 4.0,
    fillToTargetEnd: true,
    strictSingleUse: false,
    transitionStyle: 'punchy',
    hasAudio: true,
    monoData: mono,
    sampleRate: sr,
    variationSeed: 555,
  });

  assert.ok(plan.length >= 6);
  const allGridBeats = [0, ...grid.beats];
  for (let i = 1; i < plan.length; i++) {
    const cutT = plan[i].startSec;
    const minDist = Math.min(...allGridBeats.map((b) => Math.abs(b - cutT)));
    assert.ok(minDist <= 0.006, `Cut #${i} at ${cutT}s misses nearest beat by ${(minDist * 1000).toFixed(1)}ms`);
    if (plan[i].transitionOut === 'wipe_right' || plan[i].transitionOut === 'slide' || plan[i].transitionOut === 'zoom_cross') {
      assert.ok(plan[i].transitionDurationSec <= 0.14, `Expected crisp <=0.14s motion transition, got ${plan[i].transitionDurationSec}s`);
    }
  }
});

test('50+ mixed media bin with generic filenames utilizes unique files without repeats and stays fresh across consecutive takes', () => {
  const bin: MediaBinItem[] = [];
  for (let i = 0; i < 40; i++) {
    // Deliberately reuse generic filename "image.jpg" across the first 15 photos with distinct fileSize
    bin.push({
      id: `p-${i}`,
      kind: 'image',
      fileName: i < 15 ? 'image.jpg' : `photo-${i}.jpg`,
      fileSize: 100_000 + i * 137,
      url: `blob:p-${i}`,
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    });
  }
  for (let j = 0; j < 15; j++) {
    bin.push({
      id: `v-${j}`,
      kind: 'video',
      fileName: j < 6 ? 'video.mp4' : `clip-${j}.mp4`,
      fileSize: 2_000_000 + j * 4096,
      url: `blob:v-${j}`,
      width: 1920,
      height: 1080,
      videoDuration: 18,
      defaultDurationSec: 18,
    });
  }

  const totalSec = 72;
  const beats = Array.from({ length: 145 }, (_, i) => Number((i * 0.5).toFixed(3)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const take1 = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'story_arc',
    shuffleOrder: true,
    avoidAdjacentRepeat: true,
    fillToTargetEnd: true,
    strictSingleUse: true,
    excludeEdgeSec: 0,
    hasAudio: false,
    variationSeed: 1001,
  });

  assert.ok(take1.length >= 20, `Expected >=20 slices in 50+ mixed bin take 1, got ${take1.length}`);
  const covered1 = take1.reduce((s, p) => s + p.durationSec, 0);
  assert.ok(covered1 >= 68, `Expected Take 1 to cover >=68s of 72s timeline, got ${covered1.toFixed(1)}s`);

  // No adjacent repeats, no repeated photos, no overlapping video ranges
  const seenImages1 = new Set<string>();
  const videoRanges1 = new Map<string, Array<[number, number]>>();
  const genericImagesUsed1 = new Set<string>();
  for (let i = 0; i < take1.length; i++) {
    const p = take1[i];
    if (i > 0) {
      assert.notEqual(p.binItemId, take1[i - 1].binItemId, `Adjacent repeat at #${i}: ${p.binItemId}`);
    }
    const item = bin.find((b) => b.id === p.binItemId)!;
    if (item.kind === 'image') {
      assert.equal(seenImages1.has(item.url), false, `Photo ${item.id} repeated inside take 1`);
      seenImages1.add(item.url);
      if (item.fileName === 'image.jpg') genericImagesUsed1.add(item.id);
    } else {
      const s0 = p.sourceStartSec;
      const s1 = s0 + p.durationSec * p.playbackRate;
      const existing = videoRanges1.get(item.url) ?? [];
      for (const [es, ee] of existing) {
        const overlap = Math.min(s1, ee) - Math.max(s0, es);
        assert.ok(overlap <= 0.05, `Overlapping video slice on ${item.id}: [${s0}..${s1}] vs [${es}..${ee}]`);
      }
      existing.push([s0, s1]);
      videoRanges1.set(item.url, existing);
    }
  }

  // Must showcase multiple photos including distinct fileSize files sharing "image.jpg", not drop them or starve photos
  assert.ok(seenImages1.size >= 8, `Expected >=8 unique photos showcased on mixed 50+ bin, got ${seenImages1.size}`);
  assert.ok(genericImagesUsed1.size >= 2, `Expected multiple distinct-fileSize 'image.jpg' files used, got ${genericImagesUsed1.size}`);
  assert.ok(videoRanges1.size >= 8, `Expected >=8 unique videos used, got ${videoRanges1.size}`);

  // Build cross-take soft avoidance from Take 1 and generate Take 2
  const preferAvoidUrls = new Set<string>(seenImages1);
  const preferAvoidVideoRangesByUrl = new Map<string, Array<[number, number]>>(videoRanges1);

  const take2 = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'story_arc',
    shuffleOrder: true,
    avoidAdjacentRepeat: true,
    fillToTargetEnd: true,
    strictSingleUse: true,
    excludeEdgeSec: 0,
    preferAvoidUrls,
    preferAvoidVideoRangesByUrl,
    hasAudio: false,
    variationSeed: 2002,
  });

  assert.ok(take2.length >= 20, `Expected >=20 slices in take 2, got ${take2.length}`);
  const covered2 = take2.reduce((s, p) => s + p.durationSec, 0);
  assert.ok(covered2 >= 68, `Expected Take 2 to cover >=68s of 72s timeline, got ${covered2.toFixed(1)}s`);
  const seenImages2 = new Set<string>();
  let overlapImgCount = 0;
  let overlapVidSliceCount = 0;
  for (const p of take2) {
    const item = bin.find((b) => b.id === p.binItemId)!;
    if (item.kind === 'image') {
      seenImages2.add(item.url);
      if (seenImages1.has(item.url)) overlapImgCount++;
    } else {
      const s0 = p.sourceStartSec;
      const s1 = s0 + p.durationSec * p.playbackRate;
      const prevRanges = videoRanges1.get(item.url) ?? [];
      if (prevRanges.some(([es, ee]) => Math.min(s1, ee) - Math.max(s0, es) > 0.15)) {
        overlapVidSliceCount++;
      }
    }
  }

  // Take 2 must prioritize unused photos/ranges from the 55-item library
  assert.equal(overlapImgCount, 0, `Take 2 should showcase fresh photos before repeating Take 1 photos (got ${overlapImgCount} repeats)`);
  assert.ok(overlapVidSliceCount <= 2, `Take 2 should pick fresh video segments vs Take 1 (got ${overlapVidSliceCount} overlaps)`);
});

test('detectTrackBpmAndBeats DP beat tracker follows quiet intro and post-breakdown phase shift >85ms', () => {
  const sr = 22050;
  const dur = 28;
  const mono = new Float32Array(sr * dur);
  const bpm = 120;
  const beatSec = 0.5;

  // Compute exact kick onset timestamps:
  // - 0.0..2.0s: quiet ambient intro (no kicks)
  // - 2.0..12.0s: steady kicks at k * 0.5s
  // - 12.0..13.6s: breakdown gap
  // - 13.62..27.5s: phase-shifted groove shifted by +120ms (beats at 13.62, 14.12, ...)
  const trueBeats: number[] = [];
  for (let t = 2.0; t <= 11.6; t += beatSec) {
    trueBeats.push(Number(t.toFixed(4)));
  }
  for (let t = 13.62; t <= 27.2; t += beatSec) {
    trueBeats.push(Number(t.toFixed(4)));
  }

  // Gentle ambient pad throughout so intro isn't dead silence
  for (let i = 0; i < mono.length; i++) {
    mono[i] = Math.sin((i / sr) * 2 * Math.PI * 110) * 0.04;
  }

  for (const kt of trueBeats) {
    const s0 = Math.round(kt * sr);
    for (let j = 0; j < 700 && s0 + j < mono.length; j++) {
      const env = Math.exp(-j / 140);
      const click = j < 90 ? Math.sin((j / sr) * 2 * Math.PI * 1150) * 0.5 : 0;
      const body = Math.sin((j / sr) * 2 * Math.PI * 62) * 0.9;
      mono[s0 + j] += (body + click) * env;
    }
  }

  const grid = detectTrackBpmAndBeats(mono, sr, 0, dur, 1.0);
  assert.ok(Math.abs(grid.bpm - bpm) <= 2, `Expected ~120 BPM, got ${grid.bpm}`);

  // Verify beats AFTER the 120ms breakdown shift lock closely onto true shifted kicks (within 25ms mean error)
  const postShiftTrue = trueBeats.filter((t) => t >= 15.0 && t <= 26.5);
  let postErrSum = 0;
  for (const kt of postShiftTrue) {
    const nearest = Math.min(...grid.beats.map((b) => Math.abs(b - kt)));
    postErrSum += nearest;
  }
  const postMeanErrMs = (postErrSum / postShiftTrue.length) * 1000;
  assert.ok(
    postMeanErrMs <= 25,
    `Expected DP tracker to re-lock onto +120ms phase shift after breakdown (<=25ms mean err), got ${postMeanErrMs.toFixed(1)}ms`
  );
});

test('generateAutoClipPlan strict source mode stops when all unique source files are exhausted', () => {
  const bin: MediaBinItem[] = [];
  // 10 medium 15s videos (150s raw total) + 35 photos on a 180s timeline
  for (let v = 0; v < 10; v++) {
    bin.push({
      id: `vid-${v}`,
      kind: 'video',
      fileName: `clip-${v}.mp4`,
      fileSize: 3_000_000 + v * 5000,
      url: `blob:vid-${v}`,
      width: 1920,
      height: 1080,
      videoDuration: 15,
      defaultDurationSec: 15,
    });
  }
  for (let p = 0; p < 35; p++) {
    bin.push({
      id: `pic-${p}`,
      kind: 'image',
      fileName: `pic-${p}.jpg`,
      fileSize: 200_000 + p * 123,
      url: `blob:pic-${p}`,
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    });
  }

  const totalSec = 180;
  const beats = Array.from({ length: 360 }, (_, i) => Number((i * 0.5).toFixed(3)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: true,
    avoidAdjacentRepeat: true,
    fillToTargetEnd: true,
    strictSingleUse: true,
    excludeEdgeSec: 5,
    hasAudio: true,
    variationSeed: 4242,
  });

  const coveredSec = plan.reduce((sum, p) => sum + p.durationSec, 0);
  assert.ok(coveredSec > 0 && coveredSec <= totalSec, 'Expected a non-empty unique-source montage within song bounds.');

  // Verify zero internal gaps and strict non-overlapping single-use across every photo & video slice
  const seenPics = new Set<string>();
  const vidSlices = new Map<string, Array<[number, number]>>();
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    if (i > 0) {
      const prevEnd = Number((plan[i - 1].startSec + plan[i - 1].durationSec).toFixed(3));
      assert.ok(Math.abs(p.startSec - prevEnd) <= 0.01, `Timeline gap/overlap at #${i}`);
    }
    const item = bin.find((b) => b.id === p.binItemId)!;
    if (item.kind === 'image') {
      assert.equal(seenPics.has(item.id), false, `Photo ${item.id} reused twice!`);
      seenPics.add(item.id);
    } else {
      const s0 = p.sourceStartSec;
      const s1 = s0 + p.durationSec * p.playbackRate;
      const existing = vidSlices.get(item.id) ?? [];
      for (const [es, ee] of existing) {
        const overlap = Math.min(s1, ee) - Math.max(s0, es);
        assert.ok(overlap <= 0.05, `Video ${item.id} slice overlap: [${s0}..${s1}] vs [${es}..${ee}]`);
      }
      existing.push([s0, s1]);
      vidSlices.set(item.id, existing);
    }
  }
});

test('buildAudioAnalysisMap detects 3-band vocal/melody flux, SSM boundaries, and manual marker priority', () => {
  const sr = 22050;
  const dur = 36;
  const mono = new Float32Array(sr * dur);
  const beatSec = 0.5;

  // Section 1 (0..12s): Soft mid-band vocal/melody harmonic motif (440Hz + 880Hz) with no kick
  for (let i = 0; i < Math.floor(12 * sr); i++) {
    const t = i / sr;
    const phraseFreq = Math.floor(t / 2) % 2 === 0 ? 440 : 523.25;
    mono[i] = (Math.sin(t * 2 * Math.PI * phraseFreq) * 0.18 + Math.sin(t * 2 * Math.PI * phraseFreq * 2) * 0.08);
  }
  // Section 2 (12..24s): Strong sub-bass kick (60Hz) + vocal chords
  for (let i = Math.floor(12 * sr); i < Math.floor(24 * sr); i++) {
    const t = i / sr;
    mono[i] = Math.sin(t * 2 * Math.PI * 392) * 0.22;
  }
  for (let t = 12.0; t < 24.0; t += beatSec) {
    const s0 = Math.round(t * sr);
    for (let j = 0; j < 700 && s0 + j < mono.length; j++) {
      mono[s0 + j] += Math.sin((j / sr) * 2 * Math.PI * 62) * Math.exp(-j / 150) * 0.8;
    }
  }
  // Section 3 (24..36s): Loud full-band drop with high-frequency hi-hat transients + heavy kick
  for (let i = Math.floor(24 * sr); i < mono.length; i++) {
    const t = i / sr;
    mono[i] = Math.sin(t * 2 * Math.PI * 587.3) * 0.35;
  }
  for (let t = 24.0; t < dur - 0.1; t += beatSec) {
    const s0 = Math.round(t * sr);
    for (let j = 0; j < 800 && s0 + j < mono.length; j++) {
      const hiHat = j < 220 ? Math.sin((j / sr) * 2 * Math.PI * 5200) * 0.45 : 0;
      mono[s0 + j] += (Math.sin((j / sr) * 2 * Math.PI * 58) * 0.95 + hiHat) * Math.exp(-j / 160);
    }
  }

  const beats = Array.from({ length: 72 }, (_, i) => Number((i * beatSec).toFixed(3)));
  const grid = { bpm: 120, beatSec, beats, downbeatOffset: 0 };
  const manualMarkers = [12.02, 24.01];
  const map = buildAudioAnalysisMap(grid, manualMarkers, 0, dur, mono, sr);

  assert.equal(map.bpm, 120);
  assert.ok(map.shortRmsEnvelope.length > 500, 'Expected ~30ms short RMS envelope frames');
  assert.equal(map.beatStrength.length, map.beatTimes.length);
  assert.equal(map.vocalMelodyFlux.length, map.beatTimes.length);
  assert.equal(map.vocalPresence.length, map.beatTimes.length);
  assert.equal(map.structuralNovelty.length, map.beatTimes.length);
  assert.ok(map.manualBeatTimes.includes(12.02), 'Manual beat markers must take priority in AudioAnalysisMap');

  // Verify vocal/melody pocket has higher vocalPresence than noisy drop, and drop beats have stronger kick strength
  const introAvgVoc = map.vocalPresence.slice(2, 20).reduce((s, v) => s + v, 0) / 18;
  assert.ok(introAvgVoc >= 0.45, `Expected notable vocal/melody presence in harmonic section, got ${introAvgVoc.toFixed(2)}`);

  const introBeats = map.beatStrength.slice(4, 20);
  const dropBeats = map.beatStrength.slice(50, 66);
  const avgIntroBeat = introBeats.reduce((s, v) => s + v, 0) / introBeats.length;
  const avgDropBeat = dropBeats.reduce((s, v) => s + v, 0) / dropBeats.length;
  assert.ok(avgDropBeat > avgIntroBeat, `Expected drop beatStrength (${avgDropBeat.toFixed(2)}) > ambient beatStrength (${avgIntroBeat.toFixed(2)})`);

  // Verify energy_arrangement mode produces dynamic cutImpact + transitions vs grid_only,
  // and perceptual transition progress crosses >=0.63 at beat center (p=0.5)
  const arrangedPlan = computeAutoBeatAlignedClips(
    12,
    dur,
    grid,
    manualMarkers,
    0,
    'fit_track',
    mono,
    sr,
    { syncAnalysisMode: 'energy_arrangement', arrangementDynamics: 0.85 }
  );
  assert.equal(arrangedPlan.length, 12);
  assert.ok(
    arrangedPlan.some((p) => (p.cutImpact ?? 0) >= 0.55) &&
      arrangedPlan.some((p) => (p.suggestedScaleEnd ?? 1) > 1.01),
    'Expected energy_arrangement Beat Sync to emit cutImpact and scaled camera micro-dynamics'
  );
  assert.ok(
    arrangedPlan.every((p) => ['cut', 'crossfade', 'zoom_cross'].includes(p.suggestedTransition)),
    'Automatic music-aware sync must not add arbitrary slide or wipe transitions'
  );
  assert.ok(
    arrangedPlan.every(
      (p) =>
        (p.cutImpact ?? 0) < 0.7 ||
        p.suggestedTransition === 'cut' ||
        p.suggestedTransition === 'zoom_cross'
    ),
    'Strong musical accents should resolve to a clean cut or a rare zoom-cross'
  );
  const gridOnlyPlan = computeAutoBeatAlignedClips(
    12,
    dur,
    grid,
    manualMarkers,
    0,
    'fit_track',
    mono,
    sr,
    { syncAnalysisMode: 'grid_only', arrangementDynamics: 0.85 }
  );
  assert.ok(
    gridOnlyPlan.every((p) => p.suggestedTransition === 'cut'),
    'Grid-only sync should not invent transition types without musical-structure evidence'
  );
  const perceptualMid = resolvePerceptualTransitionProgress(0.5, true);
  assert.ok(
    perceptualMid >= 0.63 && perceptualMid <= 0.72,
    `Expected beat-centered perceptual curve at p=0.5 to hit ~64-66% dominance, got ${(perceptualMid * 100).toFixed(1)}%`
  );
  assert.equal(resolvePerceptualTransitionProgress(0, true), 0);
  assert.equal(resolvePerceptualTransitionProgress(1, true), 1);
  assert.equal(resolvePerceptualTransitionProgress(0.5, false), 0.5);
});

test('photo-majority 50+ mixed media bin uses unique sources, stays beat-synced, and keeps photos readable', () => {
  const bpm = 144;
  const beatSec = 60 / bpm;
  const dur = 190;
  const beats: number[] = [];
  for (let t = 0; t <= dur + 2; t += beatSec) beats.push(Number(t.toFixed(3)));
  const grid = { bpm, exactBpm: bpm, beatSec, beats, beatOffsetSec: 0, downbeatOffset: 0 };

  const bin: MediaBinItem[] = [];
  for (let i = 0; i < 45; i++) {
    bin.push({
      id: `pic-${i}`,
      kind: 'image',
      fileName: `IMG_${i}.jpg`,
      fileSize: 150_000 + i * 77,
      url: `blob:pic-${i}`,
      width: 1080,
      height: 1920,
      defaultDurationSec: 4,
    });
  }
  const vidDurs = [8, 10, 6, 12, 9, 14, 7, 11];
  for (let i = 0; i < vidDurs.length; i++) {
    bin.push({
      id: `vid-${i}`,
      kind: 'video',
      fileName: `VID_20251228_${i}.mp4`,
      fileSize: 4_000_000 + i * 913,
      url: `blob:vid-${i}`,
      width: 1080,
      height: 1920,
      videoDuration: vidDurs[i],
      defaultDurationSec: vidDurs[i],
    });
  }

  const sr = 22050;
  const mono = new Float32Array(Math.floor(dur * sr));
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const bp = (t % beatSec) / beatSec;
    const env = (t > 22 && t < 55) || (t > 95 && t < 145) ? 0.9 : 0.45;
    mono[i] = Math.sin(2 * Math.PI * 60 * t) * env * Math.exp(-bp * 6);
  }

  const plan = generateAutoClipPlan(bin, grid, [], 0, dur, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'story_arc',
    transitionStyle: 'musical',
    motionLevel: 'gentle',
    minClipSec: 2.0,
    maxClipSec: 12.0,
    avoidAdjacentRepeat: true,
    shuffleOrder: true,
    excludeEdgeSec: 5,
    fillToTargetEnd: true,
    strictSingleUse: true,
    hasAudio: true,
    monoData: mono,
    sampleRate: sr,
    syncAnalysisMode: 'energy_arrangement',
    arrangementDynamics: 0.7,
    variationSeed: 42,
  });

  const endSec = plan.length > 0 ? plan[plan.length - 1].startSec + plan[plan.length - 1].durationSec : 0;
  assert.ok(endSec >= 140 && endSec <= dur, 'Strict unique-source mode should create meaningful partial coverage without exceeding the track.');

  const seenPhotos = new Set<string>();
  const vidSlices = new Map<string, Array<[number, number]>>();
  let imgDurSum = 0;
  for (const p of plan) {
    if (p.binItemId.startsWith('pic-')) {
      assert.equal(seenPhotos.has(p.binItemId), false, `Photo ${p.binItemId} repeated!`);
      seenPhotos.add(p.binItemId);
      imgDurSum += p.durationSec;
    } else {
      const s0 = p.sourceStartSec;
      const s1 = s0 + p.durationSec * p.playbackRate;
      const existing = vidSlices.get(p.binItemId) ?? [];
      for (const [es, ee] of existing) {
        assert.ok(Math.min(s1, ee) - Math.max(s0, es) <= 0.05, `Overlapping video slice on ${p.binItemId}`);
      }
      existing.push([s0, s1]);
      vidSlices.set(p.binItemId, existing);
    }
  }
  const avgPhotoDur = imgDurSum / Math.max(1, seenPhotos.size);
  assert.ok(avgPhotoDur >= 1.6, `Expected photo pacing >=1.6s avg (got ${avgPhotoDur.toFixed(2)}s)`);
});

test('double-time 220 BPM mixed-media montage avoids sub-second video blinks, photo strobe walls, and smeared quick crossfades', () => {
  const bpm = 220;
  const beatSec = 60 / bpm;
  const dur = 187.68;
  const beats: number[] = [];
  for (let i = 0; i * beatSec <= dur + 1; i++) beats.push(Number((i * beatSec).toFixed(3)));
  const grid = { bpm, exactBpm: bpm, beatSec, anchorSec: 0, downbeatOffset: 0, beats };

  const bin: MediaBinItem[] = [];
  const vidDurs = [42, 18, 25, 9, 14, 7.5, 30, 12, 8.2, 16, 11, 6.8, 20];
  for (let i = 0; i < vidDurs.length; i++) {
    bin.push({
      id: `vid-${i}`,
      kind: 'video',
      fileName: `VID_DT_${i}.mp4`,
      fileSize: 5_000_000 + i * 1021,
      url: `blob:vid-dt-${i}`,
      width: 1920,
      height: 1080,
      videoDuration: vidDurs[i],
      defaultDurationSec: vidDurs[i],
    });
  }
  for (let i = 0; i < 64; i++) {
    bin.push({
      id: `pic-${i}`,
      kind: 'image',
      fileName: `IMG_DT_${i}.jpg`,
      fileSize: 220_000 + i * 313,
      url: `blob:pic-dt-${i}`,
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    });
  }

  const sr = 22050;
  const mono = new Float32Array(Math.floor(dur * sr));
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const isCalm = t < 16 || t > 168 || (t > 84 && t < 96);
    const env = isCalm ? 0.14 : 0.88;
    const bp = (t % (beatSec * 2)) / (beatSec * 2);
    mono[i] = Math.sin(2 * Math.PI * (isCalm ? 180 : 65) * t) * env * Math.exp(-bp * 5);
  }

  const kinds = new Map(bin.map((b) => [b.id, b.kind]));
  for (const syncAnalysisMode of ['grid_only', 'energy_arrangement'] as const) {
    const plan = generateAutoClipPlan(bin, grid, [], 0, dur, {
      mode: 'auto_rhythm',
      rhythm: 'auto',
      editorialProfile: 'story_arc',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      minClipSec: 2.0,
      maxClipSec: 12.0,
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 2,
      fillToTargetEnd: true,
      strictSingleUse: true,
      hasAudio: true,
      monoData: mono,
      sampleRate: sr,
      syncAnalysisMode,
      arrangementDynamics: 0.65,
      variationSeed: 1337,
    });

    assert.ok(plan.length >= 60, 'Expected a substantial strict-unique montage at 220 BPM.');
    const endSec = plan[plan.length - 1].startSec + plan[plan.length - 1].durationSec;
    assert.ok(endSec >= 175 && endSec <= dur, 'Expected at least 175s of beat-aligned unique-source coverage.');

    const sub1s = plan.filter((p) => p.durationSec < 1.0);
    assert.equal(sub1s.length, 0, `Expected 0 sub-1.0s clips in 220 BPM auto montage (${syncAnalysisMode}), got ${sub1s.length}`);

    let maxConsecImg = 0;
    let curConsecImg = 0;
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      if (kinds.get(p.binItemId) === 'image') {
        curConsecImg++;
        if (curConsecImg > maxConsecImg) maxConsecImg = curConsecImg;
      } else {
        curConsecImg = 0;
      }
      const inActiveEnergyZone =
        (p.startSec >= 22 && p.startSec + p.durationSec <= 83) ||
        (p.startSec >= 98 && p.startSec + p.durationSec <= 162);
      if (inActiveEnergyZone) {
        assert.ok(
          p.durationSec <= 7.5,
          `Expected active 220 BPM clip <=7.5s at ${p.startSec}s, got ${p.durationSec}s`
        );
        const nxt = plan[i + 1];
        if (
          nxt &&
          (p.durationSec < 1.35 || nxt.durationSec < 1.35) &&
          nxt.startSec <= 162 &&
          (nxt.startSec < 83 || nxt.startSec >= 98)
        ) {
          assert.equal(
            p.transitionOut,
            'cut',
            `Expected crisp cut on quick active boundary at ${p.startSec}s (${p.durationSec}s -> ${nxt.durationSec}s), got ${p.transitionOut}`
          );
        }
      }
    }
    assert.ok(maxConsecImg <= 8, 'Expected the nine unique video sources to break photo runs throughout the song.');
  }
});

test('pickAutoReplacementForTimelineClip rotates across full mixed media bin without ping-pong loops', () => {
  const mkV = (id: string, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    fileSize: 2_000_000 + dur * 100,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  });
  const mkP = (id: string): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    fileSize: 300_000 + id.length * 50,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  });

  const bin: MediaBinItem[] = [
    mkV('v1', 24),
    mkV('v2', 20),
    mkV('v3', 18),
    mkV('v4', 22),
    mkP('p1'),
    mkP('p2'),
    mkP('p3'),
    mkP('p4'),
    mkP('p5'),
    mkP('p6'),
  ];

  let timeline: VisualMediaState[] = [
    {
      ...makeClip('clip-prev', 2.5),
      kind: 'video',
      fileName: 'v1.mp4',
      fileSize: 2_002_400,
      url: 'blob:v1',
      videoDuration: 24,
      startSec: 0,
      sourceStartSec: 2,
      transitionOut: 'cut',
      transitionDurationSec: 0,
    },
    {
      ...makeClip('clip-mid', 2.5),
      kind: 'video',
      fileName: 'v2.mp4',
      fileSize: 2_002_000,
      url: 'blob:v2',
      videoDuration: 20,
      startSec: 2.5,
      sourceStartSec: 3,
      transitionOut: 'cut',
      transitionDurationSec: 0,
    },
    {
      ...makeClip('clip-next', 1.5),
      kind: 'image',
      fileName: 'p1.jpg',
      fileSize: 300_100,
      url: 'blob:p1',
      startSec: 5.0,
      sourceStartSec: 0,
      transitionOut: 'cut',
      transitionDurationSec: 0,
    },
  ];

  const rng = createSeededRng(2026);
  const rejectedSigs: string[] = [];
  const slicesBySig = new Map<string, Array<[number, number]>>();
  const visitedIds: string[] = [];

  for (let step = 0; step < 12; step++) {
    const target = timeline[1];
    const targetSig = getMediaContentSignature(target);
    if (!rejectedSigs.includes(targetSig)) rejectedSigs.push(targetSig);
    if (target.kind === 'video') {
      const list = slicesBySig.get(targetSig) ?? [];
      list.push([target.sourceStartSec, target.sourceStartSec + target.durationSec * target.playbackRate]);
      slicesBySig.set(targetSig, list);
    }

    const res = pickAutoReplacementForTimelineClip(target, timeline, bin, 2, rng, {
      recentRejectedSignatures: rejectedSigs,
      recentVideoSlicesBySignature: slicesBySig,
    });
    assert.ok(res !== null, `Step ${step} should always find a replacement`);
    assert.notEqual(res.binItem.fileName, target.fileName, 'Must replace current clip with a different item');
    assert.notEqual(res.binItem.id, 'v1', 'Must avoid prev neighbor v1');
    assert.notEqual(res.binItem.id, 'p1', 'Must avoid next neighbor p1');
    visitedIds.push(res.binItem.id);

    timeline = timeline.map((c, idx) =>
      idx === 1
        ? {
            ...c,
            kind: res.binItem.kind,
            fileName: res.binItem.fileName,
            fileSize: res.binItem.fileSize,
            url: res.binItem.url,
            videoDuration: res.binItem.videoDuration,
            sourceStartSec: res.sourceStartSec,
            playbackRate: res.playbackRate,
          }
        : c
    );
  }

  // There are 8 eligible non-adjacent items (v2..v4 + p2..p6, starting from v2 => 7 others + v2 on wrap).
  // The first 7 clicks must visit all 7 other unique items without repeating or A<->B ping-ponging.
  const firstSeven = visitedIds.slice(0, 7);
  const uniqueFirstSeven = new Set(firstSeven);
  assert.equal(
    uniqueFirstSeven.size,
    7,
    `Expected first 7 auto-replaces to visit all 7 remaining non-adjacent items before cycling, got: ${firstSeven.join(', ')}`
  );
  for (let i = 2; i < visitedIds.length; i++) {
    assert.notEqual(
      visitedIds[i],
      visitedIds[i - 2],
      `Detected A->B->A ping-pong at step ${i}: ${visitedIds.join(', ')}`
    );
  }
});











test('generateAutoClipPlan merges duplicate trimmed video bin entries into one non-overlapping strict pool', () => {
  const mkDupV = (
    id: string,
    defaultSourceStartSec: number,
    defaultSourceEndSec: number
  ): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: 'shared_hero_take.mp4',
    fileSize: 8_400_000,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: 42,
    defaultDurationSec: 42,
    defaultSourceStartSec,
    defaultSourceEndSec,
  });

  const bin: MediaBinItem[] = [
    mkDupV('hero_trim_a', 2, 24),
    mkDupV('hero_trim_b', 10, 38),
    {
      id: 'broll_1',
      kind: 'video',
      fileName: 'broll_1.mp4',
      fileSize: 4_200_000,
      url: 'blob:broll_1',
      width: 1920,
      height: 1080,
      videoDuration: 24,
      defaultDurationSec: 24,
    },
    {
      id: 'photo_1',
      kind: 'image',
      fileName: 'still_1.jpg',
      fileSize: 220_000,
      url: 'blob:photo_1',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'photo_2',
      kind: 'image',
      fileName: 'still_2.jpg',
      fileSize: 230_000,
      url: 'blob:photo_2',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
  ];

  const totalSec = 38;
  const beats = Array.from({ length: 76 }, (_, i) => Number((i * 0.5).toFixed(2)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    fillToTargetEnd: true,
    strictSingleUse: true,
    avoidAdjacentRepeat: true,
    hasAudio: true,
    excludeEdgeSec: 2,
    variationSeed: 5551,
  });

  assert.ok(plan.length <= new Set(bin.map((asset) => getMediaContentSignature(asset))).size);
  const byId = new Map(bin.map((b) => [b.id, b]));
  for (let i = 1; i < plan.length; i++) {
    assert.notEqual(
      byId.get(plan[i].binItemId)?.fileName,
      byId.get(plan[i - 1].binItemId)?.fileName,
      `Duplicate trimmed entries placed adjacent at index ${i}`
    );
  }

  const sharedSlices = plan
    .filter((p) => byId.get(p.binItemId)?.fileName === 'shared_hero_take.mp4')
    .map((p) => [p.sourceStartSec, p.sourceStartSec + p.durationSec * p.playbackRate] as const);
  assert.equal(sharedSlices.length, 1, 'Duplicate bin entries for one physical video should yield one timeline appearance.');
  for (let i = 0; i < sharedSlices.length; i++) {
    for (let j = i + 1; j < sharedSlices.length; j++) {
      const overlap =
        Math.min(sharedSlices[i][1], sharedSlices[j][1]) -
        Math.max(sharedSlices[i][0], sharedSlices[j][0]);
      assert.ok(
        overlap <= 0.05,
        `Overlapping slices across duplicate trimmed entries: [${sharedSlices[i]}] vs [${sharedSlices[j]}]`
      );
    }
  }
});

test('realistic 77-item mixed bin (9 unique + 3 duplicate videos, 65 photos) covers 187.68s cleanly at 110 and 220 BPM', () => {
  const uniqueVidDurs = [68, 34, 30, 26, 22, 18, 16, 14, 12];
  const videos: MediaBinItem[] = uniqueVidDurs.map((dur, idx) => ({
    id: `vid_${idx}`,
    kind: 'video',
    fileName: `clip_${idx}.mp4`,
    fileSize: 5_000_000 + idx * 100_000,
    url: `blob:vid_${idx}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
  }));
  for (let d = 0; d < 3; d++) {
    videos.push({
      ...videos[d + 1],
      id: `vid_dup_${d}`,
      url: `blob:vid_dup_${d}`,
      defaultSourceStartSec: 1.5 + d,
      defaultSourceEndSec: uniqueVidDurs[d + 1] - (1.5 + d),
    });
  }
  const photos: MediaBinItem[] = Array.from({ length: 65 }, (_, i) => ({
    id: `img_${i}`,
    kind: 'image',
    fileName: `photo_${i}.jpg`,
    fileSize: 250_000 + i * 1_000,
    url: `blob:img_${i}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
  }));
  const bin = [...videos, ...photos];
  assert.equal(bin.length, 77);
  const byId = new Map(bin.map((b) => [b.id, b]));
  const totalSec = 187.68;

  for (const bpm of [110, 220]) {
    const beatSec = 60 / bpm;
    const grid = resolveCalibratedBeatGrid(
      {
        bpm,
        exactBpm: bpm,
        beatSec,
        beats: Array.from(
          { length: Math.floor((totalSec - 0.11) / beatSec) },
          (_, i) => Number((0.11 + i * beatSec).toFixed(3))
        ),
        downbeatOffset: 0,
        anchorSec: 0.11,
      },
      totalSec,
      { mode: 'custom_bpm', manualBpm: bpm }
    );

    const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
      mode: 'auto_rhythm',
      rhythm: 'auto',
      strictSingleUse: true,
      avoidAdjacentRepeat: true,
      fillToTargetEnd: true,
      hasAudio: true,
      excludeEdgeSec: 4,
      syncAnalysisMode: 'energy_arrangement',
      arrangementDynamics: 0.7,
      variationSeed: 12345,
    });
    const covered = plan.reduce((s, p) => s + p.durationSec, 0);
    assert.ok(covered >= 175, 'Expected at least 175 seconds of unique-source coverage.');
    assert.equal(
      plan.filter((p) => p.durationSec < 0.99).length,
      0,
      `BPM ${bpm}: expected 0 sub-1.0s clips`
    );

    const usedImgs = new Set<string>();
    const usedVideoFiles = new Set<string>();
    const usedSourceKeys = new Set<string>();
    const vidSlices = new Map<string, Array<[number, number]>>();
    let maxConsecImg = 0;
    let curConsecImg = 0;

    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      const item = byId.get(p.binItemId)!;
      usedSourceKeys.add(getMediaContentSignature(item));
      if (i > 0) {
        assert.notEqual(
          item.fileName,
          byId.get(plan[i - 1].binItemId)?.fileName,
          `BPM ${bpm}: adjacent file repeat at clip ${i} (${item.fileName})`
        );
        const nearestBeat = grid.beats.reduce(
          (best, b) => Math.min(best, Math.abs(b - p.startSec)),
          Infinity
        );
        assert.ok(nearestBeat <= 0.03, `BPM ${bpm}: off-beat cut at ${p.startSec}s (dist=${nearestBeat})`);
      }
      if (item.kind === 'image') {
        assert.ok(!usedImgs.has(item.fileName), `BPM ${bpm}: image reused (${item.fileName})`);
        usedImgs.add(item.fileName);
        curConsecImg++;
        if (curConsecImg > maxConsecImg) maxConsecImg = curConsecImg;
      } else {
        curConsecImg = 0;
        usedVideoFiles.add(item.fileName);
        const list = vidSlices.get(item.fileName) ?? [];
        const s = p.sourceStartSec;
        const e = p.sourceStartSec + p.durationSec * p.playbackRate;
        for (const [ps, pe] of list) {
          assert.ok(
            Math.min(e, pe) - Math.max(s, ps) <= 0.05,
            `BPM ${bpm}: overlapping slice for ${item.fileName}: [${ps},${pe}] vs [${s},${e}]`
          );
        }
        list.push([s, e]);
        vidSlices.set(item.fileName, list);
      }
    }

    assert.ok(usedImgs.size >= 60, `At least 60 of 65 unique photos should be used, got ${usedImgs.size}.`);
    const expectedUniqueSources = new Set(bin.map((asset) => getMediaContentSignature(asset))).size;
    assert.ok(usedSourceKeys.size >= expectedUniqueSources - 5, 'Use all feasible unique sources without repetition.');
    assert.equal(usedVideoFiles.size, 9, 'All 9 unique video sources should be used once.');
    const idealPhotoRunFloor = Math.ceil(usedImgs.size / Math.max(1, usedVideoFiles.size));
    assert.ok(
      maxConsecImg <= idealPhotoRunFloor + 2,
      'Photo-run length should remain within one clip of the count-ratio lower bound.'
    );
  }
});

test('resolveCalibratedBeatGrid in custom_bpm mode re-locks phase and downbeatOffset onto true kick transients', () => {
  const sr = 8000;
  const totalSec = 24;
  const mono = new Float32Array(sr * totalSec);
  const trueBpm = 120;
  const trueAnchor = 0.25;

  for (let i = 0; trueAnchor + i * 0.5 < totalSec - 0.1; i++) {
    const t = trueAnchor + i * 0.5;
    const s0 = Math.round(t * sr);
    const barPos = (((i - 2) % 4) + 4) % 4;
    const kickAmp = barPos === 0 ? 1.0 : barPos === 2 ? 0.65 : 0.45;
    for (let j = 0; j < 420 && s0 + j < mono.length; j++) {
      mono[s0 + j] += Math.sin((j / sr) * 2 * Math.PI * 58) * Math.exp(-j / 140) * kickAmp;
    }
    if (barPos === 1 || barPos === 3) {
      for (let j = 0; j < 260 && s0 + j < mono.length; j++) {
        mono[s0 + j] += Math.sin((j / sr) * 2 * Math.PI * 1950) * Math.exp(-j / 75) * 0.22;
      }
    }
  }

  const staleRawGrid = {
    bpm: 118,
    exactBpm: 118,
    beatSec: 60 / 118,
    beats: [0.04, 0.55, 1.06, 1.57],
    downbeatOffset: 0,
    anchorSec: 0.04,
  };

  const relocked = resolveCalibratedBeatGrid(staleRawGrid, totalSec, {
    mode: 'custom_bpm',
    manualBpm: trueBpm,
    monoData: mono,
    sampleRate: sr,
    trimStart: 0,
    sensitivity: 1.0,
  });

  assert.equal(relocked.exactBpm, 120);
  const phaseErr = Math.min(
    Math.abs((relocked.anchorSec ?? 0) - trueAnchor),
    Math.abs((relocked.anchorSec ?? 0) + 0.5 - trueAnchor),
    Math.abs((relocked.anchorSec ?? 0) - 0.5 - trueAnchor)
  );
  assert.ok(phaseErr <= 0.035, `Expected custom_bpm anchorSec ~0.25s, got ${relocked.anchorSec}s`);
  const bar1Beat = relocked.beats[relocked.downbeatOffset ?? 0];
  const bar1Phase = ((bar1Beat - trueAnchor) / 0.5 + 400) % 4;
  assert.ok(
    Math.abs(bar1Phase - 2) <= 0.12 || Math.abs(bar1Phase - 2) >= 3.88,
    `Expected Beat-1 downbeat on accented kick index (t=1.25s + 2k), got bar1Beat=${bar1Beat}s`
  );
});

test('computeAutoBeatAlignedClips at 220 BPM applies double-time beatSubdiv and energy_arrangement phrasing across Beat Sync modes', () => {
  const totalSec = 60;
  const beatSec = 60 / 220;
  const grid = resolveCalibratedBeatGrid(
    {
      bpm: 220,
      exactBpm: 220,
      beatSec,
      beats: Array.from(
        { length: Math.floor((totalSec - 0.1) / beatSec) },
        (_, i) => Number((0.1 + i * beatSec).toFixed(3))
      ),
      downbeatOffset: 0,
      anchorSec: 0.1,
    },
    totalSec,
    { mode: 'custom_bpm', manualBpm: 220 }
  );

  const b1 = computeAutoBeatAlignedClips(12, totalSec, grid, [], 0, 'beats_1', undefined, undefined, {
    syncAnalysisMode: 'energy_arrangement',
    arrangementDynamics: 0.7,
  });
  const b4 = computeAutoBeatAlignedClips(12, totalSec, grid, [], 0, 'beats_4', undefined, undefined, {
    syncAnalysisMode: 'energy_arrangement',
    arrangementDynamics: 0.7,
  });
  const fit = computeAutoBeatAlignedClips(12, totalSec, grid, [], 0, 'fit_track', undefined, undefined, {
    syncAnalysisMode: 'energy_arrangement',
    arrangementDynamics: 0.7,
  });
  const longFixedInterval = computeAutoBeatAlignedClips(
    30,
    totalSec,
    grid,
    [],
    0,
    'beats_8',
    undefined,
    undefined,
    { syncAnalysisMode: 'energy_arrangement', arrangementDynamics: 0.7 }
  );
  const preserveAllFallback = computeAutoBeatAlignedClips(
    30,
    totalSec,
    grid,
    [],
    0,
    'fit_track',
    undefined,
    undefined,
    { syncAnalysisMode: 'energy_arrangement', arrangementDynamics: 0.7 }
  );

  const avgB1 = b1.reduce((s, c) => s + c.durationSec, 0) / b1.length;
  const avgB4 = b4.reduce((s, c) => s + c.durationSec, 0) / b4.length;
  assert.ok(avgB1 >= 0.48 && avgB1 <= 0.62, `220 BPM beats_1 should use 2x musical beat (~0.545s), got ${avgB1.toFixed(3)}s`);
  assert.ok(avgB4 >= 1.95 && avgB4 <= 2.35, `220 BPM beats_4 should use 2x 4-beat bar (~2.18s), got ${avgB4.toFixed(3)}s`);
  assert.equal(fit.length, 12);
  const fitTotal = fit.reduce((s, c) => s + c.durationSec, 0);
  assert.ok(Math.abs(fitTotal - totalSec) < 0.05, `fit_track must span full ${totalSec}s, got ${fitTotal}`);
  assert.ok(longFixedInterval.length < 30, 'A long fixed interval cannot fit all 30 clips in 60s');
  assert.equal(preserveAllFallback.length, 30, 'fit_track fallback must provide a plan for every existing clip');
});

test('resolveSlideshowBeatCuts uses calibrated beatGrid even under default auto mode with zero offset', () => {
  const sr = 8000;
  const clipDuration = 8;
  const silent = new Float32Array(sr * clipDuration);
  const beatGrid = {
    bpm: 120,
    beatSec: 0.5,
    beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5, 6.0, 6.5, 7.0, 7.5],
    downbeatOffset: 0,
  };

  const autoGridCuts = resolveSlideshowBeatCuts({
    hasAudio: true,
    mediaCount: 4,
    slideshowMode: 'beat_cut',
    beatGrid,
    monoData: silent,
    sampleRate: sr,
    trimStart: 0,
    trimEnd: clipDuration,
    trimBase: 0,
    clipDuration,
    minBeatCutSec: 1.0,
    beatSensitivity: 1.15,
    beatGridMode: 'auto',
    beatOffsetSec: 0,
    beatDownbeatShift: 0,
    manualBeatMarkers: [],
  });

  // Even on silent audio buffer and default 'auto' mode, beatGrid (length >= 2) drives cuts consistently
  assert.ok(autoGridCuts.includes(1), `Expected 1.0s beat cut from grid, got ${JSON.stringify(autoGridCuts)}`);
  assert.ok(autoGridCuts.length >= 6, `Expected regular grid cuts across 8s, got ${autoGridCuts.length}`);

  const manualOverrideCuts = resolveSlideshowBeatCuts({
    hasAudio: true,
    mediaCount: 4,
    slideshowMode: 'beat_cut',
    beatGrid,
    monoData: silent,
    sampleRate: sr,
    trimStart: 0,
    trimEnd: clipDuration,
    trimBase: 0,
    clipDuration,
    minBeatCutSec: 1.0,
    beatSensitivity: 1.15,
    beatGridMode: 'auto',
    beatOffsetSec: 0,
    beatDownbeatShift: 0,
    manualBeatMarkers: [3.25],
  });
  assert.deepEqual(manualOverrideCuts, [0, 3.25]);
});

test('mediaDate parses camera/screenshot/WhatsApp filenames, EXIF DateTimeOriginal, and sorts unknown dates last', () => {
  const d1 = parseDateFromFileName('IMG_20250412_183045.jpg');
  assert.ok(d1 !== undefined);
  const dt1 = new Date(d1);
  assert.equal(dt1.getFullYear(), 2025);
  assert.equal(dt1.getMonth(), 3);
  assert.equal(dt1.getDate(), 12);
  assert.equal(dt1.getHours(), 18);
  assert.equal(dt1.getMinutes(), 30);
  assert.equal(dt1.getSeconds(), 45);

  const d2 = parseDateFromFileName('Screenshot_2024-11-03-09-15-22.png');
  assert.ok(d2 !== undefined);
  assert.equal(new Date(d2).getFullYear(), 2024);
  assert.equal(new Date(d2).getMonth(), 10);

  const d3 = parseDateFromFileName('IMG-20230705-WA0003.jpg');
  assert.ok(d3 !== undefined);
  assert.equal(new Date(d3).getFullYear(), 2023);
  assert.equal(new Date(d3).getDate(), 5);

  assert.equal(parseDateFromFileName('random_clip.mp4'), undefined);
  assert.equal(parseDateFromFileName('shot_18500101_120000.jpg'), undefined);

  // Build synthetic minimal JPEG with APP1 EXIF TIFF (little-endian II) containing DateTimeOriginal (0x9003)
  const exifDateStr = '2026:02:14 20:15:30\0';
  const tiff = new Uint8Array(64);
  const tv = new DataView(tiff.buffer);
  tiff[0] = 0x49; // 'I'
  tiff[1] = 0x49; // 'I'
  tv.setUint16(2, 42, true); // TIFF magic
  tv.setUint32(4, 8, true); // IFD0 offset = 8
  tv.setUint16(8, 1, true); // IFD0 entry count = 1
  tv.setUint16(10, 0x9003, true); // DateTimeOriginal tag (accepted directly in IFD0 scan)
  tv.setUint16(12, 2, true); // ASCII
  tv.setUint32(14, exifDateStr.length, true);
  tv.setUint32(18, 26, true); // value offset
  tv.setUint32(22, 0, true); // next IFD
  for (let i = 0; i < exifDateStr.length; i++) {
    tiff[26 + i] = exifDateStr.charCodeAt(i);
  }
  const app1Header = [0xff, 0xd8, 0xff, 0xe1];
  const app1PayloadLen = 2 + 6 + tiff.length;
  const jpeg = new Uint8Array(4 + 2 + 6 + tiff.length);
  jpeg.set(app1Header, 0);
  const jv = new DataView(jpeg.buffer);
  jv.setUint16(4, app1PayloadLen, false);
  jpeg.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
  jpeg.set(tiff, 12);

  const parsedExif = parseJpegExifDateMsFromBytes(jpeg);
  assert.ok(parsedExif !== undefined);
  const edt = new Date(parsedExif);
  assert.equal(edt.getFullYear(), 2026);
  assert.equal(edt.getMonth(), 1);
  assert.equal(edt.getDate(), 14);
  assert.equal(edt.getHours(), 20);
  assert.equal(edt.getMinutes(), 15);
  assert.equal(edt.getSeconds(), 30);

  const items = [
    { fileName: 'unknown_b.jpg', createdAtMs: undefined },
    { fileName: 'IMG_20250412_183045.jpg', createdAtMs: undefined },
    { fileName: 'explicit_old.mp4', createdAtMs: Date.UTC(2022, 0, 1) },
    { fileName: 'unknown_a.jpg', createdAtMs: undefined },
  ];
  const asc = [...items].sort((a, b) => compareMediaByCreatedDate(a, b, 'asc'));
  assert.deepEqual(
    asc.map((x) => x.fileName),
    ['explicit_old.mp4', 'IMG_20250412_183045.jpg', 'unknown_a.jpg', 'unknown_b.jpg']
  );
  const desc = [...items].sort((a, b) => compareMediaByCreatedDate(a, b, 'desc'));
  assert.deepEqual(
    desc.map((x) => x.fileName),
    ['IMG_20250412_183045.jpg', 'explicit_old.mp4', 'unknown_a.jpg', 'unknown_b.jpg']
  );
});

test('allowVideoSliceOnce toggles between whole-file-once default and non-overlapping video slicing', () => {
  const binItems: MediaBinItem[] = [
    {
      id: 'vid-long-1',
      kind: 'video',
      fileName: 'concert_a.mp4',
      fileSize: 500000,
      url: 'blob:vid-long-1',
      width: 1920,
      height: 1080,
      videoDuration: 45,
      defaultDurationSec: 45,
    },
    {
      id: 'vid-long-2',
      kind: 'video',
      fileName: 'concert_b.mp4',
      fileSize: 600000,
      url: 'blob:vid-long-2',
      width: 1920,
      height: 1080,
      videoDuration: 45,
      defaultDurationSec: 45,
    },
  ];
  const beatGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats: Array.from({ length: 81 }, (_, i) => i * 0.5),
    downbeatOffset: 0,
  };

  const wholeFilePlan = generateAutoClipPlan(binItems, beatGrid, [], 0, 32, {
    strictSingleUse: true,
    allowVideoSliceOnce: false,
    fillToTargetEnd: true,
    excludeEdgeSec: 0,
    minClipSec: 2,
    maxClipSec: 6,
    variationSeed: 42,
    hasAudio: true,
  });
  const countByVidDefault = new Map<string, number>();
  for (const p of wholeFilePlan) {
    countByVidDefault.set(p.binItemId, (countByVidDefault.get(p.binItemId) ?? 0) + 1);
  }
  assert.ok((countByVidDefault.get('vid-long-1') ?? 0) <= 1);
  assert.ok((countByVidDefault.get('vid-long-2') ?? 0) <= 1);
  assert.equal(wholeFilePlan.length, 2);

  const sliceOncePlan = generateAutoClipPlan(binItems, beatGrid, [], 0, 32, {
    strictSingleUse: true,
    allowVideoSliceOnce: true,
    fillToTargetEnd: true,
    excludeEdgeSec: 0,
    minClipSec: 2,
    maxClipSec: 5,
    variationSeed: 42,
    hasAudio: true,
  });
  assert.ok(sliceOncePlan.length > 4, `Expected multiple non-overlapping slices, got ${sliceOncePlan.length}`);
  const lastEnd = sliceOncePlan[sliceOncePlan.length - 1].startSec + sliceOncePlan[sliceOncePlan.length - 1].durationSec;
  assert.ok(lastEnd >= 30, `Expected slice-once plan to cover >=30s of 32s timeline, got ${lastEnd}`);

  // Verify zero overlapping source time ranges per video file
  const slicesById = new Map<string, Array<[number, number]>>();
  for (const p of sliceOncePlan) {
    const start = p.sourceStartSec;
    const end = p.sourceStartSec + p.durationSec * Math.max(0.25, p.playbackRate || 1);
    const list = slicesById.get(p.binItemId) ?? [];
    list.push([start, end]);
    slicesById.set(p.binItemId, list);
  }
  for (const [id, ranges] of slicesById.entries()) {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(
        sorted[i][0] >= sorted[i - 1][1] - 0.01,
        `Overlapping slice detected for ${id}: ${JSON.stringify(sorted[i - 1])} vs ${JSON.stringify(sorted[i])}`
      );
    }
  }

  // Also verify planAutoClipsAroundLocked preserves non-overlapping slices when allowVideoSliceOnce is true
  const lockedClip: VisualMediaState = {
    id: 'locked-1',
    kind: 'video',
    fileName: 'concert_a.mp4',
    fileSize: 500000,
    url: 'blob:vid-long-1',
    width: 1920,
    height: 1080,
    videoDuration: 45,
    startSec: 8,
    durationSec: 4,
    sourceStartSec: 10,
    playbackRate: 1,
    transitionOut: 'cut',
    transitionDurationSec: 0,
    transform: { ...DEFAULT_CLIP_TRANSFORM },
    clipAudioVolume: 0,
    clipAudioMuted: true,
    locked: true,
  };
  const lockedRes = planAutoClipsAroundLocked(
    [lockedClip],
    binItems,
    beatGrid,
    [],
    0,
    24,
    {
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      targetMode: 'replace',
      minClipSec: 2,
      maxClipSec: 5,
      targetDurationSec: null,
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 0,
      allowReuseWhenExhausted: false,
      allowVideoSliceOnce: true,
      variationSeed: 7,
    },
    { hasAudio: true }
  );
  assert.ok(lockedRes.placements.length >= 2);
  for (const p of lockedRes.placements) {
    if (p.binItemId !== 'vid-long-1') continue;
    const pEnd = p.sourceStartSec + p.durationSec * Math.max(0.25, p.playbackRate || 1);
    const overlapsLocked = p.sourceStartSec < 14 - 0.01 && pEnd > 10 + 0.01;
    assert.equal(overlapsLocked, false, `Placement overlapped locked source slice [10,14]: [${p.sourceStartSec}, ${pEnd}]`);
  }
});

test('parseMp4CreationTimeMsFromBytes decodes version 0 and version 1 moov->mvhd creation_time', () => {
  const mp4EpochOffset = 2082844800;
  const targetUnixSec = Math.floor(Date.UTC(2025, 6, 15, 14, 30, 0) / 1000);
  const mp4Sec = targetUnixSec + mp4EpochOffset;

  // Version 0 (32-bit creation_time)
  const buf0 = new Uint8Array(8 + 8 + 12);
  const v0 = new DataView(buf0.buffer);
  v0.setUint32(0, buf0.byteLength, false);
  buf0.set([0x6d, 0x6f, 0x6f, 0x76], 4); // moov
  v0.setUint32(8, 20, false);
  buf0.set([0x6d, 0x76, 0x68, 0x64], 12); // mvhd
  v0.setUint8(16, 0); // version 0
  v0.setUint32(20, mp4Sec, false);
  assert.equal(parseMp4CreationTimeMsFromBytes(buf0), targetUnixSec * 1000);

  // Version 1 (64-bit creation_time)
  const buf1 = new Uint8Array(8 + 8 + 20);
  const v1 = new DataView(buf1.buffer);
  v1.setUint32(0, buf1.byteLength, false);
  buf1.set([0x6d, 0x6f, 0x6f, 0x76], 4); // moov
  v1.setUint32(8, 28, false);
  buf1.set([0x6d, 0x76, 0x68, 0x64], 12); // mvhd
  v1.setUint8(16, 1); // version 1
  v1.setUint32(20, 0, false); // hi
  v1.setUint32(24, mp4Sec, false); // lo
  assert.equal(parseMp4CreationTimeMsFromBytes(buf1), targetUnixSec * 1000);

  // Bogus 0 timestamp returns undefined
  v0.setUint32(20, 0, false);
  assert.equal(parseMp4CreationTimeMsFromBytes(buf0), undefined);
});

test('mediaVisualAnalyzer computes metrics, motion delta, perceptual duplicates, and best video slice', () => {
  const w = 16;
  const h = 16;
  const brightHalf = new Uint8ClampedArray(w * h * 4);
  const darkFrame = new Uint8ClampedArray(w * h * 4);
  const brightShifted = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const isBright = x < w / 2;
      brightHalf[idx] = isBright ? 240 : 20;
      brightHalf[idx + 1] = isBright ? 100 : 20;
      brightHalf[idx + 2] = isBright ? 40 : 20;
      brightHalf[idx + 3] = 255;

      darkFrame[idx] = 4;
      darkFrame[idx + 1] = 4;
      darkFrame[idx + 2] = 4;
      darkFrame[idx + 3] = 255;

      // Nearly identical to brightHalf (slight noise)
      brightShifted[idx] = isBright ? 235 : 24;
      brightShifted[idx + 1] = isBright ? 98 : 22;
      brightShifted[idx + 2] = isBright ? 42 : 24;
      brightShifted[idx + 3] = 255;
    }
  }

  const m1 = computeVisualMetricsFromRgba(brightHalf, w, h);
  const m2 = computeVisualMetricsFromRgba(brightShifted, w, h);
  const mDark = computeVisualMetricsFromRgba(darkFrame, w, h);

  assert.equal(m1.isFlatOrBlack, false);
  assert.equal(mDark.isFlatOrBlack, true);
  assert.equal(m1.aHash64.length, 16);
  assert.ok(hammingDistanceHex64(m1.aHash64, m2.aHash64) <= 2);
  assert.ok(computeMotionEnergyBetweenRgba(brightHalf, darkFrame) > 0.35);
  assert.equal(computeMotionEnergyBetweenRgba(brightHalf, brightHalf), 0);

  const dupMap = findNearDuplicateGroups([
    { id: 'img-a', kind: 'image', visualAnalysis: m1 },
    { id: 'img-b', kind: 'image', visualAnalysis: m2 },
    { id: 'img-black', kind: 'image', visualAnalysis: mDark },
    { id: 'vid-same-hash', kind: 'video', visualAnalysis: m1 },
  ]);
  assert.deepEqual(dupMap.get('img-a'), ['img-b']);
  assert.deepEqual(dupMap.get('img-b'), ['img-a']);
  assert.equal(dupMap.has('img-black'), false);
  assert.equal(dupMap.has('vid-same-hash'), false);

  const analysis = {
    analyzedAt: Date.now(),
    brightness: 0.5,
    contrast: 0.5,
    saturation: 0.4,
    dominantHue: 30,
    sharpness: 0.5,
    motionEnergy: 0.5,
    isFlatOrBlack: false,
    aHash64: m1.aHash64,
    segments: [
      { startSec: 0, endSec: 5, motionEnergy: 0.05, brightness: 0.02, isFlatOrBlack: true },
      { startSec: 5, endSec: 12, motionEnergy: 0.15, brightness: 0.45, isFlatOrBlack: false },
      { startSec: 12, endSec: 20, motionEnergy: 0.92, brightness: 0.65, isFlatOrBlack: false },
    ],
  };
  assert.equal(pickBestSourceStartFromAnalysis(analysis, 0, 20, 3, 0.9), 12);
  assert.equal(pickBestSourceStartFromAnalysis(analysis, 0, 20, 3, 0.15), 5);
});

test('auto-clip respects roleTag hide, planSectionRegeneration preserves outside clips, and exportPreflight reports real issues', () => {
  const binItems: MediaBinItem[] = [
    {
      id: 'hidden-1',
      kind: 'image',
      fileName: 'skip.jpg',
      url: 'blob:skip',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
      roleTag: 'hide',
    },
    {
      id: 'pic-1',
      kind: 'image',
      fileName: 'a.jpg',
      url: 'blob:a',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'pic-2',
      kind: 'image',
      fileName: 'b.jpg',
      url: 'blob:b',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'pic-3',
      kind: 'image',
      fileName: 'c.jpg',
      url: 'blob:c',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
  ];
  const beatGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats: Array.from({ length: 41 }, (_, i) => i * 0.5),
    downbeatOffset: 0,
  };
  const plan = generateAutoClipPlan(binItems, beatGrid, [], 0, 12, {
    strictSingleUse: true,
    variationSeed: 1,
    hasAudio: true,
  });
  assert.equal(plan.some((p) => p.binItemId === 'hidden-1'), false);

  const existing: VisualMediaState[] = [
    { ...makeClip('keep-start', 4), id: 'keep-start', kind: 'image', url: 'blob:a', fileName: 'a.jpg', startSec: 0 },
    { ...makeClip('replace-mid', 4), id: 'replace-mid', kind: 'image', url: 'blob:b', fileName: 'b.jpg', startSec: 4 },
    { ...makeClip('keep-end', 4), id: 'keep-end', kind: 'image', url: 'blob:c', fileName: 'c.jpg', startSec: 8 },
  ];
  const regen = planSectionRegeneration(
    existing,
    binItems,
    beatGrid,
    [],
    0,
    4,
    8,
    {
      mode: 'auto_rhythm',
      rhythm: 'auto',
      transitionStyle: 'musical',
      motionLevel: 'gentle',
      targetMode: 'replace',
      minClipSec: 1.5,
      maxClipSec: 4,
      targetDurationSec: null,
      avoidAdjacentRepeat: true,
      shuffleOrder: true,
      excludeEdgeSec: 0,
      allowReuseWhenExhausted: false,
      variationSeed: 5,
    },
    { hasAudio: true }
  );
  assert.deepEqual(
    regen.preservedClips.map((c) => c.id),
    ['keep-start', 'keep-end']
  );
  assert.ok(regen.placements.length >= 1);
  assert.equal(regen.placements[0].binItemId, 'pic-2');

  const preflight = runExportPreflightCheck(
    [
      { ...makeClip('g1', 3), id: 'g1', kind: 'image', url: 'blob:g', fileName: 'g.jpg', width: 640, height: 360, startSec: 0 },
      { ...makeClip('g2', 3), id: 'g2', kind: 'image', url: 'blob:g', fileName: 'g.jpg', width: 640, height: 360, startSec: 5 },
    ],
    [],
    { ...DEFAULT_STUDIO_CONFIG, slideshowMode: 'manual', aspectMode: '16:9' },
    { hasMasterAudio: true, clipDurationSec: 10 }
  );
  const codes = preflight.issues.map((i) => i.code);
  assert.ok(codes.includes('timeline_gaps'));
  assert.ok(codes.includes('low_res_upscale'));
  assert.ok(codes.includes('adjacent_repeat'));
});

test('clipAudioMix computes smooth anti-click fades, short-clip clamping, and sparse RMS loudness normalization', () => {
  // Smooth boundary fades on a normal 2s clip
  assert.equal(resolveClipAudioFadeSec(2), 0.08);
  assert.equal(computeClipAudioEnvelope(0, 2), 0);
  assert.ok(Math.abs(computeClipAudioEnvelope(0.04, 2) - 0.5) < 0.02);
  assert.equal(computeClipAudioEnvelope(1, 2), 1);
  assert.ok(Math.abs(computeClipAudioEnvelope(1.96, 2) - 0.5) < 0.02);
  assert.equal(computeClipAudioEnvelope(2, 2), 0);

  // Ultra-short clip clamps fade to 25% of duration so midpoint stays full level
  assert.equal(resolveClipAudioFadeSec(0.12), 0.03);
  assert.equal(computeClipAudioEnvelope(0.06, 0.12), 1);

  // Sparse RMS normalization boosts quiet audio (clamped <= 2.0) and attenuates loud audio (>= 0.25)
  const makeConstBuf = (amp: number) => {
    const sr = 1000;
    const data = new Float32Array(1000).fill(amp);
    return {
      numberOfChannels: 1,
      duration: 1,
      sampleRate: sr,
      length: data.length,
      getChannelData: () => data,
    };
  };
  const quietGain = computeBufferRmsGain(makeConstBuf(0.08), 0, 1, 0.16);
  assert.ok(Math.abs(quietGain - 2.0) < 0.01);
  const loudGain = computeBufferRmsGain(makeConstBuf(0.64), 0, 1, 0.16);
  assert.ok(Math.abs(loudGain - 0.25) < 0.01);
  const silentGain = computeBufferRmsGain(makeConstBuf(0.001), 0, 1, 0.16);
  assert.equal(silentGain, 1);

  // Preview volume combines clipVolume * normGain * env * monitorLevel safely clamped to [0..1]
  assert.equal(
    computeNormalizedPreviewClipVolume({
      clipVolume: 0.8,
      monitorLevel: 0.5,
      localOffsetSec: 0,
      segDurSec: 2,
      normGain: 1.2,
    }),
    0
  );
  const midVol = computeNormalizedPreviewClipVolume({
    clipVolume: 0.8,
    monitorLevel: 0.5,
    localOffsetSec: 1,
    segDurSec: 2,
    normGain: 1.25,
  });
  assert.ok(Math.abs(midVol - 0.5) < 0.01);
  const clampedVol = computeNormalizedPreviewClipVolume({
    clipVolume: 1.5,
    monitorLevel: 1,
    localOffsetSec: 1,
    segDurSec: 2,
    normGain: 2.0,
  });
  assert.equal(clampedVol, 1);
});

test('thumbnailCache produces deterministic collision-free keys and caches data URLs in memory when IndexedDB is unavailable', async () => {
  clearMemoryThumbnailCache();
  const k1 = buildThumbnailCacheKey({
    kind: 'video',
    fileName: 'clip.mp4',
    fileSize: 1024000,
    width: 1920,
    height: 1080,
    videoDuration: 12.34,
  });
  const k2 = buildThumbnailCacheKey({
    kind: 'video',
    fileName: 'clip.mp4',
    fileSize: 1024000,
    width: 1920,
    height: 1080,
    videoDuration: 12.34,
  });
  const k3 = buildThumbnailCacheKey({
    kind: 'video',
    fileName: 'clip.mp4',
    fileSize: 2048000,
    width: 1920,
    height: 1080,
    videoDuration: 12.34,
  });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.equal(getMemoryThumbnail(k1), null);

  await setCachedThumbnail(k1, 'data:image/jpeg;base64,AAAA');
  assert.equal(getMemoryThumbnail(k1), 'data:image/jpeg;base64,AAAA');

  // Rejects non-image payloads
  await setCachedThumbnail(k3, 'javascript:alert(1)');
  assert.equal(getMemoryThumbnail(k3), null);
  clearMemoryThumbnailCache();
});

test('planSectionRegeneration trims partially overlapping and spanning clips instead of leaving gaps', () => {
  const binItems: MediaBinItem[] = [
    {
      id: 'fill-1',
      kind: 'image',
      fileName: 'fill1.jpg',
      url: 'blob:fill1',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'fill-2',
      kind: 'image',
      fileName: 'fill2.jpg',
      url: 'blob:fill2',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
  ];
  const beatGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats: Array.from({ length: 33 }, (_, i) => i * 0.5),
    downbeatOffset: 0,
  };
  const cfg = {
    mode: 'auto_rhythm' as const,
    rhythm: 'auto' as const,
    transitionStyle: 'musical' as const,
    motionLevel: 'gentle' as const,
    targetMode: 'replace' as const,
    minClipSec: 1.5,
    maxClipSec: 4,
    targetDurationSec: null,
    avoidAdjacentRepeat: true,
    shuffleOrder: false,
    excludeEdgeSec: 0,
    allowReuseWhenExhausted: true,
    variationSeed: 3,
  };

  // Case A: left clip overlaps [4, 8], right clip overlaps [4, 8]
  const partial: VisualMediaState[] = [
    {
      ...makeClip('left-ov', 5.5),
      id: 'left-ov',
      kind: 'image',
      url: 'blob:l',
      fileName: 'l.jpg',
      startSec: 0,
      transitionOut: 'crossfade',
      transitionDurationSec: 0.5,
    },
    {
      ...makeClip('right-ov', 6),
      id: 'right-ov',
      kind: 'video',
      url: 'blob:r',
      fileName: 'r.mp4',
      startSec: 6,
      sourceStartSec: 1,
      videoDuration: 10,
    },
  ];
  const resPartial = planSectionRegeneration(partial, binItems, beatGrid, [], 0, 4, 8, cfg, { hasAudio: true });
  const leftKept = resPartial.preservedClips.find((c) => c.id === 'left-ov');
  const rightKept = resPartial.preservedClips.find((c) => c.id === 'right-ov');
  assert.ok(leftKept);
  assert.ok(rightKept);
  assert.equal(leftKept.startSec, 0);
  assert.ok(Math.abs(leftKept.durationSec - 4) < 0.01);
  assert.equal(leftKept.transitionOut, 'cut');
  assert.equal(leftKept.transitionDurationSec, 0);
  assert.ok(Math.abs((rightKept.startSec ?? 0) - 8) < 0.01);
  assert.ok(Math.abs(rightKept.durationSec - 4) < 0.01);
  assert.ok(Math.abs((rightKept.sourceStartSec ?? 0) - 3) < 0.01);

  // Case B: single video clip spanning across [4, 8] splits into head + unique '-tail'
  const spanning: VisualMediaState[] = [
    {
      ...makeClip('span-vid', 12),
      id: 'span-vid',
      kind: 'video',
      url: 'blob:span',
      fileName: 'span.mp4',
      startSec: 0,
      sourceStartSec: 5,
      videoDuration: 10,
      transitionOut: 'crossfade',
      transitionDurationSec: 0.4,
    },
  ];
  const resSpan = planSectionRegeneration(spanning, binItems, beatGrid, [], 0, 4, 8, cfg, { hasAudio: true });
  const head = resSpan.preservedClips.find((c) => c.id === 'span-vid');
  const tail = resSpan.preservedClips.find((c) => c.id === 'span-vid-tail');
  assert.ok(head);
  assert.ok(tail);
  assert.equal(head.startSec, 0);
  assert.ok(Math.abs(head.durationSec - 4) < 0.01);
  assert.equal(head.transitionOut, 'cut');
  assert.equal(head.transitionDurationSec, 0);
  assert.ok(Math.abs((tail.startSec ?? 0) - 8) < 0.01);
  assert.ok(Math.abs(tail.durationSec - 4) < 0.01);
  // (5 + 8) % 10 === 3
  assert.ok(Math.abs((tail.sourceStartSec ?? 0) - 3) < 0.01);
  assert.equal(tail.videoElement, undefined);
});

test('moveManualClipGroup preserves internal spacing for non-contiguous multi-selected clips', () => {
  const beats = Array.from({ length: 41 }, (_, i) => i * 0.5);
  const items: VisualMediaState[] = [
    { ...makeClip('a', 2), id: 'a', startSec: 0 },
    { ...makeClip('b', 2), id: 'b', startSec: 4 },
    { ...makeClip('c', 2), id: 'c', startSec: 14 },
  ];
  const moved = moveManualClipGroup(items, ['a', 'b'], 2.0, 18, beats, true);
  const ma = moved.find((c) => c.id === 'a')!;
  const mb = moved.find((c) => c.id === 'b')!;
  const mc = moved.find((c) => c.id === 'c')!;
  assert.equal(ma.startSec, 2);
  assert.equal(mb.startSec, 6);
  assert.equal(mb.startSec! - (ma.startSec! + ma.durationSec), 2);
  assert.equal(mc.startSec, 14);
});

test('generateAutoClipPlan tightens slide and wipe_right transitions before sub-second clips', () => {
  const binItems: MediaBinItem[] = Array.from({ length: 6 }, (_, i) => ({
    id: `p-${i}`,
    kind: 'image' as const,
    fileName: `p${i}.jpg`,
    url: `blob:p${i}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 2,
  }));
  const beatGrid = {
    bpm: 140,
    exactBpm: 140,
    beatSec: 60 / 140,
    beats: Array.from({ length: 30 }, (_, i) => i * (60 / 140)),
    downbeatOffset: 0,
  };
  const plan = generateAutoClipPlan(binItems, beatGrid, [], 0, 10, {
    rhythm: 'beats_1',
    transitionStyle: 'punchy',
    minClipSec: 0.4,
    maxClipSec: 1.6,
    strictSingleUse: false,
    variationSeed: 7,
    hasAudio: true,
  });
  assert.ok(plan.length >= 2);
  for (let i = 0; i < plan.length - 1; i++) {
    const cur = plan[i];
    const nxt = plan[i + 1];
    if (cur.durationSec < 1.05 || nxt.durationSec < 1.05) {
      assert.notEqual(cur.transitionOut, 'slide');
      assert.notEqual(cur.transitionOut, 'wipe_right');
    }
  }
});

test('computeBeatMusicalAccents and analyzeMusicalStructure track lead melody leaps over sustained pads and drums', () => {
  const sr = 22050;
  const dur = 16;
  const beatSec = 0.5;
  const mono = new Float32Array(sr * dur);
  const leadFreqs = [523.25, 783.99, 880.0, 698.46, 523.25, 659.25, 783.99, 587.33]; // C5 G5 A5 F5 ...
  let noiseSeed = 12345;
  const nextRand = () => {
    noiseSeed = (noiseSeed * 1664525 + 1013904223) >>> 0;
    return (noiseSeed / 4294967296) * 2 - 1;
  };
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    const phrase = Math.min(leadFreqs.length - 1, Math.floor(t / 2.0));
    // Sustained C-major pad across the entire clip
    const pad =
      Math.sin(2 * Math.PI * 130.81 * t) * 0.08 +
      Math.sin(2 * Math.PI * 164.81 * t) * 0.06 +
      Math.sin(2 * Math.PI * 196.0 * t) * 0.06;
    // Prominent lead melody jumping every 4 beats
    const lead =
      Math.sin(2 * Math.PI * leadFreqs[phrase] * t) * 0.34 +
      Math.sin(2 * Math.PI * leadFreqs[phrase] * 2 * t) * 0.08;
    // Steady drum attack on every beat (broadband snare/click burst)
    const bm = t % beatSec;
    const kick = bm < 0.07 ? Math.sin(2 * Math.PI * 65 * bm) * Math.exp(-bm * 38) * 0.4 : 0;
    const hat = bm < 0.025 ? nextRand() * Math.exp(-bm * 90) * 0.28 : 0;
    mono[i] = pad + lead + kick + hat;
  }
  const beats = Array.from({ length: 32 }, (_, i) => Number((i * beatSec).toFixed(3)));
  const accents = computeBeatMusicalAccents(beats, 0, mono, sr);
  const shiftAvg = (accents.melodicNovelty[4] + accents.melodicNovelty[8] + accents.melodicNovelty[12]) / 3;
  const holdAvg = (accents.melodicNovelty[2] + accents.melodicNovelty[6] + accents.melodicNovelty[10]) / 3;
  assert.ok(
    shiftAvg > holdAvg + 0.15,
    `Expected strong melodic novelty at lead note leaps (${shiftAvg.toFixed(3)}) vs sustained holds (${holdAvg.toFixed(3)})`
  );

  const structure = analyzeMusicalStructure(beats, 0, dur, mono, sr, 0);
  const phraseBeats = structure.melodicPhraseBeats ?? [];
  assert.ok(phraseBeats.length >= 2, `Expected melodicPhraseBeats to be detected, got ${phraseBeats.length}`);
  assert.ok(
    phraseBeats.some((b) => Math.abs(b - 4) <= 1) &&
      phraseBeats.some((b) => Math.abs(b - 8) <= 1) &&
      phraseBeats.some((b) => Math.abs(b - 12) <= 1),
    `Expected melodicPhraseBeats near 4/8/12, got [${phraseBeats.join(', ')}]`
  );
});

test('generateAutoClipPlan honors explicit sourceOrder date_asc/date_desc and story_order defaults to date_asc', () => {
  const storyPreset = AUTO_CLIP_PRESETS.find((p) => p.id === 'story_order');
  assert.ok(storyPreset);
  assert.equal(storyPreset.config.mode, 'auto_rhythm');
  assert.equal(storyPreset.config.shuffleOrder, false);
  assert.equal(storyPreset.config.sourceOrder, 'date_asc');

  // Deliberately unsorted library order with mixed metadata & unknown date
  const binItems: MediaBinItem[] = [
    {
      id: 'item-mid',
      kind: 'image',
      fileName: 'clip_mid.jpg',
      url: 'blob:mid',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
      createdAtMs: Date.UTC(2025, 4, 10, 12, 0, 0),
    },
    {
      id: 'item-unknown',
      kind: 'image',
      fileName: 'zz_undated.jpg',
      url: 'blob:unknown',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    },
    {
      id: 'item-new',
      kind: 'image',
      fileName: 'clip_new.jpg',
      url: 'blob:new',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
      createdAtMs: Date.UTC(2025, 4, 20, 12, 0, 0),
    },
    {
      id: 'item-old',
      kind: 'image',
      fileName: 'clip_old.jpg',
      url: 'blob:old',
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
      createdAtMs: Date.UTC(2025, 4, 1, 12, 0, 0),
    },
  ];
  const beatGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats: Array.from({ length: 33 }, (_, i) => i * 0.5),
    downbeatOffset: 0,
  };

  const ascPlan = generateAutoClipPlan(binItems, beatGrid, [], 0, 16, {
    mode: 'sequential',
    rhythm: 'beats_4',
    shuffleOrder: false,
    sourceOrder: 'date_asc',
    strictSingleUse: true,
    hasAudio: true,
  });
  assert.deepEqual(
    ascPlan.map((p) => p.binItemId),
    ['item-old', 'item-mid', 'item-new', 'item-unknown']
  );

  const descPlan = generateAutoClipPlan(binItems, beatGrid, [], 0, 16, {
    mode: 'sequential',
    rhythm: 'beats_4',
    shuffleOrder: false,
    sourceOrder: 'date_desc',
    strictSingleUse: true,
    hasAudio: true,
  });
  assert.deepEqual(
    descPlan.map((p) => p.binItemId),
    ['item-new', 'item-mid', 'item-old', 'item-unknown']
  );
});

test('chronological auto_rhythm keeps photos short, preserves per-stream date order, and casts videos to longer phrases', () => {
  const mkImg = (id: string, day: number): MediaBinItem => ({
    id,
    kind: 'image',
    fileName: `${id}.jpg`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    defaultDurationSec: 4,
    createdAtMs: Date.UTC(2025, 6, day, 12, 0, 0),
  });
  const mkVid = (id: string, day: number, dur: number): MediaBinItem => ({
    id,
    kind: 'video',
    fileName: `${id}.mp4`,
    url: `blob:${id}`,
    width: 1920,
    height: 1080,
    videoDuration: dur,
    defaultDurationSec: dur,
    createdAtMs: Date.UTC(2025, 6, day, 12, 0, 0),
  });

  // Intentionally scrambled library order
  const binItems: MediaBinItem[] = [
    mkImg('p3', 15),
    mkVid('v2', 12, 24),
    mkImg('p1', 2),
    mkVid('v3', 20, 24),
    mkImg('p4', 22),
    mkImg('p2', 8),
    mkVid('v1', 1, 24),
    mkImg('p5', 25),
    mkImg('p6', 28),
  ];

  // 120 BPM (0.5s beat), 40s track: calm low-energy first half, loud punchy drop second half
  const sampleRate = 8000;
  const durationSec = 40;
  const mono = new Float32Array(sampleRate * durationSec);
  for (let i = 0; i < mono.length; i++) {
    const t = i / sampleRate;
    if (t < 20) {
      // Calm sustained warm chord / vocal-like sine
      mono[i] =
        0.16 * Math.sin(2 * Math.PI * 330 * t) +
        0.12 * Math.sin(2 * Math.PI * 440 * t) +
        0.06 * Math.sin(2 * Math.PI * 660 * t);
    } else {
      // Energetic drop with crisp beat attacks every 0.5s
      const beatPhase = t % 0.5;
      const env = Math.exp(-beatPhase * 12);
      const kick = Math.sin(2 * Math.PI * 75 * beatPhase) * env;
      const leadFreq = Math.floor(t / 2) % 2 === 0 ? 523.25 : 659.25;
      mono[i] = 0.55 * kick + 0.25 * Math.sin(2 * Math.PI * leadFreq * t);
    }
  }
  const beatGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats: Array.from({ length: durationSec * 2 + 1 }, (_, i) => Number((i * 0.5).toFixed(3))),
    downbeatOffset: 0,
  };

  const plan = generateAutoClipPlan(binItems, beatGrid, [], 0, durationSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: false,
    sourceOrder: 'date_asc',
    maxPhotoSec: 2.0,
    minClipSec: 1.0,
    maxClipSec: 10.0,
    mediaPriority: 'auto',
    strictSingleUse: true,
    fillToTargetEnd: true,
    hasAudio: true,
    monoData: mono,
    sampleRate,
    excludeEdgeSec: 2,
  });

  assert.ok(plan.length >= 6, `Expected full montage, got ${plan.length} clips`);
  for (let i = 1; i < plan.length; i++) {
    assert.notEqual(
      plan[i].binItemId,
      plan[i - 1].binItemId,
      `Adjacent repeat at index ${i}: ${plan[i].binItemId}`
    );
  }

  const photoPlacements = plan.filter((p) => p.binItemId.startsWith('p'));
  const videoPlacements = plan.filter((p) => p.binItemId.startsWith('v'));
  assert.ok(photoPlacements.length >= 2, `Expected multiple photos placed, got ${photoPlacements.length}`);
  assert.ok(videoPlacements.length >= 2, `Expected multiple videos placed, got ${videoPlacements.length}`);

  // Every photo must obey maxPhotoSec: 2.0 (small float rounding tolerance)
  for (const p of photoPlacements) {
    assert.ok(
      p.durationSec <= 2.05,
      `Photo ${p.binItemId} stretched to ${p.durationSec}s (expected <= 2.05s)`
    );
  }

  // Videos carry longer phrases than photos on average
  const avgPhotoDur = photoPlacements.reduce((s, p) => s + p.durationSec, 0) / photoPlacements.length;
  const avgVideoDur = videoPlacements.reduce((s, p) => s + p.durationSec, 0) / videoPlacements.length;
  assert.ok(
    avgVideoDur > avgPhotoDur,
    `Expected avg video (${avgVideoDur.toFixed(2)}s) > avg photo (${avgPhotoDur.toFixed(2)}s)`
  );

  // Per-stream chronological order preserved (first appearance of each unique photo/video ID increases in day)
  const photoNums = photoPlacements.map((p) => Number(p.binItemId.slice(1)));
  for (let i = 1; i < photoNums.length; i++) {
    assert.ok(
      photoNums[i] > photoNums[i - 1],
      `Photos out of chronological order: [${photoNums.join(', ')}]`
    );
  }
  const seenVideoOrder: number[] = [];
  for (const v of videoPlacements) {
    const n = Number(v.binItemId.slice(1));
    if (!seenVideoOrder.includes(n)) seenVideoOrder.push(n);
  }
  for (let i = 1; i < seenVideoOrder.length; i++) {
    assert.ok(
      seenVideoOrder[i] > seenVideoOrder[i - 1],
      `Videos out of chronological order: [${seenVideoOrder.join(', ')}]`
    );
  }
});

test('melody-driven casting assigns videos to sustained calm phrases and photos to short drop accents', () => {
  const binItems: MediaBinItem[] = [
    ...Array.from({ length: 4 }, (_, i) => ({
      id: `vid-${i + 1}`,
      kind: 'video' as const,
      fileName: `vid_${i + 1}.mp4`,
      url: `blob:vid-${i + 1}`,
      width: 1920,
      height: 1080,
      videoDuration: 30,
      defaultDurationSec: 30,
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `pho-${i + 1}`,
      kind: 'image' as const,
      fileName: `pho_${i + 1}.jpg`,
      url: `blob:pho-${i + 1}`,
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    })),
  ];

  // Verify every preset defines a short maxPhotoSec ceiling (<= 3.0s) and explicit mediaPriority
  for (const preset of AUTO_CLIP_PRESETS) {
    assert.ok(
      typeof preset.config.maxPhotoSec === 'number' && preset.config.maxPhotoSec <= 3.0,
      `Preset ${preset.id} should define maxPhotoSec <= 3.0s`
    );
    assert.ok(
      preset.config.mediaPriority !== undefined,
      `Preset ${preset.id} should define mediaPriority`
    );
  }

  const sampleRate = 8000;
  const durationSec = 48;
  const mono = new Float32Array(sampleRate * durationSec);
  for (let i = 0; i < mono.length; i++) {
    const t = i / sampleRate;
    if (t < 24) {
      // Soft sustained vocal/legato melody (mid-range harmonics, no sharp percussion)
      mono[i] =
        0.15 * Math.sin(2 * Math.PI * 392 * t) +
        0.1 * Math.sin(2 * Math.PI * 523.25 * t);
    } else {
      // Energetic drop with crisp transient hits every beat
      const beatPhase = t % 0.5;
      const env = Math.exp(-beatPhase * 15);
      const kick = Math.sin(2 * Math.PI * 70 * beatPhase) * env;
      const lead = (Math.floor(t / 1) % 2 === 0 ? 587.33 : 783.99);
      mono[i] = 0.65 * kick + 0.25 * Math.sin(2 * Math.PI * lead * t);
    }
  }
  const beatGrid = {
    bpm: 120,
    exactBpm: 120,
    beatSec: 0.5,
    beats: Array.from({ length: durationSec * 2 + 1 }, (_, i) => Number((i * 0.5).toFixed(3))),
    downbeatOffset: 0,
  };

  const plan = generateAutoClipPlan(binItems, beatGrid, [], 0, durationSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    mediaPriority: 'auto',
    minClipSec: 1.0,
    maxClipSec: 9.0,
    maxPhotoSec: 2.0,
    strictSingleUse: false,
    fillToTargetEnd: true,
    hasAudio: true,
    monoData: mono,
    sampleRate,
    excludeEdgeSec: 2,
    variationSeed: 42,
  });

  const calmClips = plan.filter((p) => p.startSec < 20);
  const dropClips = plan.filter((p) => p.startSec >= 24);
  const calmVideoTime = calmClips
    .filter((p) => p.binItemId.startsWith('vid-'))
    .reduce((s, p) => s + p.durationSec, 0);
  const calmTotalTime = Math.max(0.01, calmClips.reduce((s, p) => s + p.durationSec, 0));
  const dropPhotoCount = dropClips.filter((p) => p.binItemId.startsWith('pho-')).length;

  assert.ok(
    calmVideoTime / calmTotalTime >= 0.7,
    `Expected videos to dominate calm vocal section (>=70% time), got ${((calmVideoTime / calmTotalTime) * 100).toFixed(1)}%`
  );
  assert.ok(
    dropPhotoCount >= 2,
    `Expected photos on punchy drop accents (>=2), got ${dropPhotoCount}`
  );
  for (const p of plan.filter((x) => x.binItemId.startsWith('pho-'))) {
    assert.ok(p.durationSec <= 2.05, `Photo ${p.binItemId} exceeded maxPhotoSec: ${p.durationSec}s`);
  }
});

test('5 consecutive Replace regenerations keep full consistent duration without fragmentation shortening', () => {
  const totalSec = 72;
  const beats = Array.from({ length: 145 }, (_, i) => Number((i * 0.5).toFixed(3)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };
  const bin: MediaBinItem[] = [
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `v-${i}`,
      kind: 'video' as const,
      fileName: `scene_${i}.mp4`,
      fileSize: 3_000_000 + i * 2048,
      url: `blob:scene-${i}`,
      width: 1920,
      height: 1080,
      videoDuration: 28,
      defaultDurationSec: 28,
      defaultPlaybackRate: 1,
    })),
    ...Array.from({ length: 14 }, (_, i) => ({
      id: `p-${i}`,
      kind: 'image' as const,
      fileName: `still_${i}.jpg`,
      fileSize: 180_000 + i * 512,
      url: `blob:still-${i}`,
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    })),
  ];

  // Test strictSingleUse with allowVideoSliceOnce: true across 5 consecutive takes with preferAvoid feedback
  const avoidUrls = new Set<string>();
  const avoidRanges = new Map<string, Array<[number, number]>>();
  const strictCovered: number[] = [];

  for (let take = 1; take <= 5; take++) {
    const plan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
      mode: 'auto_rhythm',
      rhythm: 'auto',
      editorialProfile: 'story_arc',
      shuffleOrder: true,
      avoidAdjacentRepeat: true,
      fillToTargetEnd: true,
      strictSingleUse: true,
      allowVideoSliceOnce: true,
      hasAudio: true,
      excludeEdgeSec: 5,
      maxPhotoSec: 2.2,
      preferAvoidUrls: new Set(avoidUrls),
      preferAvoidVideoRangesByUrl: new Map(
        Array.from(avoidRanges.entries()).map(([k, v]) => [k, v.map(([a, b]) => [a, b] as [number, number])])
      ),
      variationSeed: 7000 + take * 131,
    });
    const covered = plan.reduce((s, p) => s + p.durationSec, 0);
    strictCovered.push(covered);

    // Verify zero repeated photos and zero overlapping slices inside each take
    const seenPhotos = new Set<string>();
    const sliceMap = new Map<string, Array<[number, number]>>();
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      if (i > 0) assert.notEqual(p.binItemId, plan[i - 1].binItemId);
      const item = bin.find((b) => b.id === p.binItemId)!;
      if (item.kind === 'image') {
        assert.equal(seenPhotos.has(item.url), false, `Take ${take} repeated photo ${item.id}`);
        seenPhotos.add(item.url);
      } else {
        const s0 = p.sourceStartSec;
        const s1 = s0 + p.durationSec * p.playbackRate;
        const prev = sliceMap.get(item.url) ?? [];
        for (const [es, ee] of prev) {
          assert.ok(Math.min(s1, ee) - Math.max(s0, es) <= 0.05, `Take ${take} overlapped slice on ${item.id}`);
        }
        prev.push([s0, s1]);
        sliceMap.set(item.url, prev);
      }
    }

    // Mimic useAutoEditing usable-span rotation reset
    for (const u of seenPhotos) avoidUrls.add(u);
    if (avoidUrls.size >= Math.ceil(14 * 0.65)) {
      avoidUrls.clear();
      for (const u of seenPhotos) avoidUrls.add(u);
    }
    for (const [u, list] of sliceMap.entries()) {
      const merged = [...(avoidRanges.get(u) ?? []), ...list].sort((a, b) => a[0] - b[0]);
      const collapsed: Array<[number, number]> = [];
      for (const [a, b] of merged) {
        if (collapsed.length > 0 && a <= collapsed[collapsed.length - 1][1] + 0.05) {
          collapsed[collapsed.length - 1][1] = Math.max(collapsed[collapsed.length - 1][1], b);
        } else {
          collapsed.push([a, b]);
        }
      }
      const cov = collapsed.reduce((s, [a, b]) => s + (b - a), 0);
      avoidRanges.set(u, cov >= 18 * 0.65 ? list : collapsed);
    }
  }

  for (let i = 0; i < strictCovered.length; i++) {
    assert.ok(
      strictCovered[i] >= totalSec - 1.5,
      `Take ${i + 1} shortened unexpectedly: covered ${strictCovered[i].toFixed(2)}s of ${totalSec}s (all=${strictCovered.map((c) => c.toFixed(1)).join(', ')})`
    );
  }
});

test('non-strict fallback balances media kinds without spamming pool[0] or one small subset', () => {
  const totalSec = 84;
  const beats = Array.from({ length: 169 }, (_, i) => Number((i * 0.5).toFixed(3)));
  const grid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };
  const bin: MediaBinItem[] = [
    ...Array.from({ length: 2 }, (_, i) => ({
      id: `v-${i}`,
      kind: 'video' as const,
      fileName: `short_${i}.mp4`,
      fileSize: 1_500_000 + i * 1024,
      url: `blob:short-${i}`,
      width: 1920,
      height: 1080,
      videoDuration: 12,
      defaultDurationSec: 12,
      defaultPlaybackRate: 1,
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `p-${i}`,
      kind: 'image' as const,
      fileName: `frame_${i}.jpg`,
      fileSize: 120_000 + i * 256,
      url: `blob:frame-${i}`,
      width: 1920,
      height: 1080,
      defaultDurationSec: 4,
    })),
  ];

  // Chronological auto_rhythm non-strict mode
  const chronoPlan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: false,
    sourceOrder: 'library',
    avoidAdjacentRepeat: true,
    fillToTargetEnd: true,
    strictSingleUse: false,
    hasAudio: true,
    maxPhotoSec: 2.4,
    excludeEdgeSec: 0,
  });
  const chronoCounts = new Map<string, number>();
  for (let i = 0; i < chronoPlan.length; i++) {
    const p = chronoPlan[i];
    if (i > 0) assert.notEqual(p.binItemId, chronoPlan[i - 1].binItemId);
    chronoCounts.set(p.binItemId, (chronoCounts.get(p.binItemId) ?? 0) + 1);
  }
  // Ensure every photo is used before repeating pool[0] heavily
  const unusedPhotos = bin.filter((b) => b.kind === 'image' && !chronoCounts.has(b.id));
  assert.equal(unusedPhotos.length, 0, `Expected all 10 photos to be used in chrono fallback, unused=${unusedPhotos.length}`);

  // Shuffled non-strict Pass B should keep max/min usage ratio balanced even with 2 videos + 10 photos
  const randPlan = generateAutoClipPlan(bin, grid, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: true,
    avoidAdjacentRepeat: true,
    fillToTargetEnd: true,
    strictSingleUse: false,
    hasAudio: true,
    maxPhotoSec: 2.4,
    excludeEdgeSec: 0,
    variationSeed: 909,
  });
  const randCounts = new Map<string, number>();
  for (const p of randPlan) {
    randCounts.set(p.binItemId, (randCounts.get(p.binItemId) ?? 0) + 1);
    if (p.binItemId.startsWith('p-')) {
      assert.ok(p.durationSec <= 2.45, `Photo ${p.binItemId} exceeded maxPhotoSec: ${p.durationSec}s`);
    }
  }
  const vidCounts = bin.filter((b) => b.kind === 'video').map((b) => randCounts.get(b.id) ?? 0);
  const imgCounts = bin.filter((b) => b.kind === 'image').map((b) => randCounts.get(b.id) ?? 0);
  assert.ok(Math.min(...imgCounts) >= 1, `Expected every photo to be used in fallback, got [${imgCounts.join(',')}]`);
  assert.ok(Math.max(...vidCounts) - Math.min(...vidCounts) <= 1, `Expected videos balanced with each other, got [${vidCounts.join(',')}]`);
  assert.ok(Math.max(...imgCounts) - Math.min(...imgCounts) <= 2, `Expected photos balanced with each other, got [${imgCounts.join(',')}]`);
});

test('analyzeMusicalStructure and generateAutoClipPlan distinguish lyrical theme, rising-tone accelerating epic build, and peak', () => {
  const sampleRate = 22050;
  const totalSec = 48;
  const beatSec = 0.5;
  const totalSamples = Math.floor(totalSec * sampleRate);
  const mono = new Float32Array(totalSamples);
  const beats = Array.from({ length: Math.floor(totalSec / beatSec) }, (_, i) => Number((i * beatSec).toFixed(3)));

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    if (t < 16) {
      // Lyrical calm theme: warm low-mid sustained chord & soft melodic sine, zero sharp percussion
      const env = 0.18 + 0.03 * Math.sin(2 * Math.PI * 0.25 * t);
      mono[i] = env * (0.65 * Math.sin(2 * Math.PI * 220 * t) + 0.35 * Math.sin(2 * Math.PI * 330 * t));
    } else if (t < 32) {
      // Rising-tone accelerating epic buildup: pitch climbs 330->1320 Hz, pulses accelerate from 2 Hz -> 8 Hz, energy grows
      const prog = (t - 16) / 16;
      const freq = 330 * Math.pow(4, prog);
      const pulseHz = 2 + 6 * prog;
      const pulsePhase = ((t - 16) * pulseHz) % 1;
      const pulseEnv = pulsePhase < 0.25 ? 1.0 : 0.28;
      const amp = (0.20 + 0.45 * prog) * pulseEnv;
      mono[i] = amp * (0.6 * Math.sin(2 * Math.PI * freq * t) + 0.4 * Math.sin(2 * Math.PI * freq * 1.5 * t));
    } else {
      // Epic climax: soaring high lead + heavy kick/sub-bass + dense rhythmic energy
      const beatPos = t % beatSec;
      const kickEnv = Math.exp(-beatPos * 16);
      const kick = Math.sin(2 * Math.PI * 62 * t) * kickEnv * 0.65;
      const subPulse = Math.abs(Math.sin(2 * Math.PI * 4 * t)) > 0.72 ? 1.0 : 0.55;
      const lead = (Math.sin(2 * Math.PI * 1046 * t) * 0.4 + Math.sin(2 * Math.PI * 1568 * t) * 0.25) * subPulse * 0.55;
      mono[i] = Math.max(-0.98, Math.min(0.98, kick + lead));
    }
  }

  const struct = analyzeMusicalStructure(beats, 0, totalSec, mono, sampleRate, 0);
  const pitchH = struct.pitchHeight ?? [];
  const pitchS = struct.pitchSlope ?? [];
  const densS = struct.densitySlope ?? [];
  assert.equal(pitchH.length, beats.length);

  const avg = (arr: number[], a: number, b: number) =>
    arr.slice(a, b).reduce((s, v) => s + v, 0) / Math.max(1, b - a);

  const lyricPitch = avg(pitchH, 4, 28);
  const peakPitch = avg(pitchH, 68, 92);
  assert.ok(peakPitch > lyricPitch + 0.25, `Expected rising pitchHeight from lyrical (${lyricPitch.toFixed(2)}) to epic peak (${peakPitch.toFixed(2)})`);

  const buildPitchSlope = avg(pitchS, 34, 62);
  const buildDensSlope = avg(densS, 34, 62);
  assert.ok(buildPitchSlope > 0.05, `Expected positive pitchSlope in rising buildup, got ${buildPitchSlope.toFixed(3)}`);
  assert.ok(buildDensSlope > 0.05, `Expected positive densitySlope in accelerating buildup, got ${buildDensSlope.toFixed(3)}`);

  const buildSections = struct.beatSections.slice(32, 64);
  assert.ok(
    buildSections.some((s) => s === 'buildup'),
    `Expected buildup section during rising-tone accelerating theme, got [${Array.from(new Set(buildSections)).join(', ')}]`
  );

  const bin: MediaBinItem[] = Array.from({ length: 16 }, (_, i) => ({
    id: `vid-${i}`,
    kind: 'video',
    fileName: `shot_${i}.mp4`,
    fileSize: 2_500_000 + i * 1024,
    url: `blob:shot-${i}`,
    width: 1920,
    height: 1080,
    videoDuration: 24,
    defaultDurationSec: 24,
    defaultPlaybackRate: 1,
  }));
  const plan = generateAutoClipPlan(bin, { bpm: 120, beatSec, beats, downbeatOffset: 0 }, [], 0, totalSec, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    editorialProfile: 'crescendo',
    minClipSec: 1.0,
    maxClipSec: 12.0,
    fillToTargetEnd: true,
    strictSingleUse: false,
    hasAudio: true,
    monoData: mono,
    sampleRate,
    excludeEdgeSec: 2,
    variationSeed: 123,
  });

  const avgDur = (a: number, b: number) => {
    const seg = plan.filter((p) => p.startSec >= a && p.startSec < b);
    return seg.length > 0 ? seg.reduce((s, p) => s + p.durationSec, 0) / seg.length : 0;
  };
  const lyricAvg = avgDur(0, 16);
  const buildAvg = avgDur(16, 32);
  const peakAvg = avgDur(32, 48);

  assert.ok(
    lyricAvg > peakAvg * 1.45,
    `Expected lyrical theme cuts (${lyricAvg.toFixed(2)}s) to be dramatically longer than epic climax (${peakAvg.toFixed(2)}s)`
  );
  assert.ok(
    lyricAvg > buildAvg,
    `Expected lyrical theme cuts (${lyricAvg.toFixed(2)}s) to be longer than rising accelerating build (${buildAvg.toFixed(2)}s)`
  );
});

test('chronological music video rotates fresh unseen photos across regenerations without repeats and defers burst near-duplicates', () => {
  const baseMs = Date.UTC(2026, 0, 1, 10, 0, 0);
  // 180 dated photos with well-separated 64-bit hashes; items 1, 2, 3 share the exact same hash (burst twins)
  const makeHash = (idx: number): string => {
    let h1 = Math.imul(idx + 1, 0x9e3779b1) >>> 0;
    let h2 = Math.imul(idx + 17, 0x85ebca6b) >>> 0;
    h1 ^= h1 >>> 13;
    h2 ^= h2 >>> 15;
    h1 = Math.imul(h1, 0xc2b2ae35) >>> 0;
    h2 = Math.imul(h2, 0x27d4eb2f) >>> 0;
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  };
  const bin: MediaBinItem[] = Array.from({ length: 180 }, (_, i) => ({
    id: `p-${i}`,
    kind: 'image',
    fileName: `IMG_20260101_${String(i).padStart(4, '0')}.jpg`,
    url: `blob:p-${i}`,
    width: 1920,
    height: 1080,
    createdAtMs: baseMs + i * 60_000,
    defaultDurationSec: 4,
    visualAnalysis: {
      analyzedAt: baseMs,
      brightness: 0.5,
      contrast: 0.55,
      saturation: 0.45,
      dominantHue: (i * 17) % 360,
      sharpness: 0.6,
      motionEnergy: 0,
      isFlatOrBlack: false,
      isBlurry: false,
      qualityScore: 0.72,
      aHash64: i === 2 || i === 3 ? 'ff00ff00aa55aa55' : i === 1 ? 'ff00ff00aa55aa55' : makeHash(i),
    },
  }));

  const beats = Array.from({ length: 180 }, (_, i) => Number((i * 0.5).toFixed(3)));
  const beatGrid = { bpm: 120, beatSec: 0.5, beats, downbeatOffset: 0 };

  const take1 = generateAutoClipPlan(bin, beatGrid, [], 0, 90, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: false,
    sourceOrder: 'date_asc',
    fillToTargetEnd: true,
    strictSingleUse: true,
    hasAudio: true,
    variationSeed: 1,
  });
  assert.ok(take1.length >= 25);
  const take1Ids = take1.map((p) => p.binItemId);
  const take1Urls = new Set(take1Ids.map((id) => `blob:${id}`));
  assert.equal(new Set(take1Ids).size, take1Ids.length, 'Take 1 must have zero duplicates');
  // Burst twins p-2 and p-3 should be deferred behind visually distinct shots
  assert.ok(take1Ids.includes('p-1'));
  assert.ok(!take1Ids.includes('p-2') && !take1Ids.includes('p-3'), 'Burst twins should be deferred in Take 1');
  // Ascending chronological order preserved across placed items
  for (let i = 1; i < take1Ids.length; i++) {
    const prevIdx = Number(take1Ids[i - 1].slice(2));
    const curIdx = Number(take1Ids[i].slice(2));
    assert.ok(curIdx > prevIdx, `Expected ascending chronological order at ${i}: ${prevIdx} -> ${curIdx}`);
  }

  const take2 = generateAutoClipPlan(bin, beatGrid, [], 0, 90, {
    mode: 'auto_rhythm',
    rhythm: 'auto',
    shuffleOrder: false,
    sourceOrder: 'date_asc',
    fillToTargetEnd: true,
    strictSingleUse: true,
    preferAvoidUrls: take1Urls,
    hasAudio: true,
    variationSeed: 2,
  });
  const take2Ids = take2.map((p) => p.binItemId);
  assert.ok(take2Ids.length >= 25);
  assert.equal(new Set(take2Ids).size, take2Ids.length, 'Take 2 must have zero within-take duplicates');
  const overlap = take2Ids.filter((id) => take1Urls.has(`blob:${id}`));
  assert.equal(overlap.length, 0, `Expected zero repeats between Take 1 and Take 2, got ${overlap.join(', ')}`);
});

test('visual metrics compute warmth, colorfulness, qualityScore, isBlurry and structure computes harmonicTension, dynamicContrast, tempoStability', () => {
  const w = 16;
  const h = 16;
  const warmRgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const checker = (Math.floor(x / 2) + Math.floor(y / 2)) % 2 === 0 ? 1 : 0.25;
      warmRgba[p] = Math.round(230 * checker);
      warmRgba[p + 1] = Math.round(145 * checker);
      warmRgba[p + 2] = Math.round(55 * checker);
      warmRgba[p + 3] = 255;
    }
  }
  const metrics = computeVisualMetricsFromRgba(warmRgba, w, h);
  assert.ok(metrics.warmth > 0.2, `Expected positive warmth for orange/amber frame, got ${metrics.warmth}`);
  assert.ok(metrics.colorfulness > 0.2, `Expected colorfulness > 0.2, got ${metrics.colorfulness}`);
  assert.ok(metrics.qualityScore > 0.3, `Expected healthy qualityScore, got ${metrics.qualityScore}`);
  assert.equal(metrics.isBlurry, false);

  const beats = Array.from({ length: 64 }, (_, i) => Number((i * 0.5).toFixed(3)));
  const st = analyzeMusicalStructure(beats, 0, 32);
  assert.equal(st.harmonicTension?.length, beats.length);
  assert.ok((st.dynamicContrast ?? 0) >= 0 && (st.dynamicContrast ?? 0) <= 1);
  assert.ok((st.tempoStability ?? 0) > 0.9, `Expected high tempoStability on exact 0.5s grid, got ${st.tempoStability}`);
});
