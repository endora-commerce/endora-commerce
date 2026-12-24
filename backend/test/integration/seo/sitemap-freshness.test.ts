import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sitemapManifestResponseSchema, type CatalogBulkImportPort, type SitemapManifest, type SitemapSource } from '@endora-commerce/contracts';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SITEMAP_ORIGIN } from '../../helpers/sitemap.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/217-sitemap-index/` T038 (User Story 3) — the sitemap follows its sources, on the queue it
 * runs on in production: a booted backend whose sitemap builder has a real Redis and BullMQ, and
 * changes made the way they are made there. Nothing here runs a pass by hand; each case makes its
 * change and waits for the files to show it.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const DIRTY_CHANNELS = 'seo:sitemap:dirty-channels';
const MANIFEST = '/api/v1/storefront/seo/sitemap';
const T0 = new Date('2026-01-01T12:00:00Z');
/** Two languages, so a products file holds four products. */
const TARGET_URLS = 8;
const PRODUCTS = 12;
const BURST = [0, 6, 7, 8, 9, 10, 11];

describe('the sitemap follows its sources (217 US3)', () => {
  let h: BackendServerHandle;
  let redis: Redis;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `smf-${tag}` };
  const headers = { 'x-sales-channel': channel.code };
  // Ascending, so that part 1 holds the first four, and so on.
  const ids = Array.from({ length: PRODUCTS }, (_, i) => `00000000-0000-4000-8000-${tag}${String(i).padStart(4, '0')}`);
  const key = (i: number) => `fresh-${i}-${tag}`;
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(text, params);

  const manifest = async (): Promise<SitemapManifest> => {
    const res = await h.app.inject({ method: 'GET', url: MANIFEST, headers });
    expect(res.statusCode, res.body).toBe(200);
    return sitemapManifestResponseSchema.parse(res.json()).data;
  };
  const file = async (name: string) => {
    const res = await h.app.inject({ method: 'GET', url: `${MANIFEST}/files/${name}`, headers });
    expect(res.statusCode, name).toBe(200);
    return res.body;
  };
  const listed = async (): Promise<string> => (await Promise.all((await manifest()).files.map((f) => file(f.name)))).join('\n');
  const lists = (path: string) => async () => (await listed()).includes(`<loc>${SITEMAP_ORIGIN}${path}</loc>`);
  const not = (question: () => Promise<boolean>) => async () => !(await question());
  /** A wake runs two seconds after the change and a tick every ten. */
  const until = async (question: () => Promise<boolean>, what: string, ms = 40_000) => {
    const deadline = Date.now() + ms;
    while (!(await question())) {
      expect(Date.now(), what).toBeLessThan(deadline);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const state = async () => (await sql<Record<string, string | number | null>>(`select * from sitemap_channel_state where sales_channel_id = ?`, [channel.id]))[0]!;
  const quiet = async () => {
    const s = await state();
    return s['status'] === 'idle' && s['generation_requested_at'] === null && s['refresh_requested_at'] === null && (await redis.sismember(DIRTY_CHANNELS, channel.id)) === 0;
  };
  const versions = () => sql(`select type, part, generation, xmin::text as version from sitemap_file where sales_channel_id = ? order by 1, 2, 3`, [channel.id]);
  const rename = async (i: number, to: string) => {
    const res = await h.app.inject({ method: 'PUT', url: `/api/v1/admin/catalog/products/${ids[i]}/url-keys`, cookies: ADMIN, payload: { globalKey: to } });
    expect(res.statusCode, res.body).toBe(200);
  };
  const rebuild = async () => {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/seo/sitemap/${channel.code}/regenerate`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(202);
  };
  const generation = async () => Number((await state())['served_generation']);
  const products = () => (h.container.resolve('seoSitemapSourceRegistry') as { get(type: string): SitemapSource }).get('products');

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_BASE_URL', SITEMAP_ORIGIN);
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    await forget();
    h = await setupBackendServer({ registrations: { seoSitemapRedis: redis, sitemapOptions: { targetUrls: TARGET_URLS } } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"217 freshness"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    for (const [i, id] of ids.entries()) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, created_at, updated_at) values (?, ?, ?, 'simple', 'active', ?, 'public', '[]', ?, ?)`,
        [id, key(i).toUpperCase(), key(i), key(i), T0, T0],
      );
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, id]);
    }
  }, 180_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (h) await teardownBackendServer(h);
    if (redis) {
      await forget();
      await redis.quit();
    }
  });

  /** This run's database is its own; what is left in it is this file's or a killed run's. */
  async function forget(): Promise<void> {
    const queue = new Queue('seo.sitemap', { connection: redis });
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    const keys = await redis.keys('seo:sitemap:*');
    if (keys.length > 0) await redis.del(...keys);
  }

  it('answers "pending" for a channel that was never built, and builds it', async () => {
    expect(await manifest()).toMatchObject({ state: 'pending', files: [] });
    await until(async () => (await manifest()).state === 'ready', 'the first build');
    expect((await manifest()).files.filter((f) => f.name.startsWith('sitemap-products-')).map((f) => f.urlCount)).toEqual([8, 8, 8]);
    // FR-043: a page's `lastmod` is its own modification time, never the build's.
    expect(await file('sitemap-products-1.xml')).toContain(`<loc>${SITEMAP_ORIGIN}/p/${key(0)}</loc>`);
    expect(new Set((await file('sitemap-products-1.xml')).match(/<lastmod>[^<]+/g))).toEqual(new Set(['<lastmod>2026-01-01T12:00:00Z']));
  }, 60_000);

  it('shows a new URL key after the next pass, and moves the lastmod of that file alone', async () => {
    await until(quiet, 'the first build to settle');
    const before = await manifest();
    await rename(5, `moved-${tag}`);
    await until(lists(`/p/moved-${tag}`), 'the new address');
    expect(await listed()).not.toContain(`/p/${key(5)}<`);
    expect(await listed()).toContain(`/en/p/moved-${tag}<`);
    const after = await manifest();
    const moved = after.files.filter((f, i) => f.lastModified !== before.files[i]?.lastModified).map((f) => f.name);
    expect(moved).toEqual(['sitemap-products-2.xml']);
    expect(await generation()).toBe(1);
  }, 60_000);

  it('shows a new CMS page, and the two pages a changed home page moves', async () => {
    const setHome = (slug: string) => h.settings.adminService.setValueForSubset('homepage_cms_page_slug', [channel.code], slug, null, { kind: 'system', id: null } as never);
    for (const slug of [`first-${tag}`, `second-${tag}`]) {
      const res = await h.app.inject({
        method: 'POST', url: '/api/v1/admin/cms/pages', cookies: ADMIN,
        payload: { name: slug, slug, active: true, description: null, salesChannelIds: [channel.id], languages: ['pl-PL', 'en-US'] },
      });
      expect(res.statusCode, res.body).toBe(201);
      const content = { languages: { 'pl-PL': { content: [], root: {} }, 'en-US': { content: [], root: {} } } };
      await sql(`update cms_pages set status = 'published', content = ?::jsonb where slug = ?`, [JSON.stringify(content), slug]);
    }
    await setHome(`first-${tag}`);
    await until(lists(`/second-${tag}`), 'the page that is not home');
    expect(await listed()).not.toContain(`/first-${tag}<`);
    await setHome(`second-${tag}`);
    await until(lists(`/first-${tag}`), 'the former home page');
    expect(await listed()).not.toContain(`/second-${tag}<`);
  }, 120_000);

  it('follows categories, and the channel that goes from showing every one to showing its own', async () => {
    const create = async (url: string, payload: object) => {
      const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
      expect(res.statusCode, res.body).toBeLessThan(300);
      return (res.json() as { data: { id: string } }).data.id;
    };
    const category = await create('/api/v1/admin/catalog/categories', { name: { 'en-US': `Tools ${tag}` }, slug: `tools-${tag}` });
    await until(lists(`/c/tools-${tag}`), 'the new category');
    // The first assignment on a channel hides every other category; its removal shows them again (#2680).
    await create('/api/v1/admin/catalog/categories', { name: { 'en-US': `Garden ${tag}` }, slug: `garden-${tag}` });
    await until(lists(`/c/garden-${tag}`), 'the second category');
    const membership = h.salesChannels.membershipService;
    await withSystemScope('217 test', () => membership.addToChannel(channel.id, 'category', category));
    await until(not(lists(`/c/garden-${tag}`)), 'the unassigned category to leave');
    expect(await listed()).toContain(`/c/tools-${tag}<`);
    await withSystemScope('217 test', () => membership.removeFromChannel(channel.id, 'category', category));
    await until(lists(`/c/garden-${tag}`), 'every category to come back');
  }, 180_000);

  it('shows what a bulk import wrote, which announces no event per row', async () => {
    const port = h.container.resolve<CatalogBulkImportPort>('catalogBulkImportPort');
    const report = await withSystemScope('217 test', () => port.importCategories([{ slug: `import-${tag}`, parentSlug: null, sortOrder: 0, name: { 'en-US': 'Imported' } }]));
    expect(report).toMatchObject({ imported: 1, errors: [] });
    await until(lists(`/c/import-${tag}`), 'the imported category');
  }, 60_000);

  it('serves the index and every file while a build runs, and loses no change made meanwhile', async () => {
    await until(quiet, 'earlier work to settle');
    const from = await generation();
    const source = products();
    const list = source.list.bind(source);
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const reading = new Promise<void>((resolve) => (entered = resolve));
    const spy = vi.spyOn(source, 'list').mockImplementationOnce(async (...args) => {
      const page = await list(...args);
      entered();
      await held;
      return page;
    });
    try {
      await rebuild();
      await reading;
      expect((await state())['status']).toBe('building');
      const during = await manifest();
      expect(during.state).toBe('ready');
      expect(await listed()).toContain(`/p/${key(0)}<`);
      // Every product changes after the build read it, in a burst; and a rebuild is asked for.
      // Fifty writes over seven products, the last of each being the one to be seen.
      for (let n = 49; n >= 0; n -= 1) await rename(BURST[n % BURST.length]!, n < BURST.length ? `burst-${BURST[n]}-${tag}` : `early-${n}-${tag}`);
      await rebuild();
    } finally {
      release();
      spy.mockRestore();
    }
    for (const i of BURST) await until(lists(`/p/burst-${i}-${tag}`), `change ${i}`);
    await until(quiet, 'the passes to end');
    expect(await generation(), 'the rebuild asked for during a build is another one').toBeGreaterThanOrEqual(from + 2);
  }, 120_000);

  it('honours a rebuild after one that succeeded, and after one that failed', async () => {
    let served = await generation();
    await rebuild();
    await until(async () => (await generation()) === served + 1, 'a rebuild after a success');
    await until(quiet, 'it to end');
    served = await generation();
    const spy = vi.spyOn(products(), 'list').mockRejectedValue(new Error('217: the source is down'));
    try {
      await rebuild();
      await until(async () => (await state())['status'] === 'failed', 'the failure');
      expect((await manifest()).state).toBe('ready');
      expect(await listed()).toContain(`/p/burst-0-${tag}<`);
    } finally {
      spy.mockRestore();
    }
    await rebuild();
    await until(async () => (await state())['status'] === 'idle', 'a rebuild after a failure');
    expect(await generation()).toBeGreaterThan(served);
    expect(await state()).toMatchObject({ last_failure_code: null });
  }, 120_000);

  it('recovers a build whose process died', async () => {
    await until(quiet, 'earlier work to settle');
    const served = await generation();
    const next = served + 1;
    await sql(
      `insert into sitemap_file (id, sales_channel_id, generation, type, contributor_module_id, part, first_key, url_count, byte_size, content_hash, content_changed_at, rendered_at, payload)
       values (gen_random_uuid(), ?, ?, 'products', 'catalog', 1, '', 1, 9, ?, now(), now(), '<orphan/>')`,
      [channel.id, next, 'a'.repeat(64)],
    );
    await sql(`update sitemap_channel_state set status = 'building', building_generation = ?, generation_requested_at = now() where sales_channel_id = ?`, [next, channel.id]);
    await until(async () => (await generation()) > served && (await quiet()), 'the interrupted build to be made again');
    expect(await sql(`select 1 from sitemap_file where sales_channel_id = ? and payload = '<orphan/>'`, [channel.id])).toEqual([]);
  }, 60_000);

  it('repairs a dropped mark at the 6-hour refresh, and writes nothing when there is nothing to repair', async () => {
    await until(quiet, 'earlier work to settle');
    const due = () => sql(`update sitemap_channel_state set last_reconciled_at = now() - interval '7 hours' where sales_channel_id = ?`, [channel.id]);
    const reconciled = async () => Number((await sql<{ age: string }>(`select extract(epoch from now() - last_reconciled_at) as age from sitemap_channel_state where sales_channel_id = ?`, [channel.id]))[0]!.age) < 3_600;
    // Written past every event, as a lost mark would leave it.
    await sql(`update products set slug = ? where id = ?`, [`silent-${tag}`, ids[3]]);
    await due();
    await until(lists(`/p/silent-${tag}`), 'the missed change');
    await until(quiet, 'the refresh to end');
    const before = await versions();
    await due();
    await until(reconciled, 'a second refresh');
    await until(quiet, 'it to end');
    expect(await versions()).toEqual(before);
  }, 120_000);

  it('leaves out an address a rule redirects, and lists it again while URL redirects is off', async () => {
    const res = await h.app.inject({
      method: 'POST', url: '/api/v1/admin/url-redirects/rules', cookies: ADMIN,
      payload: { salesChannelId: channel.id, languageCode: null, matchType: 'exact', source: `/p/${key(2)}`, target: { kind: 'path', path: `/landing-${tag}` }, confirmShadowing: true },
    });
    expect(res.statusCode, res.body).toBe(201);
    await until(not(lists(`/p/${key(2)}`)), 'the redirected address to leave');
    await withModuleOff('url_redirects', 'deactivated', () => until(lists(`/p/${key(2)}`), 'the address to come back'));
    await until(not(lists(`/p/${key(2)}`)), 'the rule to apply again');
  }, 150_000);

  it('hears nothing while seo is off, and catches up once it is back', async () => {
    await until(quiet, 'earlier work to settle');
    await withModuleOff('seo', 'deactivated', async () => {
      await rename(1, `away-${tag}`);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(await redis.smembers(DIRTY_CHANNELS)).toEqual([]);
      expect(await quiet()).toBe(true);
    });
    await until(lists(`/p/away-${tag}`), 'what changed meanwhile');
  }, 90_000);
});
