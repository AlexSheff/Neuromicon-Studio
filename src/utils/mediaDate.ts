import { Language } from '../types/studio';

const MIN_VALID_YEAR = 1990;
const MAX_VALID_YEAR = 2100;
const EXIF_SCAN_BYTES = 128 * 1024;

function buildValidTimestamp(
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0,
  ms = 0
): number | undefined {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < MIN_VALID_YEAR ||
    year > MAX_VALID_YEAR ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return undefined;
  }
  const date = new Date(year, month - 1, day, hour, minute, second, ms);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return undefined;
  }
  const time = date.getTime();
  return Number.isFinite(time) && time > 0 ? time : undefined;
}

/**
 * Extracts a creation timestamp from common camera, phone, screenshot, and messenger filenames.
 * Examples:
 * - IMG_20250412_183045.jpg
 * - VID_20250412_183045.mp4
 * - PXL_20250412_183045123.mp4
 * - Screenshot_2025-04-12-18-30-45.png
 * - 2025-04-12 18.30.45.jpg
 * - IMG-20250412-WA0003.jpg
 */
export function parseDateFromFileName(fileName: string): number | undefined {
  if (!fileName) return undefined;
  const base = fileName.replace(/\.[^.]+$/, '');

  // YYYYMMDD[_- ]HHMMSS(mmm?)
  const compactDateTime = base.match(
    /(?:^|[^\d])((?:19|20)\d{2})(\d{2})(\d{2})[_ -]?(\d{2})(\d{2})(\d{2})(\d{3})?(?:[^\d]|$)/
  );
  if (compactDateTime) {
    const ms = compactDateTime[7] ? Number(compactDateTime[7]) : 0;
    const ts = buildValidTimestamp(
      Number(compactDateTime[1]),
      Number(compactDateTime[2]),
      Number(compactDateTime[3]),
      Number(compactDateTime[4]),
      Number(compactDateTime[5]),
      Number(compactDateTime[6]),
      ms
    );
    if (ts !== undefined) return ts;
  }

  // YYYY-MM-DD[_- T]HH[:._-]MM[:._-]SS
  const sepDateTime = base.match(
    /(?:^|[^\d])((?:19|20)\d{2})[-_. ](\d{2})[-_. ](\d{2})[_ T-](\d{2})[:._-](\d{2})[:._-](\d{2})(?:[^\d]|$)/
  );
  if (sepDateTime) {
    const ts = buildValidTimestamp(
      Number(sepDateTime[1]),
      Number(sepDateTime[2]),
      Number(sepDateTime[3]),
      Number(sepDateTime[4]),
      Number(sepDateTime[5]),
      Number(sepDateTime[6])
    );
    if (ts !== undefined) return ts;
  }

  // WhatsApp: IMG-20250412-WA0003 (encode sequence index in seconds to keep intra-day order)
  const waMatch = base.match(/((?:19|20)\d{2})(\d{2})(\d{2})-WA(\d{1,5})/i);
  if (waMatch) {
    const seq = Math.min(86399, Math.max(0, Number(waMatch[4])));
    const ts = buildValidTimestamp(
      Number(waMatch[1]),
      Number(waMatch[2]),
      Number(waMatch[3]),
      Math.floor(seq / 3600),
      Math.floor((seq % 3600) / 60),
      seq % 60
    );
    if (ts !== undefined) return ts;
  }

  // YYYY-MM-DD or YYYYMMDD date only
  const dateOnly = base.match(/(?:^|[^\d])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[^\d]|$)/);
  if (dateOnly) {
    return buildValidTimestamp(
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3])
    );
  }

  return undefined;
}

function parseExifDateString(raw: string): number | undefined {
  const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return undefined;
  return buildValidTimestamp(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6])
  );
}

function readAscii(view: DataView, offset: number, count: number): string {
  const end = Math.min(view.byteLength, offset + count);
  let out = '';
  for (let i = offset; i < end; i++) {
    const c = view.getUint8(i);
    if (c === 0) break;
    out += String.fromCharCode(c);
  }
  return out;
}

/**
 * Parses EXIF DateTimeOriginal (0x9003), DateTimeDigitized (0x9004), or DateTime (0x0132)
 * from a JPEG ArrayBuffer/bytes without external dependencies.
 */
export function parseJpegExifDateMsFromBytes(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;

  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    const marker = view.getUint8(offset + 1);
    offset += 2;
    if (marker === 0xda || marker === 0xd9) break; // SOS / EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > view.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2 || offset + segLen > view.byteLength) break;

    if (marker === 0xe1 && segLen >= 16) {
      const exifHeader = readAscii(view, offset + 2, 6);
      if (exifHeader === 'Exif') {
        const tiffStart = offset + 8;
        if (tiffStart + 8 <= view.byteLength) {
          const byteOrder = view.getUint16(tiffStart, false);
          const littleEndian = byteOrder === 0x4949;
          if (littleEndian || byteOrder === 0x4d4d) {
            const magic = view.getUint16(tiffStart + 2, littleEndian);
            if (magic === 42) {
              const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
              const readIfd = (relOffset: number): {
                exifIfdRel?: number;
                dateOriginal?: number;
                dateDigitized?: number;
                dateTime?: number;
              } => {
                const dirStart = tiffStart + relOffset;
                if (dirStart < tiffStart || dirStart + 2 > view.byteLength) return {};
                const count = view.getUint16(dirStart, littleEndian);
                let exifIfdRel: number | undefined;
                let dateOriginal: number | undefined;
                let dateDigitized: number | undefined;
                let dateTime: number | undefined;

                for (let i = 0; i < count; i++) {
                  const entry = dirStart + 2 + i * 12;
                  if (entry + 12 > view.byteLength) break;
                  const tag = view.getUint16(entry, littleEndian);
                  const type = view.getUint16(entry + 2, littleEndian);
                  const valueCount = view.getUint32(entry + 4, littleEndian);

                  if (tag === 0x8769) {
                    exifIfdRel = view.getUint32(entry + 8, littleEndian);
                  } else if (
                    type === 2 &&
                    valueCount >= 19 &&
                    (tag === 0x9003 || tag === 0x9004 || tag === 0x0132)
                  ) {
                    const strRel = view.getUint32(entry + 8, littleEndian);
                    const strPos = tiffStart + strRel;
                    if (strPos >= tiffStart && strPos + 19 <= view.byteLength) {
                      const parsed = parseExifDateString(readAscii(view, strPos, Math.min(valueCount, 32)));
                      if (parsed !== undefined) {
                        if (tag === 0x9003) dateOriginal = parsed;
                        else if (tag === 0x9004) dateDigitized = parsed;
                        else if (tag === 0x0132) dateTime = parsed;
                      }
                    }
                  }
                }
                return { exifIfdRel, dateOriginal, dateDigitized, dateTime };
              };

              const ifd0 = readIfd(ifd0Offset);
              const sub = ifd0.exifIfdRel !== undefined ? readIfd(ifd0.exifIfdRel) : {};
              const resolved =
                sub.dateOriginal ??
                sub.dateDigitized ??
                ifd0.dateOriginal ??
                ifd0.dateDigitized ??
                ifd0.dateTime;
              if (resolved !== undefined) return resolved;
            }
          }
        }
      }
    }

    offset += segLen;
  }

  return undefined;
}

export async function extractJpegExifDateMs(blob: Blob): Promise<number | undefined> {
  if (!blob) return undefined;
  const isJpeg = blob.type === 'image/jpeg' || blob.type === 'image/jpg';
  if (!isJpeg && blob.type) return undefined;
  try {
    const slice = blob.slice(0, EXIF_SCAN_BYTES);
    const buf = await slice.arrayBuffer();
    return parseJpegExifDateMsFromBytes(new Uint8Array(buf));
  } catch {
    return undefined;
  }
}

const MP4_EPOCH_OFFSET_SEC = 2082844800; // Seconds between 1904-01-01 and 1970-01-01 UTC
const MP4_MAX_BOX_READ_BYTES = 8 * 1024 * 1024; // Safety cap when reading a moov box into memory

function validateMp4Seconds(secondsSince1904: number): number | undefined {
  if (!Number.isFinite(secondsSince1904) || secondsSince1904 <= MP4_EPOCH_OFFSET_SEC) {
    return undefined;
  }
  const unixMs = (secondsSince1904 - MP4_EPOCH_OFFSET_SEC) * 1000;
  if (!Number.isFinite(unixMs) || unixMs <= 0) return undefined;
  const year = new Date(unixMs).getUTCFullYear();
  if (year < MIN_VALID_YEAR || year > MAX_VALID_YEAR) return undefined;
  return Math.round(unixMs);
}

/**
 * Parses `mvhd` creation_time from an MP4/MOV/M4V byte buffer (either a full small file
 * or an extracted `moov` box). Handles version 0 (32-bit) and version 1 (64-bit) headers
 * and both standard and 64-bit (`largesize`) box headers.
 */
export function parseMp4CreationTimeMsFromBytes(bytes: Uint8Array): number | undefined {
  if (bytes.byteLength < 20) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const scanContainer = (start: number, end: number, depth: number): number | undefined => {
    if (depth > 3) return undefined;
    let offset = start;
    while (offset + 8 <= end) {
      let boxSize = view.getUint32(offset, false);
      const boxType = readAscii(view, offset + 4, 4);
      let headerSize = 8;
      if (boxSize === 1) {
        if (offset + 16 > end) break;
        const hi = view.getUint32(offset + 8, false);
        const lo = view.getUint32(offset + 12, false);
        boxSize = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = end - offset;
      }
      if (boxSize < headerSize || offset + boxSize > end) break;

      const bodyStart = offset + headerSize;
      const bodyEnd = offset + boxSize;

      if (boxType === 'mvhd' && bodyEnd - bodyStart >= 12) {
        const version = view.getUint8(bodyStart);
        if (version === 0 && bodyStart + 8 <= bodyEnd) {
          const createdSec = view.getUint32(bodyStart + 4, false);
          return validateMp4Seconds(createdSec);
        }
        if (version === 1 && bodyStart + 12 <= bodyEnd) {
          const hi = view.getUint32(bodyStart + 4, false);
          const lo = view.getUint32(bodyStart + 8, false);
          const createdSec = hi * 0x100000000 + lo;
          return validateMp4Seconds(createdSec);
        }
      } else if (boxType === 'moov') {
        const found = scanContainer(bodyStart, bodyEnd, depth + 1);
        if (found !== undefined) return found;
      }

      offset = bodyEnd;
    }
    return undefined;
  };

  return scanContainer(0, bytes.byteLength, 0);
}

/**
 * Walks only top-level ISO BMFF box headers via `blob.slice()` to locate `moov`
 * (works whether `moov` is at the start or tail of a large video file without reading `mdat`).
 */
export async function extractMp4CreationTimeMs(blob: Blob, fileName = ''): Promise<number | undefined> {
  if (!blob || blob.size < 24) return undefined;
  const isMp4Like =
    blob.type === 'video/mp4' ||
    blob.type === 'video/quicktime' ||
    blob.type === 'video/x-m4v' ||
    /\.(mp4|mov|m4v)$/i.test(fileName);
  if (!isMp4Like) return undefined;

  try {
    let offset = 0;
    const maxBoxes = 64;
    for (let i = 0; i < maxBoxes && offset + 8 <= blob.size; i++) {
      const hdrBuf = await blob.slice(offset, Math.min(blob.size, offset + 16)).arrayBuffer();
      if (hdrBuf.byteLength < 8) break;
      const hv = new DataView(hdrBuf);
      let boxSize = hv.getUint32(0, false);
      const boxType = readAscii(hv, 4, 4);
      let headerSize = 8;
      if (boxSize === 1) {
        if (hdrBuf.byteLength < 16) break;
        const hi = hv.getUint32(8, false);
        const lo = hv.getUint32(12, false);
        boxSize = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = blob.size - offset;
      }
      if (!Number.isFinite(boxSize) || boxSize < headerSize || offset + boxSize > blob.size) {
        break;
      }
      if (boxType === 'moov') {
        const readLen = Math.min(boxSize, MP4_MAX_BOX_READ_BYTES);
        const moovBuf = await blob.slice(offset, offset + readLen).arrayBuffer();
        return parseMp4CreationTimeMsFromBytes(new Uint8Array(moovBuf));
      }
      offset += boxSize;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Resolves best available media creation timestamp:
 * 1. JPEG EXIF capture time (DateTimeOriginal / DateTimeDigitized / DateTime)
 * 2. MP4/MOV/M4V container `moov -> mvhd` creation_time
 * 3. Timestamp encoded in the filename (IMG_20250412_183045, PXL_..., Screenshot_..., WhatsApp)
 * 4. File.lastModified metadata
 */
export async function resolveMediaCreatedAtMs(
  blob: Blob | undefined,
  fileName: string
): Promise<number | undefined> {
  if (blob) {
    const exifMs = await extractJpegExifDateMs(blob);
    if (exifMs !== undefined) return exifMs;
    const mp4Ms = await extractMp4CreationTimeMs(blob, fileName);
    if (mp4Ms !== undefined) return mp4Ms;
  }
  const nameMs = parseDateFromFileName(fileName);
  if (nameMs !== undefined) return nameMs;

  if (blob && 'lastModified' in blob) {
    const lm = (blob as File).lastModified;
    if (typeof lm === 'number' && Number.isFinite(lm) && lm > 0) {
      return lm;
    }
  }
  return undefined;
}

export function getMediaSortTimestamp(item: {
  createdAtMs?: number;
  fileName: string;
}): number | undefined {
  if (
    typeof item.createdAtMs === 'number' &&
    Number.isFinite(item.createdAtMs) &&
    item.createdAtMs > 0
  ) {
    return item.createdAtMs;
  }
  return parseDateFromFileName(item.fileName);
}

export function compareMediaByName(
  a: { fileName: string },
  b: { fileName: string }
): number {
  return (a.fileName || '').localeCompare(b.fileName || '', undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function compareMediaByCreatedDate(
  a: { createdAtMs?: number; fileName: string },
  b: { createdAtMs?: number; fileName: string },
  direction: 'asc' | 'desc' = 'asc'
): number {
  const ta = getMediaSortTimestamp(a);
  const tb = getMediaSortTimestamp(b);
  if (ta !== undefined && tb !== undefined) {
    if (ta !== tb) return direction === 'asc' ? ta - tb : tb - ta;
    return compareMediaByName(a, b);
  }
  if (ta !== undefined) return -1;
  if (tb !== undefined) return 1;
  return compareMediaByName(a, b);
}

export function formatMediaDateShort(ms: number, lang: Language): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', {
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
    }).format(d);
  } catch {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
  }
}

export function formatMediaDateFull(ms: number, lang: Language): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}
