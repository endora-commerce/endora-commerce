import type { EntityManager } from '@mikro-orm/postgresql';
import { parseCsv, rowsToRecords } from '@endora-commerce/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { FeedRunIssue } from './entities/feed-run-issue.entity.js';
import { streamIssueCsv } from './routes.admin.js';

/** A run's recorded issues as one page, then nothing. */
function emWith(issues: Array<Record<string, unknown>>): EntityManager {
  let served = false;
  return {
    find: async () => {
      if (served) return [];
      served = true;
      return issues;
    },
    clear: () => undefined,
  } as unknown as EntityManager;
}

/** A run's recorded issues served in keyset pages of `limit`, as the export reads them. */
function emPaging(issues: Array<Record<string, unknown>>) {
  const find = vi.fn(async (_entity: unknown, where: { id?: { $gt: string } }, options: { limit: number }) => {
    const after = where.id?.$gt;
    return issues.filter((issue) => after === undefined || String(issue['id']) > after).slice(0, options.limit);
  });
  return { em: { find, clear: () => undefined } as unknown as EntityManager, find };
}

async function drain(stream: AsyncGenerator<string>): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += chunk;
  return out;
}

async function csvOf(issues: Array<Record<string, unknown>>): Promise<string> {
  return drain(streamIssueCsv(emWith(issues), 'run-1', null));
}

/** The file starts with a UTF-8 byte order mark (issue #3046). */
const HEADER = '\uFEFFseverity,reason,sku,productId,variantId,outputName,detail';

const issue = (id: string, productId: string | null) => ({
  id,
  severity: 'skip',
  reason: 'missing_price',
  sku: `SKU-${id}`,
  productId,
  variantId: null,
  outputName: null,
  detail: null,
});

describe('run issues CSV — cells a spreadsheet would read as a formula', () => {
  it('prefixes an SKU or a detail starting with =, +, - or @ with an apostrophe', async () => {
    const csv = await csvOf([
      {
        id: 'i1',
        severity: 'error',
        reason: 'missing_required',
        sku: '=cmd|x',
        productId: null,
        variantId: null,
        outputName: 'title',
        detail: '@SUM(A1)',
      },
    ]);
    expect(csv.split('\n')[1]).toBe(`error,missing_required,'=cmd|x,,,title,'@SUM(A1)`);
  });
});

/** `specs/202-product-visibility-rules/` T152 (FR-107, US5-37) — the export narrowed per keyset page. */
describe('run issues CSV — narrowed for a restricted administrator (spec 202 FR-107)', () => {
  const rows = [issue('i01', 'p-visible'), issue('i02', 'p-hidden'), issue('i03', null), issue('i04', 'p-hidden')];

  it('null ⇒ every row (pin)', async () => {
    const csv = await drain(streamIssueCsv(emWith(rows), 'run-1', null));
    expect(csv).toBe(
      [
        HEADER,
        'skip,missing_price,SKU-i01,p-visible,,,',
        'skip,missing_price,SKU-i02,p-hidden,,,',
        'skip,missing_price,SKU-i03,,,,',
        'skip,missing_price,SKU-i04,p-hidden,,,',
      ].join('\n') + '\n',
    );
  });

  it('a narrow function ⇒ only the kept rows, header unchanged', async () => {
    const narrow = vi.fn(async (page: FeedRunIssue[]) => page.filter((r) => r.productId !== 'p-hidden'));
    const csv = await drain(streamIssueCsv(emWith(rows), 'run-1', narrow));
    expect(csv).toBe([HEADER, 'skip,missing_price,SKU-i01,p-visible,,,', 'skip,missing_price,SKU-i03,,,,'].join('\n') + '\n');
    expect(narrow).toHaveBeenCalledTimes(1);
  });

  it('a page the narrow function empties does not end the export: the cursor follows the rows read', async () => {
    // 500 hidden rows fill the first keyset page; the visible one is on the second.
    const many = Array.from({ length: 500 }, (_, i) => issue(`h${String(i).padStart(4, '0')}`, 'p-hidden'));
    many.push(issue('v0001', 'p-visible'));
    const { em, find } = emPaging(many);
    const narrow = async (page: FeedRunIssue[]) => page.filter((r) => r.productId !== 'p-hidden');
    const csv = await drain(streamIssueCsv(em, 'run-1', narrow));
    expect(csv).toBe([HEADER, 'skip,missing_price,SKU-v0001,p-visible,,,'].join('\n') + '\n');
    expect(find).toHaveBeenCalledTimes(2);
    expect(find.mock.calls[1]![1]).toEqual({ feedRunId: 'run-1', id: { $gt: 'h0499' } });
  });
});

/**
 * `specs/202-product-visibility-rules/` T166 / T167 (QA W1, review round 1 addendum 3) — the export
 * after its headers: a narrowing read that fails on a later page must not end the file cleanly, and
 * the keyset paging holds at its boundaries.
 */
describe('run issues CSV — a failure after the first page (spec 202 T166)', () => {
  const pageOf = (prefix: string, n: number, productId: string) =>
    Array.from({ length: n }, (_, i) => issue(`${prefix}${String(i).padStart(4, '0')}`, productId));

  it('a narrow that rejects on the second page ⇒ the stream rejects with that error; no hidden row was emitted', async () => {
    const rows = [...pageOf('a', 500, 'p-visible'), ...pageOf('b', 10, 'p-hidden')];
    const { em } = emPaging(rows);
    const failure = new Error('visibility read failed');
    let calls = 0;
    const narrow = vi.fn(async (page: FeedRunIssue[]) => {
      calls += 1;
      if (calls === 2) throw failure;
      return page.filter((r) => r.productId !== 'p-hidden');
    });
    const chunks: string[] = [];
    const consume = async () => {
      for await (const chunk of streamIssueCsv(em, 'run-1', narrow)) chunks.push(chunk);
    };
    await expect(consume()).rejects.toBe(failure);
    const out = chunks.join('');
    expect(out.startsWith(HEADER)).toBe(true);
    expect(out).not.toContain('p-hidden');
    expect(out.split('\n').filter((line) => line.includes('p-visible'))).toHaveLength(500);
  });
});

describe('run issues CSV — the byte order mark (issue #3046)', () => {
  it('comes once in a streamed file of more than one page, and the first column keeps its name', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => issue(`m${String(i).padStart(4, '0')}`, null));
    const csv = await drain(streamIssueCsv(emPaging(rows).em, 'run-1', null));
    expect(csv.lastIndexOf('\uFEFF')).toBe(0);
    const records = rowsToRecords(parseCsv(csv));
    expect(records).toHaveLength(501);
    expect(records[500]).toMatchObject({ severity: 'skip', sku: 'SKU-m0500' });
  });
});

describe('run issues CSV — keyset page boundaries (spec 202 T167)', () => {
  const rowsOf = (n: number, hidden: (i: number) => boolean = () => false) =>
    Array.from({ length: n }, (_, i) => issue(`r${String(i).padStart(5, '0')}`, hidden(i) ? 'p-hidden' : 'p-visible'));
  const narrow = async (page: FeedRunIssue[]) => page.filter((r) => r.productId !== 'p-hidden');
  const dataLines = (csv: string) => csv.split('\n').slice(1).filter((line) => line !== '');

  it('exactly 500 rows: one full page, one empty read, every row once', async () => {
    const { em, find } = emPaging(rowsOf(500));
    const csv = await drain(streamIssueCsv(em, 'run-1', null));
    expect(dataLines(csv)).toHaveLength(500);
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('501 rows: two pages, the last of one row, every row once', async () => {
    const { em, find } = emPaging(rowsOf(501));
    const csv = await drain(streamIssueCsv(em, 'run-1', narrow));
    expect(dataLines(csv)).toHaveLength(501);
    expect(new Set(dataLines(csv)).size).toBe(501);
    expect(find).toHaveBeenCalledTimes(2);
    expect(find.mock.calls[1]![1]).toEqual({ feedRunId: 'run-1', id: { $gt: 'r00499' } });
  });

  it('an all-hidden first page and a visible row on the third: the export walks on', async () => {
    const { em, find } = emPaging(rowsOf(1_001, (i) => i < 1_000));
    const csv = await drain(streamIssueCsv(em, 'run-1', narrow));
    expect(dataLines(csv)).toEqual(['skip,missing_price,SKU-r01000,p-visible,,,']);
    expect(find).toHaveBeenCalledTimes(3);
  });
});
