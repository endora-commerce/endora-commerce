import { describe, expect, it } from 'vitest';
import { csvDownload, delimiterOf, parseCsv, rowsToRecords, serializeCsv } from './csv-codec.js';

/**
 * RFC 4180 round-trips that matter in practice: quoted fields with commas,
 * embedded double-quotes, and embedded newlines. Plus the BOM strip Excel
 * adds when "Save as CSV UTF-8" is used.
 */

describe('CSV codec', () => {
  it('round-trips ordinary rows', () => {
    const csv = serializeCsv([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    expect(parseCsv(csv)).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
  });

  it('starts a file with one byte order mark, which an import reads past (issue #3046)', () => {
    const csv = serializeCsv([['sku', 'name'], ['A-1', 'Żółta']]);
    expect(csv).toBe('\uFEFFsku,name\nA-1,Żółta\n');
    expect(csvDownload('sku,name\nA-1,Żółta\n')).toBe(csv);
    expect(delimiterOf(csv)).toBe(',');
    expect(rowsToRecords(parseCsv(csv))).toEqual([{ sku: 'A-1', name: 'Żółta' }]);
  });

  it('escapes commas, quotes, and newlines on serialise', () => {
    const csv = serializeCsv([
      ['plain', 'has,comma', 'has"quote', 'has\nnewline'],
    ]);
    expect(csv).toContain('"has,comma"');
    expect(csv).toContain('"has""quote"');
    expect(csv).toContain('"has\nnewline"');
    const back = parseCsv(csv);
    expect(back[0]).toEqual(['plain', 'has,comma', 'has"quote', 'has\nnewline']);
  });

  it('strips a leading UTF-8 BOM (Excel "Save as CSV UTF-8")', () => {
    const csv = '﻿a,b\n1,2\n';
    expect(parseCsv(csv)).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('rowsToRecords zips header + data rows', () => {
    const rows = parseCsv('sku,name\nABC,Widget\nDEF,"Gizmo, deluxe"\n');
    expect(rowsToRecords(rows)).toEqual([
      { sku: 'ABC', name: 'Widget' },
      { sku: 'DEF', name: 'Gizmo, deluxe' },
    ]);
  });

  it('rowsToRecords rejects duplicate header columns', () => {
    expect(() => rowsToRecords([['sku', 'sku']])).toThrow(/duplicate header/);
  });
});

describe('CSV codec — the separator', () => {
  it('reads a semicolon-separated file when asked to, a comma then being plain text', () => {
    expect(parseCsv('a;b\r\n"x;y";1, 2\r\n', { delimiter: ';' })).toEqual([
      ['a', 'b'],
      ['x;y', '1, 2'],
    ]);
  });

  it('reads commas by default', () => {
    expect(parseCsv('a;b,c\n')).toEqual([['a;b', 'c']]);
  });
});

/**
 * Issue #3006 — the separator a file uses, read from its header row (moved here from `_i18n`'s
 * translations CSV so every import reads it the same way). A spreadsheet set to Polish saves
 * "CSV UTF-8" with semicolons.
 */
describe('CSV codec — delimiterOf', () => {
  it('answers a comma for a comma header, and for a header with neither separator', () => {
    expect(delimiterOf('sku,name\nA-1,Drill\n')).toBe(',');
    expect(delimiterOf('sku\nA-1\n')).toBe(',');
    expect(delimiterOf('')).toBe(',');
  });

  it('answers a semicolon for a header with semicolons and no comma', () => {
    expect(delimiterOf('sku;name\r\nA-1;Drill\r\n')).toBe(';');
  });

  it('reads past a leading byte order mark, as Excel writes before "CSV UTF-8"', () => {
    expect(delimiterOf('\uFEFFsku;name\r\nA-1;Drill\r\n')).toBe(';');
    expect(delimiterOf('\uFEFFsku,name\r\n')).toBe(',');
  });

  it('decides from the header row alone, whatever the data rows hold', () => {
    expect(delimiterOf('sku;name\nA-1;Drill, 18 V\n')).toBe(';');
    expect(delimiterOf('sku,name\nA-1,"x;y;z"\n')).toBe(',');
    // A lone carriage return ends the header row too.
    expect(delimiterOf('sku;name\rA-1,Drill\r')).toBe(';');
  });

  it('answers a comma for a header holding both, so a comma file with a semicolon in a column name reads as today', () => {
    expect(delimiterOf('sku,urlKey@web;drop\n')).toBe(',');
  });

  // The limit of the rule: it does not read quotes, so a semicolon header holding a quoted comma
  // answers a comma. No column name the import centre or the translations file knows holds a comma,
  // so such a file is refused for a missing column rather than misread.
  it('answers a comma for a semicolon header holding a quoted comma (the limit of the rule)', () => {
    expect(delimiterOf('sku;"name, pl"\nA-1;Drill\n')).toBe(',');
  });

  it('splits a semicolon file, a quoted semicolon and a bare comma included, once parseCsv is given its answer', () => {
    const text = '\uFEFFsku;name\r\nA-1;"Drill; 18 V"\r\nA-2;Saw, hand\r\n';
    expect(parseCsv(text, { delimiter: delimiterOf(text) })).toEqual([
      ['sku', 'name'],
      ['A-1', 'Drill; 18 V'],
      ['A-2', 'Saw, hand'],
    ]);
  });
});
