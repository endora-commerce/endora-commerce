import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CatalogCategoryReadPort } from '@endora-commerce/contracts';
import { listCategoryStorefrontPaths } from '../../../../packages/modules/catalog/src/backend/services/category-storefront-paths.js';
import { categoriesShownInChannel } from '../../../../packages/modules/catalog/src/backend/services/category-channel-scope.js';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2680 — which categories a sales channel shows: the one rule.
 *
 * A category K is shown on channel C when K is reachable (live, active, every ancestor live and
 * active) and either C has no category assignments at all, or K **and every ancestor of K** is
 * assigned to C. An assigned child under an unassigned parent is hidden, not promoted. Whether C
 * has assignments is decided per request; one channel's assignments say nothing of another's.
 *
 * The tree below is this suite's own; every assertion is restricted to its ids, so the seeded
 * catalogue's categories do not take part.
 *
 *   root ─┬─ child ── grandchild
 *         └─ sibling
 *   lone            (a second root)
 *   off ── under-off (an inactive root and its active child)
 */
describe('catalog — the categories a sales channel shows (#2680) [integration]', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const ids: Record<string, string> = {};
  const channels: string[] = [];
  let restricted: string;
  let unrestricted: string;

  async function sql(query: string, params: unknown[] = []): Promise<void> {
    await h.em().getConnection().execute(query, params);
  }

  async function insertChannel(label: string): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                   active, created_at, updated_at)
       values (?, ?, ?::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [id, `c2680-${run}-${label}`, JSON.stringify({ 'en-US': `2680 ${label}` })],
    );
    channels.push(id);
    return id;
  }

  async function insertCategory(name: string, parent: string | null, active = true): Promise<void> {
    const id = randomUUID();
    await sql(
      `insert into categories (id, slug, name, sort_order, is_active, parent_category_id, created_at, updated_at)
       values (?, ?, ?::jsonb, 0, ?, ?, now(), now())`,
      [id, `c2680-${run}-${name}`, JSON.stringify({ 'en-US': name }), active, parent === null ? null : ids[parent]],
    );
    ids[name] = id;
  }

  async function assign(channelId: string, ...names: string[]): Promise<void> {
    for (const name of names) {
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channelId, ids[name]]);
    }
  }

  function port(): CatalogCategoryReadPort {
    return (h.container.cradle as unknown as { catalogCategoryReadPort: CatalogCategoryReadPort }).catalogCategoryReadPort;
  }

  const ALL = ['root', 'child', 'grandchild', 'sibling', 'lone', 'off', 'under-off'];

  async function served(channelId: string, names: readonly string[] = ALL): Promise<string[]> {
    const answer = await port().servedOnChannel(names.map((name) => ids[name]!), channelId);
    return names.filter((name) => answer.has(ids[name]!)).sort();
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await insertCategory('root', null);
    await insertCategory('child', 'root');
    await insertCategory('grandchild', 'child');
    await insertCategory('sibling', 'root');
    await insertCategory('lone', null);
    await insertCategory('off', null, false);
    await insertCategory('under-off', 'off');
    restricted = await insertChannel('restricted');
    unrestricted = await insertChannel('open');
    // `root` and `grandchild` are assigned, `child` between them is not; `lone` and the
    // inactive branch are assigned too.
    await assign(restricted, 'root', 'grandchild', 'sibling', 'lone', 'off', 'under-off');
  });

  afterAll(async () => {
    if (h) {
      for (const channel of channels) await sql(`delete from sales_channels where id = ?`, [channel]);
      if (ids['loop-a']) await sql(`update categories set parent_category_id = null where id in (?, ?)`, [ids['loop-a'], ids['loop-b']]);
      for (const name of ['grandchild', 'child', 'sibling', 'root', 'lone', 'under-off', 'off', 'loop-a', 'loop-b', 'gone']) {
        if (ids[name]) await sql(`delete from categories where id = ?`, [ids[name]]);
      }
      await teardownBackendServer(h);
    }
  });

  it('a channel with no assignments shows every reachable category', async () => {
    expect(await served(unrestricted)).toEqual(['child', 'grandchild', 'lone', 'root', 'sibling']);
  });

  it('a channel with assignments shows a category only when it and every ancestor are assigned', async () => {
    // `child` is not assigned, so neither it nor `grandchild` (assigned, under it) is shown.
    expect(await served(restricted)).toEqual(['lone', 'root', 'sibling']);
  });

  it('an inactive ancestor hides an assigned category on every channel', async () => {
    expect(await served(restricted, ['off', 'under-off'])).toEqual([]);
    expect(await served(unrestricted, ['off', 'under-off'])).toEqual([]);
  });

  it('one channel’s assignments say nothing of another’s', async () => {
    await assign(restricted, 'child');
    try {
      expect(await served(restricted)).toEqual(['child', 'grandchild', 'lone', 'root', 'sibling']);
      expect(await served(unrestricted)).toEqual(['child', 'grandchild', 'lone', 'root', 'sibling']);
    } finally {
      await sql(`delete from sales_channel_categories where sales_channel_id = ? and category_id = ?`, [restricted, ids.child]);
    }
    expect(await port().servedOnChannel([], restricted)).toEqual(new Set());
  });

  // Owner ruling on PR #2921: deleting a category soft-deletes it and leaves its channel rows, and
  // such a row is no assignment — neither for "the channel has assignments" nor for the walk.
  describe('an assignment of a deleted category does not count', () => {
    let onlyGone: string;
    let liveAndGone: string;

    beforeAll(async () => {
      await insertCategory('gone', null);
      await sql(`update categories set deleted_at = now() where id = ?`, [ids.gone]);
      onlyGone = await insertChannel('only-gone');
      liveAndGone = await insertChannel('live-and-gone');
      await assign(onlyGone, 'gone');
      await assign(liveAndGone, 'gone', 'lone');
    });

    it('a channel whose only assigned category is deleted shows every reachable category', async () => {
      expect(await served(onlyGone)).toEqual(['child', 'grandchild', 'lone', 'root', 'sibling']);
    });

    it('a channel with one live and one deleted assignment shows only the live one’s subtree', async () => {
      expect(await served(liveAndGone)).toEqual(['lone']);
    });

    it('channelRestrictsCategories answers whether the channel has an assignment of a live category', async () => {
      expect(await port().channelRestrictsCategories(liveAndGone)).toBe(true);
      expect(await port().channelRestrictsCategories(restricted)).toBe(true);
      expect(await port().channelRestrictsCategories(onlyGone)).toBe(false);
      expect(await port().channelRestrictsCategories(unrestricted)).toBe(false);
    });
  });

  it('a channel id that names no channel shows nothing', async () => {
    expect(await served(randomUUID())).toEqual([]);
  });

  // Two categories that are each other's parent, both assigned: no root reaches them, so neither is
  // shown — and the statement ends at the repeat rather than walking a bounded depth.
  it('a parent cycle is shown on no channel, and the rule ends on it', async () => {
    await insertCategory('loop-a', null);
    await insertCategory('loop-b', 'loop-a');
    await sql(`update categories set parent_category_id = ? where id = ?`, [ids['loop-b'], ids['loop-a']]);
    await assign(restricted, 'loop-a', 'loop-b');
    const membership = (h.container.cradle as unknown as { salesChannelMembershipPort: SalesChannelMembershipPort })
      .salesChannelMembershipPort;
    const shown = categoriesShownInChannel(membership, restricted);
    const rows = await h
      .em()
      .getConnection()
      .execute<Array<{ id: string }>>(
        `select c."id"::text as "id" from "categories" c where c."id" in (?, ?) and ${shown.sql('c')}`,
        [ids['loop-a'], ids['loop-b'], ...shown.params],
      );
    expect(rows).toEqual([]);
  });

  // The rule's one statement is the scope 217's sitemap source pages with: the ancestor closure
  // reaches the sitemap without a second statement of it.
  it('the listing scope applies the same closure', async () => {
    const membership = (h.container.cradle as unknown as { salesChannelMembershipPort: SalesChannelMembershipPort })
      .salesChannelMembershipPort;
    const listed: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listCategoryStorefrontPaths(
        h.em(),
        { id: restricted, languages: ['en-US'], defaultLanguage: 'en-US' },
        cursor,
        100,
        { scope: categoriesShownInChannel(membership, restricted) },
      );
      listed.push(...page.items.map((item) => item.categoryId));
      cursor = page.next;
    } while (cursor !== null);
    const mine = Object.entries(ids).filter(([, id]) => listed.includes(id)).map(([name]) => name).sort();
    expect(mine).toEqual(['lone', 'root', 'sibling']);
  });

  // The storefront's category tree is read per channel under `catalog:categories`; a category
  // joining or leaving a channel changes it, so the tag is flushed as for any category write.
  it('a category joining or leaving a channel flushes the storefront’s category reads', async () => {
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    const revalidator = cradle['catalogCategoryRevalidator'] as { revalidate: (tags: string[]) => Promise<void> };
    const membership = cradle['salesChannelMembershipPort'] as SalesChannelMembershipPort;
    const original = revalidator.revalidate;
    const posted: string[][] = [];
    revalidator.revalidate = async (tags: string[]) => {
      posted.push([...tags]);
    };
    try {
      await membership.addToChannel(unrestricted, 'category', ids.lone!);
      await vi.waitFor(() => expect(posted).toContainEqual(['catalog:categories']));
      posted.length = 0;
      await membership.removeFromChannel(unrestricted, 'category', ids.lone!);
      await vi.waitFor(() => expect(posted).toContainEqual(['catalog:categories']));
    } finally {
      revalidator.revalidate = original;
    }
  });
});
