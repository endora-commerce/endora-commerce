import { randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createSitemapChangeRelay, type SitemapEntity, type SitemapSource } from '@endora-commerce/contracts';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SitemapBuildService } from '../../../../packages/modules/seo/src/backend/services/sitemap-build.service.js';
import { createRedisSitemapMarkStore, type SitemapMarkStore } from '../../../../packages/modules/seo/src/backend/services/sitemap-dirty.js';
import { SitemapChannels } from '../../../../packages/modules/seo/src/backend/services/sitemap-channels.js';
import {
  SitemapLeaseLostError,
  fencedStateUpdate,
  fencedWrite,
  takeSitemapToken,
} from '../../../../packages/modules/seo/src/backend/services/sitemap-fence.js';
import { createRedisSitemapLeaseStore, type SitemapLeaseStore } from '../../../../packages/modules/seo/src/backend/services/sitemap-lease.js';
import { createSitemapIndexability } from '../../../../packages/modules/seo/src/backend/services/sitemap-indexability.js';
import { SitemapPipeline, type SitemapIndexability } from '../../../../packages/modules/seo/src/backend/services/sitemap-pipeline.js';
import { createSitemapRedirectFilter } from '../../../../packages/modules/seo/src/backend/services/sitemap-redirect-filter.js';
import { SitemapServeService } from '../../../../packages/modules/seo/src/backend/services/sitemap-serve.service.js';
import { SitemapSourceRegistry } from '../../../../packages/modules/seo/src/backend/services/sitemap-source-registry.js';
import { SitemapWork, type SitemapWorkDeps } from '../../../../packages/modules/seo/src/backend/services/sitemap-work.js';
import { createSitemapQueue, createSitemapWake, startSitemapWorker } from '../../../../packages/modules/seo/src/backend/workers/sitemap-worker.js';

/**
 * `specs/217-sitemap-index/` T017, T017b, T019a, T020, T021 — the builder and its work loop over a real
 * PostgreSQL, with fixture sources: a generation is served whole or not at all, a refresh writes only
 * what changed, a module that is off keeps its files, and a holder that lost the channel writes nothing.
 */

type Presence = 'present' | 'off' | 'absent';
const DAY = new Date('2026-01-02T03:04:05Z');
const ORIGIN = 'https://shop.test';

describe('the sitemap builder and its work loop (217)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let presence: Record<string, Presence>;
  let registry: SitemapSourceRegistry;
  let redirected: Set<string>;
  let redirectCalls: string[][];
  let redirectsUnreadable: boolean;
  let log: { info: Mock<PlatformLogger['info']>; warn: Mock<PlatformLogger['warn']>; error: Mock<PlatformLogger['error']> };
  let settings: Record<string, unknown>;
  /** Step 4 of the pipeline; drops every address naming `unlisted` unless a case says otherwise. */
  let indexability: SitemapIndexability;
  const channels: string[] = [];

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];
  const state = async (id = channelId) => (await sql<Record<string, never>>(`select * from sitemap_channel_state where sales_channel_id = ?`, [id]))[0] as unknown as Record<string, any>;
  const files = (id = channelId) =>
    sql<Record<string, any>>(
      `select f.*, f.content_changed_at::text as changed, f.xmin::text as version from sitemap_file f
         join sitemap_channel_state s on s.sales_channel_id = f.sales_channel_id and s.served_generation = f.generation
        where f.sales_channel_id = ? order by type, part`,
      [id],
    );
  const locs = async () => (await files()).flatMap((f) => [...String(f['payload']).matchAll(/<loc>https:\/\/shop\.test([^<]*)<\/loc>/g)].map((m) => m[1]!));

  const entity = (key: string, over: Partial<SitemapEntity> = {}): SitemapEntity => ({
    key,
    entityId: key,
    entries: [
      { languageCode: 'pl-PL', path: `/w/${key}`, logicalPath: `/w/${key}`, lastModified: DAY },
      { languageCode: 'en-US', path: `/en/w/${key}`, logicalPath: `/w/${key}`, lastModified: DAY },
    ],
    xDefaultPath: `/w/${key}`,
    ...over,
  });
  /** A source over a mutable list, which filters nothing: the pipeline must. */
  const source = (type: string, contributorModuleId: string, entities: SitemapEntity[], onList?: () => Promise<void>): SitemapSource => ({
    ...createSitemapChangeRelay(),
    type,
    contributorModuleId,
    async list(_channel, range, limit) {
      await onList?.();
      const all = [...entities].sort((a, b) => (a.key < b.key ? -1 : 1));
      const rows = all.filter((e) => (range.after === null || e.key > range.after) && (range.before === null || e.key < range.before)).slice(0, limit);
      return { entities: rows, next: rows.length < limit ? null : rows[rows.length - 1]!.key };
    },
  });
  const isPresent = (id: string) => (presence[id] ?? 'absent') === 'present';
  const newRegistry = () => new SitemapSourceRegistry({ isPresent, onChange: () => undefined, log });

  const make = (over: Partial<SitemapWorkDeps> = {}, target = 4, reg = registry, maxBytes?: number) => {
    const emFactory = () => h.em().fork();
    const pipeline = new SitemapPipeline({
      redirectFilter: createSitemapRedirectFilter({
        isPresent: () => isPresent('url_redirects'),
        redirects: {
          redirectSources: async (_channel, items) => {
            if (redirectsUnreadable) throw new Error('select secret from url_redirect_rules');
            redirectCalls.push(items.map((item) => item.rawPath));
            return items.map((item) => redirected.has(item.rawPath));
          },
        },
      }),
      indexability: (part) => indexability(part),
      log,
    });
    const build = new SitemapBuildService({ emFactory, registry: reg, pipeline, presenceOf: (id) => presence[id] ?? 'absent', log, targetUrls: target, pageSize: 3, ...(maxBytes === undefined ? {} : { maxBytes }) });
    const read = async (code: string) => {
      const value = settings[code];
      if (value instanceof Error) throw value;
      return value as never;
    };
    const sitemapChannels = new SitemapChannels({
      emFactory,
      address: {
        resolve: async () =>
          settings['origin'] === null ? { url: 'http://localhost:3000', source: 'fallback' as const } : { url: String(settings['origin']), source: 'setting' as const },
      },
      settings: { get: read },
      log,
    });
    return { build, pipeline, channels: sitemapChannels, work: new SitemapWork({ emFactory, channels: sitemapChannels, build, lease: null, marks: null, staleAfterMs: 0, log, wake: () => undefined, ...over }) };
  };

  const newChannel = async (): Promise<string> => {
    const id = randomUUID();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"217 build"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [id, `smb-${id.slice(0, 8)}`],
    );
    channels.push(id);
    return id;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });
  beforeEach(async () => {
    channelId = await newChannel();
    presence = { widgets: 'present', gadgets: 'present' };
    log = { info: vi.fn<PlatformLogger['info']>(), warn: vi.fn<PlatformLogger['warn']>(), error: vi.fn<PlatformLogger['error']>() };
    registry = newRegistry();
    redirected = new Set();
    redirectCalls = [];
    redirectsUnreadable = false;
    presence['url_redirects'] = 'present';
    settings = { origin: ORIGIN, 'seo.default_robots': 'INDEX, FOLLOW' };
    indexability = async ({ entities }) => new Set(entities.flatMap((e) => e.entries).filter((e) => e.path.includes('unlisted')));
  });
  afterEach(async () => {
    for (const id of channels.splice(0)) await sql(`delete from sales_channels where id = ?`, [id]);
  });

  describe('a new generation', () => {
    it('cuts parts at the target, keeps an entity in one file, and serves them all at once', async () => {
      registry.register(source('widgets', 'widgets', ['a', 'b', 'c', 'd', 'e'].map((k) => entity(k))));
      registry.register(source('empty', 'gadgets', []));
      const { work } = make();
      expect(await work.runChannel(channelId)).toBe('built');
      const rows = await files();
      expect(rows.map((r) => [r['type'], r['part'], r['first_key'], r['url_count'], r['contributor_module_id']])).toEqual([
        ['widgets', 1, '', 4, 'widgets'],
        ['widgets', 2, 'c', 4, 'widgets'],
        ['widgets', 3, 'e', 2, 'widgets'],
      ]);
      expect(await state()).toMatchObject({ served_generation: 1, generation_seq: 1, building_generation: null, status: 'idle', origin: ORIGIN, origin_source: 'setting' });
      expect((await state())['scope_signature']).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0]!['payload']).toContain('<lastmod>2026-01-02T03:04:05Z</lastmod>');
    });

    it('retires the previous generation for 300 s and changes no file time over unchanged data', async () => {
      registry.register(source('widgets', 'widgets', ['a', 'b', 'c'].map((k) => entity(k))));
      const { work } = make();
      await work.runChannel(channelId);
      const before = await files();
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('built');
      const s = await state();
      expect(s).toMatchObject({ served_generation: 2, retired_generation: 1 });
      expect((new Date(s['retired_until']).getTime() - new Date(s['last_built_at']).getTime()) / 1000).toBe(300);
      const after = await files();
      expect(after.map((r) => [r['payload'], r['changed']])).toEqual(before.map((r) => [r['payload'], r['changed']]));
      // Its rows go with the first holder after it expires.
      await sql(`update sitemap_channel_state set retired_until = now() - interval '1 second' where sales_channel_id = ?`, [channelId]);
      await work.runChannel(channelId);
      expect((await sql(`select distinct generation from sitemap_file where sales_channel_id = ?`, [channelId])).map((r) => r['generation'])).toEqual([2]);
    });

    it('keeps serving the previous one when a build fails, and records why', async () => {
      const list = [entity('a')];
      let broken = false;
      registry.register(source('widgets', 'widgets', list, async () => {
        if (broken) throw new Error('select secret from table');
      }));
      const { work } = make();
      await work.runChannel(channelId);
      broken = true;
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('failed');
      const s = await state();
      expect(s).toMatchObject({ served_generation: 1, building_generation: null, status: 'failed', last_failure_code: 'error' });
      expect(s['last_error']).not.toContain('secret');
      expect(await sql(`select 1 from sitemap_file where sales_channel_id = ? and generation = 2`, [channelId])).toEqual([]);
      broken = false;
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('built');
      expect(await state()).toMatchObject({ served_generation: 3, status: 'idle', last_failure_code: null, last_error: null });
    });
  });

  describe('redirect rules that cannot be read', () => {
    const PAGES = ['/', '/kontakt'];
    const serving = (made: ReturnType<typeof make>) =>
      new SitemapServeService({ emFactory: () => h.em().fork(), channels: made.channels, build: made.build, work: made.work, isPresent, log });
    const waited = () => sql(`update sitemap_channel_state set last_failed_at = now() - interval '6 minutes', generation_requested_at = generation_requested_at - interval '6 minutes' where sales_channel_id = ?`, [channelId]);

    it('fails the build under its own code, keeps the previous sitemap in the index, and recovers by itself', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const made = make();
      await made.work.runChannel(channelId);
      const read = () => serving(made).manifest(channelId, { paths: PAGES, requestHost: undefined });
      const before = await read();
      expect(before).toMatchObject({ state: 'ready', pagesUrlCount: 4 });

      redirectsUnreadable = true;
      await made.work.requestGeneration(channelId);
      expect(await made.work.runChannel(channelId)).toBe('failed');
      expect(await state()).toMatchObject({ served_generation: 1, status: 'failed', last_failure_code: 'redirects_unreadable' });
      expect((await state())['last_error']).not.toContain('secret');
      // The index still names the stored files, and the pages file it cannot count.
      const during = await read();
      expect(during).toMatchObject({ state: 'ready', files: before.files, pagesUrlCount: PAGES.length });
      await expect(serving(made).pages(channelId, PAGES)).rejects.toThrow();

      redirectsUnreadable = false;
      expect(await made.work.dueChannels()).not.toContain(channelId);
      await waited();
      expect(await made.work.dueChannels()).toContain(channelId);
      expect(await made.work.runChannel(channelId)).toBe('built');
      expect(await state()).toMatchObject({ status: 'idle', last_failure_code: null, last_error: null });
    });

    it('answers a channel that never had a sitemap as never built, not with an empty one', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const made = make();
      redirectsUnreadable = true;
      expect(await made.work.runChannel(channelId)).toBe('failed');
      expect(await files()).toEqual([]);
      expect(await serving(made).manifest(channelId, { paths: PAGES, requestHost: undefined })).toMatchObject({ state: 'pending', files: [] });
      expect(await serving(made).index(channelId)).toEqual({ state: 'pending' });
    });

    it('builds with every address when URL redirects is off: there are no rules to read', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      presence['url_redirects'] = 'off';
      redirectsUnreadable = true;
      const made = make();
      expect(await made.work.runChannel(channelId)).toBe('built');
      expect(await locs()).toEqual(['/w/a', '/en/w/a']);
      expect(await serving(made).manifest(channelId, { paths: PAGES, requestHost: undefined })).toMatchObject({ state: 'ready', pagesUrlCount: 4 });
    });
  });

  describe('a type whose module is off, gone or silent', () => {
    const build = async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      registry.register(source('gadgets', 'gadgets', [entity('g')]));
      const made = make();
      await made.work.runChannel(channelId);
      return made;
    };

    it('carries the files of a switched-off module forward, byte for byte', async () => {
      const { work } = await build();
      const before = (await files()).find((r) => r['type'] === 'gadgets')!;
      presence['gadgets'] = 'off';
      await work.requestGeneration(channelId);
      await work.runChannel(channelId);
      const after = (await files()).find((r) => r['type'] === 'gadgets')!;
      expect(after['generation']).toBe(2);
      expect([after['payload'], after['changed']]).toEqual([before['payload'], before['changed']]);
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect((await files()).map((r) => r['type'])).toEqual(['gadgets', 'widgets']);
    });

    it('drops them instead when the addresses changed, and renders the type whole once it is back', async () => {
      const { work } = await build();
      presence['gadgets'] = 'off';
      settings['origin'] = 'https://shop.test:8443';
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('built');
      expect((await files()).map((r) => r['type'])).toEqual(['widgets']);
      presence['gadgets'] = 'present';
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect((await files()).map((r) => [r['type'], r['part']])).toEqual([['gadgets', 1], ['widgets', 1]]);
    });

    it('drops the files of a module that is gone, in a generation and in a refresh', async () => {
      const { work } = await build();
      presence['gadgets'] = 'absent';
      await work.requestRefresh([channelId]);
      await work.runChannel(channelId);
      expect((await files()).map((r) => r['type'])).toEqual(['widgets']);
    });

    it('fails, naming the type and the module, when a present module registered no source for it', async () => {
      await build();
      const silent = newRegistry();
      silent.register(source('widgets', 'widgets', [entity('a')]));
      silent.register(source('widgets', 'gadgets', [entity('g')])); // refused: a duplicate
      log.error.mockClear();
      const { work } = make({}, 4, silent);
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('failed');
      expect(await state()).toMatchObject({ served_generation: 1, last_failure_code: 'source_missing', last_failure_type: 'gadgets', last_failure_module: 'gadgets' });
      expect((await state())['last_error']).toMatch(/gadgets/);
      const failures = log.error.mock.calls.filter(([fields]) => (fields as Record<string, unknown>)['event'] === 'seo.sitemap.build_failed');
      expect(failures).toHaveLength(1);
      expect(failures[0]![0]).toMatchObject({ salesChannelId: channelId, type: 'gadgets', contributorModuleId: 'gadgets' });
      expect((await files()).map((r) => r['type'])).toEqual(['gadgets', 'widgets']);
    });
  });

  describe('an in-place refresh', () => {
    it('writes nothing over unchanged data, and one part when one entity changed', async () => {
      const list = ['a', 'b', 'c', 'd', 'e'].map((k) => entity(k));
      registry.register(source('widgets', 'widgets', list));
      const { work } = make();
      await work.runChannel(channelId);
      const before = await files();
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect((await files()).map((r) => r['version'])).toEqual(before.map((r) => r['version']));

      list[2] = entity('c', { xDefaultPath: null });
      list.push(entity('cc'));
      list.splice(0, 1);
      await work.requestRefresh([channelId]);
      await work.runChannel(channelId);
      const after = await files();
      expect(after.map((r) => [r['part'], r['url_count']])).toEqual([[1, 2], [2, 6], [3, 2]]);
      expect(after[2]!['version']).toBe(before[2]!['version']);
      expect(after[1]!['changed']).not.toBe(before[1]!['changed']);
      expect(await locs()).toEqual(expect.arrayContaining(['/w/cc', '/en/w/cc']));
      expect(await locs()).not.toContain('/w/a');
    });

    it('rebuilds instead when a part outgrew twice the target, or the parts became too small', async () => {
      const list = ['a', 'c', 'e'].map((k) => entity(k));
      registry.register(source('widgets', 'widgets', list));
      const { work } = make();
      await work.runChannel(channelId);
      list.push(...['a1', 'a2', 'a3', 'a4'].map((k) => entity(k)));
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('built');
      expect((await files()).map((r) => r['url_count'])).toEqual([4, 4, 4, 2]);

      list.splice(0, list.length, entity('a'));
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('built');
      expect((await files()).map((r) => r['url_count'])).toEqual([2]);

      list.splice(0);
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect((await files()).map((r) => r['url_count'])).toEqual([0]);
    });

    it('keeps the range of a part the filters emptied, so the next refresh still fits every part', async () => {
      const list = Array.from({ length: 20 }, (_, i) => entity(String(i).padStart(2, '0')));
      for (const { key } of list.slice(2, 18)) redirected.add(`/w/${key}`).add(`/en/w/${key}`);
      registry.register(source('widgets', 'widgets', list));
      const { work } = make();
      await work.runChannel(channelId);
      expect((await files()).map((r) => r['url_count'])).toEqual([4, 0, 0, 0, 0, 0, 0, 0, 0, 4]);
      const before = await files();
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect(await files()).toEqual(before);
    });

    it('deletes an expired retired generation without waiting for the next pass', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const { work } = make();
      const generations = () => sql(`select distinct generation from sitemap_file where sales_channel_id = ? order by 1`, [channelId]);
      await work.runChannel(channelId);
      await work.requestGeneration(channelId);
      await work.runChannel(channelId);
      expect(await generations()).toHaveLength(2);
      expect((await work.dueChannels()).includes(channelId)).toBe(false);
      await sql(`update sitemap_channel_state set retired_until = now() - interval '1 second' where sales_channel_id = ?`, [channelId]);
      expect((await work.dueChannels()).includes(channelId)).toBe(true);
      await work.runChannel(channelId);
      expect(await generations()).toEqual([{ generation: 2 }]);
      expect(await state()).toMatchObject({ retired_generation: null, retired_until: null });
      expect((await work.dueChannels()).includes(channelId)).toBe(false);
    });
  });

  describe('the pipeline, for every type and for the fixed pages alike', () => {
    it('asks once per part, drops redirected and unlisted addresses, and never points an alternate at one', async () => {
      redirected.add('/en/w/a');
      redirected.add('/w/b');
      registry.register(source('widgets', 'widgets', [entity('a'), entity('b'), entity('unlisted')]));
      registry.register(source('gadgets', 'gadgets', [entity('g')]));
      const { work } = make({}, 10);
      await work.runChannel(channelId);
      expect(await locs()).toEqual(['/w/g', '/en/w/g', '/w/a', '/en/w/b']);
      expect(redirectCalls).toEqual([
        ['/w/g', '/en/w/g'],
        ['/w/a', '/en/w/a', '/w/b', '/en/w/b', '/w/unlisted', '/en/w/unlisted'],
      ]);
      const widgets = (await files()).find((r) => r['type'] === 'widgets')!['payload'];
      expect(widgets).not.toContain('hreflang');
    });

    it('drops the excluded versions of a source that does nothing about directives (220 PR-5, FR-028)', async () => {
      // The fixture source filters nothing and knows nothing of directives; it only says whose pages it lists.
      registry.register({ ...source('widgets', 'widgets', [entity('a'), entity('b'), entity('c')]), seoEntityType: 'product' });
      registry.register(source('gadgets', 'gadgets', [entity('a-gadget')]));
      const asked: string[][] = [];
      indexability = createSitemapIndexability({
        excludedVersions: async (_type, ids) => {
          asked.push([...ids]);
          return new Map([['a', ['en-US']], ['b', ['pl-PL', 'en-US']], ['a-gadget', ['pl-PL', 'en-US']]].filter(([entityId]) => ids.includes(entityId as string)) as [string, string[]][]);
        },
      });
      const { work } = make({}, 10);
      await work.runChannel(channelId);
      // `gadgets` has no SEO entity type: listed whole, and never asked about.
      expect(await locs()).toEqual(['/w/a-gadget', '/en/w/a-gadget', '/w/a', '/w/c', '/en/w/c']);
      expect(asked).toEqual([['a', 'b', 'c']]);
      const widgets = String((await files()).find((r) => r['type'] === 'widgets')!['payload']);
      expect(widgets).not.toContain(`${ORIGIN}/en/w/a"`);
      expect(widgets).not.toContain(`${ORIGIN}/w/b`);
    });

    it('fails when the directives cannot be read, and keeps serving the files built before (220 PR-5)', async () => {
      registry.register({ ...source('widgets', 'widgets', [entity('a'), entity('hidden')]), seoEntityType: 'product' });
      let away = false;
      indexability = createSitemapIndexability({
        excludedVersions: async () => {
          if (away) throw new Error('directives are away');
          return new Map([['hidden', ['pl-PL', 'en-US']]]);
        },
      });
      const { work } = make();
      expect(await work.runChannel(channelId)).toBe('built');
      const served = await files();
      expect(await locs()).toEqual(['/w/a', '/en/w/a']);
      away = true;
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('failed');
      // Not listed as if nothing were hidden: no new generation, and the served files unchanged.
      expect(await state()).toMatchObject({ served_generation: 1, building_generation: null, status: 'failed', last_failure_code: 'error' });
      expect(await files()).toEqual(served);
      // The refresh in place, which writes over the served generation, fails the same way.
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('failed');
      expect(await files()).toEqual(served);
      expect(await locs()).toEqual(['/w/a', '/en/w/a']);
    });

    it('lists an address two types give once, under the type that sorts first, and says so', async () => {
      const same = () => ({ entries: [{ languageCode: 'pl-PL', path: '/same', logicalPath: '/same', lastModified: null }], xDefaultPath: null });
      registry.register(source('widgets', 'widgets', [entity('w', same()), entity('x', same())]));
      registry.register(source('gadgets', 'gadgets', [entity('g', same())]));
      const { work } = make();
      await work.runChannel(channelId);
      expect((await files()).map((r) => [r['type'], r['url_count']])).toEqual([['gadgets', 1], ['widgets', 0]]);
      expect(log.warn.mock.calls.map(([f]) => f)).toContainEqual(expect.objectContaining({ event: 'seo.sitemap.duplicate_address', type: 'widgets', alsoIn: 'gadgets', count: 2 }));
    });

    it('renders the storefront pages through the same steps', async () => {
      redirected.add('/en/kontakt');
      const { build, channels: ch } = make();
      const context = (await ch.describeById(channelId))!;
      const file = await build.renderPages(context, ['/', '/kontakt']);
      expect([...file.payload.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual([`${ORIGIN}/`, `${ORIGIN}/en`, `${ORIGIN}/kontakt`]);
      expect(file.payload).toContain(`hreflang="x-default" href="${ORIGIN}/"`);
      expect(file.payload).not.toContain('<lastmod>');
    });
  });

  describe('the channel gate', () => {
    it.each([
      ['closed', (): Promise<unknown> => sql(`update sales_channels set anonymous_access = false where id = ?`, [channelId])],
      ['closed', (): Promise<unknown> => sql(`update sales_channels set active = false where id = ?`, [channelId])],
      ['noindex', async (): Promise<void> => void (settings['seo.default_robots'] = 'NOINDEX, FOLLOW')],
      ['noindex', async (): Promise<void> => void (settings['seo.default_robots'] = 'garbage')],
      ['origin_unconfigured', async (): Promise<void> => void (settings['origin'] = null)],
    ] as const)('%s: nothing is built', async (reason, arrange) => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      await arrange();
      const { work, channels: ch } = make();
      expect((await ch.describeById(channelId))!.advertised).toBe(reason);
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('not_advertised');
      expect(await files()).toEqual([]);
      expect(await state()).toMatchObject({ served_generation: null, generation_requested_at: null, status: 'idle' });
    });

    it('builds a channel anew that opens again after a pass left its files alone, and asks for nothing while it is closed', async () => {
      const list = [entity('a')];
      registry.register(source('widgets', 'widgets', list));
      const { work } = make();
      const outdated = async () => {
        await work.requestOutdated((channel) => channel.id === channelId);
        return (await state())['generation_requested_at'] !== null;
      };
      await work.runChannel(channelId);
      expect(await outdated()).toBe(false);
      settings['seo.default_robots'] = 'NOINDEX, FOLLOW';
      expect(await outdated()).toBe(false);
      settings['seo.default_robots'] = 'INDEX, FOLLOW';
      expect(await outdated()).toBe(false);

      settings['seo.default_robots'] = 'NOINDEX, FOLLOW';
      list.push(entity('b'));
      expect(await work.runChannel(channelId)).toBe('not_advertised');
      settings['seo.default_robots'] = 'INDEX, FOLLOW';
      expect(await outdated()).toBe(true);
      expect(await work.runChannel(channelId)).toBe('built');
      expect(await locs()).toContain('/w/b');
    });

    it('warns about a missing address once an hour per channel', async () => {
      settings['origin'] = null;
      const { channels: ch } = make();
      for (let i = 0; i < 3; i += 1) await ch.describeById(channelId);
      expect(log.warn.mock.calls.filter(([f]) => (f as Record<string, unknown>)['event'] === 'seo.sitemap.origin_unconfigured')).toHaveLength(1);
    });
  });

  describe('requests, the lease and the fence', () => {
    /** One lease per channel, whose holder a test can evict. */
    const lease = () => {
      const held = new Map<string, string>();
      const store: SitemapLeaseStore = {
        acquire: async (channel, token) => (held.has(channel) ? false : (held.set(channel, token), true)),
        extend: async (channel, token) => held.get(channel) === token,
        release: async (channel, token) => void (held.get(channel) === token && held.delete(channel)),
      };
      return { held, store };
    };

    it('a request already waiting is not renewed, and one made during a pass survives it', async () => {
      const list = [entity('a')];
      let during: (() => Promise<void>) | undefined;
      registry.register(source('widgets', 'widgets', list, async () => { await during?.(); during = undefined; }));
      const { work } = make();
      await work.requestGeneration(channelId);
      const [{ at: first }] = (await sql(`select generation_requested_at::text as at from sitemap_channel_state where sales_channel_id = ?`, [channelId])) as [{ at: string }];
      await work.requestGeneration(channelId);
      expect(await sql(`select generation_requested_at::text as at from sitemap_channel_state where sales_channel_id = ?`, [channelId])).toEqual([{ at: first }]);
      during = () => work.requestGeneration(channelId);
      await work.runChannel(channelId);
      expect(await state()).toMatchObject({ served_generation: 1, status: 'queued' });
      expect((await work.dueChannels()).includes(channelId)).toBe(true);
      await work.runChannel(channelId);
      expect(await state()).toMatchObject({ served_generation: 2, generation_requested_at: null, status: 'idle' });
      expect((await work.dueChannels()).includes(channelId)).toBe(false);

      // FR-047 for a refresh too: what changes after its page was read is in the next pass.
      await work.requestRefresh([channelId]);
      during = async () => {
        list.push(entity('b'));
        await work.requestRefresh([channelId]);
      };
      list.splice(0);
      registry = newRegistry();
      registry.register(source('widgets', 'widgets', list));
      const seen: string[][] = [];
      const read = make({}, 4, registry).work;
      registry.register({ ...source('zlast', 'widgets', []), list: async () => { await during?.(); during = undefined; seen.push(await locs()); return { entities: [], next: null }; } });
      list.push(entity('a'));
      expect(await read.runChannel(channelId)).toBe('refreshed');
      expect(await locs()).not.toContain('/w/b');
      expect((await read.dueChannels()).includes(channelId)).toBe(true);
      expect(await read.runChannel(channelId)).toBe('refreshed');
      expect(await locs()).toContain('/w/b');
      expect((await read.dueChannels()).includes(channelId)).toBe(false);
    });

    it('cuts files by their size too, and builds anew when a part outgrew the limit', async () => {
      const long = (key: string) => entity(`${key}${'x'.repeat(700)}`);
      const list = ['a', 'b', 'c', 'd'].map(long);
      registry.register(source('widgets', 'widgets', list));
      const maxBytes = 30_000;
      const { work } = make({}, 100, registry, maxBytes);
      expect(await work.runChannel(channelId)).toBe('built');
      const before = await files();
      expect(before.length).toBeGreaterThan(1);
      list.push(long('aa'), long('ab'), long('ac'));
      expect(await work.runChannel(channelId)).toBe('built');
      const after = await files();
      expect(after.length).toBeGreaterThan(before.length);
      expect(Math.max(...after.map((f) => Number(f['byte_size'])))).toBeLessThanOrEqual(maxBytes);
      expect(await locs()).toHaveLength(14);
      expect(await state()).toMatchObject({ status: 'idle', last_failure_code: null });
    });

    it('does nothing on a channel held elsewhere, and leaves the request', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const { held, store } = lease();
      held.set(channelId, 'somebody');
      const { work } = make({ lease: store });
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('leased_elsewhere');
      expect(await state()).toMatchObject({ served_generation: null, status: 'queued', build_token: null });
      expect((await state())['generation_requested_at']).not.toBeNull();
    });

    it('trusts its lease for 45 s after the last confirmed extend, then writes nothing', async () => {
      const { store } = lease();
      let now = 0;
      registry.register(source('widgets', 'widgets', [entity('a')], async () => { now = 45_000; }));
      const { work } = make({ lease: store, now: () => now, heartbeat: () => () => undefined });
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('lease_lost');
      expect(await sql(`select 1 from sitemap_file where sales_channel_id = ?`, [channelId])).toEqual([]);
      expect((await state())['served_generation']).toBeNull();
    });

    it('a holder that lost the channel to another writes, deletes and records nothing; the other serves', async () => {
      const { held, store } = lease();
      let release!: () => void;
      let reached!: () => void;
      const blocked = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { release = resolve; });
      let calls = 0;
      // A stops at its third page: one part of its generation is already written.
      const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((k) => entity(k));
      registry.register(source('widgets', 'widgets', list, async () => {
        calls += 1;
        if (calls === 3) { reached(); await gate; }
      }));
      const a = make({ lease: store }).work;
      const b = make({ lease: store }).work;
      await a.requestGeneration(channelId);
      const first = a.runChannel(channelId);
      await blocked;
      expect(await state()).toMatchObject({ status: 'building', building_generation: 1 });
      expect((await sql(`select 1 from sitemap_file where sales_channel_id = ? and generation = 1`, [channelId])).length).toBeGreaterThan(0);
      held.delete(channelId); // its lease expired in Redis, and it does not know
      expect(await b.runChannel(channelId)).toBe('built');
      const served = await files();
      release();
      expect(await first).toBe('lease_lost');
      expect(await state()).toMatchObject({ served_generation: 2, status: 'idle', last_failure_code: null });
      expect(await files()).toEqual(served);
      expect(await sql(`select 1 from sitemap_file where sales_channel_id = ? and generation = 1`, [channelId])).toEqual([]);
      expect(log.error.mock.calls.filter(([f]) => (f as Record<string, unknown>)['code'] === 'interrupted')).toHaveLength(1);
    });

    it('taking the channel waits for the write the last holder has open, and refuses every later one', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const { work, build } = make();
      await work.runChannel(channelId);
      const served = await files();
      const em = () => h.em().fork();
      const token = randomUUID();
      const holder = { channelId, token, passStart: (await takeSitemapToken(em(), channelId, token))!, isLeaseLost: () => false };
      let finish!: () => void;
      let opened!: () => void;
      const open = new Promise<void>((resolve) => { opened = resolve; });
      const hold = new Promise<void>((resolve) => { finish = resolve; });
      const writing = fencedWrite(em(), holder, async () => { opened(); await hold; });
      await open;
      let taken = false;
      const next = takeSitemapToken(em(), channelId, randomUUID()).then((started) => { taken = true; return started; });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(taken).toBe(false);
      finish();
      await writing;
      expect(await next).not.toBeNull();

      const before = await state();
      await expect(fencedWrite(em(), holder, (tx) => tx.execute(`delete from sitemap_file where sales_channel_id = ?`, [channelId]))).rejects.toThrow(SitemapLeaseLostError);
      await expect(fencedStateUpdate(em(), holder, `served_generation = null`)).rejects.toThrow(SitemapLeaseLostError);
      await expect(build.recover(holder)).rejects.toThrow(SitemapLeaseLostError);
      await expect(build.finishWithoutBuilding(holder)).rejects.toThrow(SitemapLeaseLostError);
      expect(await build.fail(holder, new Error('late'))).toBe(false);
      expect(await state()).toEqual(before);
      expect(await files()).toEqual(served);
    });

    it('recovers a channel a killed build left behind, without reusing its number', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      await sql(`insert into sitemap_channel_state (sales_channel_id, status, building_generation, generation_seq, build_token) values (?, 'building', 1, 1, ?)`, [channelId, randomUUID()]);
      await sql(
        `insert into sitemap_file (id, sales_channel_id, generation, type, contributor_module_id, part, first_key, url_count, byte_size, content_hash, content_changed_at, rendered_at, payload)
         values (?, ?, 1, 'widgets', 'widgets', 1, '', 1, 1, ?, now(), now(), 'x')`,
        [randomUUID(), channelId, 'a'.repeat(64)],
      );
      const { work } = make();
      expect(await work.runChannel(channelId)).toBe('built');
      expect(await state()).toMatchObject({ served_generation: 2, status: 'idle', last_failure_code: null, generation_requested_at: null });
      expect((await sql(`select generation from sitemap_file where sales_channel_id = ?`, [channelId])).map((r) => r['generation'])).toEqual([2]);
    });

    it('is due again 6 h after the last pass, and waits after a failure unless asked anew', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const { work } = make();
      await work.runChannel(channelId);
      const due = async () => (await work.dueChannels()).includes(channelId);
      expect(await due()).toBe(false);
      await sql(`update sitemap_channel_state set last_reconciled_at = now() - interval '361 minutes' where sales_channel_id = ?`, [channelId]);
      expect(await due()).toBe(true);
      await sql(`update sitemap_channel_state set status = 'failed', last_failure_code = 'error', last_failed_at = now() where sales_channel_id = ?`, [channelId]);
      expect(await due()).toBe(false);
      await work.requestGeneration(channelId);
      expect(await due()).toBe(true);
      expect(await work.runChannel(channelId)).toBe('built');
    });

    it('asks for a build of every active channel never built or built for other addresses, at boot', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const { work } = make();
      await work.requestMissing();
      expect((await state())['generation_requested_at']).not.toBeNull();
      await work.runChannel(channelId);
      await work.requestMissing();
      expect((await state())['generation_requested_at']).toBeNull();
      settings['origin'] = 'https://other.test';
      await work.requestMissing();
      expect((await state())['generation_requested_at']).not.toBeNull();
    });

    it('a crawler storm on a never-built channel costs one request write in 30 s', async () => {
      let now = 0;
      const wake = vi.fn();
      const { store } = lease();
      const { work } = make({ lease: store, now: () => now, wake });
      const spy = vi.spyOn(work, 'requestGeneration');
      for (let i = 0; i < 1_000; i += 1) await work.requestFirstBuild(channelId);
      expect(spy).toHaveBeenCalledTimes(1);
      now = 30_001;
      await work.requestFirstBuild(channelId);
      expect(spy).toHaveBeenCalledTimes(2);
      expect(wake).toHaveBeenCalled();
    });
  });

  describe('without a queue', () => {
    it('builds on the first request, once for concurrent ones, and again only when stale', async () => {
      let lists = 0;
      registry.register(source('widgets', 'widgets', [entity('a')], async () => { lists += 1; }));
      const { work, channels: ch } = make({ staleAfterMs: 60_000 });
      const context = (await ch.describeById(channelId))!;
      await Promise.all([work.ensureFresh(context), work.ensureFresh(context), work.ensureFresh(context)]);
      expect(lists).toBe(1);
      await work.ensureFresh(context);
      expect(lists).toBe(1);
      work.markStale([randomUUID()]);
      await work.ensureFresh(context);
      expect(lists).toBe(1);
      work.markStale(null);
      await work.ensureFresh(context);
      expect(lists).toBe(2);
      await sql(`update sitemap_channel_state set last_reconciled_at = now() - interval '2 minutes' where sales_channel_id = ?`, [channelId]);
      await work.ensureFresh(context);
      expect(lists).toBe(3);
    });
  });

  /** T034 `[RV:B1]` `[RV:S5]` `[RV:NF-1]` `[RV:NF-2]` `[RV:N4]`. */
  describe('marks: only the parts that changed (R-4)', () => {
    let redis: Redis;
    let prefix: string;
    let marks: SitemapMarkStore;
    let store: SitemapLeaseStore;
    const wake = vi.fn();
    const KEYS = 'abcdefgh'.split('');

    beforeEach(() => {
      redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
      prefix = `t217-${randomUUID()}:`;
      marks = createRedisSitemapMarkStore(redis, prefix);
      store = createRedisSitemapLeaseStore(redis, `${prefix}lease:`);
      wake.mockClear();
    });
    afterEach(async () => {
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    });
    const queued = (over: Partial<SitemapWorkDeps> = {}, target = 4) => make({ lease: store, marks, wake, ...over }, target).work;
    /** Four parts of two entities, served. */
    const built = async (list = KEYS.map((k) => entity(k)), onList?: () => Promise<void>) => {
      registry.register(source('widgets', 'widgets', list, onList));
      const work = queued();
      await work.requestGeneration(channelId);
      expect(await work.runChannel(channelId)).toBe('built');
      return { work, list };
    };
    const pending = () => redis.zrange(`${prefix}pending:${channelId}:widgets`, 0, -1, 'WITHSCORES');
    const later = (key: string): SitemapEntity => {
      const e = entity(key);
      return { ...e, entries: e.entries.map((entry) => ({ ...entry, lastModified: new Date('2026-05-05T00:00:00Z') })) };
    };
    const versions = async () => (await files()).map((f) => f['version']);

    it('renders the parts of the marked entities and no other, and leaves nothing marked', async () => {
      const { work, list } = await built();
      const before = await files();
      expect(before.map((f) => f['first_key'])).toEqual(['', 'c', 'e', 'g']);
      list[3] = later('d');
      redirectCalls = [];
      await marks.mark([channelId], 'widgets', ['d'], 1);
      expect(await work.dueChannels()).toContain(channelId);
      expect(await work.runChannel(channelId)).toBe('updated');
      const after = await files();
      expect(after.map((f, i) => f['version'] !== before[i]!['version'])).toEqual([false, true, false, false]);
      expect(after.map((f, i) => f['changed'] !== before[i]!['changed'])).toEqual([false, true, false, false]);
      expect(redirectCalls).toEqual([['/w/c', '/en/w/c', '/w/d', '/en/w/d']]);
      expect(await redis.keys(`${prefix}*`)).toEqual([]);
      expect(await work.dueChannels()).not.toContain(channelId);
      expect((await state())['last_reconciled_at']).toEqual((await state())['last_built_at']);
    });

    it('writes nothing when the bytes are the same, renders every part for the whole type, and puts a new entity in its part', async () => {
      const { work, list } = await built();
      const before = await versions();
      await marks.mark([channelId], 'widgets', ['a', 'h'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      redirectCalls = [];
      await marks.mark([channelId], 'widgets', ['*'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect(redirectCalls).toHaveLength(4);
      expect(await versions()).toEqual(before);

      list.push(entity('dd'));
      list.splice(0, 1);
      await marks.mark([channelId], 'widgets', ['dd', 'a'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect((await files()).map((f) => f['url_count'])).toEqual([2, 6, 4, 4]);
    });

    it('starts at the exact first key of a part whose keys are UUIDs', async () => {
      const ids = ['1', '2', '3', '4', '5'].map((n) => `00000000-0000-4000-8000-00000000000${n}`);
      const { work, list } = await built(ids.map((id) => entity(id)));
      list[2] = later(ids[2]!);
      redirectCalls = [];
      await marks.mark([channelId], 'widgets', [ids[3]!], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect(redirectCalls).toEqual([[2, 3].flatMap((i) => [`/w/${ids[i]}`, `/en/w/${ids[i]}`])]);
      expect((await files()).map((f) => f['url_count'])).toEqual([4, 4, 2]);
    });

    it('fills a type that had no file, and empties the files of a type that lists nothing any more', async () => {
      const list: SitemapEntity[] = [];
      registry.register(source('widgets', 'widgets', list));
      const work = queued();
      await work.requestGeneration(channelId);
      await work.runChannel(channelId);
      expect(await files()).toEqual([]);
      list.push(entity('a'), entity('b'), entity('c'));
      await marks.mark([channelId], 'widgets', ['a'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect(await locs()).toEqual(['/w/a', '/en/w/a', '/w/b', '/en/w/b', '/w/c', '/en/w/c']);
      list.splice(0);
      await marks.mark([channelId], 'widgets', ['a', 'b', 'c'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      // Kept, empty, for a crawler that holds the index which named them; no index names them now.
      expect((await files()).map((f) => f['url_count'])).toEqual([0, 0]);
    });

    it('asks for a new generation when a part outgrew twice the target, or the parts became too small', async () => {
      const { work, list } = await built();
      list.push(entity('ca'), entity('cb'), entity('cc'));
      await marks.mark([channelId], 'widgets', ['ca'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect((await state())['generation_requested_at']).not.toBeNull();
      expect(await work.runChannel(channelId)).toBe('built');

      const many = queued({}, 64);
      const wide = Array.from({ length: 70 }, (_, i) => entity(`k${String(i).padStart(3, '0')}`));
      list.splice(0, list.length, ...wide);
      await many.requestGeneration(channelId);
      await many.runChannel(channelId);
      expect(await files()).toHaveLength(3);
      list.splice(0, 61);
      await marks.mark([channelId], 'widgets', ['k040'], 1);
      await many.runChannel(channelId);
      expect((await state())['generation_requested_at']).toBeNull(); // the others may still be full
      await marks.mark([channelId], 'widgets', ['k000', 'k040'], 1);
      await many.runChannel(channelId);
      expect((await state())['generation_requested_at']).not.toBeNull();
      await many.runChannel(channelId);
      expect(await files()).toHaveLength(1);
    });

    it('does not ask again and again where the filters leave little of what is listed', async () => {
      for (const key of KEYS) for (const path of [`/w/${key}`, `/en/w/${key}`]) if (key !== 'a') redirected.add(path);
      const { work } = await built([...KEYS.map((k) => entity(k)), entity('z')]);
      await marks.mark([channelId], 'widgets', ['a'], 1);
      await work.runChannel(channelId);
      expect((await state())['generation_requested_at']).toBeNull();
    });

    it('claims before it reads: a mark made while a pass runs waits for the next one', async () => {
      let during: (() => Promise<void>) | undefined;
      const { work, list } = await built(undefined, async () => during?.());
      during = async () => {
        during = undefined;
        expect(await pending()).toEqual([]);
        await marks.mark([channelId], 'widgets', ['d'], 9);
      };
      await marks.mark([channelId], 'widgets', ['a'], 1);
      wake.mockClear();
      expect(await work.runChannel(channelId)).toBe('updated');
      expect(await pending()).toEqual(['d', '9']);
      expect(wake).toHaveBeenCalledTimes(1);
      list[3] = later('d');
      expect(await work.runChannel(channelId)).toBe('updated');
      expect((await files())[1]!['payload']).toContain('2026-05-05');
      expect(await redis.keys(`${prefix}*`)).toEqual([]);
    });

    it('a full pass covers the marks made before it', async () => {
      const { work } = await built();
      await marks.mark([channelId], 'widgets', ['a'], 1);
      await work.requestRefresh([channelId]);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect(await redis.keys(`${prefix}*`)).toEqual([]);
    });

    it('puts the marks back when it fails, waits, and the refresh that retries clears the failure', async () => {
      let broken = false;
      const { work } = await built(undefined, async () => { if (broken) throw new Error('database is away'); });
      broken = true;
      await marks.mark([channelId], 'widgets', ['a'], 7);
      expect(await work.runChannel(channelId)).toBe('failed');
      expect(await pending()).toEqual(['a', '7']);
      expect(await redis.keys(`${prefix}inflight*`)).toEqual([]);
      expect(await state()).toMatchObject({ status: 'failed', last_failure_code: 'error' });
      expect(await files()).toHaveLength(4);
      expect(await work.dueChannels()).not.toContain(channelId);
      broken = false;
      await sql(`update sitemap_channel_state set last_failed_at = now() - interval '6 minutes', refresh_requested_at = now() - interval '6 minutes' where sales_channel_id = ?`, [channelId]);
      expect(await work.dueChannels()).toContain(channelId);
      expect(await work.runChannel(channelId)).toBe('refreshed');
      expect(await state()).toMatchObject({ status: 'idle', last_failure_code: null });
      expect(await redis.keys(`${prefix}*`)).toEqual([]);
    });

    it('takes over what a holder that died had claimed, and a stale holder cannot touch the next one\'s claim', async () => {
      const { work, list } = await built();
      await marks.mark([channelId], 'widgets', ['d'], 3);
      await marks.claim(channelId, 'widgets', 'dead');
      expect(await pending()).toEqual([]);
      expect(await marks.settle(channelId)).toBe(true); // the claim keeps the channel dirty
      list[3] = later('d');
      expect(await work.dueChannels()).toContain(channelId);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect((await files())[1]!['payload']).toContain('2026-05-05');

      await marks.mark([channelId], 'widgets', ['a'], 5);
      await marks.claim(channelId, 'widgets', 'stale');
      await marks.recover(channelId, 'live');
      await marks.mark([channelId], 'widgets', ['a', 'b'], 8);
      expect(await pending()).toEqual(['a', '5', 'b', '8']); // the older score stays
      await marks.claim(channelId, 'widgets', 'live');
      await marks.complete(channelId, 'widgets', 'stale');
      await marks.putBack(channelId, 'widgets', 'stale');
      const claimed: string[] = [];
      for await (const page of marks.claimed(channelId, 'widgets', 'live')) claimed.push(...page);
      expect(claimed).toEqual(['a', 'b']);
      expect(await pending()).toEqual([]);
    });

    it('never leaves a mark behind that nothing points at, whichever way it meets the exit', async () => {
      const dirty = async () => [await marks.dirtyTypes(channelId), await marks.dirtyChannels()];
      const pendingKey = `${prefix}pending:${channelId}:widgets`;
      await marks.mark([channelId], 'widgets', ['a'], 1);
      await redis.del(pendingKey);
      // Its ZADD landed, its SADDs did not: the exit sees it.
      await redis.zadd(pendingKey, 'LT', 2, 'b');
      expect(await marks.settle(channelId)).toBe(true);
      expect(await dirty()).toEqual([['widgets'], [channelId]]);
      await redis.del(pendingKey);
      expect(await marks.settle(channelId)).toBe(false);
      expect(await dirty()).toEqual([[], []]);
      // It lands whole right after.
      await marks.mark([channelId], 'widgets', ['c'], 3);
      expect(await dirty()).toEqual([['widgets'], [channelId]]);
    });

    it('reads a claim of thousands page by page', async () => {
      const ids = Array.from({ length: 2_500 }, (_, i) => `k${String(i).padStart(5, '0')}`);
      await marks.mark([channelId], 'widgets', ids, 1);
      await marks.claim(channelId, 'widgets', 't');
      const pages: number[] = [];
      for await (const page of marks.claimed(channelId, 'widgets', 't')) pages.push(page.length);
      expect(pages).toEqual([1_000, 1_000, 500]);
    });

    it('drops the marks of a channel that was deleted, never built or closed', async () => {
      registry.register(source('widgets', 'widgets', [entity('a')]));
      const work = queued();
      const gone = randomUUID();
      const closed = await newChannel();
      await sql(`update sales_channels set anonymous_access = false where id = ?`, [closed]);
      await marks.mark([gone, channelId, closed], 'widgets', ['a'], 1);
      expect(await work.runChannel(gone)).toBe('gone');
      expect(await work.runChannel(channelId)).toBe('updated');
      expect(await work.runChannel(closed)).toBe('not_advertised');
      expect(await redis.keys(`${prefix}*`)).toEqual([]);
      expect(await files()).toEqual([]);
    });

    it('leaves the marks of a module that is off to the whole-type mark of its return', async () => {
      const { work, list } = await built();
      const before = await versions();
      presence['widgets'] = 'off';
      list[0] = later('a');
      await marks.mark([channelId], 'widgets', ['a'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect(await versions()).toEqual(before);
      presence['widgets'] = 'present';
      await marks.mark([channelId], 'widgets', ['*'], 1);
      expect(await work.runChannel(channelId)).toBe('updated');
      expect((await versions()).map((v, i) => v !== before[i])).toEqual([true, false, false, false]);
    });

    it('runs one full pass per process at a time, and renders another channel\'s marks meanwhile', async () => {
      let block: Promise<void> | undefined;
      let release!: () => void;
      let reached!: () => void;
      const { work, list } = await built(undefined, async () => {
        const wait = block;
        block = undefined;
        if (wait) { reached(); await wait; }
      });
      const other = await newChannel();
      const never = await newChannel();
      await work.requestGeneration(other);
      await work.runChannel(other);
      const blocked = new Promise<void>((resolve) => { reached = resolve; });
      block = new Promise<void>((resolve) => { release = resolve; });
      for (const id of [channelId, other, never]) await work.requestGeneration(id);
      const first = work.runChannel(channelId);
      await blocked;
      list[3] = later('d');
      await marks.mark([other], 'widgets', ['d'], 1);
      expect(await work.runChannel(other)).toBe('busy');
      expect((await files(other))[1]!['payload']).toContain('2026-05-05');
      expect(await state(other)).toMatchObject({ served_generation: 1 });
      expect((await state(other))['generation_requested_at']).not.toBeNull();
      expect(await work.runChannel(never)).toBe('busy');
      release();
      expect(await first).toBe('built');
      expect(await work.runChannel(other)).toBe('built');
      expect(await work.runChannel(never)).toBe('built');
    });

    it('never renders a large type whole on two channels at once, and holds up no small change meanwhile', async () => {
      const ids = [channelId, await newChannel(), await newChannel(), await newChannel()];
      const reading = new Set<string>();
      let most = 0;
      let gate: Promise<void> | null = null;
      let entered = () => {};
      const large = source('widgets', 'widgets', 'abcdefghijkl'.split('').map((k) => entity(k)));
      registry.register({
        ...large,
        async list(channel, range, limit) {
          // One part's read is a small change; a whole render starts at the first part.
          if (gate !== null && range.after === null) {
            reading.add(channel.id);
            most = Math.max(most, reading.size);
            entered();
            await gate;
            reading.delete(channel.id);
          }
          return large.list(channel, range, limit);
        },
      });
      const pages = [entity('page')];
      registry.register(source('gadgets', 'gadgets', pages));
      const work = queued({}, 2);
      for (const id of ids) {
        await work.requestGeneration(id);
        expect(await work.runChannel(id)).toBe('built');
      }
      expect((await files()).filter((f) => f['type'] === 'widgets')).toHaveLength(12);

      let open = () => {};
      gate = new Promise((resolve) => (open = resolve));
      const started = new Promise<void>((resolve) => (entered = resolve));
      // What one bulk import marks.
      await marks.mark(ids, 'widgets', ['*'], 1);
      const first = work.runChannel(ids[0]!);
      await started;
      pages[0] = later('page');
      await marks.mark([ids[1]!], 'gadgets', ['*'], 1);
      expect(await Promise.all(ids.slice(1).map((id) => work.runChannel(id)))).toEqual(['busy', 'busy', 'busy']);
      expect((await files(ids[1])).find((f) => f['type'] === 'gadgets')!['payload']).toContain('2026-05-05');
      expect(await marks.dirtyTypes(ids[1]!)).toEqual(['widgets']);
      await marks.mark([ids[2]!], 'gadgets', ['page'], 1);
      expect(await work.dueChannels()).toEqual(expect.arrayContaining(ids.slice(1)));
      open();
      expect(await first).toBe('updated');

      for (let left = ids.slice(1); left.length > 0; ) {
        const results = await Promise.all(left.map((id) => work.runChannel(id)));
        expect(results).toContain('updated');
        left = left.filter((_, i) => results[i] === 'busy');
      }
      expect(most).toBe(1);
      expect(await marks.dirtyChannels()).toEqual([]);
    });
  });

  describe('the worker and the lease on Redis (T021)', () => {
    let redis: Redis;
    let prefix: string;
    const closers: Array<() => Promise<unknown>> = [];

    beforeEach(() => {
      redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null });
      prefix = `t217-${randomUUID()}`;
    });
    afterEach(async () => {
      for (const close of closers.splice(0).reverse()) await close();
      const keys = await redis.keys(`${prefix}*`);
      if (keys.length > 0) await redis.del(...keys);
      await redis.quit();
    });

    it('leases a channel to one holder, and only that holder extends or releases it', async () => {
      const lease = createRedisSitemapLeaseStore(redis, `${prefix}:`);
      expect(await lease.acquire('c', 'one')).toBe(true);
      expect(await lease.acquire('c', 'two')).toBe(false);
      expect(await lease.acquire('other', 'two')).toBe(true);
      await redis.pexpire(`${prefix}:c`, 1_000);
      expect(await lease.extend('c', 'two')).toBe(false);
      expect(await lease.extend('c', 'one')).toBe(true);
      expect(await redis.pttl(`${prefix}:c`)).toBeGreaterThan(50_000);
      await lease.release('c', 'two');
      expect(await lease.acquire('c', 'two')).toBe(false);
      await lease.release('c', 'one');
      expect(await lease.extend('c', 'one')).toBe(false);
      expect(await lease.acquire('c', 'two')).toBe(true);
    });

    it('works a channel again after its job completed, and after one failed', async () => {
      const due = new Set(['a']);
      const outcomes: Array<'ok' | 'throw'> = ['ok', 'throw', 'throw', 'throw', 'ok'];
      const runs: string[] = [];
      const work = {
        dueChannels: async () => [...due],
        requestMissing: vi.fn(async () => undefined),
        runChannel: async (id: string) => {
          const outcome = outcomes.shift() ?? 'ok';
          runs.push(outcome);
          if (outcome === 'throw') throw new Error('database is away');
          due.delete(id);
          return 'built' as const;
        },
      };
      const queue = createSitemapQueue(redis, prefix);
      closers.push(() => queue.close());
      const start = startSitemapWorker({ runWorkers: true, redis, queue, queuePrefix: prefix, work, log, attach: (worker: Worker) => closers.push(() => worker.close()) });
      expect(await start).toBe(true);
      await vi.waitFor(() => expect(runs).toEqual(['ok']), { timeout: 15_000 });
      expect(work.requestMissing).toHaveBeenCalledTimes(1);

      // A second request, by a wake; every attempt of its job fails, and the channel is still worked later.
      due.add('a');
      createSitemapWake({ add: (name, data, options) => queue.add(name, data, options), log })();
      await vi.waitFor(() => expect(runs).toEqual(['ok', 'throw', 'throw', 'throw', 'ok']), { timeout: 45_000 });
      expect(await queue.getFailed()).toEqual([]);
      expect(work.requestMissing).toHaveBeenCalledTimes(1);
    }, 70_000);
  });
});
