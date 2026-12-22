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
  });

  afterAll(async () => {
    if (h) {
      for (const channel of channels) await sql(`delete from sales_channels where id = ?`, [channel.id]);
      for (const name of ['grandchild', 'child', 'root', 'lone']) if (ids[name]) await sql(`delete from categories where id = ?`, [ids[name]]);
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
});
