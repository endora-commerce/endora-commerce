// perf-weight: heavy — seeding 510 000 products with a main image each, then three passes over 1 500 000 addresses, 13 minutes in all.
import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { getHeapStatistics, setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SITEMAP_ORIGIN } from '../../helpers/sitemap.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/217-sitemap-index/` T039 — the sitemap at the size it is specified for (SC-001 – SC-004,
 * SC-009, FR-067): 500 000 products in three languages on channel A and 10 000 on channel B, built
 * by the queued worker of a booted backend, with the crawler's reads measured in the same process
 * while it builds.
 *
 * Opt-in: `PERF_RUN=true pnpm --filter backend run test:perf`.
 *
 *   PERF_SITEMAP_PRODUCTS  — channel A's products (default 500 000)
 *   PERF_SITEMAP_OTHER     — channel B's (default 10 000)
 *   PERF_SITEMAP_BUDGET_MS — wall-clock budget of a full build (default 600 000)
 *   PERF_SITEMAP_LIVE_MB   — peak growth of live memory during a build (default 256)
 *   PERF_SITEMAP_COLLECT   — 'false': no forced collection; the process limit is asserted instead
 *   PERF_SITEMAP_PROCESS_MB — peak growth of the process without forced collections (default 512)
 *
 * SC-002 has two memory limits, so it takes two runs:
 *
 * 1. As above: what a build holds on to, measured after a forced collection each second, as
 *    `product_feeds`' benchmark does. The growth of the process is printed and not asserted.
 * 2. `NODE_OPTIONS=--max-old-space-size=1024 PERF_SITEMAP_COLLECT=false`: the growth of the process
 *    with its heap limited to 1 GB. Most of it is garbage V8 has not collected yet, and how much of
 *    that it keeps depends on the heap limit, so this run fails when the heap is not limited.
 */
const PRODUCTS = Number(process.env['PERF_SITEMAP_PRODUCTS'] ?? '500000');
const OTHER = Number(process.env['PERF_SITEMAP_OTHER'] ?? '10000');
const BUDGET_MS = Number(process.env['PERF_SITEMAP_BUDGET_MS'] ?? String(10 * 60_000));
const LIVE_MB = Number(process.env['PERF_SITEMAP_LIVE_MB'] ?? '256');
const PROCESS_MB = Number(process.env['PERF_SITEMAP_PROCESS_MB'] ?? '512');
/** `--max-old-space-size=1024` and V8's young generation (1 072 MB on Node 22). */
const LIMITED_HEAP_MB = 1_100;
const COLLECT = process.env['PERF_SITEMAP_COLLECT'] !== 'false';
const VISIBLE_MS = 2 * 60_000;
const MANIFEST = '/api/v1/storefront/seo/sitemap';
const ADMIN = { b2b_session: 'stub-admin-session' };
const MB = 1024 * 1024;
const LANGUAGES = ['', '/en', '/de'];

const p95 = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1]!;
const report = (line: string) => {
  // eslint-disable-next-line no-console
  console.log(`[perf/sitemap] ${line}`);
};

describe.skipIf(process.env['PERF_RUN'] !== 'true')('the sitemap of a 500 000-product channel', () => {
  let h: BackendServerHandle;
  let redis: Redis;
  const a = { id: randomUUID(), code: 'perf-sitemap-a' };
  const b = { id: randomUUID(), code: 'perf-sitemap-b' };
  const idOf = (channel: 'a' | 'b', i: number) => `${channel === 'a' ? 'a0000000' : 'b0000000'}-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(text, params);
  const get = (channel: { code: string }, path: string) => h.app.inject({ method: 'GET', url: `${MANIFEST}${path}`, headers: { 'x-sales-channel': channel.code } });
  const state = async (channel: { id: string }) => (await sql<Record<string, string | number | null>>(`select * from sitemap_channel_state where sales_channel_id = ?`, [channel.id]))[0];
  const idle = async (channel: { id: string }) => {
    const s = await state(channel);
    return s?.['status'] === 'idle' && s['served_generation'] !== null && s['generation_requested_at'] === null && s['refresh_requested_at'] === null;
  };
  const versions = (channel: { id: string }) =>
    sql<{ part: number; version: string; hash: string }>(`select part, xmin::text as version, content_hash as hash from sitemap_file where sales_channel_id = ? and type = 'products' order by generation, part`, [channel.id]);
  const until = async (question: () => Promise<boolean>, ms: number, what: string, every = 100) => {
    const start = performance.now();
    while (!(await question())) {
      expect(performance.now() - start, what).toBeLessThan(ms);
      await new Promise((resolve) => setTimeout(resolve, every));
    }
    return performance.now() - start;
  };
  const rename = async (id: string, key: string) => {
    const res = await h.app.inject({ method: 'PUT', url: `/api/v1/admin/catalog/products/${id}/url-keys`, cookies: ADMIN, payload: { globalKey: key } });
    expect(res.statusCode, res.body).toBe(200);
  };
  const rebuild = async (channel: { code: string }) => {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/seo/sitemap/${channel.code}/regenerate`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(202);
  };
  const lists = (channel: { id: string }, path: string) => async () =>
    (
      await sql(
        `select 1 from sitemap_file f join sitemap_channel_state s on s.sales_channel_id = f.sales_channel_id and s.served_generation = f.generation
          where f.sales_channel_id = ? and f.type = 'products' and strpos(f.payload, ?) > 0 limit 1`,
        [channel.id, `<loc>${SITEMAP_ORIGIN}${path}</loc>`],
      )
    ).length > 0;

  /** The peaks while `run` lasts, over what the process held before. The time includes the collections. */
  async function peakMemory<T>(run: () => Promise<T>): Promise<{ result: T; liveMb: number; rssMb: number }> {
    setFlagsFromString('--expose-gc');
    const collect = runInNewContext('gc') as () => void;
    const live = () => {
      if (COLLECT) collect();
      const { heapUsed, external } = process.memoryUsage();
      return heapUsed + external;
    };
    const before = { live: live(), rss: process.memoryUsage().rss };
    const peak = { ...before };
    const probe = setInterval(() => {
      peak.rss = Math.max(peak.rss, process.memoryUsage().rss);
      peak.live = Math.max(peak.live, live());
    }, 1_000);
    try {
      return { result: await run(), liveMb: (peak.live - before.live) / MB, rssMb: (peak.rss - before.rss) / MB };
    } finally {
      clearInterval(probe);
    }
  }

  async function seed(channel: { id: string; code: string }, name: 'a' | 'b', count: number): Promise<void> {
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"217 perf"}'::jsonb, 'pl-PL', '["pl-PL","en-US","de-DE"]'::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    const id = (prefix: string) => `('${prefix}' || '-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid`;
    const product = id(name === 'a' ? 'a0000000' : 'b0000000');
    const asset = id(name === 'a' ? 'a1000000' : 'b1000000');
    const item = id(name === 'a' ? 'a2000000' : 'b2000000');
    const series = `from generate_series(1, ${count}) as i`;
    await sql(`insert into products (id, sku, slug, type, status, visibility, name, attribute_values, allowed_organization_ids, created_at, updated_at)
      select ${product}, 'PERF-${name}-' || i, 'perf-sitemap-product-${name}-' || i, 'simple', 'active', 'public', 'Perf product ' || i, '{}'::jsonb, '[]'::jsonb, now(), now() ${series}`);
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) select '${channel.id}', ${product} ${series}`);
    await sql(`insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
      select ${asset}, 'image', 'p.jpg', 'image/jpeg', 1, 'https://cdn.example.com/catalog/products/${name}/' || i || '.jpg', now(), now() ${series}`);
    await sql(`insert into gallery_items (id, product_id, asset_id, position, created_at, updated_at) select ${item}, ${product}, ${asset}, 0, now(), now() ${series}`);
    await sql(`insert into gallery_item_labels (gallery_item_id, product_id, label) select ${item}, ${product}, 'base_image' ${series}`);
  }

  async function forget(): Promise<void> {
    const queue = new Queue('seo.sitemap', { connection: redis });
    await queue.obliterate({ force: true }).catch(() => undefined);
    await queue.close();
    const keys = await redis.keys('seo:sitemap:*');
    if (keys.length > 0) await redis.del(...keys);
  }

  beforeAll(async () => {
    if (!COLLECT) {
      expect(getHeapStatistics().heap_size_limit / MB, 'run it with NODE_OPTIONS=--max-old-space-size=1024').toBeLessThan(LIMITED_HEAP_MB);
    }
    vi.stubEnv('STOREFRONT_BASE_URL', SITEMAP_ORIGIN);
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
    await forget();
    h = await setupBackendServer({ registrations: { seoSitemapRedis: redis } });
    const start = performance.now();
    await seed(a, 'a', PRODUCTS);
    await seed(b, 'b', OTHER);
    for (const table of ['products', 'sales_channel_products', 'assets', 'gallery_items', 'gallery_item_labels']) await sql(`analyze ${table}`);
    report(`seeded ${PRODUCTS} + ${OTHER} products in ${((performance.now() - start) / 1000).toFixed(0)}s`);
  }, 30 * 60_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    // The products go with this run's own database.
    if (h) await teardownBackendServer(h);
    if (redis) {
      await forget();
      await redis.quit();
    }
  }, 15 * 60_000);

  it('builds it in ten minutes within its memory, every address once, no file over a limit (SC-001, SC-002)', async () => {
    const { result: ms, liveMb, rssMb } = await peakMemory(async () => {
      await rebuild(a);
      return until(() => idle(a), BUDGET_MS + 60_000, 'the first build', 500);
    });
    const [size] = await sql<{ files: string; urls: string; max_urls: number; max_bytes: number; raw: string }>(
      `select count(*) as files, sum(url_count) as urls, max(url_count) as max_urls, max(byte_size) as max_bytes, sum(byte_size) as raw
         from sitemap_file where sales_channel_id = ? and type = 'products'`,
      [a.id],
    );
    const [disk] = await sql<{ bytes: string }>(`select pg_total_relation_size('sitemap_file') as bytes`);
    report(
      `first build ${(ms / 1000).toFixed(1)}s, ${COLLECT ? 'live' : 'heap'} memory +${liveMb.toFixed(0)}MB, process +${rssMb.toFixed(0)}MB, ${size!.files} files, ${size!.urls} addresses, ` +
        `${(Number(size!.raw) / MB).toFixed(0)}MB of XML, largest file ${(size!.max_bytes / MB).toFixed(1)}MB, table ${(Number(disk!.bytes) / MB).toFixed(0)}MB`,
    );
    expect(size!.max_urls).toBeLessThanOrEqual(50_000);
    expect(size!.max_bytes).toBeLessThanOrEqual(50 * MB);
    // Counted in the files themselves, a file at a time.
    const seen = new Uint8Array(PRODUCTS + 1);
    let strangers = 0;
    for (const { part } of await versions(a)) {
      const { body } = await get(a, `/files/sitemap-products-${part}.xml`);
      for (const [, language = '', n] of body.matchAll(/<loc>http:\/\/test\.local(\/[a-z]{2})?\/p\/perf-sitemap-product-a-(\d+)<\/loc>/g)) {
        const bit = 1 << LANGUAGES.indexOf(language);
        if ((seen[Number(n)]! & bit) !== 0) strangers += 1;
        seen[Number(n)]! |= bit;
      }
    }
    expect(strangers, 'an address listed twice').toBe(0);
    expect(seen.subarray(1).every((bits) => bits === 0b111), 'every product in every language').toBe(true);
    expect(Number(size!.urls)).toBe(PRODUCTS * 3);
    expect(ms).toBeLessThan(BUDGET_MS);
    if (COLLECT) expect(liveMb).toBeLessThan(LIVE_MB);
    else expect(rssMb).toBeLessThan(PROCESS_MB);
  }, 20 * 60_000);

  it('shows one change within two minutes, writing one file (SC-003)', async () => {
    const before = new Map((await versions(a)).map((v) => [v.part, v.version]));
    await rename(idOf('a', Math.ceil(PRODUCTS / 2)), 'perf-sitemap-changed');
    const ms = await until(lists(a, '/p/perf-sitemap-changed'), VISIBLE_MS, 'the change', 500);
    const written = (await versions(a)).filter((v) => before.get(v.part) !== v.version);
    report(`one change visible after ${(ms / 1000).toFixed(1)}s, ${written.length} file(s) written`);
    expect(written).toHaveLength(1);
  }, 5 * 60_000);

  it('writes nothing when nothing changed (SC-009)', async () => {
    const before = await versions(a);
    await sql(`update sitemap_channel_state set refresh_requested_at = now() where sales_channel_id = ?`, [a.id]);
    const { result: ms, liveMb } = await peakMemory(() => until(() => idle(a), BUDGET_MS, 'the refresh', 500));
    report(`refresh over unchanged data ${(ms / 1000).toFixed(1)}s, live memory +${liveMb.toFixed(0)}MB, nothing written`);
    expect(await versions(a)).toEqual(before);
  }, 20 * 60_000);

  it('serves crawlers and keeps another channel fresh while it builds anew (SC-004, FR-067)', async () => {
    await rebuild(b);
    await until(() => idle(b), 5 * 60_000, "channel B's build", 500);
    const served = Number((await state(a))!['served_generation']);
    const parts = (await versions(a)).length;
    await rebuild(a);
    await until(async () => (await state(a))!['status'] === 'building', 60_000, 'the build to start');
    const index: number[] = [];
    const files: number[] = [];
    let changeSeen: number | null = null;
    let peakDisk = 0;
    const changedAt = performance.now();
    await rename(idOf('b', 7), 'perf-sitemap-other');
    const startedAt = performance.now();
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    for (let n = 0; Number((await state(a))!['served_generation']) === served; n += 1) {
      const t0 = performance.now();
      expect((await get(a, '')).statusCode).toBe(200);
      const t1 = performance.now();
      expect((await get(a, `/files/sitemap-products-${(n % parts) + 1}.xml`)).statusCode).toBe(200);
      files.push(performance.now() - t1);
      index.push(t1 - t0);
      if (changeSeen === null && (await lists(b, '/p/perf-sitemap-other')())) changeSeen = performance.now() - changedAt;
      if (n % 20 === 0) peakDisk = Math.max(peakDisk, Number((await sql<{ bytes: string }>(`select pg_total_relation_size('sitemap_file') as bytes`))[0]!.bytes));
      expect(performance.now() - startedAt).toBeLessThan(BUDGET_MS);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    loop.disable();
    report(
      `during a rebuild of ${((performance.now() - startedAt) / 1000).toFixed(1)}s: index p95 ${p95(index).toFixed(0)}ms, file p95 ${p95(files).toFixed(0)}ms ` +
        `(${index.length} samples), event loop p99 ${(loop.percentile(99) / 1e6).toFixed(0)}ms, max ${(loop.max / 1e6).toFixed(0)}ms, channel B's change after ${changeSeen === null ? 'the build' : `${(changeSeen / 1000).toFixed(1)}s`}, table peak ${(peakDisk / MB).toFixed(0)}MB`,
    );
    expect(changeSeen, "channel B's change, while channel A builds").not.toBeNull();
    expect(changeSeen!).toBeLessThan(VISIBLE_MS);
    expect(p95(index)).toBeLessThan(100);
    expect(p95(files)).toBeLessThan(500);
  }, 20 * 60_000);
});
