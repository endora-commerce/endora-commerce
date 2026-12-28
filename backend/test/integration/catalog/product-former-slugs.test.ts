import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogProductCommandPort } from '@endora-commerce/contracts';
import { productPageKeys } from '../../../../packages/modules/catalog/src/backend/services/product-page-keys.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Issue #3088 — a Page Builder block and an e-mail template store a product's Global key, and keep
 * it when the key changes. The catalog records the earlier key with every way of changing one; a
 * read that asks for it (`formerSlug=accept`, the admin list's `slugs`) finds the product by it.
 * A key a product has now always wins, a deleted product's earlier keys go, only the Global key is
 * recorded, and no other read changes.
 */
describe('a product by a Global key it had before (#3088)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let channelCode: string;
  const key = (base: string): string => `${base}-${fx.run}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    const [row] = await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]);
    channelCode = row!.code;
    await fx.sql(`update sales_channels set active = true where id = ?`, [channel]);
    await fx.sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?) on conflict do nothing`, [
      channel,
      TEST_ORGANIZATION_ID,
    ]);
  });
  afterAll(async () => {
    if (!h) return;
    await fx.cleanup();
    await teardownBackendServer(h);
  });

  const putKeys = async (productId: string, payload: object): Promise<void> => {
    const res = await h.app.inject({ method: 'PUT', url: `/api/v1/admin/catalog/products/${productId}/url-keys`, ...ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  };
  /** A product of the channel whose Global key went from `from` to `to`. */
  const renamed = async (from: string, to: string, channels: string[] = [channel]): Promise<string> => {
    const id = await fx.product({ channels });
    await putKeys(id, { globalKey: key(from) });
    await putKeys(id, { globalKey: key(to) });
    return id;
  };
  const read = (slug: string, query = '') =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products/${encodeURIComponent(slug)}${query}`,
      headers: { 'x-sales-channel': channelCode, 'accept-language': 'pl-PL' },
      cookies: { b2b_session: 'stub-customer-session' },
    });
  const stored = async (slug: string): Promise<string | number> => {
    const res = await read(slug, '?formerSlug=accept');
    return res.statusCode === 200 ? (res.json() as { data: { id: string } }).data.id : res.statusCode;
  };
  const adminList = async (query: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products?${query}`, ...ADMIN });
    return { status: res.statusCode, body: res.json() as { data: Array<{ id: string; slug: string; formerSlugs?: string[] }>; pagination: { total: number } } };
  };
  const recorded = async (productId: string): Promise<string[]> =>
    (await fx.sql<{ slug: string }>(`select slug from product_former_slugs where product_id = ? order by slug`, [productId]))
      .map((row) => row.slug)
      .filter((slug) => slug.endsWith(fx.run));

  describe('the storefront read', () => {
    it('finds the product by the earlier key only when asked, and answers it as it is now', async () => {
      const id = await renamed('read-a', 'read-b');
      expect((await read(key('read-a'))).statusCode).toBe(404);
      const res = await read(key('read-a'), '?formerSlug=accept');
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: object }).data).toMatchObject({ id, slug: key('read-b') });
      expect(await stored(key('read-b'))).toBe(id);
    });

    it('refuses another value of the parameter', async () => {
      const id = await renamed('value-a', 'value-b');
      expect((await read(id, '?formerSlug=yes')).statusCode).toBe(400);
    });

    it('answers a product this caller may not see as one that does not exist', async () => {
      await renamed('hidden-a', 'hidden-b', []);
      const [hidden, unknown] = [await read(key('hidden-a'), '?formerSlug=accept'), await read(key('nothing'), '?formerSlug=accept')];
      expect(hidden.statusCode).toBe(404);
      const error = (res: typeof hidden): unknown => ({ ...(res.json() as { error: object }).error, requestId: undefined });
      expect(error(hidden)).toEqual(error(unknown));
    });

    it('answers no archived product, and none outside its publication period', async () => {
      const archived = await renamed('archived-a', 'archived-b');
      expect(await stored(key('archived-a'))).toBe(archived);
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/catalog/products/${archived}/archive`, ...ADMIN });
      expect(res.statusCode, res.body).toBeLessThan(300);
      // 410, as its present key answers.
      expect((await read(key('archived-b'))).statusCode).toBe(410);
      expect(await stored(key('archived-a'))).toBe(410);
      expect((await adminList(`slugs=${key('archived-a')}`)).body.data).toEqual([]);
      expect((await adminList(`slugs=${key('archived-a')}&archived=include`)).body.data.map((row) => row.id)).toEqual([archived]);

      const period = await renamed('period-a', 'period-b');
      for (const [from, until, answer] of [
        ['2020-01-01', '2020-02-01', 404],
        ['2999-01-01', null, 404],
        ['2020-01-01', null, period],
      ] as const) {
        await fx.sql(`update products set publish_from = ?, publish_until = ? where id = ?`, [from, until, period]);
        expect(await stored(key('period-a')), `${from} – ${until}`).toBe(answer);
      }
    });

    it('a key a product of the channel uses now wins over the product that had it', async () => {
      await renamed('taken-a', 'taken-b');
      const taker = await fx.product({ channels: [channel] });
      await putKeys(taker, { channelKeys: [{ channelId: channel, languageCode: null, key: key('taken-a') }], confirmTakeover: [key('taken-a')] });
      expect(await stored(key('taken-a'))).toBe(taker);
    });
  });

  describe('the record', () => {
    it('follows every way of changing the Global key', async () => {
      const viaEditor = await fx.product({ channels: [channel] });
      await putKeys(viaEditor, { globalKey: key('way-editor') });
      await fx.save(viaEditor, {}, { urlKey: key('way-editor-2') });
      expect(await recorded(viaEditor)).toEqual([key('way-editor')]);

      const viaPort = await fx.product({ channels: [channel] });
      await putKeys(viaPort, { globalKey: key('way-port') });
      await h.container
        .resolve<CatalogProductCommandPort>('catalogProductCommandPort')
        .applyScopedValues(
          viaPort,
          { cells: [{ scope: { level: 'global' }, field: 'urlKey', op: { op: 'set', value: key('way-port-2') } }] },
          { source: 'pim_connector' },
        );
      expect(await recorded(viaPort)).toEqual([key('way-port')]);
    });

    it('keeps every earlier key, and drops one the product takes back', async () => {
      const id = await renamed('chain-a', 'chain-b');
      await putKeys(id, { globalKey: key('chain-c') });
      expect(await recorded(id)).toEqual([key('chain-a'), key('chain-b')]);
      await putKeys(id, { globalKey: key('chain-a') });
      expect(await recorded(id)).toEqual([key('chain-b'), key('chain-c')]);
    });

    it('holds no Channel key', async () => {
      const id = await fx.product({ channels: [channel] });
      await putKeys(id, { channelKeys: [{ channelId: channel, languageCode: null, key: key('own-a') }] });
      await putKeys(id, { channelKeys: [{ channelId: channel, languageCode: null, key: key('own-b') }] });
      expect(await recorded(id)).toEqual([]);
    });

    it('a new product that takes the key ends it, and the last product that had one owns it', async () => {
      const first = await renamed('claim-a', 'claim-b');
      // While the old address redirects, no new product takes the key; an operator may remove that.
      await fx.sql(`delete from product_url_redirects where product_id = ?`, [first]);
      const created = await fx.product({ channels: [channel], name: key('claim-a') });
      expect(await fx.sql(`select slug from products where id = ?`, [created])).toEqual([{ slug: key('claim-a') }]);
      expect(await recorded(first)).toEqual([]);
      await putKeys(created, { globalKey: key('claim-c') });
      expect(await stored(key('claim-a'))).toBe(created);
    });

    it('goes with a deleted product', async () => {
      const id = await renamed('gone-a', 'gone-b');
      const res = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/products/${id}`, ...ADMIN });
      expect(res.statusCode, res.body).toBeLessThan(300);
      expect(await recorded(id)).toEqual([]);
      expect(await stored(key('gone-a'))).toBe(404);
    });

    it('names the earlier keys when the cached pages of a product are dropped', async () => {
      const id = await renamed('cache-a', 'cache-b');
      await fx.sql(`delete from product_url_redirects where product_id = ?`, [id]);
      expect(await productPageKeys(h.em(), [id])).toEqual(expect.arrayContaining([key('cache-a'), key('cache-b')]));
    });
  });

  describe('the admin list by stored slugs', () => {
    it('answers exactly the products named, by the key they have or had, with the earlier keys', async () => {
      const moved = await renamed('list-a', 'list-b');
      const other = await fx.product();
      await putKeys(other, { globalKey: key('list-a-longer') });
      const { status, body } = await adminList(`slugs=${key('list-a')},${key('list-a-longer')},${key('no-such')}`);
      expect(status).toBe(200);
      expect(body.pagination.total).toBe(2);
      const byId = new Map(body.data.map((row) => [row.id, row]));
      expect(byId.get(moved)).toMatchObject({ slug: key('list-b'), formerSlugs: expect.arrayContaining([key('list-a')]) as string[] });
      expect(byId.get(other)!.slug).toBe(key('list-a-longer'));
      const plain = await adminList(`q=${key('list-b')}`);
      expect(plain.body.data.map((row) => 'formerSlugs' in row)).toEqual([false]);
    });

    it('takes at most 50 slugs, refuses an empty one, and narrows with the other filters', async () => {
      expect((await adminList(`slugs=${Array.from({ length: 51 }, (_, i) => `s-${i}`).join(',')}`)).status).toBe(400);
      expect((await adminList('slugs=a,,b')).status).toBe(400);
      await renamed('narrow-a', 'narrow-b');
      expect((await adminList(`slugs=${key('narrow-a')}&salesChannelId=${channel}`)).body.data).toHaveLength(1);
      expect((await adminList(`slugs=${key('narrow-a')}&salesChannelId=${randomUUID()}`)).body.data).toEqual([]);
    });
  });
});
