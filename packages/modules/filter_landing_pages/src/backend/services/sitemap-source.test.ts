import { describe, expect, it, vi } from 'vitest';
import type { CatalogAttributeView, SitemapChange, SitemapSourceChannel } from '@endora-commerce/contracts';
import type { StoredLandingPage } from './landing-page-index.js';
import { createLandingSitemapSource, reportLandingChange, type LandingSitemapReads } from './sitemap-source.js';

/**
 * `specs/218-filter-landing-pages/` T060, T060a — the `landing` source of the sales channel's sitemap
 * (`contracts/sources-and-events.md` §3; `specs/217-sitemap-index/contracts/sitemap-sources.md` §1)
 * and what it reports. The database, the catalogue and `seo`'s build are exercised by
 * `backend/test/integration/filter_landing_pages/sitemap.test.ts`.
 */
const DRILLS = '21800000-0000-4000-8000-0000000000a1';
const HIDDEN = '21800000-0000-4000-8000-0000000000a3';
const id = (n: number) => `21800000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const CHANGED = '2026-12-01T10:00:00.000Z';

const channel: SitemapSourceChannel = {
  id: '21800000-0000-4000-8000-0000000000c1',
  code: 'web',
  languages: [
    { languageCode: 'pl-PL', prefix: null },
    { languageCode: 'en-US', prefix: 'en' },
  ],
  defaultLanguage: 'pl-PL',
};
const ATTRIBUTES = [{ key: 'brand', valueType: 'select', isFilterable: true, options: [{ value: 'bosch' }] }] as unknown as CatalogAttributeView[];
const PATHS = new Map([[DRILLS, new Map([['pl-PL', '/c/wiertarki'], ['en-US', '/c/drills']])]]);

function page(n: number, overrides: Partial<StoredLandingPage> = {}, languages = ['en-US', 'pl-PL']): StoredLandingPage {
  return {
    id: id(n),
    categoryId: DRILLS,
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    signature: 'brand=bosch',
    isActive: true,
    position: 0,
    versions: languages.map((languageCode) => ({
      id: `${n}-${languageCode}`,
      languageCode,
      slug: `${languageCode.slice(0, 2)}-${n}`,
      title: 't',
      metaDescription: null,
      heading: 'h',
      contentChangedAt: CHANGED,
    })),
    ...overrides,
  };
}

function harness(pages: StoredLandingPage[], empty: (pageId: string, languageCode: string) => boolean = () => false) {
  const reads = {
    activePages: vi.fn<LandingSitemapReads['activePages']>(async (_channelId, { after, before }, limit) =>
      pages.filter((entry) => entry.isActive && (after === null || entry.id > after) && (before === null || entry.id < before)).slice(0, limit),
    ),
    attributes: vi.fn(async () => ATTRIBUTES),
    reachablePaths: vi.fn(async (ids: readonly string[]) => new Map(ids.flatMap((key) => (PATHS.has(key) ? [[key, PATHS.get(key)!] as const] : [])))),
    nonEmpty: vi.fn(async (_channelId: string, entry: { id: string }, languageCode: string) => !empty(entry.id, languageCode)),
  } satisfies LandingSitemapReads;
  return { source: createLandingSitemapSource(reads), reads };
}
const all = { after: null, before: null };

describe('the landing sitemap source', () => {
  it('is the `landing` type of filter_landing_pages', () => {
    const { source } = harness([]);
    expect([source.type, source.contributorModuleId]).toEqual(['landing', 'filter_landing_pages']);
    expect(source.type).toMatch(/^[a-z][a-z0-9]{1,23}$/);
  });

  it('finds the default language whatever its spelling, as the page itself does', async () => {
    const { source } = harness([page(1)]);
    const { entities } = await source.list({ ...channel, defaultLanguage: 'pl-pl' }, all, 10);
    expect(entities[0]!.xDefaultPath).toBe('/c/wiertarki/pl-1');
  });

  it('lists every version at its bare address, dated by its content, with the default language as x-default', async () => {
    const { source } = harness([page(1)]);
    expect(await source.list(channel, all, 10)).toEqual({
      entities: [
        {
          key: id(1),
          entityId: id(1),
          entries: [
            { languageCode: 'pl-PL', path: '/c/wiertarki/pl-1', logicalPath: '/c/wiertarki/pl-1', lastModified: new Date(CHANGED) },
            { languageCode: 'en-US', path: '/en/c/drills/en-1', logicalPath: '/c/drills/en-1', lastModified: new Date(CHANGED) },
          ],
          xDefaultPath: '/c/wiertarki/pl-1',
        },
      ],
      next: null,
    });
  });

  it('leaves out a version without products, and a page with none left', async () => {
    const { source } = harness([page(1), page(2)], (pageId, languageCode) => pageId === id(2) || languageCode === 'pl-PL');
    const { entities } = await source.list(channel, all, 10);
    expect(entities.map((entity) => entity.entityId)).toEqual([id(1)]);
    expect(entities[0]!.entries.map((entry) => entry.languageCode)).toEqual(['en-US']);
    expect(entities[0]!.xDefaultPath).toBeNull();
  });

  it('leaves out inactive pages, unusable filters, categories the channel does not show and languages it does not offer', async () => {
    const { source, reads } = harness([
      page(1, { isActive: false }),
      page(2, { filters: [{ attributeKey: 'brand', values: ['gone'] }] }),
      page(3, { categoryId: HIDDEN }),
      page(4, {}, ['de-DE']),
      page(5, {}, ['en-US', 'de-DE']),
    ]);
    const { entities } = await source.list(channel, all, 10);
    expect(entities.map((entity) => [entity.entityId, entity.entries.map((entry) => entry.languageCode)])).toEqual([[id(5), ['en-US']]]);
    // Only what may be listed costs a product read.
    expect(reads.nonEmpty).toHaveBeenCalledTimes(1);
  });

  it('pages by id between the bounds, and goes on past a page of pages that list nothing', async () => {
    const { source, reads } = harness([1, 2, 3, 4, 5, 6].map((n) => page(n)), (pageId) => pageId === id(2) || pageId === id(3));
    const seen: string[][] = [];
    let after: string | null = id(1);
    do {
      const answer = await source.list(channel, { after, before: id(6) }, 2);
      expect(answer.entities.length).toBeLessThanOrEqual(2);
      seen.push(answer.entities.map((entity) => entity.key));
      after = answer.next;
    } while (after !== null);
    expect(seen).toEqual([[], [id(4), id(5)]]);
    expect(reads.reachablePaths).toHaveBeenCalledWith([DRILLS], channel.id);
  });
});

describe('what the landing source reports', () => {
  const PAGE = id(1);
  const event = (cause: 'write' | 'category') => ({
    eventId: id(90),
    occurredAt: CHANGED,
    landingPageIds: [PAGE],
    salesChannelIds: [channel.id],
    categoryIds: [DRILLS],
    cause,
  });

  it.each(['write', 'category'] as const)('a %s change names its pages', (cause) => {
    const { source } = harness([]);
    // Nobody listens yet: a no-op.
    reportLandingChange(source, event(cause));
    const seen: SitemapChange[] = [];
    source.connect((change) => seen.push(change));
    reportLandingChange(source, event(cause));
    expect(seen).toEqual([{ salesChannelIds: [channel.id], entityIds: [PAGE] }]);
  });

  it('an event it cannot read marks everything', () => {
    const { source } = harness([]);
    const seen: SitemapChange[] = [];
    source.connect((change) => seen.push(change));
    reportLandingChange(source, { nonsense: true });
    expect(seen).toEqual([{ salesChannelIds: null, entityIds: null }]);
  });
});
