import { describe, expect, it } from 'vitest';
import { parseCsvLine, parseCsvRows, rowsFromTable } from './import-rows.js';

describe('parseCsvLine', () => {
  it('splits plain comma-separated cells', () => {
    expect(parseCsvLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });

  it('honours double-quoted fields with embedded commas and escaped quotes', () => {
    expect(parseCsvLine('"a,b","c""d"')).toEqual(['a,b', 'c"d']);
  });
});

describe('parseCsvRows', () => {
  it('returns headerOk=false but preserves every row when sku/quantity headers are missing', () => {
    expect(parseCsvRows('foo,bar\n1,2')).toEqual({
      headerOk: false,
      rows: [
        { rowNumber: 1, raw: 'foo,bar', sku: '', quantityRaw: '', attributes: {} },
        { rowNumber: 2, raw: '1,2', sku: '', quantityRaw: '', attributes: {} },
      ],
    });
  });

  it('returns headerOk=false for empty input', () => {
    expect(parseCsvRows('')).toEqual({ headerOk: false, rows: [] });
  });

  it('parses sku + quantity in any order, case-insensitive, skipping blank lines', () => {
    const out = parseCsvRows('Quantity,SKU\n3,ABC\n\n5,DEF\n');
    expect(out.headerOk).toBe(true);
    expect(out.rows).toEqual([
      { rowNumber: 2, raw: '3,ABC', sku: 'ABC', quantityRaw: '3', attributes: {} },
      { rowNumber: 4, raw: '5,DEF', sku: 'DEF', quantityRaw: '5', attributes: {} },
    ]);
  });

  it('captures extra columns as variant attributes (blank values dropped)', () => {
    const out = parseCsvRows('sku,quantity,color,size\nABC,2,Red,\nDEF,1,Blue,L');
    expect(out.rows[0]).toEqual({
      rowNumber: 2,
      raw: 'ABC,2,Red,',
      sku: 'ABC',
      quantityRaw: '2',
      attributes: { color: 'Red' },
    });
    expect(out.rows[1]!.attributes).toEqual({ color: 'Blue', size: 'L' });
  });
});

describe('rowsFromTable', () => {
  it('maps header columns to sku/quantity/attributes by name', () => {
    const out = rowsFromTable(
      { rowNumber: 1, raw: 'SKU,Color,Quantity', cells: ['SKU', 'Color', 'Quantity'] },
      [{ rowNumber: 2, raw: 'X,Red,4', cells: ['X', 'Red', '4'] }],
    );
    expect(out.headerOk).toBe(true);
    expect(out.rows[0]).toEqual({
      rowNumber: 2,
      raw: 'X,Red,4',
      sku: 'X',
      quantityRaw: '4',
      attributes: { color: 'Red' },
    });
  });
});

// Issue #3384 (2) — a spreadsheet saved as CSV in a Polish locale separates its cells with
// semicolons; the file is read with the separator its header row uses.
describe('parseCsvRows — the separator the header row uses', () => {
  it('reads a semicolon-separated file', () => {
    const out = parseCsvRows('sku;quantity\nDEMO-BOLTS-0193;2\n"A;B";3\n');
    expect(out.headerOk).toBe(true);
    expect(out.rows.map((r) => [r.sku, r.quantityRaw])).toEqual([
      ['DEMO-BOLTS-0193', '2'],
      ['A;B', '3'],
    ]);
  });

  it('reads a tab-separated file', () => {
    const out = parseCsvRows('sku\tquantity\tcolor\nX-1\t4\tred\n');
    expect(out.rows).toEqual([expect.objectContaining({ sku: 'X-1', quantityRaw: '4', attributes: { color: 'red' } })]);
  });

  it('keeps a comma-separated file comma-separated, even with a semicolon inside a cell', () => {
    const out = parseCsvRows('sku,quantity,note\nX-1,4,a;b\n');
    expect(out.rows).toEqual([expect.objectContaining({ sku: 'X-1', quantityRaw: '4', attributes: { note: 'a;b' } })]);
  });
});

// Issue #3414 — what a spreadsheet program puts before the header is no part of the table.
describe('parseCsvRows — before the header row', () => {
  it.each([
    ['a byte order mark before a quoted header', '\uFEFF"sku","quantity"\nA,1', 2],
    ["Excel's sep= line", 'sep=;\nsku;quantity\nA;1', 3],
    ["Excel's sep= line after a byte order mark, with Windows line ends", '\uFEFFsep=;\r\nsku;quantity\r\nA;1\r\n', 3],
    ['a quoted sep= line for tabs', '"sep=\t"\nsku\tquantity\nA\t1', 3],
    ['blank lines', '\n\nsku,quantity\nA,1', 4],
  ])('reads past %s, and keeps the line numbers of the file', (_name, csv, rowNumber) => {
    const out = parseCsvRows(csv);
    expect(out.headerOk).toBe(true);
    expect(out.rows).toEqual([expect.objectContaining({ rowNumber, sku: 'A', quantityRaw: '1' })]);
  });

  it('lists every row of a paste without a header, the first one too', () => {
    for (const csv of ['A,1\nB,2', '\uFEFFA,1\nB,2']) {
      const out = parseCsvRows(csv);
      expect(out.headerOk).toBe(false);
      expect(out.rows.map((r) => [r.rowNumber, r.raw])).toEqual([[1, 'A,1'], [2, 'B,2']]);
    }
    expect(parseCsvRows('sep=;\nA;1').rows.map((r) => [r.rowNumber, r.raw])).toEqual([[2, 'A;1']]);
  });
});
