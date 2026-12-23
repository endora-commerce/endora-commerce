import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * Feature 214 (T028; research R-9, R-22; `contracts/ports-and-events.md` §5) — a category's
 * sitemap URLs are its effective keys, so every key change marks the cached sitemaps stale:
 * `category.url_keys.updated.v1` (any key change, a Channel or Channel × language key alone
 * included) and `category.updated.v1` (a Global key change, and the upgrade's announcement). The
 * subscriptions are `ctx.subscribe`, so `seo` off marks nothing.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const URL = '/api/v1/admin/catalog/categories';

describe('214 T028 — category key changes mark the sitemaps stale', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const k = (base: string): string => `t214s-${stamp}-${base}`;
  let marked = 0;
  let restore: (() => void) | undefined;
  let channelId: string;
  let categoryId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const sitemaps = cradle['seoSitemapService'] as { markAllStale: () => Promise<void> };
    const original = sitemaps.markAllStale;
    sitemaps.markAllStale = async () => {
      marked += 1;
    };
    restore = () => {
      sitemaps.markAllStale = original;
    };
    channelId = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
      [channelId, `t214s-${stamp}`],
    );
    const res = await h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: { name: { 'en-US': 'Sitemap' }, slug: k('sitemap') } });
    expect(res.statusCode, res.body).toBe(201);
    categoryId = (res.json().data as { id: string }).id;
  });

  afterAll(async () => {
    if (!h) return;
    restore?.();
    const connection = h.em().fork().getConnection();
    await connection.execute(`delete from "categories" where "id" = ?`, [categoryId]);
    await connection.execute(`delete from "sales_channels" where "id" = ?`, [channelId]);
    await teardownBackendServer(h);
  });

  const patch = async (payload: Record<string, unknown>): Promise<void> => {
    const res = await h.app.inject({ method: 'PATCH', url: `${URL}/${categoryId}`, ...ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  };

  it('a Channel key change alone (category.url_keys.updated.v1) marks them stale', async () => {
    marked = 0;
    await patch({ channelUrlKeys: [{ channelId, key: k('sitemap-web') }] });
    await expect.poll(() => marked).toBeGreaterThan(0);
  });

  it('a Global key change (category.updated.v1) marks them stale', async () => {
    marked = 0;
    await patch({ slug: k('sitemap-renamed') });
    await expect.poll(() => marked).toBeGreaterThan(0);
  });

  it('the upgrade announcement\'s category.updated.v1 marks them stale', async () => {
    marked = 0;
    h.eventBus.emit('category.updated.v1' as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), categoryId } as never);
    await expect.poll(() => marked).toBeGreaterThan(0);
  });

  it('with seo off nothing is marked', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      marked = 0;
      await patch({ channelUrlKeys: [{ channelId, key: { inherit: true } }] });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(marked).toBe(0);
    });
  });
});
