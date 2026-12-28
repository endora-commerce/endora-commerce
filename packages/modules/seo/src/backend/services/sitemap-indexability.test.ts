import { describe, expect, it, vi } from 'vitest';
import type { SeoEntityType, SitemapEntity, SitemapSourceChannel } from '@endora-commerce/contracts';
import { PageDirectiveResolver, type DirectiveChannel, type PageDirectiveResolverDeps } from './page-directive-resolver.service.js';
import { createSitemapChangeNotifier } from './sitemap-dirty.js';
import { createSitemapIndexability, sitemapDirectivesChangedHandler } from './sitemap-indexability.js';
import { ListedAddresses, SitemapPipeline, everyPageIndexable, type SitemapIndexability } from './sitemap-pipeline.js';
import { SitemapFileBuilder } from './sitemap-renderer.js';

/**
 * `specs/220-page-robots-canonical/` T060 — `contracts/sitemap-indexability.md` §2 and §4: the step
 * spec 217 left at "every page is listed" (its research R-6 step 4) drops the excluded language
 * versions of a page, so the sitemap neither lists one nor names it as an alternate (FR-020). The
 * excluded versions are the resolver's (`excludedVersions`, tested with the rest of the rule in
 * `page-directive-resolver.test.ts`); here, what the step does with them inside the pipeline.
 */

const ORIGIN = 'https://shop.test';
const RETAIL: SitemapSourceChannel = {
  id: '10000000-0000-4000-8000-000000000001',
  code: 'retail',
  defaultLanguage: 'pl-PL',
  languages: [
    { languageCode: 'pl-PL', prefix: null },
    { languageCode: 'en-US', prefix: 'en' },
  ],
};
const B2B: SitemapSourceChannel = {
  id: '10000000-0000-4000-8000-000000000002',
  code: 'b2b',
  defaultLanguage: 'en-US',
  languages: [
    { languageCode: 'en-US', prefix: null },
    { languageCode: 'pl-PL', prefix: 'pl' },
  ],
};

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A page in both of the channel's languages, its default-language version as `x-default`. */
function page(channel: SitemapSourceChannel, entityId: string): SitemapEntity {
  return {
    key: entityId,
    entityId,
    entries: channel.languages.map(({ languageCode, prefix }) => ({
      languageCode,
      path: `${prefix === null ? '' : `/${prefix}`}/p/${entityId}`,
      logicalPath: `/p/${entityId}`,
      lastModified: null,
    })),
    xDefaultPath: `/p/${entityId}`,
  };
}

/** A stub resolver: the excluded languages of each page, and every call it got. */
function excluded(answer: Record<string, string[]>) {
  const calls: Array<{ entityType: SeoEntityType; ids: readonly string[]; channel: DirectiveChannel }> = [];
  return {
    calls,
    resolver: {
      excludedVersions: async (entityType: SeoEntityType, ids: readonly string[], channel: DirectiveChannel) => {
        calls.push({ entityType, ids: [...ids], channel });
        return new Map(ids.flatMap((entityId) => (answer[entityId] ? [[entityId, answer[entityId]!] as const] : [])));
      },
    },
  };
}

async function filter(
  indexability: SitemapIndexability,
  entities: readonly SitemapEntity[],
  options: { channel?: SitemapSourceChannel; seoEntityType?: SeoEntityType; redirected?: string } = {},
): Promise<SitemapEntity[]> {
  const pipeline = new SitemapPipeline({
    redirectFilter: async (_channel, candidates) => candidates.filter((c) => c.address.rawPath !== options.redirected),
    indexability,
    log: { warn: vi.fn() },
  });
  return pipeline.filter(
    {
      channel: options.channel ?? RETAIL,
      origin: ORIGIN,
      type: 'widgets',
      ...(options.seoEntityType === undefined ? {} : { seoEntityType: options.seoEntityType }),
      listed: new ListedAddresses(),
    },
    entities,
  );
}

describe('the indexability step (220 PR-5)', () => {
  it('leaves a source without an SEO entity type as it is, and asks nothing', async () => {
    const stub = excluded({ [id(1)]: ['pl-PL', 'en-US'] });
    const entities = [page(RETAIL, id(1))];
    expect(await filter(createSitemapIndexability(stub.resolver), entities)).toEqual(entities);
    expect(stub.calls).toEqual([]);
  });

  it('drops the version excluded in one language and keeps the other, with its x-default', async () => {
    const stub = excluded({ [id(1)]: ['en-US'] });
    const [kept] = await filter(createSitemapIndexability(stub.resolver), [page(RETAIL, id(1))], { seoEntityType: 'product' });
    expect(kept!.entries.map((entry) => entry.path)).toEqual([`/p/${id(1)}`]);
    expect(kept!.xDefaultPath).toBe(`/p/${id(1)}`);
  });

  it('drops the default language version, and with it the x-default (217\'s own rule)', async () => {
    const stub = excluded({ [id(1)]: ['pl-PL'] });
    const [kept] = await filter(createSitemapIndexability(stub.resolver), [page(RETAIL, id(1))], { seoEntityType: 'product' });
    expect(kept!.entries.map((entry) => entry.path)).toEqual([`/en/p/${id(1)}`]);
    expect(kept!.xDefaultPath).toBeNull();
  });

  it('drops a page excluded in every language, and keeps its neighbours whole', async () => {
    const stub = excluded({ [id(1)]: ['pl-PL', 'en-US'] });
    const neighbour = page(RETAIL, id(2));
    expect(await filter(createSitemapIndexability(stub.resolver), [page(RETAIL, id(1)), neighbour], { seoEntityType: 'cms_page' })).toEqual([neighbour]);
  });

  it('asks once per part, for the pages the redirect step left, on the part\'s channel and type', async () => {
    const stub = excluded({});
    // Every version of page 3 is redirected: it is not asked about.
    const gone = page(B2B, id(3));
    await filter(createSitemapIndexability(stub.resolver), [page(B2B, id(1)), page(B2B, id(2)), { ...gone, entries: [gone.entries[0]!] }], {
      channel: B2B,
      seoEntityType: 'category',
      redirected: `/p/${id(3)}`,
    });
    expect(stub.calls).toEqual([
      {
        entityType: 'category',
        ids: [id(1), id(2)],
        channel: { id: B2B.id, code: 'b2b', languages: ['en-US', 'pl-PL'], defaultLanguage: 'en-US', prefixDefaultLanguage: false },
      },
    ]);
  });

  it('matches a language the source spells differently from the resolver', async () => {
    const stub = excluded({ [id(1)]: ['EN-us'] });
    const [kept] = await filter(createSitemapIndexability(stub.resolver), [page(RETAIL, id(1))], { seoEntityType: 'product' });
    expect(kept!.entries.map((entry) => entry.languageCode)).toEqual(['pl-PL']);
  });
});

/** A real resolver over a database that holds no directive: every other port fails if asked. */
function emptyResolver() {
  const calls: string[] = [];
  const unexpected = (name: string) => () => {
    throw new Error(`${name} is not asked when no directive is stored`);
  };
  const deps: PageDirectiveResolverDeps = {
    rows: async (entityType, entityIds) => {
      calls.push(`rows:${entityType}:${entityIds.length}`);
      return [];
    },
    products: { findByIds: unexpected('products'), effectiveKeys: unexpected('products'), describeChannelAvailability: unexpected('products') },
    categories: { findByIds: unexpected('categories'), reachableStorefrontPaths: unexpected('categories') },
    cmsPages: unexpected('cms'),
    homePageSlug: unexpected('homePageSlug'),
    redirects: unexpected('redirects'),
    isPresent: () => true,
    pathSources: unexpected('pathSources'),
  };
  return { calls, resolver: new PageDirectiveResolver(deps) };
}

describe('a part with no directive stored (SC-002, the sitemap half)', () => {
  it('costs one rows read per part and comes out unchanged', async () => {
    const { calls, resolver } = emptyResolver();
    const entities = [page(RETAIL, id(1)), page(RETAIL, id(2))];
    expect(await filter(createSitemapIndexability(resolver), entities, { seoEntityType: 'product' })).toEqual(entities);
    expect(calls).toEqual(['rows:product:2']);
  });

  it('renders every part byte for byte as without the step: 200 pages, 2 channels × 2 languages', async () => {
    const types: SeoEntityType[] = ['product', 'category', 'cms_page'];
    for (const channel of [RETAIL, B2B]) {
      const entities = Array.from({ length: 200 }, (_, n) => page(channel, id(n + 1)));
      for (let from = 0; from < entities.length; from += 50) {
        const part = entities.slice(from, from + 50);
        const seoEntityType = types[(from / 50) % types.length]!;
        const render = async (indexability: SitemapIndexability) => {
          const builder = new SitemapFileBuilder({ origin: ORIGIN, log: { warn: vi.fn() } });
          for (const entity of await filter(indexability, part, { channel, seoEntityType })) builder.add(entity);
          return builder.finish().payload;
        };
        const { calls, resolver } = emptyResolver();
        expect(await render(createSitemapIndexability(resolver))).toBe(await render(everyPageIndexable));
        expect(calls).toEqual([`rows:${seoEntityType}:50`]);
      }
    }
  });
});

describe('a directive change marks the sitemap (T062, FR-021; `sitemap-indexability.md` §3)', () => {
  const source = (type: string, seoEntityType?: SeoEntityType) => ({ type, ...(seoEntityType === undefined ? {} : { seoEntityType }) });
  const sources = [source('blog'), source('categories', 'category'), source('cms', 'cms_page'), source('landing'), source('products', 'product')];
  const event = (targets: Array<[SeoEntityType, string]>, salesChannelIds: string[] | null = null) => ({
    eventId: 'e-1',
    occurredAt: '2026-12-23T10:00:00.000Z',
    targets: targets.map(([entityType, entityId]) => ({ entityType, entityId })),
    salesChannelIds,
  });

  it('marks each target\'s id at every present source of its type, on the channels the event names', async () => {
    const notify = vi.fn();
    const handler = sitemapDirectivesChangedHandler({ sources: () => sources, notify });
    await handler(event([['product', id(1)], ['category', id(2)], ['product', id(3)], ['cms_page', id(4)]]));
    expect(notify.mock.calls).toEqual([
      ['categories', { salesChannelIds: null, entityIds: [id(2)] }],
      ['cms', { salesChannelIds: null, entityIds: [id(4)] }],
      ['products', { salesChannelIds: null, entityIds: [id(1), id(3)] }],
    ]);
    notify.mockClear();
    await handler(event([['category', id(2)]], [RETAIL.id]));
    expect(notify.mock.calls).toEqual([['categories', { salesChannelIds: [RETAIL.id], entityIds: [id(2)] }]]);
  });

  it('marks nothing for a type no present source lists, and nothing at a source without a type', async () => {
    const notify = vi.fn();
    await sitemapDirectivesChangedHandler({ sources: () => [source('blog'), source('products', 'product')], notify })(event([['cms_page', id(4)]]));
    expect(notify).not.toHaveBeenCalled();
  });

  it('refuses a payload that does not parse, marking nothing', async () => {
    const notify = vi.fn();
    await expect(sitemapDirectivesChangedHandler({ sources: () => sources, notify })({ targets: [] })).rejects.toThrow(/did not parse/);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a thousand pages in one event are one write of their ids, never the whole type', async () => {
    const marks = { mark: vi.fn(async () => undefined) };
    const markStale = vi.fn();
    const notify = createSitemapChangeNotifier({
      isPresent: () => true,
      marks,
      activeChannelIds: async () => [RETAIL.id, B2B.id],
      markStale,
      wake: vi.fn(),
      log: { error: vi.fn() },
      now: () => 1,
    });
    const ids = Array.from({ length: 1000 }, (_, n) => id(n + 1));
    await sitemapDirectivesChangedHandler({ sources: () => sources, notify })(event(ids.map((pid) => ['product', pid])));
    await vi.waitFor(() => expect(marks.mark).toHaveBeenCalledTimes(1));
    expect(marks.mark).toHaveBeenCalledWith([RETAIL.id, B2B.id], 'products', ids, 1);
    expect(markStale).not.toHaveBeenCalled();
  });
});
