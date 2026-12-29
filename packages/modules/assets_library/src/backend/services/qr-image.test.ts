import { crc32, inflateSync } from 'node:zlib';
import { encode } from 'uqr';
import { describe, expect, it } from 'vitest';
import { qrPng, qrSvg } from './qr-image.js';

const URL = 'https://shop.example.test/q/2345abcdefgh';

/** The modules of an SVG, read back from its path. */
function modulesOfSvg(svg: string): boolean[][] {
  const size = Number(/viewBox="0 0 (\d+) \1"/.exec(svg)![1]);
  const rows = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const path = /fill="#000" d="([^"]*)"/.exec(svg)![1]!;
  for (const [, x, y, run] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)) {
    for (let i = 0; i < Number(run); i += 1) rows[Number(y)]![Number(x) + i] = true;
  }
  return rows;
}

/** The pixels of a one-bit greyscale PNG without a filter, `true` = black; checks every checksum. */
function pixelsOfPng(png: Buffer): boolean[][] {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const chunks = new Map<string, Buffer>();
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const body = png.subarray(at + 4, at + 8 + length);
    expect(png.readUInt32BE(at + 8 + length)).toBe(crc32(body));
    chunks.set(body.subarray(0, 4).toString('latin1'), body.subarray(4));
    at += 12 + length;
  }
  expect([...chunks.keys()]).toEqual(['IHDR', 'IDAT', 'IEND']);
  const header = chunks.get('IHDR')!;
  const width = header.readUInt32BE(0);
  expect([header.readUInt32BE(4), ...header.subarray(8)]).toEqual([width, 1, 0, 0, 0, 0]);
  const data = inflateSync(chunks.get('IDAT')!);
  const stride = Math.ceil(width / 8) + 1;
  expect(data.length).toBe(stride * width);
  return Array.from({ length: width }, (_, y) =>
    Array.from({ length: width }, (_x, x) => (data[y * stride + 1 + (x >> 3)]! & (0x80 >> (x & 7))) === 0),
  );
}

describe('the image of a QR code', () => {
  const expected = encode(URL, { ecc: 'Q', border: 4 }).data;

  it('is the code of the address, as SVG', () => {
    expect(modulesOfSvg(qrSvg(URL))).toEqual(expected);
  });

  it('is the same code as PNG, every module a square of whole pixels, near 2000 wide', () => {
    const pixels = pixelsOfPng(qrPng(URL));
    const scale = pixels.length / expected.length;
    expect(Number.isInteger(scale)).toBe(true);
    expect(pixels.length).toBeGreaterThan(1_900);
    expect(pixels.length).toBeLessThanOrEqual(2_000);
    for (const offset of [0, scale - 1]) {
      expect(expected.map((row, y) => row.map((_, x) => pixels[y * scale + offset]![x * scale + offset]))).toEqual(expected);
    }
  });

  it('has a quiet zone of four modules', () => {
    for (const edge of [expected.slice(0, 4), expected.slice(-4)]) expect(edge.flat()).not.toContain(true);
    expect(expected.every((row) => !row.slice(0, 4).includes(true) && !row.slice(-4).includes(true))).toBe(true);
  });

  it('is the same bytes for the same address', () => {
    expect(qrPng(URL).equals(qrPng(URL))).toBe(true);
    expect(qrSvg(URL)).toBe(qrSvg(URL));
  });
});
