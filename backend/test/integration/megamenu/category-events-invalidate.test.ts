import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogBulkImportPort } from '@endora-commerce/contracts';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import type { MegamenuCache } from '../../../../packages/modules/megamenu/src/backend/services/megamenu-cache.js';

/**
 * Feature 214 (T029; research R-9; `contracts/ports-and-events.md` §5) — a resolved menu inlines
 * category names and links, so every category change that can move a link drops the cached menus
 * through `MegamenuInvalidator`: the Redis entries go and the storefront's menu tag is posted.
 * `category.url_keys.updated.v1` (a Channel or Channel × language key), `category.updated.v1`,
 * `category.created.v1` and `category.deleted.v1` — the gap where a renamed category stayed in the
 * cached menu is closed.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const URL = '/api/v1/admin/catalog/categories';

describe('214 T029 — category events drop the cached menus', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214m-${stamp}-${base}`;
  const posted: string[][] = [];
  let restore: (() => void) | undefined;
  let cache: MegamenuCache;
  let channelId: string;
  const categories: string[] = [];
  const scope = { channel: `t214m-${stamp}`, language: 'en-US' };

  const seedCache = async (): Promise<void> => {
    await cache.set(scope.channel, scope.language, { megamenuId: randomUUID(), name: 'cached', language: 'en-US', items: [] } as never);
    expect(await cache.get(scope.channel, scope.language)).not.toBeNull();
    posted.length = 0;
  };

  const expectDropped = async (): Promise<void> => {
    await expect.poll(async () => cache.get(scope.channel, scope.language)).toBeNull();
    await expect.poll(() => posted.length).toBeGreaterThan(0);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const services = cradle['megamenuServices'] as { cache?: MegamenuCache };
    if (!services.cache) throw new Error('the harness composes megamenu without Redis');
    cache = services.cache;
    const revalidator = cradle['megamenuStorefrontRevalidator'] as { revalidate: (tags: string[]) => Promise<void> };
    const original = revalidator.revalidate;
    revalidator.revalidate = async (tags: string[]) => {
      posted.push([...tags]);
    };
    restore = () => {
      revalidator.revalidate = original;
    };
    channelId = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
      [channelId, `t214m-${stamp}-web`],
    );
  });

  afterAll(async () => {
    if (!h) return;
    restore?.();
    const connection = h.em().fork().getConnection();
    for (const id of categories) await connection.execute(`delete from "categories" where "id" = ?`, [id]);
    await connection.execute(`delete from "sales_channels" where "id" = ?`, [channelId]);
    await teardownBackendServer(h);
  });

  it('category.created.v1 drops the menus', async () => {
    await seedCache();
    const res = await h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: { name: { 'en-US': 'Menu' }, slug: k('menu') } });
    expect(res.statusCode, res.body).toBe(201);
    categories.push((res.json().data as { id: string }).id);
    await expectDropped();
  });

  it('category.url_keys.updated.v1 alone (a Channel key change) drops the menus', async () => {
    await seedCache();
    const res = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${categories[0]}`,
      ...ADMIN,
      payload: { channelUrlKeys: [{ channelId, key: k('menu-web') }] },
    });
    expect(res.statusCode, res.body).toBe(200);
    await expectDropped();
  });

  it('category.updated.v1 (a Global key change) drops the menus', async () => {
    await seedCache();
    const res = await h.app.inject({ method: 'PATCH', url: `${URL}/${categories[0]}`, ...ADMIN, payload: { slug: k('menu-renamed') } });
    expect(res.statusCode, res.body).toBe(200);
    await expectDropped();
  });

  it('category.deleted.v1 drops the menus', async () => {
    await seedCache();
    const res = await h.app.inject({ method: 'DELETE', url: `${URL}/${categories[0]}`, ...ADMIN });
    expect(res.statusCode, res.body).toBe(204);
    await expectDropped();
  });

  // Issue #2680 — which categories a menu shows follows the catalogue's channel rule, so a category
  // joining or leaving a channel drops the menus, as any other category event does.
  it('a category joining or leaving a channel drops the menus', async () => {
    const membership = (h.container.cradle as unknown as Record<string, unknown>)['salesChannelMembershipPort'] as {
      addToChannel: (channelId: string, type: 'category', id: string) => Promise<unknown>;
      removeFromChannel: (channelId: string, type: 'category', id: string) => Promise<unknown>;
    };
    const res = await h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: { name: { 'en-US': 'Joins' }, slug: k('joins') } });
    expect(res.statusCode, res.body).toBe(201);
    const categoryId = (res.json().data as { id: string }).id;
    categories.push(categoryId);
    await seedCache();
    await membership.addToChannel(channelId, 'category', categoryId);
    await expectDropped();
    await seedCache();
    await membership.removeFromChannel(channelId, 'category', categoryId);
    await expectDropped();
  });

  // Issue #3196 — an import announces one event per category; the menus are dropped once for them all.
  it('a bulk import of categories drops the menus once', async () => {
    const port = (h.container.cradle as unknown as Record<string, unknown>)['catalogBulkImportPort'] as CatalogBulkImportPort;
    await seedCache();
    const slugs = Array.from({ length: 20 }, (_, i) => k(`bulk-${i}`));
    const report = await withSystemScope('#3196 — categories bulk import', () =>
      port.importCategories(slugs.map((slug) => ({ slug, name: { 'en-US': slug } }))),
    );
    const created = await h.em().fork().getConnection().execute<Array<{ id: string }>>(`select "id" from "categories" where "slug" like ?`, [k('bulk-%')]);
    categories.push(...created.map((row) => row.id));
    expect(report.errors).toEqual([]);
    expect(created).toHaveLength(20);
    await expectDropped();
    expect(posted).toHaveLength(1);
  });
});

