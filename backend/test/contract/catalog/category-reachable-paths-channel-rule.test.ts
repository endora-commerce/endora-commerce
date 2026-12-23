import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogCategoryReadPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/220-page-robots-canonical/` T010a — `catalogCategoryReadPort.reachableStorefrontPaths`,
 * as the composition binds it, follows the decision on issue #2680: a sales channel shows
 * the categories assigned to it whose every ancestor is assigned too, and **every** category when it has
 * none assigned (`categoriesShownInChannel`). The storefront and the sitemap read that rule; a canonical
 * override's target is reachable exactly where they show it.
 */
describe('220 T010a — reachableStorefrontPaths follows the channel rule of #2680', () => {
  let h: BackendServerHandle;
  let reads: CatalogCategoryReadPort;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const categories: string[] = [];
  const channels: string[] = [];

  const sql = (statement: string, params: unknown[] = []) => h.em().fork().getConnection().execute(statement, params);

  async function channel(code: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T220"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, 'PLN', now(), now())`,
      [id, `t220r-${stamp}-${code}`],
    );
    channels.push(id);
    return id;
  }

  async function category(slug: string, parent: string | null = null): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "categories" ("id", "parent_category_id", "name", "slug", "sort_order", "is_active", "deleted_at", "custom_field_values", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T220"}'::jsonb, ?, 0, true, null, '{}'::jsonb, now(), now())`,
      [id, parent, `t220r-${stamp}-${slug}`],
    );
    categories.push(id);
    return id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    reads = h.container.resolve<CatalogCategoryReadPort>('catalogCategoryReadPort');
  });

  afterAll(async () => {
    if (!h) return;
    for (const id of [...categories].reverse()) {
      await sql(`delete from "sales_channel_categories" where "category_id" = ?`, [id]);
      await sql(`delete from "categories" where "id" = ?`, [id]);
    }
    for (const id of channels) await sql(`delete from "sales_channels" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('on a channel with no category assigned, every reachable category is answered', async () => {
    const open = await channel('open');
    const a = await category('a');
    const b = await category('b');
    const paths = await reads.reachableStorefrontPaths([a, b], open);
    expect([...paths.keys()].sort()).toEqual([a, b].sort());
  });

  it('on a channel with assignments, only an assigned category whose every ancestor is assigned', async () => {
    const curated = await channel('curated');
    const assigned = await category('assigned');
    const child = await category('child', assigned);
    const other = await category('other');
    const underOther = await category('under-other', other);
    for (const id of [assigned, child, underOther]) {
      await sql(`insert into "sales_channel_categories" ("sales_channel_id", "category_id") values (?, ?)`, [curated, id]);
    }
    const paths = await reads.reachableStorefrontPaths([assigned, child, other, underOther], curated);
    expect([...paths.keys()].sort()).toEqual([assigned, child].sort());
  });
});
