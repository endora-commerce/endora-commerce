import { crc32, deflateSync } from 'node:zlib';
import { encode } from 'uqr';

/**
 * The image of a QR code (`specs/225-asset-qr-codes/` FR-007 – FR-009): black on white, the quiet
 * zone of four modules the standard asks for, and error correction Q, which reads a code with a
 * quarter of it damaged. Drawn from the address every time, so the same address is the same image.
 */
const QUIET_ZONE = 4;
/** The PNG is as wide as whole pixels per module allow up to this: 17 cm at 300 dpi. */
const PNG_WIDTH = 2_000;

function matrixOf(text: string): boolean[][] {
  // The border is part of the matrix.
  return encode(text, { ecc: 'Q', border: QUIET_ZONE }).data;
}

/** A vector image without a size of its own, so it prints sharp at any. */
export function qrSvg(text: string): string {
  const matrix = matrixOf(text);
  const size = matrix.length;
  let path = '';
  matrix.forEach((row, y) => {
    for (let x = 0; x < size; x += 1) {
      if (!row[x]) continue;
      let end = x;
      while (row[end + 1]) end += 1;
      path += `M${x} ${y}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">` +
    `<path fill="#fff" d="M0 0h${size}v${size}H0z"/><path fill="#000" d="${path}"/></svg>`
  );
}

/** One PNG chunk: length, type, data and the checksum of the last two. */
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** A greyscale PNG of one bit per pixel, every module a square of whole pixels. */
export function qrPng(text: string): Buffer {
  const matrix = matrixOf(text);
  const scale = Math.max(1, Math.floor(PNG_WIDTH / matrix.length));
  const width = matrix.length * scale;
  const stride = Math.ceil(width / 8);
  const rows: Buffer[] = [];
  for (const modules of matrix) {
    // The filter byte (none), then the pixels, 1 = white.
    const row = Buffer.alloc(stride + 1);
    for (let px = 0; px < width; px += 1) {
      if (!modules[Math.floor(px / scale)]) row[1 + (px >> 3)]! |= 0x80 >> (px & 7);
    }
    for (let i = 0; i < scale; i += 1) rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(width, 4);
  header[8] = 1; // bits per pixel; colour type 0 (greyscale) and the defaults follow
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
