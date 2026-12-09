import { describe, expect, it } from 'vitest';
import { orphansCsv } from './orphans-csv.js';

describe('orphansCsv — the orphaned-code rows copied as CSV', () => {
  it('writes the header and one line per row', () => {
    expect(
      orphansCsv([{ dictionary: 'currency', consumer: 'catalog', tableName: 'products', columnName: 'unit', code: 'pcs', count: 3 }]),
    ).toBe('dictionary,consumer,tableName,columnName,code,count\ncurrency,catalog,products,unit,pcs,3');
  });

  it('prefixes a code a spreadsheet would read as a formula with an apostrophe, and quotes a comma', () => {
    const [, line] = orphansCsv([
      { dictionary: 'currency', consumer: 'catalog', tableName: 'products', columnName: 'unit', code: '=1+1,2', count: 1 },
    ]).split('\n');
    expect(line).toBe(`currency,catalog,products,unit,"'=1+1,2",1`);
  });
});
