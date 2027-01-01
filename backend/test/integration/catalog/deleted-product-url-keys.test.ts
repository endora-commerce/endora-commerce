import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CatalogProductCommandPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Issue #3532 — a deleted product gives its keys on sales channels back: another product can have
 * them. Its Global key stays taken. An archived product keeps all of its keys.
 */
describe('the URL keys of a deleted product (#3532)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;

  const put = (id: string, body: object) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/catalog/products/${id}/url-keys`, ...ADMIN, payload: body });
  const keysOn = (...entries: Array<[string | null, string]>) => ({ channelKeys: entries.map(([languageCode, key]) => ({ channelId: channel, languageCode, key })) });
  const stored = async (id: string) =>
    (await fx.sql<{ key: string }>(`select key from product_url_keys where product_id = ? order by key`, [id])).map((row) => row.key);

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
  });
  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it.each([
    ['the admin route', async (id: string) => expect((await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/products/${id}`, ...ADMIN })).statusCode).toBe(204)],
    ['the port of a module or connector', (id: string) => h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort').delete(id)],
  ])('are free for another product after a deletion through %s, and the deletion names them', async (way, remove) => {
    const text = `freed-${way.length}-${fx.run}`;
    const [gone, next] = [await fx.product({ channels: [channel] }), await fx.product({ channels: [channel] })];
    expect((await put(gone, keysOn([null, text], ['en-US', `${text}-en`]))).statusCode).toBe(200);
    expect((await put(next, keysOn([null, text]))).statusCode).toBe(409);
    const events: Array<{ productId: string; formerUrlKeys?: string[] }> = [];
    const off = h.eventBus.on('product.deleted.v1' as never, ((event: { productId: string }) => void events.push(event)) as never) as unknown;

    await remove(gone);
    expect(await stored(gone)).toEqual([]);
    const taken = await put(next, keysOn([null, text], ['en-US', `${text}-en`]));
    expect(taken.statusCode, taken.body).toBe(200);
    // The storefront's cached pages at those addresses are dropped by these keys.
    await expect.poll(() => events.find((event) => event.productId === gone)?.formerUrlKeys ?? []).toEqual(expect.arrayContaining([text, `${text}-en`]));
    const [entry] = await fx.sql<{ keys: object[] }>(`select state_before -> 'urlKeys' as keys from audit_log_entries where action = 'product.delete' and object_id = ?`, [gone]);
    expect(entry!.keys).toHaveLength(2);
    expect(entry!.keys).toEqual(expect.arrayContaining([{ channelId: channel, languageCode: null, key: text }, { channelId: channel, languageCode: 'en-US', key: `${text}-en` }]));
    if (typeof off === 'function') (off as () => void)();
  });

  it('a Global key of a deleted product stays taken, and an archived product keeps its keys', async () => {
    const [gone, kept, next] = [await fx.product({ channels: [channel] }), await fx.product({ channels: [channel] }), await fx.product({ channels: [channel] })];
    expect((await put(gone, { globalKey: `global-${fx.run}` })).statusCode).toBe(200);
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/products/${gone}`, ...ADMIN });
    expect((await put(next, { globalKey: `global-${fx.run}` })).statusCode).toBe(409);

    expect((await put(kept, keysOn([null, `archived-${fx.run}`]))).statusCode).toBe(200);
    expect((await h.app.inject({ method: 'POST', url: `/api/v1/admin/catalog/products/${kept}/archive`, ...ADMIN })).statusCode).toBe(200);
    expect(await stored(kept)).toEqual([`archived-${fx.run}`]);
  });

  it('the migration deletes the keys deleted products left behind, and no others', async () => {
    const { Migration20261227T122100CatalogDeletedProductUrlKeys: Cleanup } = await import('@endora-commerce/mod-catalog/migrations');
    const [gone, archived, live] = [await fx.product(), await fx.product(), await fx.product()];
    for (const id of [gone, archived, live]) {
      await fx.sql(
        `insert into product_url_keys (id, product_id, sales_channel_id, language_code, key, created_at, updated_at) values (?, ?, ?, null, ?, now(), now())`,
        [randomUUID(), id, channel, `left-${id}`],
      );
    }
    await fx.sql(`update products set deleted_at = now() where id = ?`, [gone]);
    await fx.sql(`update products set archived_at = now() where id = ?`, [archived]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const run = (direction: 'up' | 'down') =>
      h.em().fork().transactional(async (em) => {
        const migration = new Cleanup(em.getDriver(), em.config);
        migration.setTransactionContext(em.getTransactionContext()!);
        await migration[direction]();
        for (const query of migration.getQueries()) await em.execute(query as string);
      });
    try {
      await run('up');
      expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toMatch(/deleted 1 URL key\(s\)/);
      await run('up');
      await run('down');
    } finally {
      warn.mockRestore();
    }
    expect([await stored(gone), await stored(archived), await stored(live)]).toEqual([[], [`left-${archived}`], [`left-${live}`]]);
  });
});
