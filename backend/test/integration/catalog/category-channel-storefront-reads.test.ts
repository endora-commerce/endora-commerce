import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CategoryNode } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2680 — the storefront's category reads answer by the channel rule
 * (`categoriesShownInChannel`): the tree leaves out a category the request's channel does not
 * show, and the resolve and the page content of such a category are a 404, as for a category
 * that does not exist. The tree and the content take the channel as a cache discriminator, like
 * the resolve: the storefront's Data Cache keys a fetch by its URL.
 *
 *   root ── child ── grandchild      `restricted` assigns root and grandchild, not child
 *   lone                             `open` assigns nothing
 */
describe('catalog — the storefront’s category reads follow the channel (#2680) [integration]', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};
  const channels: Array<{ id: string; code: string }> = [];
  let restricted: { id: string; code: string };
  let open: { id: string; code: string };
  let productId: string;
  const productSlug = `c2680s-${run}-product`;

  async function sql(query: string, params: unknown[] = []): Promise<void> {
    await h.em().getConnection().execute(query, params);
  }

  async function insertChannel(label: string): Promise<{ id: string; code: string }> {
    const channel = { id: randomUUID(), code: `c2680s-${run}-${label}` };
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                   active, created_at, updated_at)
       values (?, ?, ?::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code, JSON.stringify({ 'en-US': `2680 ${label}` })],
    );
    await sql(
      `insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?) on conflict do nothing`,
      [channel.id, TEST_ORGANIZATION_ID],
    );
    channels.push(channel);
    return channel;
  }

  async function insertCategory(name: string, parent: string | null): Promise<void> {
    const id = randomUUID();
    await sql(
      `insert into categories (id, slug, name, sort_order, is_active, parent_category_id, created_at, updated_at)
       values (?, ?, ?::jsonb, 0, true, ?, now(), now())`,
      [id, `c2680s-${run}-${name}`, JSON.stringify({ 'en-US': name }), parent === null ? null : ids[parent]],
    );
    ids[name] = id;
  }

  const get = (url: string, channel: { code: string }) =>
    h.app.inject({ method: 'GET', url, headers: { 'x-sales-channel': channel.code, 'accept-language': 'en-US' } });

  function idsIn(nodes: readonly CategoryNode[]): string[] {
    return nodes.flatMap((node) => [node.id, ...idsIn((node as { children?: CategoryNode[] }).children ?? [])]);
  }
  const mine = (all: string[]): string[] =>
    Object.entries(ids)
      .filter(([, id]) => all.includes(id))
      .map(([name]) => name)
      .sort();

  beforeAll(async () => {
    h = await setupBackendServer();
    await insertCategory('root', null);
    await insertCategory('child', 'root');
    await insertCategory('grandchild', 'child');
    await insertCategory('lone', null);
    restricted = await insertChannel('restricted');
    open = await insertChannel('open');
    for (const name of ['root', 'grandchild']) {
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [restricted.id, ids[name]]);
    }
    // A public product on both channels, in `root` and in `child`.
    productId = randomUUID();
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Channel categories', null, 'public', '[]'::jsonb, now(), now())`,
      [productId, `C2680-${run}`, productSlug],
    );
    for (const channel of [restricted, open]) {
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, productId]);
    }
    for (const name of ['root', 'child']) {
      await sql(`insert into product_categories (product_id, category_id) values (?, ?)`, [productId, ids[name]]);
    }
  });

  afterAll(async () => {
    if (h) {
      if (productId) await sql(`delete from products where id = ?`, [productId]);
      for (const channel of channels) await sql(`delete from sales_channels where id = ?`, [channel.id]);
      for (const name of ['grandchild', 'child', 'root', 'lone', 'solo']) if (ids[name]) await sql(`delete from categories where id = ?`, [ids[name]]);
      await teardownBackendServer(h);
    }
  });

  it('the tree leaves out what the channel does not show', async () => {
    const onRestricted = await get(`/api/v1/catalog/categories?channel=${restricted.code}`, restricted);
    expect(onRestricted.statusCode, onRestricted.body).toBe(200);
    expect(mine(idsIn((onRestricted.json() as { data: CategoryNode[] }).data))).toEqual(['root']);

    const onOpen = await get(`/api/v1/catalog/categories?channel=${open.code}`, open);
    expect(mine(idsIn((onOpen.json() as { data: CategoryNode[] }).data))).toEqual(['child', 'grandchild', 'lone', 'root']);
  });

  // Owner ruling on PR #2921: deleting a category leaves its channel rows, and an assignment of a
  // deleted category is no assignment — so deleting a channel's last assigned category makes the
  // channel show every category again.
  it('deleting a channel’s last assigned category makes its tree show every category', async () => {
    await insertCategory('solo', null);
    const single = await insertChannel('single');
    await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [single.id, ids.solo]);
    const tree = async () => {
      const res = await get(`/api/v1/catalog/categories?channel=${single.code}`, single);
      expect(res.statusCode, res.body).toBe(200);
      return mine(idsIn((res.json() as { data: CategoryNode[] }).data));
    };
    expect(await tree()).toEqual(['solo']);
    await sql(`update categories set deleted_at = now() where id = ?`, [ids.solo]);
    expect(await tree()).toEqual(['child', 'grandchild', 'lone', 'root']);
  });

  it('the tree and the content refuse a channel discriminator the request did not resolve to', async () => {
    expect((await get(`/api/v1/catalog/categories?channel=${open.code}`, restricted)).statusCode).toBe(400);
    expect((await get(`/api/v1/catalog/categories/${ids.root}/content?channel=${open.code}`, restricted)).statusCode).toBe(400);
  });

  it('the resolve and the content of a category the channel does not show are a 404', async () => {
    for (const name of ['child', 'grandchild', 'lone']) {
      const resolve = await get(`/api/v1/catalog/categories/resolve/c2680s-${run}-${name}?channel=${restricted.code}`, restricted);
      expect(resolve.statusCode, `${name}: ${resolve.body}`).toBe(404);
      const content = await get(`/api/v1/catalog/categories/${ids[name]}/content?channel=${restricted.code}`, restricted);
      expect(content.statusCode, `${name}: ${content.body}`).toBe(404);
    }
    const shown = await get(`/api/v1/catalog/categories/resolve/c2680s-${run}-root?channel=${restricted.code}`, restricted);
    expect(shown.statusCode, shown.body).toBe(200);
    expect((await get(`/api/v1/catalog/categories/${ids.root}/content?channel=${restricted.code}`, restricted)).statusCode).toBe(200);

    for (const name of ['child', 'grandchild', 'lone']) {
      expect((await get(`/api/v1/catalog/categories/resolve/c2680s-${run}-${name}?channel=${open.code}`, open)).statusCode).toBe(200);
    }
  });

  // A category the channel does not show narrows a listing to nothing, as an inactive one does, and
  // is named neither on a product card nor on the product page. The facets narrow through the same
  // category-tree read as the listing.
  it('the listing, the cards and the product page follow the channel', async () => {
    const listing = async (channel: { code: string }, category: string) => {
      const res = await get(`/api/v1/catalog/products?filter[category]=c2680s-${run}-${category}&limit=50`, channel);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: Array<{ id: string; categorySlugs?: string[] }> }).data;
    };
    expect((await listing(restricted, 'child')).map((card) => card.id)).not.toContain(productId);
    expect((await listing(open, 'child')).map((card) => card.id)).toContain(productId);

    const onRestricted = (await listing(restricted, 'root')).find((card) => card.id === productId);
    expect(onRestricted?.categorySlugs).toEqual([`c2680s-${run}-root`]);
    const onOpen = (await listing(open, 'root')).find((card) => card.id === productId);
    expect([...(onOpen?.categorySlugs ?? [])].sort()).toEqual([`c2680s-${run}-child`, `c2680s-${run}-root`]);

    const page = async (channel: { code: string }) => {
      const res = await get(`/api/v1/catalog/products/${productSlug}`, channel);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: { categories: Array<{ slug: string }> } }).data.categories.map((c) => c.slug).sort();
    };
    expect(await page(restricted)).toEqual([`c2680s-${run}-root`]);
    expect(await page(open)).toEqual([`c2680s-${run}-child`, `c2680s-${run}-root`]);
  });
});

