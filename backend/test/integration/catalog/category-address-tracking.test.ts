import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TrackedAddress, UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T084, category part (T041b; ruling 2026-12-19; spec 214 §7.2, §7.6) —
 * catalog's `category` address source tracks moves: `addressesOf(ids)` and
 * `listAddresses(channel, cursor, limit)` answer, through 214's `categoryStorefrontPaths` /
 * `listCategoryStorefrontPaths`, one `TrackedAddress` per (category, channel, language) on every
 * sales channel that shows the category — every category on a channel with no category assignment,
 * on one with assignments only those the channel shows (issue #2680, T041c) — with its effective path
 * there; with `includeDependents`, a category's live descendants too, whose
 * reachability follows it; paging is stable and never splits a category's languages.
 *
 * The database is shared with other files, so assertions read only this file's channels and
 * categories out of each answer.
 */

describe('catalog category address tracking (213 T084, T041b)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  /** Inactive: the reconcile never reads it, so the source answers nothing there. */
  const channelZ = randomUUID();
  const ids = { root: randomUUID(), child: randomUUID(), grandchild: randomUUID(), off: randomUUID(), underOff: randomUUID(), keyed: randomUUID(), member: randomUUID() };
  const slug = (name: string) => `uct-${name}-${tag}`;
  const path = (name: string) => `/c/${slug(name)}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const mine = new Set<string>();
  const ours = (items: readonly TrackedAddress[]) =>
    items
      .filter((a) => mine.has(a.entityId) && (a.salesChannelId === channelX || a.salesChannelId === channelY))
      .map((a) => `${a.salesChannelId === channelX ? 'X' : 'Y'} ${a.languageCode} ${a.entityId} ${a.logicalPath}`)
      .sort();
  const row = (channel: 'X' | 'Y', language: string, id: string, name: string) => `${channel} ${language} ${id} ${path(name)}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const [id, languages, active] of [
      [channelX, '["en-US","pl-PL"]', true],
      [channelY, '["en-US"]', true],
      [channelZ, '["en-US"]', false],
    ] as const) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 category tracking"}'::jsonb, 'en-US', ?::jsonb, '["PLN"]'::jsonb, 'PLN', ?, now(), now())`,
        [id, `uct-${id.slice(0, 8)}`, languages, active],
      );
    }
    const category = async (id: string, name: string, extra: { parent?: string; active?: boolean } = {}) => {
      mine.add(id);
      await sql(
        `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
         values (?, ?, '{"en-US":"Tracked"}'::jsonb, ?, 0, ?, '{}'::jsonb, now(), now())`,
        [id, extra.parent ?? null, slug(name), extra.active ?? true],
      );
    };
    await category(ids.root, 'root');
    await category(ids.child, 'child', { parent: ids.root });
    await category(ids.grandchild, 'grandchild', { parent: ids.child });
    await category(ids.off, 'off', { active: false });
    await category(ids.underOff, 'under-off', { parent: ids.off });
    await category(ids.keyed, 'keyed');
    await category(ids.member, 'member');
    await sql(
      `insert into category_url_keys (id, category_id, sales_channel_id, language_code, key, created_at, updated_at)
       values (?, ?, ?, 'pl-PL', ?, now(), now())`,
      [randomUUID(), ids.keyed, channelX, slug('klucz')],
    );
    // A membership row on Y only: X, with no assignment, answers every category; Y only that one (issue #2680, T041c).
    await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channelY, ids.member]);
    source = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry').lookup('category')!.source;
  });

  afterAll(async () => {
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from sales_channel_categories where category_id in (${list})`, all);
      await sql(`delete from category_url_keys where category_id in (${list})`, all);
      await sql(`update categories set parent_category_id = null where id in (${list})`, all);
      await sql(`delete from categories where id in (${list})`, all);
      await sql(`delete from sales_channels where id in (?, ?, ?)`, [channelX, channelY, channelZ]);
      await teardownBackendServer(h);
    }
  });

  it('declares move tracking and both tracking methods', () => {
    expect(source.tracksMoves).toBe(true);
    expect(source.addressesOf).toBeTypeOf('function');
    expect(source.listAddresses).toBeTypeOf('function');
  });

  it('answers one address per category, channel and language for the named categories; a channel with an assignment, only the categories it shows (T041c)', async () => {
    const answer = await source.addressesOf!([ids.root, ids.keyed, ids.member, ids.off], { includeDependents: false });
    expect(answer.every((a) => a.entityType === 'category')).toBe(true);
    expect(ours(answer)).toEqual(
      [
        row('X', 'en-US', ids.root, 'root'),
        row('X', 'pl-PL', ids.root, 'root'),
        row('X', 'en-US', ids.keyed, 'keyed'),
        row('X', 'pl-PL', ids.keyed, 'klucz'),
        row('X', 'en-US', ids.member, 'member'),
        row('X', 'pl-PL', ids.member, 'member'),
        row('Y', 'en-US', ids.member, 'member'),
      ].sort(),
    );
    expect(await source.addressesOf!([], { includeDependents: true })).toEqual([]);
  });

  it('answers no address on an inactive channel', async () => {
    const answer = await source.addressesOf!([ids.root, ids.keyed], { includeDependents: true });
    expect(answer.filter((a) => a.salesChannelId === channelZ)).toEqual([]);
    expect(ours(answer)).toContain(row('X', 'en-US', ids.child, 'child'));
  });

  it('adds the live descendants with includeDependents, and none of an unreachable subtree', async () => {
    const answer = await source.addressesOf!([ids.root, ids.off], { includeDependents: true });
    const named = new Set(answer.filter((a) => a.salesChannelId === channelX).map((a) => a.entityId));
    expect(named).toEqual(new Set([ids.root, ids.child, ids.grandchild]));
    // Y shows only its assigned category, so none of this subtree has an address there.
    expect(answer.filter((a) => a.salesChannelId === channelY)).toEqual([]);
    expect(ours(answer)).toContain(row('X', 'pl-PL', ids.grandchild, 'grandchild'));
  });

  it('pages every reachable category of a channel by id, stably, never splitting a category across pages', async () => {
    const pages = async (limit: number) => {
      const items: TrackedAddress[] = [];
      let cursor: string | null = null;
      do {
        const page: { readonly items: readonly TrackedAddress[]; readonly next: string | null } = await source.listAddresses!(channelX, cursor, limit);
        expect(page.items.length).toBeLessThanOrEqual(limit);
        if (page.next !== null) expect(page.items.length).toBeGreaterThan(0);
        items.push(...page.items);
        cursor = page.next;
      } while (cursor !== null);
      return items;
    };
    const whole = await pages(100_000);
    expect(whole.every((a) => a.salesChannelId === channelX && a.entityType === 'category')).toBe(true);
    expect(ours(whole)).toEqual(
      [
        row('X', 'en-US', ids.root, 'root'),
        row('X', 'pl-PL', ids.root, 'root'),
        row('X', 'en-US', ids.child, 'child'),
        row('X', 'pl-PL', ids.child, 'child'),
        row('X', 'en-US', ids.grandchild, 'grandchild'),
        row('X', 'pl-PL', ids.grandchild, 'grandchild'),
        row('X', 'en-US', ids.keyed, 'keyed'),
        row('X', 'pl-PL', ids.keyed, 'klucz'),
        row('X', 'en-US', ids.member, 'member'),
        row('X', 'pl-PL', ids.member, 'member'),
      ].sort(),
    );
    // Small pages: the same addresses in the same order, each category's two languages together.
    const paged = await pages(5);
    expect(paged).toEqual(whole);
    const again = await pages(5);
    expect(again).toEqual(paged);
    // A limit below the channel's language count still moves on: one whole category per page.
    const first = await source.listAddresses!(channelX, null, 1);
    expect(first.items).toEqual(whole.slice(0, 2));
    expect(first.next).toBe(whole[0]!.entityId);
    const second = await source.listAddresses!(channelX, first.next, 1);
    expect(second.items).toEqual(whole.slice(2, 4));
    expect((await source.listAddresses!(randomUUID(), null, 100)).items).toEqual([]);
  });
});
