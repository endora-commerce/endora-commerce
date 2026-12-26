import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressClassKey, matchRedirect, type CompiledRedirectMap, type TrackedAddress, type UrlAddressSource } from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { confineReconcile } from './helpers.js';

/**
 * `specs/213-url-redirects/` T041c — catalog's `category` address source follows issue #2680's
 * channel rule: a channel with live category assignments shows a category only when it and every
 * ancestor are assigned there, a channel with none shows every category, and an assignment of a
 * deleted category does not count. A category the channel does not show has no address there: no
 * known address, no automatic rule, its path is not live (so a manual rule from it fires), and the
 * storefront resolve answers 404 for it.
 *
 * The cases run in order on one tree and two channels of this file's own:
 *
 *   parent ── child
 *   other ── nested      (other is never assigned on `web`)
 *   loner                (never assigned anywhere)
 *
 * `web` gains and loses assignments; `open` never has any; `holder` has every category of the file, so
 * none is ever left on no channel. Assignments go through the kernel's
 * membership port, so `sales_channels.membership_changed` is emitted as an operator's change emits
 * it. The reconcile is run as the worker would, confined to this file's categories on `web`
 * (`confineReconcile`): the database is shared with other files, and a pass over every channel would
 * observe their categories too. The assertions read the source's own, unconfined methods.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

describe('213 T041c — the category address source follows the channel category rule (#2680)', () => {
  let h: BackendServerHandle;
  /** The category source's reads as registered, taken before `confineReconcile` wraps the tracking ones. */
  let source: Pick<UrlAddressSource, 'changeEvents' | 'changedIds' | 'compileAddresses' | 'visibleAddress' | 'classifyPaths' | 'addressesOf' | 'listAddresses'>;
  let membership: SalesChannelMembershipPort;
  let reconcile: { drain(entityType: string): Promise<unknown> };
  /** The reconcile queue's jobs; the test runs the drain itself. */
  const jobs: Array<{ name: string; data: { entityType: string } }> = [];
  const queue = {
    add: async (name: string, data: { entityType: string }) => {
      jobs.push({ name, data });
      return {};
    },
    close: async () => undefined,
    upsertJobScheduler: async () => undefined,
  };
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const prefix = `url_redirects:test-t041c-${tag}:`;
  const web = { id: randomUUID(), code: `t041c-${tag}-web` };
  const open = { id: randomUUID(), code: `t041c-${tag}-open` };
  /** Holds every category of this file, so taking one off `web` never leaves it on no channel (the membership invariant). */
  const holder = { id: randomUUID(), code: `t041c-${tag}-holder` };
  const ids = { parent: randomUUID(), child: randomUUID(), other: randomUUID(), nested: randomUUID(), loner: randomUUID(), doomed: randomUUID() };
  const slug = (name: keyof typeof ids) => `t041c-${tag}-${name}`;
  const path = (name: keyof typeof ids) => `/c/${slug(name)}`;
  const mine = new Set<string>(Object.values(ids));
  const nameOf = new Map<string, string>(Object.entries(ids).map(([name, id]) => [id, name]));

  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;

  /** This file's categories with an address on the channel, by name, sorted. */
  const namesIn = (items: readonly TrackedAddress[], channelId: string) =>
    [...new Set(items.filter((a) => a.salesChannelId === channelId && mine.has(a.entityId)).map((a) => nameOf.get(a.entityId)!))].sort();
  const addressed = async (channelId: string) => namesIn(await source.addressesOf!(Object.values(ids), { includeDependents: false }), channelId);
  const listed = async (channelId: string) => {
    const items: TrackedAddress[] = [];
    let cursor: string | null = null;
    do {
      const page: { readonly items: readonly TrackedAddress[]; readonly next: string | null } = await source.listAddresses!(channelId, cursor, 500);
      items.push(...page.items);
      cursor = page.next;
    } while (cursor !== null);
    return namesIn(items, channelId);
  };
  const livePaths = async (channelId: string) => {
    const names = Object.keys(ids) as Array<keyof typeof ids>;
    const classes = await source.classifyPaths(
      channelId,
      names.map((name) => ({ languageCode: 'en-US', logicalPath: path(name) })),
    );
    return names.filter((name) => classes.get(addressClassKey('en-US', path(name))) === 'live').sort();
  };

  /** The pending ids, `'*'` for the whole type, and the channels asked for as `channel:<id>` (issue #2966). */
  const pending = async () => [
    ...(await h.redis.smembers(`${prefix}reconcile-pending:category`)),
    ...(await h.redis.smembers(`${prefix}reconcile-pending-channels:category`)).map((id) => `channel:${id}`),
  ];
  /** Waits for the change event's drain to be asked for, then runs it as the worker would. */
  const drained = async (): Promise<string[]> => {
    await vi.waitFor(() => expect(jobs.some((job) => job.data.entityType === 'category')).toBe(true), { timeout: 5_000 });
    const asked = await pending();
    await reconcile.drain('category');
    return asked;
  };
  const automaticOnWeb = async () =>
    sql<Array<{ id: string }>>(`select id from url_redirect_rules where origin = 'automatic' and sales_channel_id = ?`, [web.id]);
  const knownOnWeb = async (name: keyof typeof ids) =>
    (
      await sql<Array<{ logical_path: string }>>(
        `select logical_path from url_redirect_known_addresses where entity_type = 'category' and entity_id = ? and sales_channel_id = ?`,
        [ids[name], web.id],
      )
    ).map((row) => row.logical_path);
  const compile = async () =>
    (await h.container
      .resolve<{
        compile(channelId: string): Promise<{ publicMap: CompiledRedirectMap; warnings: ReadonlyArray<{ ruleId: string; code: string }> } | null>;
      }>('urlRedirectCompileService')
      .compile(web.id))!;
  const ask = (map: CompiledRedirectMap, logicalPath: string) =>
    matchRedirect(map, { rawPath: logicalPath, search: '', language: { code: 'en-US', logicalPath, prefix: '' } });
  const resolveOnWeb = (name: keyof typeof ids) =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/categories/resolve/${encodeURIComponent(slug(name))}?channel=${web.code}&language=en-US`,
      headers: { 'x-sales-channel': web.code },
    });
  const assign = async (...names: Array<keyof typeof ids>) => {
    for (const name of names) await membership.addToChannel(web.id, 'category', ids[name]);
  };
  const unassign = async (...names: Array<keyof typeof ids>) => {
    for (const name of names) await membership.removeFromChannel(web.id, 'category', ids[name]);
  };

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: prefix } });
    for (const channel of [web, open, holder]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 T041c"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
        [channel.id, channel.code],
      );
    }
    const category = async (name: keyof typeof ids, parent: keyof typeof ids | null = null) =>
      sql(
        `insert into categories (id, parent_category_id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
         values (?, ?, ?::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
        [ids[name], parent === null ? null : ids[parent], JSON.stringify({ 'en-US': name }), slug(name)],
      );
    await category('parent');
    await category('child', 'parent');
    await category('other');
    await category('nested', 'other');
    await category('loner');
    await category('doomed');
    for (const id of Object.values(ids)) {
      await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [holder.id, id]);
    }
    const cradle = h.container.cradle as unknown as Record<string, unknown>;
    membership = cradle['salesChannelMembershipPort'] as SalesChannelMembershipPort;
    const registered = h.container.resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry').lookup('category')!.source;
    source = {
      changeEvents: registered.changeEvents,
      changedIds: registered.changedIds!.bind(registered),
      compileAddresses: registered.compileAddresses.bind(registered),
      visibleAddress: registered.visibleAddress.bind(registered),
      classifyPaths: registered.classifyPaths.bind(registered),
      addressesOf: registered.addressesOf!.bind(registered),
      listAddresses: registered.listAddresses!.bind(registered),
    };
    confineReconcile(h, { channelIds: [web.id], ownIds: () => Object.values(ids) });
    reconcile = h.container.resolve<{ drain(entityType: string): Promise<unknown> }>('urlRedirectReconcileService');
    // Every category observed on `web` once, before any assignment (and whatever baseline the boot asked for).
    await h.redis.sadd(`${prefix}reconcile-pending:category`, '*');
    await reconcile.drain('category');
  });

  beforeEach(async () => {
    jobs.length = 0;
    await h.redis.del(`${prefix}reconcile-pending:category`, `${prefix}reconcile-pending-channels:category`);
  });

  afterAll(async () => {
    if (!h) return;
    const keys = await h.redis.keys(`${prefix}*`);
    if (keys.length > 0) await h.redis.del(keys);
    const all = Object.values(ids);
    const list = all.map(() => '?').join(',');
    await sql(`delete from url_redirect_rules where sales_channel_id in (?, ?, ?)`, [web.id, open.id, holder.id]);
    await sql(`delete from url_redirect_rules where target_entity_type = 'category' and target_entity_id in (${list})`, all);
    await sql(`delete from url_redirect_known_addresses where sales_channel_id in (?, ?, ?)`, [web.id, open.id, holder.id]);
    await sql(`delete from url_redirect_known_addresses where entity_type = 'category' and entity_id in (${list})`, all);
    await sql(`delete from url_redirect_channel_states where sales_channel_id in (?, ?, ?)`, [web.id, open.id, holder.id]);
    await sql(`delete from sales_channel_categories where sales_channel_id in (?, ?, ?)`, [web.id, open.id, holder.id]);
    await sql(`delete from sales_channel_categories where category_id in (${list})`, all);
    await sql(`update categories set parent_category_id = null where id in (${list})`, all);
    await sql(`delete from categories where id in (${list})`, all);
    await sql(`delete from sales_channels where id in (?, ?, ?)`, [web.id, open.id, holder.id]);
    await teardownBackendServer(h);
  });

  it('declares the membership event, and reads the channel for a category membership change, the whole type for a deletion', () => {
    expect(source.changeEvents).toContain('sales_channels.membership_changed');
    const changedIds = source.changedIds!;
    const membershipEvent = (entityType: string) => ({ eventId: randomUUID(), channelId: web.id, entityType, entityId: ids.parent, op: 'add' });
    // A category's membership can flip the channel's category scope, which moves every category there.
    expect(changedIds('sales_channels.membership_changed', membershipEvent('category'))).toEqual({ channelId: web.id });
    expect(changedIds('category.deleted.v1', { eventId: randomUUID(), categoryId: ids.parent })).toBe('*');
    // Another member type's membership moves no category address.
    expect(changedIds('sales_channels.membership_changed', membershipEvent('product'))).toEqual([]);
    expect(changedIds('sales_channels.membership_changed', membershipEvent('cms_page'))).toEqual([]);
    // The other category events still name their category.
    expect(changedIds('category.updated.v1', { eventId: randomUUID(), categoryId: ids.parent })).toEqual([ids.parent]);
  });

  it('(f) a channel with no assignment answers every category', async () => {
    const every = ['child', 'doomed', 'loner', 'nested', 'other', 'parent'];
    for (const channel of [web, open]) {
      expect(await addressed(channel.id)).toEqual(every);
      expect(await listed(channel.id)).toEqual(every);
      expect(await livePaths(channel.id)).toEqual(every);
    }
  });

  it('(a, c, d) the first assignment narrows the channel to assigned categories under assigned parents; that channel alone is read; no rule', async () => {
    await assign('parent', 'nested');
    const asked = await drained();
    expect(asked).toEqual([`channel:${web.id}`]);
    // nested is assigned but its parent `other` is not; child is not assigned; loner never was.
    expect(await addressed(web.id)).toEqual(['parent']);
    expect(await listed(web.id)).toEqual(['parent']);
    expect(await livePaths(web.id)).toEqual(['parent']);
    const compiled = await source.compileAddresses(web.id, Object.values(ids));
    expect([...compiled.keys()].map((id) => nameOf.get(id))).toEqual(['parent']);
    const visitor = { salesChannelId: web.id, customerAccountId: null, organizationId: null };
    expect(await source.visibleAddress(visitor, ids.nested, 'en-US')).toBeNull();
    expect(await source.visibleAddress(visitor, ids.parent, 'en-US')).toBe(path('parent'));
    // The channel with no assignment is untouched.
    expect(await addressed(open.id)).toEqual(['child', 'doomed', 'loner', 'nested', 'other', 'parent']);
    // The categories that went keep their known address; nothing moved, so no rule.
    expect(await knownOnWeb('loner')).toEqual([path('loner')]);
    expect(await automaticOnWeb()).toEqual([]);
  });

  it('(b, d) a child goes when its parent leaves the channel and comes back when the parent rejoins; no rule', async () => {
    await assign('child');
    await drained();
    expect(await addressed(web.id)).toEqual(['child', 'parent']);
    jobs.length = 0;

    await unassign('parent');
    await drained();
    expect(await addressed(web.id)).toEqual([]);
    expect(await livePaths(web.id)).toEqual([]);
    expect(await knownOnWeb('child')).toEqual([path('child')]);
    jobs.length = 0;

    await assign('parent');
    await drained();
    expect(await addressed(web.id)).toEqual(['child', 'parent']);
    expect(await livePaths(web.id)).toEqual(['child', 'parent']);
    expect(await knownOnWeb('child')).toEqual([path('child')]);
    expect(await automaticOnWeb()).toEqual([]);
  });

  it('(e) a manual rule from the address of a category the channel no longer shows is served; the resolve answers 404', async () => {
    // `loner` is not shown on `web`: its path is not live, so an "only when not found" rule from it fires.
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: web.id,
        languageCode: null,
        matchType: 'exact',
        source: path('loner'),
        applies: 'if_not_found',
        target: { kind: 'path', path: path('parent') },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const manualId = (res.json() as { data: { id: string } }).data.id;
    const { publicMap, warnings } = await compile();
    expect(ask(publicMap, path('loner'))).toMatchObject({ kind: 'redirect', location: path('parent') });
    expect(warnings).not.toContainEqual({ ruleId: manualId, code: 'shadowed_by_live_page' });
    expect((await resolveOnWeb('loner')).statusCode).toBe(404);
    // The channel with no assignment shows it: there the same address is a live page.
    expect(await livePaths(open.id)).toContain('loner');
  });

  it('(c, d) the last assignment removed shows every category again, and that channel alone is read; no rule', async () => {
    // A category `web` has never shown, so the reconcile has never observed it there.
    expect(await knownOnWeb('other')).toEqual([path('other')]);
    await unassign('parent', 'child');
    await drained();
    expect(await addressed(web.id)).toEqual([]);
    await sql(`delete from url_redirect_known_addresses where entity_type = 'category' and entity_id = ? and sales_channel_id = ?`, [ids.other, web.id]);
    jobs.length = 0;
    await unassign('nested');
    const asked = await drained();
    expect(asked).toEqual([`channel:${web.id}`]);
    expect(await addressed(web.id)).toEqual(['child', 'doomed', 'loner', 'nested', 'other', 'parent']);
    expect(await livePaths(web.id)).toEqual(['child', 'doomed', 'loner', 'nested', 'other', 'parent']);
    // The drain re-read the channel, not only the category the event named.
    expect(await knownOnWeb('other')).toEqual([path('other')]);
    expect(await automaticOnWeb()).toEqual([]);
    // The manual rule is dormant again: `loner` is a live page on `web`.
    const { publicMap } = await compile();
    expect(ask(publicMap, path('loner'))).toBeNull();
    expect((await resolveOnWeb('loner')).statusCode).toBe(200);
  });

  it('(c, d) deleting the channel\'s last assigned category shows every category again; the whole type is read; no rule', async () => {
    await assign('doomed');
    await drained();
    expect(await addressed(web.id)).toEqual(['doomed']);
    await sql(`delete from url_redirect_known_addresses where entity_type = 'category' and entity_id = ? and sales_channel_id = ?`, [ids.other, web.id]);
    jobs.length = 0;
    const res = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/catalog/categories/${ids.doomed}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBeLessThan(300);
    const asked = await drained();
    expect(asked).toContain('*');
    // Its assignment row is left, and does not count.
    expect(await sql(`select 1 from sales_channel_categories where sales_channel_id = ? and category_id = ?`, [web.id, ids.doomed])).toHaveLength(1);
    expect(await addressed(web.id)).toEqual(['child', 'loner', 'nested', 'other', 'parent']);
    expect(await knownOnWeb('other')).toEqual([path('other')]);
    expect(await automaticOnWeb()).toEqual([]);
  });
});
