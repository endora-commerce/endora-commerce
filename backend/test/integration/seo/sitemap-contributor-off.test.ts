import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from 'vitest';
import { sitemapManifestResponseSchema, type SitemapManifest } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import { SITEMAP_ORIGIN } from '../../helpers/sitemap.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SitemapBuildService } from '../../../../packages/modules/seo/src/backend/services/sitemap-build.service.js';
import type { SitemapChannels } from '../../../../packages/modules/seo/src/backend/services/sitemap-channels.js';
import { createRedisSitemapMarkStore } from '../../../../packages/modules/seo/src/backend/services/sitemap-dirty.js';
import { createRedisSitemapLeaseStore } from '../../../../packages/modules/seo/src/backend/services/sitemap-lease.js';
import { everyPageIndexable, SitemapPipeline } from '../../../../packages/modules/seo/src/backend/services/sitemap-pipeline.js';
import type { SitemapSourceRegistry } from '../../../../packages/modules/seo/src/backend/services/sitemap-source-registry.js';
import { SitemapWork } from '../../../../packages/modules/seo/src/backend/services/sitemap-work.js';
import { effectiveState } from '../../../src/kernel/lifecycle/effective-state.js';

/**
 * `specs/217-sitemap-index/` T047 (FR-048, FR-071; review B2, S10) — a contributor switched off, gone
 * or silent, with `blog` as the contributor, on a booted backend whose sitemap runs on a real Redis and
 * BullMQ. Off: its files leave the index at once and are kept, by a refresh and by a new generation
 * alike, and nothing is rendered. On again: they are served at once and only its type is rendered.
 * Gone: the next build drops them. Present without a source: a build fails, names it and keeps the
 * served sitemap.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const DIRTY_CHANNELS = 'seo:sitemap:dirty-channels';
const MANIFEST = '/api/v1/storefront/seo/sitemap';
const T0 = new Date('2026-01-01T12:00:00Z');

type FileRow = { type: string; part: number; generation: number; contributor_module_id: string; payload: string; changed: string; version: string };

describe('a sitemap contributor switched off, gone or silent (217 US7)', () => {
  let h: BackendServerHandle;
  let redis: Redis;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `smo-${tag}` };
  const headers = { 'x-sales-channel': channel.code };
  const post = randomUUID();
  const product = randomUUID();
  const slug = `off-post-${tag}`;
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(text, params);

  const manifest = async (): Promise<SitemapManifest> => {
    const res = await h.app.inject({ method: 'GET', url: MANIFEST, headers });
    expect(res.statusCode, res.body).toBe(200);
    return sitemapManifestResponseSchema.parse(res.json()).data;
  };
  const names = async () => (await manifest()).files.map((f) => f.name);
  /** The files of the other types: products, and the categories every channel without an assigned one lists. */
  let others: string[] = [];
  const withBlog = () => ['sitemap-blog-1.xml', ...others];
  const fileStatus = async (name: string) => (await h.app.inject({ method: 'GET', url: `${MANIFEST}/files/${name}`, headers })).statusCode;
  const fileBody = async (name: string) => (await h.app.inject({ method: 'GET', url: `${MANIFEST}/files/${name}`, headers })).body;
  const until = async (question: () => Promise<boolean>, what: string, ms = 40_000) => {
    const deadline = Date.now() + ms;
    while (!(await question())) {
      expect(Date.now(), what).toBeLessThan(deadline);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const state = async () => (await sql<Record<string, unknown>>(`select * from sitemap_channel_state where sales_channel_id = ?`, [channel.id]))[0]!;
  const time = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).getTime();
  const quiet = async () => {
    const s = await state();
    return s['status'] === 'idle' && s['generation_requested_at'] === null && s['refresh_requested_at'] === null && (await redis.sismember(DIRTY_CHANNELS, channel.id)) === 0;
  };
  /** The rows of the served generation. */
  const served = () =>
    sql<FileRow>(
      `select f.type, f.part, f.generation, f.contributor_module_id, f.payload, f.content_changed_at::text as changed, f.xmin::text as version
         from sitemap_file f join sitemap_channel_state s on s.sales_channel_id = f.sales_channel_id and s.served_generation = f.generation
        where f.sales_channel_id = ? order by f.type, f.part`,
      [channel.id],
    );
  const ofType = async (type: string) => (await served()).filter((row) => row.type === type);
  const generation = async () => Number((await state())['served_generation']);
  const rebuild = async (expected: number) => {
    const before = await generation();
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/seo/sitemap/${channel.code}/regenerate`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(expected);
    await until(async () => (await generation()) > before && (await quiet()), 'the rebuild');
  };
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  beforeAll(async () => {
    vi.stubEnv('STOREFRONT_BASE_URL', SITEMAP_ORIGIN);
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    await forget();
    h = await setupBackendServer({ registrations: { seoSitemapRedis: redis } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"217 contributor off"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, created_at, updated_at) values (?, ?, ?, 'simple', 'active', ?, 'public', '[]', ?, ?)`,
      [product, `OFF-${tag}`.toUpperCase(), `off-product-${tag}`, 'Off product', T0, T0],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, product]);
    await sql(
      `insert into blog_posts (id, name, slug, active, status, published_at, content, version, created_at, updated_at)
       values (?, '{"pl-PL":"Wpis"}'::jsonb, ?, true, 'published', ?, '{}'::jsonb, 1, ?, ?)`,
      [post, slug, T0, T0, T0],
    );
    await sql(`insert into blog_post_languages (blog_post_id, language) values (?, 'pl-PL')`, [post]);
    await sql(`insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug) values (?, ?, ?)`, [post, channel.id, slug]);
  }, 180_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (h) {
      for (const table of ['blog_post_languages', 'blog_post_sales_channels']) await sql(`delete from ${table} where blog_post_id = ?`, [post]);
      await sql(`delete from blog_posts where id = ?`, [post]);
      await teardownBackendServer(h);
    }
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

  it('builds the blog type beside the others', async () => {
    await until(async () => (await manifest()).state === 'ready' && (await quiet()), 'the first build');
    others = (await names()).filter((name) => !name.startsWith('sitemap-blog-'));
    expect(others).toContain('sitemap-products-1.xml');
    expect(await names()).toEqual(withBlog());
    expect(await fileBody('sitemap-blog-1.xml')).toContain(`<loc>${SITEMAP_ORIGIN}/blog/${slug}</loc>`);
    expect((await ofType('blog')).map((row) => row.contributor_module_id)).toEqual(['blog']);
  }, 60_000);

  it('withholds the blog files while it is off and keeps them through a refresh and a rebuild; on again, renders the blog alone', async () => {
    const before = await served();
    const productsBefore = await manifest();
    let rebuilt: FileRow[] = [];

    await withModuleOff('blog', 'deactivated', async () => {
      // At once, with nothing built or rendered.
      expect(await names()).toEqual(others);
      expect((await manifest()).files).toEqual(productsBefore.files.filter((f) => f.type !== 'blog'));
      expect(await fileStatus('sitemap-blog-1.xml')).toBe(404);
      await pause(3_000);
      expect(await quiet()).toBe(true);
      expect(await served()).toEqual(before);

      // A refresh leaves them alone.
      const reconciledAt = time((await state())['last_reconciled_at']);
      await (h.container.resolve('seoSitemapWork') as SitemapWork).requestRefresh([channel.id]);
      await until(async () => time((await state())['last_reconciled_at']) > reconciledAt && (await quiet()), 'the refresh');
      expect(await ofType('blog')).toEqual(before.filter((row) => row.type === 'blog'));

      // A new generation carries them forward, byte for byte.
      await rebuild(202);
      rebuilt = await served();
      const blog = rebuilt.filter((row) => row.type === 'blog');
      expect(blog.map((row) => row.generation)).toEqual([before[0]!.generation + 1]);
      expect(blog.map((row) => [row.contributor_module_id, row.payload, row.changed])).toEqual(
        before.filter((row) => row.type === 'blog').map((row) => [row.contributor_module_id, row.payload, row.changed]),
      );
      expect(await names()).toEqual(others);

      // What the blog shows changes while it is off.
      await sql(`update blog_posts set slug = ?, updated_at = now() where id = ?`, [`${slug}-new`, post]);
      await sql(`update blog_post_sales_channels set slug = ? where blog_post_id = ?`, [`${slug}-new`, post]);
    });

    // On again: served at once, then only the blog type is rendered.
    expect(await names()).toEqual(withBlog());
    const marked = new Set<string>();
    await until(async () => {
      for (const type of await redis.smembers(`seo:sitemap:dirty-types:${channel.id}`)) marked.add(type);
      return (await fileBody('sitemap-blog-1.xml')).includes(`/blog/${slug}-new</loc>`);
    }, 'the blog rendered anew');
    expect([...marked]).toEqual(['blog']);
    await until(quiet, 'the render settled');
    const after = await served();
    expect(after.filter((row) => row.type !== 'blog')).toEqual(rebuilt.filter((row) => row.type !== 'blog'));
    expect(after.filter((row) => row.type === 'blog').map((row) => row.version)).not.toEqual(rebuilt.filter((row) => row.type === 'blog').map((row) => row.version));
  }, 120_000);

  it('drops the blog files at the next build once the blog is gone from the deployment', async () => {
    await withModuleOff('blog', 'platform-unavailable', async () => {
      expect(effectiveState.presence('blog')?.platformAvailable ?? false).toBe(false);
      await rebuild(202);
      expect((await served()).map((row) => row.type)).not.toContain('blog');
      expect(await names()).toEqual(others);
    });
    // Back in the deployment, its type has no file and is built whole.
    await until(async () => (await names()).includes('sitemap-blog-1.xml') && (await quiet()), 'the blog built again');
  }, 120_000);

  it('fails a build, naming the blog, when the blog is on and its source is missing, and keeps the served files', async () => {
    const registry = h.container.resolve('seoSitemapSourceRegistry') as SitemapSourceRegistry;
    expect(registry.get('blog')?.contributorModuleId).toBe('blog');
    const error = vi.fn<PlatformLogger['error']>();
    const log = { info: vi.fn(), warn: vi.fn(), error, debug: vi.fn(), child: () => log } as unknown as PlatformLogger & { error: Mock };
    const emFactory = () => h.em().fork();
    const work = new SitemapWork({
      emFactory,
      channels: h.container.resolve('seoSitemapChannels') as SitemapChannels,
      build: new SitemapBuildService({
        emFactory,
        // The deployment's sources, without the blog's.
        registry: { all: () => registry.all().filter((source) => source.type !== 'blog'), get: (type) => (type === 'blog' ? undefined : registry.get(type)) },
        pipeline: new SitemapPipeline({ redirectFilter: async (_channel, entries) => [...entries], indexability: everyPageIndexable, log }),
        presenceOf: (moduleId) => (effectiveState.isPresent(moduleId) ? 'present' : effectiveState.presence(moduleId)?.platformAvailable ? 'off' : 'absent'),
        log,
      }),
      lease: createRedisSitemapLeaseStore(redis),
      marks: createRedisSitemapMarkStore(redis),
      wake: () => undefined,
      log,
    });

    let files: FileRow[] = [];
    let before = 0;
    // The deployment's own worker shares the lease; should it take the request first, ask again.
    let result = 'leased_elsewhere';
    for (let attempt = 0; attempt < 3 && result === 'leased_elsewhere'; attempt += 1) {
      await until(quiet, 'a quiet channel');
      files = await served();
      before = await generation();
      await work.requestGeneration(channel.id);
      result = await work.runChannel(channel.id);
    }
    expect(result).toBe('failed');
    expect(await state()).toMatchObject({ served_generation: before, last_failure_code: 'source_missing', last_failure_type: 'blog', last_failure_module: 'blog' });
    expect(String((await state())['last_error'])).toMatch(/blog/);
    expect(error.mock.calls.some(([fields]) => (fields as Record<string, unknown>)['event'] === 'seo.sitemap.build_failed')).toBe(true);
    expect(await served()).toEqual(files);
    expect(await names()).toEqual(withBlog());
  }, 120_000);
});
