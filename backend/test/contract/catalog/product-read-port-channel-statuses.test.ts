import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * `specs/202-product-visibility-rules/` R-11 — `CatalogProductReadPort.listChannelStatuses`
 * against Postgres: the stored channel cell (scope level `channel`) per product, `null` where it
 * inherits; per-language statuses and other channels never answer; with `options.em` the read
 * runs on the caller's transaction and sees its uncommitted write.
 */
describe('CatalogProductReadPort.listChannelStatuses (spec 202 R-11)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let other: string;
  const PL = 'pl-PL';
  const port = (): CatalogProductReadPort => h.container.resolve<CatalogProductReadPort>('catalogProductReadPort');
  const scopes = async (id: string, channels: unknown[]) => {
    const res = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/products/${id}/scopes`, ...ADMIN, payload: { channels } });
    expect(res.statusCode, res.body).toBeLessThan(300);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel([PL]);
    other = await fx.channel([PL]);
  }, 5 * 60_000);

  afterAll(async () => {
    await fx.cleanup();
    await teardownBackendServer(h);
  });

  it('answers the stored cell per product, null where it inherits or the id is unknown', async () => {
    const active = await fx.product({ channels: [channel, other] });
    const inactive = await fx.product({ channels: [channel, other] });
    const inherits = await fx.product({ channels: [channel, other] });
    const cleared = await fx.product({ channels: [channel, other] });
    await scopes(active, [{ channelId: channel, status: 'active' }]);
    await scopes(inactive, [{ channelId: channel, status: 'inactive' }]);
    // Per-language and another channel's statuses do not answer for this channel.
    await scopes(inherits, [
      { channelId: channel, languageStatuses: [{ languageCode: PL, status: 'inactive' }] },
      { channelId: other, status: 'inactive' },
    ]);
    await scopes(cleared, [{ channelId: channel, status: 'inactive' }]);
    await scopes(cleared, [{ channelId: channel, status: { inherit: true } }]);
    const unknown = '00000000-0000-4000-8000-000000000193';

    const out = await port().listChannelStatuses(channel, [active, inactive, inherits, cleared, unknown]);
    expect(Object.fromEntries(out)).toEqual({ [active]: 'active', [inactive]: 'inactive', [inherits]: null, [cleared]: null, [unknown]: null });
    expect((await port().listChannelStatuses(other, [inherits])).get(inherits)).toBe('inactive');
  });

  it('with options.em reads the caller transaction, uncommitted write included', async () => {
    const id = await fx.product({ channels: [channel] });
    const seen = await h.orm.em.fork().transactional(async (tx: EntityManager) => {
      await tx.execute(
        `insert into product_channel_scopes (product_id, sales_channel_id, status, created_at, updated_at) values (?, ?, 'inactive', now(), now())`,
        [id, channel],
      );
      const inside = (await port().listChannelStatuses(channel, [id], { em: tx })).get(id);
      const outside = (await port().listChannelStatuses(channel, [id])).get(id);
      await tx.execute(`delete from product_channel_scopes where product_id = ? and sales_channel_id = ?`, [id, channel]);
      return { inside, outside };
    });
    expect(seen).toEqual({ inside: 'inactive', outside: null });
  });
});
