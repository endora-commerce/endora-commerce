import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WebhookEventRegistryPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Feature 214 (T021; `contracts/ports-and-events.md` §5) — `catalog` subscribes to
 * `category.url_keys.updated.v1` and flushes the storefront's `catalog:categories` cache, so a
 * change of a category's Channel or Channel × language key alone — which announces no
 * `category.updated.v1` — still reaches the navigation and the category pages at once. The event is
 * internal: it is not offered to webhooks.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/catalog/categories';

describe('214 T021 — category.url_keys.updated.v1 flushes the category cache', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const revalidated: string[][] = [];
  const keyEvents: string[] = [];
  const updated: string[] = [];
  const restores: Array<() => void> = [];
  const categories: string[] = [];
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const revalidator = cradle['catalogCategoryRevalidator'] as { revalidate: (tags: string[]) => Promise<void> };
    const original = revalidator.revalidate;
    revalidator.revalidate = async (tags: string[]) => {
      revalidated.push([...tags]);
    };
    restores.push(() => {
      revalidator.revalidate = original;
    });
    restores.push(
      h.eventBus.on('category.url_keys.updated.v1' as never, (payload: unknown) => {
        keyEvents.push((payload as { categoryId: string }).categoryId);
      }),
      h.eventBus.on('category.updated.v1' as never, (payload: unknown) => {
        updated.push((payload as { categoryId: string }).categoryId);
      }),
    );
    channelId = randomUUID();
    await h.em().fork().getConnection().execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
      [channelId, `t214r-${stamp}`],
    );
  });

  afterAll(async () => {
    if (!h) return;
    for (const restore of restores) restore();
    const connection = h.em().fork().getConnection();
    for (const id of categories) await connection.execute(`delete from "categories" where "id" = ?`, [id]);
    await connection.execute(`delete from "sales_channels" where "id" = ?`, [channelId]);
    await teardownBackendServer(h);
  });

  it('a key-only PATCH announces only the key event, and the category cache is flushed', async () => {
    const res = await h.app.inject({ method: 'POST', url: URL, cookies: ADMIN, payload: { name: { en: 'T214 R' }, slug: `t214r-${stamp}` } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    categories.push(id);
    await vi.waitFor(() => expect(revalidated.length).toBeGreaterThan(0));

    const before = revalidated.length;
    const patch = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${id}`,
      cookies: ADMIN,
      payload: { channelUrlKeys: [{ channelId, key: `t214r-${stamp}-web` }] },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    await vi.waitFor(() => expect(keyEvents).toContain(id));
    await vi.waitFor(() => expect(revalidated.slice(before)).toContainEqual(['catalog:categories']));
    expect(updated).not.toContain(id);
  });

  it('a Global key change announces both events and posts catalog:categories once (review of PR #2719, nit)', async () => {
    const res = await h.app.inject({ method: 'POST', url: URL, cookies: ADMIN, payload: { name: { en: 'T214 R2' }, slug: `t214r-${stamp}-g` } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    categories.push(id);
    await vi.waitFor(() => expect(revalidated.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 100));

    const before = revalidated.length;
    const patch = await h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, cookies: ADMIN, payload: { slug: `t214r-${stamp}-g2` } });
    expect(patch.statusCode, patch.body).toBe(200);
    await vi.waitFor(() => expect(keyEvents).toContain(id));
    await vi.waitFor(() => expect(updated).toContain(id));
    await vi.waitFor(() => expect(revalidated.length).toBeGreaterThan(before));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(revalidated.slice(before)).toEqual([['catalog:categories']]);
  });

  it('is not offered to webhooks', () => {
    const registry = h.container.resolve<WebhookEventRegistryPort>('webhookEventRegistry');
    const names = registry.list().map((descriptor) => descriptor.eventType);
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain('category.url_keys.updated.v1');
  });
});
