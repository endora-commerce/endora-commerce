import { describe, expect, it } from 'vitest';
import { csvCell, neutraliseSpreadsheetCell, readCsvCell } from './csv-cell.js';

describe('csvCell — one cell of a file a person may open in a spreadsheet', () => {
  it.each(['=SUM(A1)', '+1', '-1', '@cmd', '\tx', '-2+3+cmd|x'])('prefixes %j with an apostrophe', (value) => {
    expect(csvCell(value).replace(/^"|"$/g, '')).toBe(`'${value}`);
  });

  it.each(['plain', '', '1=1', 'a@b', '12.50'])('leaves %j as it is', (value) => {
    expect(csvCell(value)).toBe(value);
  });

  it('writes a missing value as an empty cell', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
  });

  it('quotes a cell holding the separator, a quote or a line break, after the prefix', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell('\rx')).toBe(`"'\rx"`);
    expect(csvCell('=1,2')).toBe(`"'=1,2"`);
  });

  it('quotes on the separator it is given', () => {
    expect(csvCell('a;b', { separator: ';' })).toBe('"a;b"');
    expect(csvCell('a,b', { separator: ';' })).toBe('a,b');
  });

  describe('a numeric column', () => {
    it.each(['-12.50', '+3', '-5,00', '+12,5', '0'])('writes the plain number %j as it is', (value) => {
      expect(csvCell(value, { numeric: true, separator: ';' })).toBe(value);
    });

    it.each(['-1+2', '=1', '-SUM(A1)', '@1', '- 1'])('still prefixes %j, which is not a plain number', (value) => {
      expect(csvCell(value, { numeric: true, separator: ';' })).toBe(`'${value}`);
    });
  });
});

describe('readCsvCell — the inverse on import', () => {
  it.each(['=SUM(A1)', '+1', '-1', '@cmd', '\tx', '\rx'])('drops the apostrophe csvCell put before %j', (value) => {
    expect(readCsvCell(neutraliseSpreadsheetCell(value))).toBe(value);
  });

  it.each(["'plain", "''=x", 'plain', '', "'"])('leaves %j as it is', (value) => {
    expect(readCsvCell(value)).toBe(value);
  });
});
