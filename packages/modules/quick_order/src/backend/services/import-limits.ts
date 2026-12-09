import { inflateRawSync } from 'node:zlib';
import {
  ERROR_CODES,
  QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES,
  QUICK_ORDER_IMPORT_MAX_FILE_BYTES,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { QUICK_ORDER_IMPORT_ROWS_CEILING } from './import-pipeline.js';

/**
 * The limits the quick-order file import holds a file to **before** it is parsed.
 *
 * `exceljs` reads a workbook whole — every part unpacked, every row of every sheet built —
 * before the first row reaches `maxRows`, and it has no dimension read that stops short of that.
 * So the archive is measured here first, with Node's own `zlib` (no new dependency): each part is
 * unpacked once, under a ceiling on the bytes it may produce, which holds whatever sizes the
 * archive states, and each worksheet's rows are counted on the way. Only a workbook within every
 * limit is handed to `exceljs`.
 *
 * A file that is not a ZIP archive, or a part this reader cannot unpack, is left to `exceljs`,
 * which refuses it as it always has: these are size limits, not a second validator.
 */

const MEGABYTE = 1024 * 1024;

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const ZIP64_MARKER = 0xffffffff;
const STORED = 0;
const DEFLATED = 8;

/** A worksheet part, wherever the workbook keeps it. */
const WORKSHEET_PART = /^xl\/worksheets\/[^/]+\.xml$/i;
/** One `<row>` element, with or without a namespace prefix. */
const ROW_ELEMENT = /<(?:[A-Za-z_][\w.-]*:)?row[\s>/]/;

type Refusal =
  | { code: 'file_bytes'; maxBytes: number; maxMegabytes: number }
  | { code: 'expanded_bytes'; maxBytes: number; maxMegabytes: number }
  | { code: 'rows'; maxRows: number };

function refuse(details: Refusal): never {
  throw new HttpError(413, ERROR_CODES.QUICK_ORDER_IMPORT_TOO_LARGE, 'The file is too large to import.', details);
}

const expandedTooLarge = (): never =>
  refuse({
    code: 'expanded_bytes',
    maxBytes: QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES,
    maxMegabytes: QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES / MEGABYTE,
  });

/** An uploaded file over {@link QUICK_ORDER_IMPORT_MAX_FILE_BYTES} is refused, whatever its kind. */
export function assertImportFileSize(content: Buffer): void {
  if (content.length > QUICK_ORDER_IMPORT_MAX_FILE_BYTES) {
    refuse({
      code: 'file_bytes',
      maxBytes: QUICK_ORDER_IMPORT_MAX_FILE_BYTES,
      maxMegabytes: QUICK_ORDER_IMPORT_MAX_FILE_BYTES / MEGABYTE,
    });
  }
}

/** Where the end-of-central-directory record starts, or `-1` for a buffer that is not a ZIP archive. */
function endOfCentralDirectory(content: Buffer): number {
  // The record is 22 bytes and may be followed by a comment of up to 65 535 bytes.
  const lowest = Math.max(0, content.length - 22 - 0xffff);
  for (let at = content.length - 22; at >= lowest; at -= 1) {
    if (content.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) return at;
  }
  return -1;
}

/**
 * Refuse a workbook whose parts expand past {@link QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES}, or
 * one of whose sheets holds more than {@link QUICK_ORDER_IMPORT_ROWS_CEILING} rows below its
 * header. Returns without a word for anything it cannot read as a ZIP archive.
 */
export function assertWorkbookWithinLimits(content: Buffer): void {
  const end = content.length >= 22 ? endOfCentralDirectory(content) : -1;
  if (end < 0) return;
  const entries = content.readUInt16LE(end + 10);
  let at = content.readUInt32LE(end + 16);

  let stated = 0;
  const parts: Array<{ name: string; method: number; compressed: number; localHeader: number }> = [];
  for (let i = 0; i < entries; i += 1) {
    if (at + 46 > content.length || content.readUInt32LE(at) !== CENTRAL_DIRECTORY_ENTRY) return;
    const method = content.readUInt16LE(at + 10);
    const compressed = content.readUInt32LE(at + 20);
    const uncompressed = content.readUInt32LE(at + 24);
    const nameLength = content.readUInt16LE(at + 28);
    const extraLength = content.readUInt16LE(at + 30);
    const commentLength = content.readUInt16LE(at + 32);
    const localHeader = content.readUInt32LE(at + 42);
    // A file within the byte limit has no use for the 64-bit extension: its sizes are not stated.
    if (compressed === ZIP64_MARKER || uncompressed === ZIP64_MARKER || localHeader === ZIP64_MARKER) expandedTooLarge();
    stated += uncompressed;
    if (stated > QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES) expandedTooLarge();
    const name = content.toString('utf8', at + 46, at + 46 + nameLength);
    parts.push({ name, method, compressed, localHeader });
    at += 46 + nameLength + extraLength + commentLength;
  }

  // The stated sizes are the archive's word; the bytes each part unpacks to are measured.
  let budget = QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES;
  for (const part of parts) {
    const header = part.localHeader;
    if (header + 30 > content.length || content.readUInt32LE(header) !== LOCAL_FILE_HEADER) return;
    const start = header + 30 + content.readUInt16LE(header + 26) + content.readUInt16LE(header + 28);
    const data = content.subarray(start, start + part.compressed);
    let expanded: Buffer;
    if (part.method === STORED) {
      expanded = data;
    } else if (part.method === DEFLATED) {
      try {
        expanded = inflateRawSync(data, { maxOutputLength: Math.max(1, budget) });
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ERR_BUFFER_TOO_LARGE') expandedTooLarge();
        return;
      }
    } else {
      return;
    }
    if (expanded.length > budget) expandedTooLarge();
    budget -= expanded.length;
    // The header row is the first; the ceiling counts the rows below it.
    if (WORKSHEET_PART.test(part.name) && rowsExceed(expanded, QUICK_ORDER_IMPORT_ROWS_CEILING + 1)) {
      refuse({ code: 'rows', maxRows: QUICK_ORDER_IMPORT_ROWS_CEILING });
    }
  }
}

/** Whether a worksheet part holds more than `limit` rows, counted no further than that. */
function rowsExceed(sheet: Buffer, limit: number): boolean {
  const text = sheet.toString('latin1');
  const element = new RegExp(ROW_ELEMENT.source, 'g');
  let rows = 0;
  while (element.exec(text) !== null) {
    rows += 1;
    if (rows > limit) return true;
  }
  return false;
}
