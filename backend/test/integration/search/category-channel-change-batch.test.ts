import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CatalogBulkImportPort } from '@endora-commerce/contracts';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2680 — the category changes of one commit are handled once per channel, not once per
 * category. A bulk import, or any Command that assigns many categories, announces
 * `sales_channels.membership_changed` for each; `search` re-projected each by itself (a scope read
 * and a subtree read per category) and `catalog` posted the storefront's category tag per event.
 * Both now collect a commit's changes and handle them on one signal queued behind the commit's
 * events: one scope read per channel, one subtree read over the set, one post.
 *
 * Over the real bus: the counts are of the reads the search indexer is asked for and of the
 * storefront posts the category revalidator is asked for.
 */

const ROWS = 200;

type Indexer = {
  channelHasCategoryAssignments(channelId: string): Promise<boolean>;
  categorySubtreeProductIds(categoryId: string): Promise<string[]>;
  categoriesSubtreeProductIds?(categoryIds: readonly string[]): Promise<string[]>;
  channelProductIds(channelId: string): Promise<string[]>;
};

describe('#2680 — one commit of category channel changes is handled once per channel', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const channel = { id: randomUUID(), code: `c2680b-${tag}` };
  const parent = { id: randomUUID(), slug: `c2680b-${tag}-parent` };
  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;
  const calls = { scope: 0, subtree: 0, channel: 0, posts: 0 };
  const restore: Array<() => void> = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
       values (?, ?, '{"en-US":"#2680 batch"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       values (?, null, '{"en-US":"Parent"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [parent.id, parent.slug],
    );
    await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel.id, parent.id]);

    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const indexer = (cradle['search'] as { handle: { indexer: Indexer } }).handle.indexer;
    const spy = <K extends keyof Indexer>(name: K, count: () => void) => {
      const original = indexer[name];
      if (typeof original !== 'function') return;
      (indexer as Record<string, unknown>)[name] = (...args: unknown[]) => {
        count();
        return (original as (...a: unknown[]) => unknown).apply(indexer, args);
      };
      restore.push(() => {
        (indexer as Record<string, unknown>)[name] = original;
      });
    };
    spy('channelHasCategoryAssignments', () => (calls.scope += 1));
    spy('categorySubtreeProductIds', () => (calls.subtree += 1));
    spy('categoriesSubtreeProductIds', () => (calls.subtree += 1));
    spy('channelProductIds', () => (calls.channel += 1));
    const revalidator = cradle['catalogCategoryRevalidator'] as { revalidate(tags: string[]): Promise<void> };
    const revalidate = revalidator.revalidate;
    revalidator.revalidate = async (tags: string[]) => {
      if (tags.includes('catalog:categories')) calls.posts += 1;
    };
    restore.push(() => {
      revalidator.revalidate = revalidate;
    });
  });

  afterAll(async () => {
    for (const undo of restore) undo();
    if (!h) return;
    await sql(`delete from sales_channel_categories where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from category_url_keys where category_id in (select id from categories where parent_category_id = ?)`, [parent.id]);
    await sql(`delete from categories where parent_category_id = ?`, [parent.id]);
    await sql(`delete from categories where id = ?`, [parent.id]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  const reset = () => Object.assign(calls, { scope: 0, subtree: 0, channel: 0, posts: 0 });

  it(`${ROWS} category membership changes in one commit: one scope read, one subtree read and one post`, async () => {
    reset();
    await h.eventBus.run(async () => {
      for (let i = 0; i < ROWS; i += 1) {
        h.eventBus.emit('sales_channels.membership_changed' as never, {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          channelId: channel.id,
          entityType: 'category',
          entityId: randomUUID(),
          op: 'add',
        } as never);
      }
    });
    await vi.waitFor(() => expect(calls.scope).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    console.warn(`[#2680 batch, bus] events=${ROWS} scope=${calls.scope} subtree=${calls.subtree} channel=${calls.channel} posts=${calls.posts}`);
    expect(calls.scope).toBe(1);
    expect(calls.subtree + calls.channel).toBe(1);
    expect(calls.posts).toBe(1);
  });

  it(`a bulk import of ${ROWS} categories under a parent on the channel re-projects the channel once`, async () => {
    reset();
    const port = (h.container.cradle as unknown as Record<string, unknown>)['catalogBulkImportPort'] as CatalogBulkImportPort;
    const started = performance.now();
    const report = await withSystemScope('#2680 — categories bulk import', () =>
      port.importCategories(
        Array.from({ length: ROWS }, (_, i) => ({
          slug: `c2680b-${tag}-c${String(i).padStart(3, '0')}`,
          parentSlug: parent.slug,
          name: { 'en-US': `Child ${i}` },
        })),
      ),
    );
    const elapsed = Math.round(performance.now() - started);
    expect(report.errors).toEqual([]);
    await vi.waitFor(() => expect(calls.scope).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    console.warn(`[#2680 batch, import] rows=${ROWS} ms=${elapsed} scope=${calls.scope} subtree=${calls.subtree} channel=${calls.channel} posts=${calls.posts}`);
    expect(calls.scope).toBe(1);
    expect(calls.subtree + calls.channel).toBe(1);
    expect(calls.posts).toBeLessThanOrEqual(1);
  });
});
