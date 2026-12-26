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

/**
 * Resolves best available media creation timestamp:
 * 1. JPEG EXIF capture time (DateTimeOriginal / DateTimeDigitized / DateTime)
 * 2. Timestamp encoded in the filename (IMG_20250412_183045, PXL_..., Screenshot_..., WhatsApp)
 * 3. File.lastModified metadata
 */
export async function resolveMediaCreatedAtMs(
  blob: Blob | undefined,
  fileName: string
): Promise<number | undefined> {
  if (blob) {
    const exifMs = await extractJpegExifDateMs(blob);
    if (exifMs !== undefined) return exifMs;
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
