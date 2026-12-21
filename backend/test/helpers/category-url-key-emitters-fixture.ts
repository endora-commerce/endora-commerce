import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { categoryKeyResolutionSchema, categoryNodeSchema, type CategoryKeyResolution, type CategoryNode } from '@endora-commerce/contracts';
import type { BackendServerHandle } from './test-server.js';

/**
 * Feature 214 (T037, T070) — the reads every category address emitter answers, for one test file's
 * own channels and categories: the storefront tree, the resolve, the backend sitemap and a megamenu
 * holding a category tree. Each file seeds under its own stamp and deletes what it made.
 */

const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

export interface EmitterChannel {
  id: string;
  code: string;
  languages: string[];
}

export interface MenuItem {
  url?: string;
  label: string;
  children: MenuItem[];
}

export class CategoryEmitterFixture {
  readonly categories: string[] = [];
  readonly channels: EmitterChannel[] = [];
  readonly menus: string[] = [];

  constructor(
    private readonly h: BackendServerHandle,
    readonly stamp: string,
  ) {}

  async sql<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
    return (await this.h.em().fork().getConnection().execute(query, params)) as T;
  }

  async channel(label: string, languages: string[], defaultLanguage: string): Promise<EmitterChannel> {
    const id = randomUUID();
    const code = `${this.stamp}-${label}`;
    await this.sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, ?, ?::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
      [id, code, defaultLanguage, JSON.stringify(languages)],
    );
    const channel = { id, code, languages };
    this.channels.push(channel);
    return channel;
  }

  async category(slug: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await this.h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      ...ADMIN,
      payload: { name: { 'en-US': slug, 'pl-PL': `${slug} PL` }, slug, ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    this.categories.push(id);
    // The backend sitemap lists a channel's member categories only.
    for (const channel of this.channels) {
      await this.sql(`insert into "sales_channel_categories" ("sales_channel_id", "category_id") values (?, ?) on conflict do nothing`, [channel.id, id]);
    }
    return id;
  }

  async patch(id: string, payload: Record<string, unknown>): Promise<void> {
    const res = await this.h.app.inject({ method: 'PATCH', url: `/api/v1/admin/catalog/categories/${id}`, ...ADMIN, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  /** A row the upgrade migration would have written (research R-8, R-21). */
  async recordRename(categoryId: string, oldSlug: string, newSlug: string, legacyRedirect: boolean): Promise<string> {
    const id = randomUUID();
    await this.sql(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, ?, ?, false, ?, now())`,
      [id, categoryId, oldSlug, newSlug, legacyRedirect ? 'grammar' : 'duplicate', legacyRedirect],
    );
    return id;
  }

  async tree(channel: EmitterChannel, language: string): Promise<CategoryNode[]> {
    const res = await this.h.app.inject({
      method: 'GET',
      url: '/api/v1/catalog/categories',
      headers: { 'x-sales-channel': channel.code, 'accept-language': language },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: unknown[] }).data.map((node) => categoryNodeSchema.parse(node));
  }

  /** Our categories' nodes, flattened. */
  async ourNodes(channel: EmitterChannel, language: string): Promise<CategoryNode[]> {
    const out: CategoryNode[] = [];
    const walk = (nodes: readonly CategoryNode[]): void => {
      for (const node of nodes) {
        if (this.categories.includes(node.id)) out.push(node);
        walk(node.children);
      }
    };
    walk(await this.tree(channel, language));
    return out;
  }

  async resolveRaw(key: string, channel: EmitterChannel, language: string) {
    return this.h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(key)}?channel=${encodeURIComponent(channel.code)}&language=${encodeURIComponent(language)}`,
      headers: { 'x-sales-channel': channel.code },
    });
  }

  async resolve(key: string, channel: EmitterChannel, language: string): Promise<CategoryKeyResolution> {
    const res = await this.resolveRaw(key, channel, language);
    expect(res.statusCode, `${key} at ${channel.code}/${language}: ${res.body}`).toBe(200);
    return categoryKeyResolutionSchema.parse((res.json() as { data: unknown }).data);
  }

  async sitemap(channel: EmitterChannel): Promise<string> {
    const cradle = this.h.container.cradle as unknown as Record<string, unknown>;
    const service = cradle['seoSitemapService'] as {
      regenerateForChannel: (code: string) => Promise<{ payload: string }>;
      getOrGenerateForChannel: (code: string) => Promise<{ payload: string }>;
    };
    return (await service.regenerateForChannel(channel.code)).payload;
  }

  /** The sitemap as served: the cached document while it is fresh, a regenerated one once stale. */
  async servedSitemap(channel: EmitterChannel): Promise<string> {
    const cradle = this.h.container.cradle as unknown as Record<string, unknown>;
    const service = cradle['seoSitemapService'] as { getOrGenerateForChannel: (code: string) => Promise<{ payload: string }> };
    return (await service.getOrGenerateForChannel(channel.code)).payload;
  }

  /**
   * When the channel's cached sitemap was generated — the epoch once `markAllStale` ran. The harness
   * pins `staleAfterMs: 0`, so a served sitemap regenerates whatever this says; the stamp is what
   * shows whether an event marked the cache stale.
   */
  async sitemapGeneratedAt(channel: EmitterChannel): Promise<number | null> {
    const cradle = this.h.container.cradle as unknown as Record<string, unknown>;
    const service = cradle['seoSitemapService'] as { getStatusForChannel: (code: string) => Promise<{ generatedAt: Date | null }> };
    const { generatedAt } = await service.getStatusForChannel(channel.code);
    return generatedAt === null ? null : new Date(generatedAt).getTime();
  }

  /** A megamenu on the channel, bound and active in each of its languages, holding the tree under `rootCategoryId`. */
  async menu(channel: EmitterChannel, rootCategoryId: string): Promise<string> {
    const admin = (method: 'POST' | 'PUT', url: string, payload: unknown) =>
      this.h.app.inject({ method, url, ...ADMIN, headers: { 'content-type': 'application/json' }, payload: JSON.stringify(payload) });
    const created = await admin('POST', '/api/v1/admin/megamenu/menus', { name: `${this.stamp} menu` });
    expect(created.statusCode, created.body).toBe(201);
    const menu = (created.json() as { data: { id: string; version: number } }).data;
    this.menus.push(menu.id);
    const group = randomUUID();
    const put = await admin('PUT', `/api/v1/admin/megamenu/menus/${menu.id}/items`, {
      items: [
        { id: group, parentId: null, position: 0, presentation: 'catalog', kind: 'group', labels: { 'en-US': 'All', 'pl-PL': 'Wszystkie', 'de-DE': 'Alle' }, target: {} },
        { parentId: group, position: 0, kind: 'category-tree', labels: {}, target: { rootCategoryId, depth: 3 } },
      ],
      version: menu.version,
    });
    expect(put.statusCode, put.body).toBe(200);
    for (const language of channel.languages) {
      expect((await admin('POST', `/api/v1/admin/megamenu/menus/${menu.id}/bindings`, { salesChannelId: channel.id, language })).statusCode).toBeLessThan(300);
      expect((await admin('POST', `/api/v1/admin/megamenu/menus/${menu.id}/activate`, { salesChannelId: channel.id, language })).statusCode).toBe(200);
    }
    return menu.id;
  }

  async menuUrls(channel: EmitterChannel, language: string): Promise<string[]> {
    const res = await this.h.app.inject({
      method: 'GET',
      url: `/api/v1/megamenu/by-channel?language=${encodeURIComponent(language)}`,
      headers: { 'x-sales-channel': channel.code },
    });
    expect(res.statusCode, res.body).toBe(200);
    const urls: string[] = [];
    const walk = (items: readonly MenuItem[]): void => {
      for (const item of items) {
        if (item.url) urls.push(item.url);
        walk(item.children ?? []);
      }
    };
    walk(((res.json() as { data: { items: MenuItem[] } | null }).data?.items) ?? []);
    return urls;
  }

  async cleanup(): Promise<void> {
    for (const id of this.menus) await this.sql(`delete from "megamenus" where "id" = ?`, [id]);
    for (const id of [...this.categories].reverse()) await this.sql(`delete from "categories" where "id" = ?`, [id]);
    for (const channel of this.channels) {
      await this.sql(`delete from "sitemap_cache" where "key" = ?`, [channel.code]).catch(() => undefined);
      await this.sql(`delete from "sales_channels" where "id" = ?`, [channel.id]);
    }
  }
}
