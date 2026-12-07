import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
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

async function csvOf(issues: Array<Record<string, unknown>>): Promise<string> {
  let out = '';
  for await (const chunk of streamIssueCsv(emWith(issues), 'run-1')) out += chunk;
  return out;
}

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
