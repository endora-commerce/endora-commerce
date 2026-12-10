import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductCommandPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Issue #1634 — a scoped product write sends its reads to the transaction's
 * pg client one at a time.
 *
 * `loadScopedState` ran its reads with `Promise.all` on the Command's
 * transaction-bound EntityManager, so they all reached the one pg client the
 * transaction holds while it was still busy. pg 8.20 answers that with a
 * deprecation warning and pg@9 with an error, so every scoped write — the
 * connector's `applyScopedValues`, the admin scoped save — would fail there.
 *
 * The guard wraps `pg.Client.prototype.query` for the duration of each call and
 * records a query sent to a client that is already executing one, by pg's own
 * test: a query in flight (`_activeQuery`) or one waiting in the client's queue
 * (`_queryQueue`). It also counts the queries it saw, so it cannot pass by
 * watching nothing.
 *
 * Since MikroORM 7 the transaction's Kysely connection provider queues the
 * statements of one transaction itself, so the overlap no longer reaches pg
 * from MikroORM's own path; this file holds that end-to-end property against a
 * driver change. That the reads are issued one at a time in the first place —
 * which does not depend on the driver — is held at the unit level:
 * `packages/modules/catalog/src/backend/services/scoped-values-state.test.ts`.
 */

interface GuardedClient {
  _activeQuery?: unknown;
  _queryQueue?: unknown[];
}

describe('scoped product writes send one query at a time per client (#1634)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let note: string;

  const port = () => h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort');

  /** Runs `fn` with the guard on; answers the stack of every query sent to a busy client. */
  async function overlapsDuring(fn: () => Promise<unknown>): Promise<string[]> {
    const overlaps: string[] = [];
    let seen = 0;
    const original = pg.Client.prototype.query;
    const guarded = function (this: GuardedClient, ...args: unknown[]): unknown {
      seen += 1;
      if (this._activeQuery != null || (this._queryQueue?.length ?? 0) > 0) {
        const sql = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string } | undefined)?.text;
        overlaps.push(`${String(sql).slice(0, 120)}\n${new Error('overlapping query').stack ?? ''}`);
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    };
    pg.Client.prototype.query = guarded as typeof pg.Client.prototype.query;
    try {
      await fn();
    } finally {
      pg.Client.prototype.query = original;
    }
    expect(seen, 'the guard saw no query: it is not wrapping the client the ORM uses').toBeGreaterThan(0);
    return overlaps;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    note = await fx.attribute({ key: 'note', valueType: 'string', scopable: true });
  });

  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('catalogProductCommandPort.applyScopedValues', async () => {
    const id = await fx.product({ channels: [channel] });
    const overlaps = await overlapsDuring(() =>
      withSystemScope('#1634 single-client guard', () =>
        port().applyScopedValues(
          id,
          {
            cells: [
              { scope: { level: 'global' }, field: 'name', op: { op: 'set', value: 'Drill (PIM)' } },
              {
                scope: { level: 'channel_language', channelId: channel, languageCode: 'pl-PL' },
                field: 'name',
                op: { op: 'set', value: 'Wiertarka' },
              },
              { scope: { level: 'channel', channelId: channel }, field: `attribute:${note}`, op: { op: 'set', value: 'Note' } },
              { scope: { level: 'channel', channelId: channel }, field: 'status', op: { op: 'set', value: 'inactive' } },
              {
                scope: { level: 'channel_language', channelId: channel, languageCode: 'pl-PL' },
                field: 'urlKey',
                op: { op: 'set', value: `wiertarka-1634-${fx.run}` },
              },
            ],
          },
          { source: 'pim_connector' },
        ),
      ),
    );
    expect(overlaps).toEqual([]);
  });

  it('the admin scoped save', async () => {
    const id = await fx.product({ channels: [channel] });
    const overlaps = await overlapsDuring(() =>
      fx.save(id, { channelId: channel, languageCode: 'pl-PL' }, { name: 'Wiertarka', attributes: { [note]: 'Notatka' } }),
    );
    expect(overlaps).toEqual([]);
  });
});
