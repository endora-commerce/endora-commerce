import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchRedirect, type CompiledRedirectMap } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { cmsPageSeeder, confineReconcile, type CmsPageSeeder } from './helpers.js';

/**
 * `specs/213-url-redirects/` T088 (US4 scenarios 1–10; FR-023 – FR-025) — automatic redirects end to
 * end with CMS pages: the owner's addresses, the reconcile, `url_redirect.automatic.record`, the
 * compile and the public map a storefront matches against. Pages are renamed by SQL and the
 * periodic reconcile is run by hand, as its job would. Scenario 7 (a lost change event) and the
 * fast path are `automatic-durability.test.ts`'s.
 *
 * Where a scenario names a category, a CMS page stands in above; the category variants of
 * scenarios 1, 3, 4 and 9 follow (T041b; ruling 2026-12-19), through catalog's `category` source.
 * Categories have an address on every channel (spec 214 §7.2), so a category's moves reach both.
 *
 * The reconcile is confined to this file's channels, pages and categories (`confineReconcile`): the
 * database is shared, and a pass would otherwise read and record every category on every channel.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

interface Compiled {
  readonly publicMap: CompiledRedirectMap;
  readonly warnings: ReadonlyArray<{ ruleId: string; code: string }>;
}

describe('url_redirects automatic redirects, end to end (213 T088)', () => {
  let h: BackendServerHandle;
  let pages: CmsPageSeeder;
  const queue = { add: async () => ({}), close: async () => undefined, upsertJobScheduler: async () => undefined };
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  const ids = {
    drills: randomUUID(),
    services: randomUUID(),
    consulting: randomUUID(),
    abc: randomUUID(),
    ping: randomUUID(),
    deleted: randomUUID(),
    whileOff: randomUUID(),
    promo: randomUUID(),
    cmsOff: randomUUID(),
    taker: randomUUID(),
    held: randomUUID(),
    heldPl: randomUUID(),
    reservedArea: randomUUID(),
  };
  const categories = { drills: randomUUID(), abc: randomUUID(), promo: randomUUID(), taker: randomUUID() };
  /** A root category at a slug of this file's: `/c/<slug>` on every channel and in every language. */
  const category = (id: string, name: string) =>
    sql(
      `insert into categories (id, name, slug, sort_order, is_active, custom_field_values, created_at, updated_at)
       values (?, '{"en-US":"Automatic"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
      [id, slug(name)],
    );
  /** A Global key change by SQL, as a save whose change event was lost would leave it. */
  const renameCategory = (id: string, name: string) => sql(`update categories set slug = ?, updated_at = now() where id = ?`, [slug(name), id]);
  const slug = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const reconcile = () => h.container.resolve<{ periodic(): Promise<unknown> }>('urlRedirectReconcileService').periodic();
  const purge = () => h.container.resolve<{ purgeAutomatic(): Promise<unknown> }>('urlRedirectMaintenanceService').purgeAutomatic();
  const compile = (channelId: string) =>
    h.container.resolve<{ compile(channelId: string): Promise<Compiled | null> }>('urlRedirectCompileService').compile(channelId) as Promise<Compiled>;

  const en = (path: string) => ({ rawPath: path, search: '', language: { code: 'en-US', logicalPath: path, prefix: '' } });
  const pl = (path: string) => ({ rawPath: `/pl${path}`, search: '', language: { code: 'pl-PL', logicalPath: path, prefix: '/pl' } });
  const ruleOf = async (channelId: string, source: string) =>
    (
      (await sql(`select id, target_entity_id from url_redirect_rules where origin = 'automatic' and sales_channel_id = ? and source_path = ?`, [
        channelId,
        source,
      ])) as Array<{ id: string; target_entity_id: string }>
    )[0];

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: `url_redirects:test-${tag}:` } });
    for (const id of [channelX, channelY]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
         values (?, ?, '{"en-US":"213 automatic"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, false, now(), now())`,
        [id, `ura-${id.slice(0, 8)}`],
      );
    }
    confineReconcile(h, { channelIds: [channelX, channelY], ownIds: () => [...Object.values(ids), ...Object.values(categories)] });
    pages = cmsPageSeeder(h, [channelX]);
    await pages.page(ids.drills, slug('drills'), { languages: ['en-US', 'pl-PL'], channels: [channelX, channelY] });
    await pages.page(ids.services, slug('services'));
    await pages.page(ids.consulting, slug('consulting'), { parent: ids.services });
    await pages.page(ids.abc, slug('a'));
    await pages.page(ids.ping, slug('ping'));
    await pages.page(ids.deleted, slug('deleted'));
    await pages.page(ids.whileOff, slug('while-off'));
    await pages.page(ids.promo, slug('promo'));
    await pages.page(ids.cmsOff, slug('cms-off'));
    await pages.page(ids.held, slug('held'), { languages: ['en-US', 'pl-PL'] });
    await pages.page(ids.heldPl, slug('held-pl'), { languages: ['en-US', 'pl-PL'] });
    await pages.page(ids.reservedArea, 'paid-orders', { languages: ['en-US', 'pl-PL'] });
    await category(categories.drills, 'cat-drills');
    await category(categories.abc, 'cat-a');
    await category(categories.promo, 'cat-promo');
    await reconcile();
  });

  afterAll(async () => {
    if (h) {
      await pages.remove(Object.values(ids));
      // The reconcile is confined to this file's channels: deleting by channel below removes every rule and known row.
      const all = Object.values(categories);
      await sql(`delete from categories where id in (${all.map(() => '?').join(',')})`, all);
      await sql(`delete from url_redirect_rules where sales_channel_id in (?, ?) or source_display like ?`, [channelX, channelY, `%${tag}%`]);
      await sql(`delete from url_redirect_known_addresses where sales_channel_id in (?, ?)`, [channelX, channelY]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id in (?, ?)`, [channelX, channelY]);
      await sql(`delete from sales_channels where id in (?, ?)`, [channelX, channelY]);
      await teardownBackendServer(h);
    }
  });

  it('1 — a renamed page answers a permanent redirect from its former address on every channel and in every language', async () => {
    await pages.rename(ids.drills, slug('power-drills'));
    await reconcile();
    for (const channelId of [channelX, channelY]) {
      const { publicMap } = await compile(channelId);
      expect(matchRedirect(publicMap, en(`/${slug('drills')}`))).toMatchObject({ kind: 'redirect', status: 308, location: `/${slug('power-drills')}` });
      expect(matchRedirect(publicMap, pl(`/${slug('drills')}`))).toMatchObject({ kind: 'redirect', status: 308, location: `/pl/${slug('power-drills')}` });
    }
  });

  it("2 — a renamed parent page moves its child's former address too", async () => {
    await pages.rename(ids.services, slug('services-new'));
    await reconcile();
    const { publicMap } = await compile(channelX);
    expect(matchRedirect(publicMap, en(`/${slug('services')}/${slug('consulting')}`))).toMatchObject({
      location: `/${slug('services-new')}/${slug('consulting')}`,
    });
  });

  it('3 — a → b → c: both former addresses redirect straight to the current one', async () => {
    await pages.rename(ids.abc, slug('b'));
    await reconcile();
    await pages.rename(ids.abc, slug('c'));
    await reconcile();
    const { publicMap } = await compile(channelX);
    expect(matchRedirect(publicMap, en(`/${slug('a')}`))).toMatchObject({ location: `/${slug('c')}` });
    expect(matchRedirect(publicMap, en(`/${slug('b')}`))).toMatchObject({ location: `/${slug('c')}` });
  });

  it('4 — a page that takes a former address is served there: the automatic rule never hides a live page', async () => {
    await pages.page(ids.taker, slug('drills'));
    await reconcile();
    const x = await compile(channelX);
    expect(matchRedirect(x.publicMap, en(`/${slug('drills')}`))).toBeNull();
    const rule = await ruleOf(channelX, `/${slug('drills')}`);
    expect(x.warnings).toContainEqual({ ruleId: rule!.id, code: 'shadowed_by_live_page' });
    // Not on the channel where the new page is not served.
    expect(matchRedirect((await compile(channelY)).publicMap, en(`/${slug('drills')}`))).toMatchObject({ location: `/${slug('power-drills')}` });
  });

  it('a page that leaves the address of a protected storefront area writes no redirect there', async () => {
    await pages.rename(ids.reservedArea, slug('was-paid-orders'));
    await reconcile();
    const rules = (await sql(`select count(*)::int as n from url_redirect_rules where target_entity_id = ?`, [ids.reservedArea])) as Array<{ n: number }>;
    expect(rules[0]!.n).toBe(0);
    const { publicMap } = await compile(channelX);
    for (const request of [en('/paid-orders'), pl('/paid-orders')]) expect(matchRedirect(publicMap, request)).toBeNull();
    // Its next move starts from the new address, which is no protected area.
    await pages.rename(ids.reservedArea, slug('was-paid-orders-twice'));
    await reconcile();
    expect((await ruleOf(channelX, `/${slug('was-paid-orders')}`))?.target_entity_id).toBe(ids.reservedArea);
  });

  it('5 — a deleted page: its automatic rules are removed and its former addresses answer not found', async () => {
    await pages.rename(ids.deleted, slug('deleted-new'));
    await reconcile();
    expect(await ruleOf(channelX, `/${slug('deleted')}`)).toBeDefined();
    await pages.remove([ids.deleted]);
    await purge();
    expect(await ruleOf(channelX, `/${slug('deleted')}`)).toBeUndefined();
    expect(matchRedirect((await compile(channelX)).publicMap, en(`/${slug('deleted')}`))).toBeNull();
    const known = (await sql(`select count(*)::int as n from url_redirect_known_addresses where entity_id = ?`, [ids.deleted])) as Array<{ n: number }>;
    expect(known[0]!.n).toBe(0);
  });

  it('6 — a page renamed while the module is off leaves no redirect once it is back on', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      await pages.rename(ids.whileOff, slug('while-off-new'));
    });
    await reconcile();
    expect(await ruleOf(channelX, `/${slug('while-off')}`)).toBeUndefined();
    // The address it had then was recorded: the next move starts from it.
    await pages.rename(ids.whileOff, slug('while-off-third'));
    await reconcile();
    expect(await ruleOf(channelX, `/${slug('while-off')}`)).toBeUndefined();
    expect((await ruleOf(channelX, `/${slug('while-off-new')}`))?.target_entity_id).toBe(ids.whileOff);
  });

  it('8 — a → b → a: the page is served at a, b redirects to it, and no loop exists', async () => {
    await pages.rename(ids.ping, slug('pong'));
    await reconcile();
    await pages.rename(ids.ping, slug('ping'));
    await reconcile();
    const x = await compile(channelX);
    expect(matchRedirect(x.publicMap, en(`/${slug('ping')}`))).toBeNull();
    expect(matchRedirect(x.publicMap, en(`/${slug('pong')}`))).toMatchObject({ location: `/${slug('ping')}` });
    expect(x.warnings.map((w) => w.code)).not.toContain('dropped_loop');
  });

  it('9 — a manual rule to a moved address is served in one hop to the new one and flagged target_moved', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: channelX,
        languageCode: null,
        matchType: 'exact',
        source: `/campaign-${tag}`,
        target: { kind: 'path', path: `/${slug('promo')}` },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const manualId = (res.json() as { data: { id: string } }).data.id;
    await pages.rename(ids.promo, slug('promo-new'));
    await reconcile();
    const x = await compile(channelX);
    expect(matchRedirect(x.publicMap, en(`/campaign-${tag}`))).toMatchObject({ location: `/${slug('promo-new')}` });
    expect(x.warnings).toContainEqual({ ruleId: manualId, code: 'target_moved' });
  });

  it('FR-024 — a language-less manual rule for all channels at the former address holds it in the unprefixed language only (review of #2769)', async () => {
    await pages.rename(ids.held, slug('held-new'));
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: null,
        languageCode: null,
        matchType: 'exact',
        source: `/${slug('held')}`,
        target: { kind: 'path', path: `/kept-${tag}` },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    await reconcile();
    // en-US carries no prefix on the channel: `/held` is the manual rule's address, so no automatic rule.
    // pl-PL does: `/pl/held` is another address, and gets its automatic rule.
    const automatic = (await sql(`select language_code from url_redirect_rules where origin = 'automatic' and sales_channel_id = ? and source_path = ?`, [
      channelX,
      `/${slug('held')}`,
    ])) as Array<{ language_code: string }>;
    expect(automatic.map((r) => r.language_code)).toEqual(['pl-PL']);
    const known = (await sql(`select language_code, logical_path from url_redirect_known_addresses where entity_id = ? and sales_channel_id = ? order by language_code`, [
      ids.held,
      channelX,
    ])) as Array<{ language_code: string; logical_path: string }>;
    expect(known.map((r) => r.logical_path)).toEqual([`/${slug('held-new')}`, `/${slug('held-new')}`]);
    const x = await compile(channelX);
    expect(matchRedirect(x.publicMap, en(`/${slug('held')}`))).toMatchObject({ location: `/kept-${tag}` });
    expect(matchRedirect(x.publicMap, pl(`/${slug('held')}`))).toMatchObject({ location: `/pl/${slug('held-new')}` });
  });

  it('FR-024 — a language-less manual rule on the channel at the prefixed former address holds the prefixed language only (review of #2769)', async () => {
    await pages.rename(ids.heldPl, slug('held-pl-new'));
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: channelX,
        languageCode: null,
        matchType: 'exact',
        source: `/pl/${slug('held-pl')}`,
        target: { kind: 'path', path: `/kept-pl-${tag}` },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    await reconcile();
    // `/pl/held-pl` is the pl-PL rule's browser address: held. en-US's `/held-pl` is not: recorded.
    const automatic = (await sql(`select language_code from url_redirect_rules where origin = 'automatic' and sales_channel_id = ? and source_path = ?`, [
      channelX,
      `/${slug('held-pl')}`,
    ])) as Array<{ language_code: string }>;
    expect(automatic.map((r) => r.language_code)).toEqual(['en-US']);
    const known = (await sql(`select logical_path from url_redirect_known_addresses where entity_id = ? and sales_channel_id = ? order by language_code`, [
      ids.heldPl,
      channelX,
    ])) as Array<{ logical_path: string }>;
    expect(known.map((r) => r.logical_path)).toEqual([`/${slug('held-pl-new')}`, `/${slug('held-pl-new')}`]);
    const x = await compile(channelX);
    expect(matchRedirect(x.publicMap, pl(`/${slug('held-pl')}`))).toMatchObject({ location: `/kept-pl-${tag}` });
    expect(matchRedirect(x.publicMap, en(`/${slug('held-pl')}`))).toMatchObject({ location: `/${slug('held-pl-new')}` });
  });

  it('10 — with cms off the daily cleanup removes no automatic rule of a CMS page; back on, it removes a deleted page’s', async () => {
    await pages.rename(ids.cmsOff, slug('cms-off-new'));
    await reconcile();
    expect(await ruleOf(channelX, `/${slug('cms-off')}`)).toBeDefined();
    await pages.remove([ids.cmsOff]);
    await withModuleOff('cms', 'deactivated', async () => {
      await purge();
      expect(await ruleOf(channelX, `/${slug('cms-off')}`)).toBeDefined();
      const known = (await sql(`select count(*)::int as n from url_redirect_known_addresses where entity_id = ?`, [ids.cmsOff])) as Array<{ n: number }>;
      expect(known[0]!.n).toBe(1);
    });
    await purge();
    expect(await ruleOf(channelX, `/${slug('cms-off')}`)).toBeUndefined();
  });

  describe('with a category (T041b)', () => {
    it('1 — a renamed category answers a permanent redirect from its former address on both channels and in every language', async () => {
      await renameCategory(categories.drills, 'cat-power-drills');
      await reconcile();
      for (const channelId of [channelX, channelY]) {
        const { publicMap } = await compile(channelId);
        expect(matchRedirect(publicMap, en(`/c/${slug('cat-drills')}`))).toMatchObject({ kind: 'redirect', status: 308, location: `/c/${slug('cat-power-drills')}` });
        expect(matchRedirect(publicMap, pl(`/c/${slug('cat-drills')}`))).toMatchObject({ kind: 'redirect', status: 308, location: `/pl/c/${slug('cat-power-drills')}` });
      }
      const rule = await ruleOf(channelX, `/c/${slug('cat-drills')}`);
      expect(rule?.target_entity_id).toBe(categories.drills);
    });

    it('3 — a → b → c: both former addresses redirect straight to the current one', async () => {
      await renameCategory(categories.abc, 'cat-b');
      await reconcile();
      await renameCategory(categories.abc, 'cat-c');
      await reconcile();
      const { publicMap } = await compile(channelX);
      expect(matchRedirect(publicMap, en(`/c/${slug('cat-a')}`))).toMatchObject({ location: `/c/${slug('cat-c')}` });
      expect(matchRedirect(publicMap, en(`/c/${slug('cat-b')}`))).toMatchObject({ location: `/c/${slug('cat-c')}` });
      expect(matchRedirect(publicMap, pl(`/c/${slug('cat-b')}`))).toMatchObject({ location: `/pl/c/${slug('cat-c')}` });
    });

    it('4 — a new category that takes a former slug is served there: the automatic rule never hides a live page', async () => {
      await category(categories.taker, 'cat-drills');
      await reconcile();
      for (const channelId of [channelX, channelY]) {
        const x = await compile(channelId);
        expect(matchRedirect(x.publicMap, en(`/c/${slug('cat-drills')}`))).toBeNull();
        expect(matchRedirect(x.publicMap, pl(`/c/${slug('cat-drills')}`))).toBeNull();
        const rule = await ruleOf(channelId, `/c/${slug('cat-drills')}`);
        expect(x.warnings).toContainEqual({ ruleId: rule!.id, code: 'shadowed_by_live_page' });
      }
    });

    it('9 — a manual rule to a moved category address is served in one hop to the new one and flagged target_moved', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/url-redirects/rules',
        cookies: ADMIN,
        payload: {
          salesChannelId: channelX,
          languageCode: null,
          matchType: 'exact',
          source: `/cat-campaign-${tag}`,
          target: { kind: 'path', path: `/c/${slug('cat-promo')}` },
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      const manualId = (res.json() as { data: { id: string } }).data.id;
      await renameCategory(categories.promo, 'cat-promo-new');
      await reconcile();
      const x = await compile(channelX);
      expect(matchRedirect(x.publicMap, en(`/cat-campaign-${tag}`))).toMatchObject({ location: `/c/${slug('cat-promo-new')}` });
      expect(x.warnings).toContainEqual({ ruleId: manualId, code: 'target_moved' });
    });
  });
});
