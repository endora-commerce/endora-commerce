import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CatalogProductReadService } from './catalog-product-read.service.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const CHANNEL = '00000000-0000-4000-8000-0000000000c1';

/**
 * Spec 202 R-11 — `listChannelStatuses` answers the stored channel cell (scope level `channel`)
 * per product: one statement over `product_channel_scopes`, every id asked for a key, `null`
 * where the cell inherits; on the caller's entity manager when one is given.
 */
describe('CatalogProductReadService.listChannelStatuses', () => {
  function em(rows: Array<{ product_id: string; status: string | null }>) {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const manager = {
      execute: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return rows;
      },
    } as unknown as EntityManager;
    return { manager, calls };
  }

  it('answers each id: the stored cell, null for a null cell and for no row', async () => {
    const { manager, calls } = em([
      { product_id: A, status: 'inactive' },
      { product_id: B, status: null },
    ]);
    const read = new CatalogProductReadService(() => manager);
    const out = await read.listChannelStatuses(CHANNEL, [A, B, C, A]);
    expect([...out.entries()]).toEqual([
      [A, 'inactive'],
      [B, null],
      [C, null],
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.sql).toMatch(/from "product_channel_scopes"/);
    expect(calls[0]!.sql).toMatch(/"product_id" = any\(\?::uuid\[\]\)/);
    expect(calls[0]!.params[0]).toBe(CHANNEL);
  });

  it('reads on the entity manager the caller passes, not a fresh one', async () => {
    const own = em([]);
    const caller = em([{ product_id: A, status: 'active' }]);
    const read = new CatalogProductReadService(() => own.manager);
    expect((await read.listChannelStatuses(CHANNEL, [A], { em: caller.manager })).get(A)).toBe('active');
    expect(own.calls).toHaveLength(0);
    expect(caller.calls).toHaveLength(1);
  });

  it('asks nothing for no ids, or for a channel or ids that are not uuids', async () => {
    const { manager, calls } = em([]);
    const read = new CatalogProductReadService(() => manager);
    expect((await read.listChannelStatuses(CHANNEL, [])).size).toBe(0);
    expect([...(await read.listChannelStatuses('not-a-uuid', [A])).entries()]).toEqual([[A, null]]);
    expect([...(await read.listChannelStatuses(CHANNEL, ['x'])).entries()]).toEqual([['x', null]]);
    expect(calls).toHaveLength(0);
  });
});
