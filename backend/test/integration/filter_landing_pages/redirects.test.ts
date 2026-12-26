import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { matchRedirect, type CompiledRedirectMap, type UrlAddressSource } from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { confineReconcile } from '../url_redirects/helpers.js';

/**
 * `specs/218-filter-landing-pages/` T074 (US6, FR-030, FR-032, SC-005) — automatic redirects for
 * filter landing pages with `url_redirects` on, end to end: the module's `filter_landing_page`
 * address source, the module's change event, URL redirects' reconcile and
 * `url_redirect.automatic.record`, the compile and the public map a storefront matches against.
 *
 * - a slug change leaves one permanent redirect from the former address to the current one;
 * - a category key change moves every landing page of the category, each redirected in one hop;
 * - `a → b → c` redirects both former addresses straight to the current one;
 * - a change made while URL redirects is off leaves no rule once it is back on;
 * - the change event puts the page in the fast path, whose drain records the rule within seconds;
 *   with the event dropped, the periodic reconcile records it (SC-005);
 * - a deactivated page's current address is no longer `live`, so an operator's "only when not
 *   found" rule at that address comes into force, and the automatic rule from the former address is
 *   kept, redirecting in one hop again once the page is back (FR-032);
 * - a category assigned to the channel hides every other category there (issue #2680) and with them
 *   their landing pages: within seconds, on that channel only, and with no automatic rule (T075a).
 *
 * A recording queue stands in for BullMQ and the test runs the reconcile itself, as the worker
 * would. The reconcile is confined to this file's channel, landing pages and categories
 * (`confineReconcile`): the database is shared, and a pass would otherwise read and record every
 * category on every channel.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CATEGORIES = '/api/v1/admin/catalog/categories';
const LANDING = '/api/v1/admin/filter-landing-pages';
const ENTITY_TYPE = 'filter_landing_page';
/** Every landing page of the file, each filtered to its own value of the file's attribute. */
const PAGE_NAMES = ['renamed', 'saws-one', 'saws-two', 'abc', 'while-off', 'fast', 'dropped', 'deact', 'assigned', 'hidden'];

interface Compiled {
  readonly publicMap: CompiledRedirectMap;
  readonly warnings: ReadonlyArray<{ ruleId: string; code: string }>;
}

interface LandingBody {
  code: string;
  filters: Array<{ attributeKey: string; values: string[] }>;
  isActive: boolean;
  position: number;
  languages: Array<{ languageCode: string; slug: string; title: string; heading: string }>;
}

describe('filter landing pages — automatic redirects (218 T074)', () => {
  let h: BackendServerHandle;
  const jobs: Array<{ name: string; data: { entityType?: string }; options: { delay?: number; deduplication?: { id: string } } }> = [];
  const queue = {
    add: async (name: string, data: { entityType?: string }, options: { delay?: number; deduplication?: { id: string } }) => {
      jobs.push({ name, data, options });
      return {};
    },
    close: async () => undefined,
    upsertJobScheduler: async () => undefined,
  };
  const tag = randomUUID().replace(/-/g, '').slice(0, 8);
  const prefix = `url_redirects:test-${tag}:`;
  const web = { id: randomUUID(), code: `t218r-${tag}` };
  /** Only holds a category assignment (T075a). */
  const other = { id: randomUUID(), code: `t218x-${tag}` };
  const brand = `flpr_brand_${tag}`;
  const categories: string[] = [];
  const pages = new Map<string, { id: string; version: number; body: LandingBody }>();
  const slug = (name: string): string => `${name}-${tag}`;

  const sql = <T = unknown>(text: string, params: unknown[] = []) => h.em().fork().getConnection().execute(text, params) as Promise<T>;
  const reconciler = () => h.container.resolve<{ periodic(): Promise<unknown>; drain(entityType: string): Promise<unknown> }>('urlRedirectReconcileService');
  const reconcile = () => reconciler().periodic();
  const compile = async (): Promise<Compiled> =>
    (await h.container.resolve<{ compile(channelId: string): Promise<Compiled | null> }>('urlRedirectCompileService').compile(web.id))!;
  const source = (): UrlAddressSource => {
    const registry = h.container.resolve<{ registered(): ReadonlyArray<{ source: UrlAddressSource }> }>('urlAddressSourceRegistry');
    const entry = registry.registered().find((candidate) => candidate.source.entityType === ENTITY_TYPE);
    expect(entry, 'the filter_landing_page source is registered').toBeDefined();
    return entry!.source;
  };

  /** The middleware's question for a Polish address: the channel's default language, unprefixed. */
  const pl = (path: string) => ({ rawPath: path, search: '', language: { code: 'pl-PL', logicalPath: path, prefix: '' } });
  const at = (categoryKey: string, landingSlug: string): string => `/c/${categoryKey}/${landingSlug}`;
  const ask = async (path: string) => matchRedirect((await compile()).publicMap, pl(path));
  const automaticFrom = async (path: string) =>
    (
      await sql<Array<{ id: string; target_entity_type: string; target_entity_id: string; status_code: number; applies: string }>>(
        `select id, target_entity_type, target_entity_id, status_code, applies from url_redirect_rules
          where origin = 'automatic' and sales_channel_id = ? and source_path = ?`,
        [web.id, path],
      )
    )[0];

  async function category(name: string): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: CATEGORIES, cookies: ADMIN, payload: { name: { 'pl-PL': name, 'en-US': name }, slug: slug(name) } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    categories.push(id);
    return id;
  }

  async function landing(name: string, categoryId: string, landingSlug = slug(name)): Promise<string> {
    const body: LandingBody = {
      code: slug(name),
      // One value per page: two pages of a category on a channel never share their filters.
      filters: [{ attributeKey: brand, values: [name] }],
      isActive: true,
      position: 0,
      languages: [{ languageCode: 'pl-PL', slug: landingSlug, title: name, heading: name }],
    };
    const res = await h.app.inject({ method: 'POST', url: LANDING, cookies: ADMIN, payload: { ...body, salesChannelId: web.id, categoryId } });
    expect(res.statusCode, res.body).toBe(201);
    const data = (res.json() as { data: { id: string; version: number } }).data;
    pages.set(name, { id: data.id, version: data.version, body });
    return data.id;
  }

  async function update(name: string, change: (body: LandingBody) => LandingBody): Promise<void> {
    const stored = pages.get(name)!;
    const body = change(structuredClone(stored.body));
    const res = await h.app.inject({ method: 'PUT', url: `${LANDING}/${stored.id}`, cookies: ADMIN, payload: { ...body, expectedVersion: stored.version } });
    expect(res.statusCode, res.body).toBe(200);
    pages.set(name, { id: stored.id, version: (res.json() as { data: { version: number } }).data.version, body });
  }

  const renameTo = (landingSlug: string) => (body: LandingBody): LandingBody => ({
    ...body,
    languages: body.languages.map((version) => ({ ...version, slug: landingSlug })),
  });

  let drills: string;

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectReconcileQueue: queue, urlRedirectReconcileKeyPrefix: prefix } });
    for (const channel of [web, other]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, prefix_default_language, active, created_at, updated_at)
         values (?, ?, '{"en-US":"T218 redirects"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
        [channel.id, channel.code],
      );
    }
    const attribute = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: {
        key: brand,
        label: { 'en-US': brand },
        labelDefault: brand,
        type: 'select',
        isSearchable: false,
        isFilterable: true,
        isVariantAxis: false,
        options: PAGE_NAMES.map((value) => ({ value, labelDefault: value, isDefault: false })),
      },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);
    confineReconcile(h, { channelIds: [web.id], ownIds: () => [...categories, ...[...pages.values()].map((entry) => entry.id)] });
    drills = await category('drills');
  });

  beforeEach(() => {
    jobs.length = 0;
  });

  afterAll(async () => {
    if (!h) return;
    const keys = await h.redis.keys(`${prefix}*`);
    if (keys.length > 0) await h.redis.del(keys);
    await sql(`delete from filter_landing_pages where sales_channel_id = ?`, [web.id]);
    await sql(`delete from sales_channel_categories where sales_channel_id in (?, ?)`, [web.id, other.id]);
    for (const id of [...categories].reverse()) await sql(`delete from categories where id = ?`, [id]);
    // The reconcile is confined to the web channel: deleting by channel removes every rule and known row.
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [web.id]);
    await sql(`delete from url_redirect_known_addresses where sales_channel_id = ?`, [web.id]);
    await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [web.id]);
    await sql(`delete from sales_channels where id in (?, ?)`, [web.id, other.id]);
    await teardownBackendServer(h);
  });

  it('a slug change leaves one permanent redirect from the former address to the current one', async () => {
    const id = await landing('renamed', drills);
    await reconcile();
    await update('renamed', renameTo(slug('renamed-new')));
    await reconcile();

    const rule = await automaticFrom(at(slug('drills'), slug('renamed')));
    expect(rule).toMatchObject({ target_entity_type: ENTITY_TYPE, target_entity_id: id, applies: 'if_not_found' });
    expect(await ask(at(slug('drills'), slug('renamed')))).toMatchObject({
      kind: 'redirect',
      status: 308,
      location: at(slug('drills'), slug('renamed-new')),
    });
    // The current address is the landing page's: no rule answers it.
    expect(await ask(at(slug('drills'), slug('renamed-new')))).toBeNull();
  });

  it("a category key change moves every landing page of the category: each former address redirects in one hop", async () => {
    const saws = await category('saws');
    await landing('saws-one', saws);
    await landing('saws-two', saws);
    await reconcile();
    const res = await h.app.inject({ method: 'PATCH', url: `${CATEGORIES}/${saws}`, cookies: ADMIN, payload: { slug: slug('saws-new') } });
    expect(res.statusCode, res.body).toBe(200);
    await reconcile();

    for (const name of ['saws-one', 'saws-two']) {
      expect(await ask(at(slug('saws'), slug(name)))).toMatchObject({ kind: 'redirect', status: 308, location: at(slug('saws-new'), slug(name)) });
      expect(await ask(at(slug('saws-new'), slug(name)))).toBeNull();
    }
  });

  it('a → b → c: both former addresses redirect straight to the current one', async () => {
    await landing('abc', drills, slug('a'));
    await reconcile();
    await update('abc', renameTo(slug('b')));
    await reconcile();
    await update('abc', renameTo(slug('c')));
    await reconcile();

    expect(await ask(at(slug('drills'), slug('a')))).toMatchObject({ status: 308, location: at(slug('drills'), slug('c')) });
    expect(await ask(at(slug('drills'), slug('b')))).toMatchObject({ status: 308, location: at(slug('drills'), slug('c')) });
    expect((await compile()).warnings.map((warning) => warning.code)).not.toContain('dropped_loop');
  });

  it('a slug changed while URL redirects is off leaves no rule once it is back on', async () => {
    await landing('while-off', drills);
    await reconcile();
    await withModuleOff('url_redirects', 'deactivated', async () => {
      await update('while-off', renameTo(slug('while-off-new')));
    });
    await reconcile();

    expect(await automaticFrom(at(slug('drills'), slug('while-off')))).toBeUndefined();
    expect(await ask(at(slug('drills'), slug('while-off')))).toBeNull();
  });

  it('the change event puts the page in the fast path, whose drain records the rule within seconds (SC-005)', async () => {
    const id = await landing('fast', drills);
    await reconcile();
    jobs.length = 0;
    const started = performance.now();
    await update('fast', renameTo(slug('fast-new')));
    await vi.waitFor(() => expect(jobs.filter((job) => job.data.entityType === ENTITY_TYPE)).toHaveLength(1));
    const job = jobs.find((candidate) => candidate.data.entityType === ENTITY_TYPE)!;
    expect(job).toMatchObject({ name: 'drain', options: { delay: 2_000, deduplication: { id: `reconcile:${ENTITY_TYPE}` } } });
    expect(await h.redis.smembers(`${prefix}reconcile-pending:${ENTITY_TYPE}`)).toContain(id);

    await reconciler().drain(ENTITY_TYPE);
    const elapsed = performance.now() - started + job.options.delay!;
    expect(elapsed).toBeLessThan(10_000);
    expect(await ask(at(slug('drills'), slug('fast')))).toMatchObject({ status: 308, location: at(slug('drills'), slug('fast-new')) });
  });

  it('with the change event dropped, the periodic reconcile still records the rule (SC-005)', async () => {
    const id = await landing('dropped', drills);
    await reconcile();
    jobs.length = 0;
    // A save whose event was lost: the version renamed in the module's table, nothing announced.
    await sql(`update filter_landing_page_languages set slug = ? where filter_landing_page_id = ?`, [slug('dropped-new'), id]);
    expect(jobs.filter((job) => job.data.entityType === ENTITY_TYPE)).toEqual([]);
    await reconcile();

    expect(await automaticFrom(at(slug('drills'), slug('dropped')))).toMatchObject({ target_entity_id: id });
    expect(await ask(at(slug('drills'), slug('dropped')))).toMatchObject({ status: 308, location: at(slug('drills'), slug('dropped-new')) });
  });

  it('a deactivated page is not live at its current address, and its former address keeps its rule (FR-032)', async () => {
    const id = await landing('deact', drills, slug('bosch'));
    await reconcile();
    await update('deact', renameTo(slug('wiertarki-bosch')));
    await reconcile();
    const former = at(slug('drills'), slug('bosch'));
    const current = at(slug('drills'), slug('wiertarki-bosch'));
    expect(await ask(former)).toMatchObject({ status: 308, location: current });

    // The operator's rule for retiring the page: only when its address answers "not found".
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: web.id,
        languageCode: 'pl-PL',
        matchType: 'exact',
        source: current,
        applies: 'if_not_found',
        statusCode: 301,
        target: { kind: 'path', path: `/c/${slug('drills')}` },
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const retire = (created.json() as { data: { id: string } }).data.id;
    expect(await source().classifyPaths(web.id, [{ languageCode: 'pl-PL', logicalPath: current }])).toEqual(new Map([[`pl-PL\n${current}`, 'live']]));
    // While the page is served, the rule is compiled away on its account.
    expect((await compile()).warnings).toContainEqual({ ruleId: retire, code: 'shadowed_by_live_page' });
    expect(await ask(current)).toBeNull();

    await update('deact', (body) => ({ ...body, isActive: false }));
    expect((await source().classifyPaths(web.id, [{ languageCode: 'pl-PL', logicalPath: current }])).size).toBe(0);
    await reconcile();

    // The retiring rule is in force: the current address redirects in one hop, as the operator set.
    const compiled = await compile();
    expect(compiled.warnings).not.toContainEqual({ ruleId: retire, code: 'shadowed_by_live_page' });
    expect(matchRedirect(compiled.publicMap, pl(current))).toMatchObject({ kind: 'redirect', status: 301, location: `/c/${slug('drills')}` });
    // The automatic rule from the former address is kept, still pointing at the page.
    const automatic = await automaticFrom(former);
    expect(automatic).toMatchObject({ target_entity_type: ENTITY_TYPE, target_entity_id: id });
    expect(compiled.warnings).toContainEqual({ ruleId: automatic!.id, code: 'target_unavailable' });

    await update('deact', (body) => ({ ...body, isActive: true }));
    await reconcile();
    expect(await ask(former)).toMatchObject({ status: 308, location: current });
    expect(await ask(current)).toBeNull();
  });

  it("a channel's category assignments move its landing pages' addresses within seconds and create no automatic rule (T075a)", async () => {
    const membership = h.container.resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
    const shown = await category('shown');
    const assigned = await landing('assigned', shown);
    const hidden = await landing('hidden', drills);
    // Assigned on the other channel throughout, so taking it off this one never leaves it on no channel.
    await membership.addToChannel(other.id, 'category', shown);
    await reconcile();

    const known = async (id: string) =>
      (
        await sql<Array<{ logical_path: string }>>(
          `select logical_path from url_redirect_known_addresses where entity_type = ? and entity_id = ? and sales_channel_id = ?`,
          [ENTITY_TYPE, id, web.id],
        )
      ).map((row) => row.logical_path);
    const automatic = async () =>
      (await sql<Array<{ id: string }>>(`select id from url_redirect_rules where origin = 'automatic' and sales_channel_id = ? order by id`, [web.id])).map((row) => row.id);
    /** The change's own drain, run as the worker would; never the periodic pass. */
    const drained = async () => {
      await vi.waitFor(() => expect(jobs.filter((job) => job.data.entityType === ENTITY_TYPE)).toHaveLength(1));
      // Issue #2966 — the channels whose assignments changed, not the whole type.
      expect(await h.redis.smembers(`${prefix}reconcile-pending-channels:${ENTITY_TYPE}`)).toContain(web.id);
      expect(await h.redis.smembers(`${prefix}reconcile-pending:${ENTITY_TYPE}`)).not.toContain('*');
      await reconciler().drain(ENTITY_TYPE);
      jobs.length = 0;
    };
    const paths = { assigned: at(slug('shown'), slug('assigned')), hidden: at(slug('drills'), slug('hidden')) };
    expect([await known(assigned), await known(hidden)]).toEqual([[paths.assigned], [paths.hidden]]);
    const before = await automatic();
    jobs.length = 0;

    // The first category assigned hides every other one.
    await membership.addToChannel(web.id, 'category', shown);
    await drained();
    expect((await source().compileAddresses(web.id, [assigned, hidden])).get(assigned)?.paths.get('pl-PL')).toBe(paths.assigned);
    expect((await source().compileAddresses(web.id, [hidden])).size).toBe(0);
    expect((await source().classifyPaths(web.id, [{ languageCode: 'pl-PL', logicalPath: paths.hidden }])).size).toBe(0);
    expect(await automatic()).toEqual(before);
    expect(await ask(paths.hidden)).toBeNull();

    // The last one removed shows them all again, at the same address.
    await membership.removeFromChannel(web.id, 'category', shown);
    await drained();
    expect((await source().classifyPaths(web.id, [{ languageCode: 'pl-PL', logicalPath: paths.hidden }])).size).toBe(1);
    expect(await known(hidden)).toEqual([paths.hidden]);
    expect(await automatic()).toEqual(before);
    expect(await ask(paths.hidden)).toBeNull();

    // A product joining a channel is no category change.
    h.container.resolve<{ emit(event: string, payload: unknown): void }>('eventBus').emit('sales_channels.membership_changed', {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      channelId: web.id,
      entityType: 'product',
      entityId: randomUUID(),
      op: 'add',
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(jobs.filter((job) => job.data.entityType === ENTITY_TYPE)).toEqual([]);
  });
});
