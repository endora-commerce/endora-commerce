import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  sitemapChannelFilesResponseSchema,
  sitemapChannelListResponseSchema,
  sitemapChannelStatusSchema,
  type SitemapChannelStatus,
} from '@endora-commerce/contracts';
import { SITEMAP_ORIGIN } from '../../helpers/sitemap.js';
import { seedProductScopesAdmins } from '../../helpers/product-scopes-admins.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import type { SitemapBuildService } from '../../../../packages/modules/seo/src/backend/services/sitemap-build.service.js';
import { takeSitemapToken } from '../../../../packages/modules/seo/src/backend/services/sitemap-fence.js';
import type { SitemapWork } from '../../../../packages/modules/seo/src/backend/services/sitemap-work.js';

/**
 * `specs/217-sitemap-index/` T061 — the admin routes of the sitemap card (`contracts/admin-api.md`
 * §1 – §5). The harness has no queue; where an answer depends on one, the serve service is handed a
 * work loop that says it has one, so nothing is built by the request.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const READER = { b2b_session: 'stub-product-scopes-reader-session' };
const RETAIL = 'pl_retail';
const BASE = '/api/v1/admin/seo/sitemap';
const HOUR = 3_600_000;

type ServeInternals = { deps: { work: unknown; isPresent: (id: string) => boolean }; now: () => number };

describe('the sitemap admin API (217)', () => {
  let h: BackendServerHandle;
  let serve: ServeInternals;
  let realWork: SitemapWork;
  const channels: string[] = [];

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().fork().getConnection().execute(text, params)) as T[];
  const admin = (method: 'GET' | 'POST', path: string, cookies = ADMIN) => h.app.inject({ method, url: `${BASE}${path}`, cookies });
  const status = async (code: string): Promise<SitemapChannelStatus> => {
    const res = await admin('GET', `/${code}/status`);
    expect(res.statusCode, res.body).toBe(200);
    return sitemapChannelStatusSchema.parse((res.json() as { data: unknown }).data);
  };
  const list = async (): Promise<SitemapChannelStatus[]> => {
    const res = await admin('GET', '');
    expect(res.statusCode, res.body).toBe(200);
    return sitemapChannelListResponseSchema.parse(res.json()).data;
  };
  const files = async (code: string) => {
    const res = await admin('GET', `/${code}/files`);
    expect(res.statusCode, res.body).toBe(200);
    return sitemapChannelFilesResponseSchema.parse(res.json()).data;
  };
  /** A channel of its own, open and active, so no other case's state or throttle reaches it. */
  const newChannel = async (): Promise<{ id: string; code: string }> => {
    const id = randomUUID();
    const code = `sma-${id.slice(0, 8)}`;
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"217 admin"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [id, code],
    );
    channels.push(id);
    await h.salesChannels.cache.invalidateAll();
    return { id, code };
  };
  /** The serve service as a worker composition sees it: requests are rows, and no request builds. */
  const withQueue = async <T>(run: () => Promise<T>): Promise<T> => {
    serve.deps.work = {
      queued: true,
      requestGeneration: (id: string) => realWork.requestGeneration(id),
      requestFirstBuild: (id: string) => realWork.requestFirstBuild(id),
      ensureFresh: () => Promise.resolve(),
    };
    try {
      return await run();
    } finally {
      serve.deps.work = realWork;
    }
  };
  const stateOf = async (id: string) =>
    (await sql<Record<string, string | number | null>>(
      `select status, served_generation, generation_requested_at::text as requested, pass_started_at::text as started,
              generation_requested_at > pass_started_at as after_start
         from sitemap_channel_state where sales_channel_id = ?`,
      [id],
    ))[0]!;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedProductScopesAdmins(h);
    serve = h.container.resolve('seoSitemapServe') as unknown as ServeInternals;
    realWork = h.container.resolve('seoSitemapWork') as SitemapWork;
  });
  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });
  beforeEach(() => {
    vi.stubEnv('STOREFRONT_BASE_URL', SITEMAP_ORIGIN);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    serve.deps.work = realWork;
    for (const id of channels.splice(0)) await sql(`delete from sales_channels where id = ?`, [id]);
    await h.salesChannels.cache.invalidateAll();
  });

  it('gives each active channel its state, why it advertises no sitemap, its files and the channels on its host', async () => {
    expect((await admin('POST', `/${RETAIL}/regenerate`)).statusCode).toBe(200);
    const rows = await list();
    const row = rows.find((candidate) => candidate.salesChannelCode === RETAIL)!;
    expect(row).toMatchObject({ state: 'built', advertised: 'yes', indexUrl: `${SITEMAP_ORIGIN}/sitemap.xml`, failureCode: null, missingSource: null, lastError: null });
    expect(row.fileCount).toBe((await files(RETAIL)).filter((file) => file.urlCount > 0).length);
    // Every channel is at the one address of the deployment, so each names all the others.
    expect([...row.sharedHostWith].sort()).toEqual(rows.map((other) => other.salesChannelCode).filter((code) => code !== RETAIL).sort());

    vi.stubEnv('STOREFRONT_BASE_URL', '');
    const unset = (await list()).find((candidate) => candidate.salesChannelCode === RETAIL)!;
    expect(unset).toMatchObject({ advertised: 'origin_unconfigured', storefrontUrlSource: 'fallback', sharedHostWith: [] });
    expect(unset.hostCheck.configuredHost).toBeNull();
  });

  it('says a killed build was interrupted once the next holder has recovered it', async () => {
    const { id, code } = await newChannel();
    await sql(`insert into sitemap_channel_state (sales_channel_id, status, building_generation, generation_seq, build_token) values (?, 'building', 1, 1, ?)`, [id, randomUUID()]);
    expect((await status(code)).state).toBe('building');
    const build = h.container.resolve('seoSitemapBuild') as SitemapBuildService;
    const token = randomUUID();
    const passStart = await takeSitemapToken(h.em().fork(), id, token);
    await build.recover({ channelId: id, token, passStart: passStart!, isLeaseLost: () => false });
    const row = await status(code);
    expect(row).toMatchObject({ state: 'failed', failureCode: 'interrupted', lastError: 'interrupted', missingSource: null, servedGeneratedAt: null, servedAgeSeconds: null });
    expect(row.lastFailedAt).not.toBeNull();
  });

  it('names the missing source after a source_missing failure, and the served sitemap’s age at the time of the answer', async () => {
    const { id, code } = await newChannel();
    expect((await admin('POST', `/${code}/regenerate`)).statusCode).toBe(200);
    const built = await status(code);
    expect(built).toMatchObject({ state: 'built', failureCode: null, missingSource: null });
    expect(built.servedGeneratedAt).toBe(built.generatedAt);
    await sql(
      `update sitemap_channel_state set status = 'failed', last_failed_at = now(), last_failure_code = 'source_missing',
              last_failure_type = 'widgets', last_failure_module = 'widget_shop', last_error = 'no source' where sales_channel_id = ?`,
      [id],
    );
    const now = serve.now;
    serve.now = () => Date.parse(built.servedGeneratedAt!) + 2 * HOUR + 5_000;
    try {
      expect(await status(code)).toMatchObject({
        state: 'failed',
        failureCode: 'source_missing',
        missingSource: { type: 'widgets', contributorModuleId: 'widget_shop' },
        servedGeneratedAt: built.servedGeneratedAt,
        servedAgeSeconds: 2 * 3_600 + 5,
      });
    } finally {
      serve.now = now;
    }
  });

  it('reports a host mismatch until a match follows it and none is seen for an hour, then the match, then nothing checked', async () => {
    const { id, code } = await newChannel();
    const ask = (host: string) =>
      h.app.inject({ method: 'GET', url: '/api/v1/storefront/seo/sitemap', headers: { 'x-sales-channel': code, 'x-sitemap-request-host': host } });
    expect((await status(code)).hostCheck).toEqual({ state: 'unchecked', configuredHost: 'test.local', seenHost: null, lastMismatchAt: null, lastMatchAt: null });

    expect((await ask('internal:3000')).statusCode).toBe(200);
    const mismatch = (await status(code)).hostCheck;
    expect(mismatch).toMatchObject({ state: 'mismatch', configuredHost: 'test.local', seenHost: 'internal:3000', lastMatchAt: null });
    expect(Date.now() - Date.parse(mismatch.lastMismatchAt!)).toBeLessThan(60_000);
    // The host configured at the time is kept beside the mismatch.
    const [recorded] = await sql<{ mismatch_configured_host: string | null }>(
      `select mismatch_configured_host from sitemap_channel_host_check where sales_channel_id = ?`,
      [id],
    );
    expect(recorded?.mismatch_configured_host).toBe('test.local');

    // A matching request does not hide a mismatch of the last hour.
    expect((await ask('test.local')).statusCode).toBe(200);
    expect((await status(code)).hostCheck).toMatchObject({ state: 'mismatch', seenHost: 'internal:3000' });

    // The mismatch is now an hour and a second old, and the match is recent and later.
    await sql(
      `update sitemap_channel_host_check set mismatch_at = mismatch_at - interval '1 hour 1 second', match_at = now() where sales_channel_id = ?`,
      [id],
    );
    const ok = (await status(code)).hostCheck;
    expect(ok).toMatchObject({ state: 'ok', configuredHost: 'test.local', seenHost: 'internal:3000' });
    expect(ok.lastMatchAt).not.toBeNull();

    // A fresh mismatch recorded while another host was configured is not reported against this one.
    await sql(`update sitemap_channel_host_check set mismatch_at = now(), mismatch_configured_host = 'old.local' where sales_channel_id = ?`, [id]);
    expect((await status(code)).hostCheck.state).toBe('ok');

    // A day later no request has reported its host.
    const now = serve.now;
    serve.now = () => Date.parse(ok.lastMatchAt!) + 24 * HOUR + 1_000;
    try {
      expect((await status(code)).hostCheck.state).toBe('unchecked');
    } finally {
      serve.now = now;
    }
  });

  it('lists the served files with their module, and a switched-off module’s files as withheld', async () => {
    expect((await admin('POST', `/${RETAIL}/regenerate`)).statusCode).toBe(200);
    const row = await status(RETAIL);
    const served = await files(RETAIL);
    expect(served.map((file) => file.name)).toEqual(served.map((file) => `sitemap-${file.type}-${file.part}.xml`));
    expect(served.map((file) => file.name)).toEqual(expect.arrayContaining(['sitemap-categories-1.xml', 'sitemap-products-1.xml']));
    expect(served.every((file) => !file.withheld && file.urlCount > 0)).toBe(true);
    expect(served.find((file) => file.type === 'products')?.contributorModuleId).toBe('catalog');
    expect(served.reduce((sum, file) => sum + file.urlCount, 0)).toBe(row.urlCount);
    expect(served.reduce((sum, file) => sum + file.byteSize, 0)).toBe(row.byteSize);
    expect(served).toHaveLength(row.fileCount);

    const isPresent = serve.deps.isPresent;
    serve.deps.isPresent = (moduleId) => moduleId !== 'catalog' && isPresent(moduleId);
    try {
      const withheld = await files(RETAIL);
      expect(withheld.map((file) => file.name)).toEqual(served.map((file) => file.name));
      for (const file of withheld) expect(file.withheld, file.name).toBe(file.contributorModuleId === 'catalog');
    } finally {
      serve.deps.isPresent = isPresent;
    }
    expect((await admin('GET', '/no-such-channel/files')).statusCode).toBe(404);
  });

  it('answers a rebuild at once: queued, the same while it waits, and a request a running build leaves for after it', async () => {
    const { id, code } = await newChannel();
    await withQueue(async () => {
      const first = await admin('POST', `/${code}/regenerate`);
      expect(first.statusCode, first.body).toBe(202);
      expect((first.json() as { data: unknown }).data).toMatchObject({ salesChannelCode: code, state: 'queued' });
      const asked = await stateOf(id);
      const second = await admin('POST', `/${code}/regenerate`);
      expect(second.statusCode).toBe(202);
      expect((second.json() as { data: unknown }).data).toMatchObject({ state: 'queued' });
      expect(await stateOf(id)).toEqual(asked);

      // A build starts and takes the request: one made now is for after it.
      const token = randomUUID();
      const passStart = await takeSitemapToken(h.em().fork(), id, token);
      await sql(`update sitemap_channel_state set status = 'building', building_generation = 1 where sales_channel_id = ?`, [id]);
      const during = await admin('POST', `/${code}/regenerate`);
      expect(during.statusCode).toBe(202);
      expect((during.json() as { data: unknown }).data).toMatchObject({ state: 'building' });
      expect(await stateOf(id)).toMatchObject({ status: 'building', after_start: true });

      // The running pass ends and clears what was asked up to its start; this request stays.
      const build = h.container.resolve('seoSitemapBuild') as SitemapBuildService;
      await build.finishUnadvertised({ channelId: id, token, passStart: passStart!, isLeaseLost: () => false });
      expect(await stateOf(id)).toMatchObject({ status: 'queued', served_generation: null });
      expect((await status(code)).state).toBe('queued');
    });
    expect(await realWork.runChannel(id)).toBe('built');
    expect(await stateOf(id)).toMatchObject({ status: 'idle', requested: null });
    expect((await status(code)).state).toBe('built');
  });

  it('refuses a rebuild of a channel that lists no sitemap, and asks for nothing', async () => {
    const refused = async (code: string, advertised: string): Promise<void> => {
      const res = await admin('POST', `/${code}/regenerate`);
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: { code: string; details?: unknown } }).error).toMatchObject({
        code: 'SITEMAP_NOT_ADVERTISED',
        details: { advertised },
      });
    };
    const closed = await newChannel();
    await sql(`update sales_channels set anonymous_access = false where id = ?`, [closed.id]);
    await h.salesChannels.cache.invalidateAll();
    await refused(closed.code, 'closed');
    await withQueue(() => refused(closed.code, 'closed'));
    expect(await stateOf(closed.id)).toBeUndefined();

    vi.stubEnv('STOREFRONT_BASE_URL', '');
    const unset = await newChannel();
    await refused(unset.code, 'origin_unconfigured');
    expect(await stateOf(unset.id)).toBeUndefined();
  });

  it('previews the index or one file, and says when there is nothing built yet', async () => {
    expect((await admin('POST', `/${RETAIL}/regenerate`)).statusCode).toBe(200);
    const [file] = await files(RETAIL);
    const one = await admin('GET', `/${RETAIL}/xml?file=${file!.name}`);
    expect(one.statusCode, one.body).toBe(200);
    expect(one.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(one.headers['cache-control']).toBe('no-store');
    expect(one.headers['content-disposition']).toBe('inline');
    expect(one.body).toContain('<urlset');
    expect(one.body.match(/<url>/g)).toHaveLength(file!.urlCount);
    expect((await admin('GET', `/${RETAIL}/xml?file=${file!.name}&download=1`)).headers['content-disposition']).toBe(
      `attachment; filename="${RETAIL}-${file!.name}"`,
    );
    const index = await admin('GET', `/${RETAIL}/xml`);
    expect(index.body).toContain('<sitemapindex');
    for (const name of ['sitemap-products-9999.xml', 'sitemap-pages.xml', '..%2Fx', 'robots.txt']) {
      expect((await admin('GET', `/${RETAIL}/xml?file=${name}`)).statusCode, name).toBe(404);
    }

    const { code } = await newChannel();
    await withQueue(async () => {
      for (const query of ['', '?file=sitemap-products-1.xml']) {
        const res = await admin('GET', `/${code}/xml${query}`);
        expect(res.statusCode, query).toBe(409);
        expect((res.json() as { error: { code: string } }).error.code).toBe('SITEMAP_NOT_BUILT');
      }
    });
    expect((await admin('GET', '/no-such-channel/xml?file=sitemap-products-1.xml')).statusCode).toBe(404);
  });

  it('is closed to an administrator without catalog:write, and to nobody signed in', async () => {
    const routes = [
      ['GET', ''],
      ['GET', `/${RETAIL}/status`],
      ['GET', `/${RETAIL}/files`],
      ['GET', `/${RETAIL}/xml`],
      ['GET', `/${RETAIL}/xml?file=sitemap-products-1.xml`],
      ['POST', `/${RETAIL}/regenerate`],
    ] as const;
    for (const [method, path] of routes) {
      expect((await admin(method, path, READER)).statusCode, `${method} ${path}`).toBe(403);
      expect((await h.app.inject({ method, url: `${BASE}${path}` })).statusCode, `${method} ${path}`).toBe(401);
    }
  });
});
