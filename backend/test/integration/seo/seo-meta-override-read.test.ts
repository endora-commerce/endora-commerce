import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SeoMetaOverrideReadPort, SeoProductOverrideRow } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216 (`contracts/ports.md` §1; T040) — `seoMetaOverrideReadPort.listProductOverrides` on Postgres:
 * every product row (one holding nothing included), in (productId, channelId, languageCode) order with
 * a missing half first, paged by keyset without a row listed twice or skipped; category rows never; the
 * port resolved while `seo` is off throws `ModuleDisabledError`.
 */
describe('216 — seoMetaOverrideReadPort.listProductOverrides (T040)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  const products = ['00000000-0000-4000-8216-000000000001', '00000000-0000-4000-8216-000000000002'];
  const ids: string[] = [];
  const port = () => h.container.resolve<SeoMetaOverrideReadPort>('seoMetaOverrideReadPort');
  const insert = async (entityType: string, entityId: string, channelId: string | null, locale: string | null, title: string | null) => {
    const id = randomUUID();
    ids.push(id);
    await fx.sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, title, created_at, updated_at) values (?, ?, ?, ?, ?, ?, now(), now())`,
      [id, entityType, entityId, channelId, locale, title],
    );
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL']);
    await insert('product', products[1]!, channel, 'pl-PL', '');
    await insert('product', products[0]!, channel, null, 'C');
    await insert('product', products[0]!, null, null, 'G');
    await insert('product', products[0]!, channel, 'pl-PL', null);
    await insert('category', products[0]!, channel, null, 'category row');
  });

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where id = any(?::uuid[])`, [`{${ids.join(',')}}`]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('lists every product row in order, page after page', async () => {
    const all: SeoProductOverrideRow[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: { rows: SeoProductOverrideRow[]; next: string | null } = await port().listProductOverrides(cursor, 2);
      expect(page.rows.length).toBeLessThanOrEqual(2);
      all.push(...page.rows);
      cursor = page.next;
      pages++;
    } while (cursor !== null && pages < 10_000);
    const ours = all.filter((row) => products.includes(row.productId));
    expect(ours).toEqual([
      { productId: products[0], channelId: null, languageCode: null, values: { title: { own: 'G' } } },
      { productId: products[0], channelId: channel, languageCode: null, values: { title: { own: 'C' } } },
      { productId: products[0], channelId: channel, languageCode: 'pl-PL', values: {} },
      { productId: products[1], channelId: channel, languageCode: 'pl-PL', values: { title: { own: { empty: true } } } },
    ]);
    const keys = all.map((row) => `${row.productId}|${row.channelId ?? ''}|${row.languageCode ?? ''}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('throws ModuleDisabledError when resolved while seo is off', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      await expect(async () => port().listProductOverrides(null, 10)).rejects.toMatchObject({ statusCode: 503 });
    });
  });
});
