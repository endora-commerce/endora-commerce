import { describe, expect, it } from 'vitest';
import type { CatalogSellableProductQuery, FilterLandingPageValidateRequest } from '@endora-commerce/contracts';
import { LandingPageAdminService, type LandingCatalog, type LandingChannel, type LandingChannels } from './landing-page-admin.service.js';
import type { LandingPageWriter } from './landing-page-writer.js';
import type { LandingRedirectShadowSource } from './landing-redirect-shadows.js';

/**
 * `specs/218-filter-landing-pages/` research R-11, `contracts/admin-api.md` §2 — what one
 * `POST …/validate` reads of the catalogue. The editor asks it once per settled change, for every
 * language at once, so its cost is per request: the category's product subtree and the channel's
 * membership of it are read **once**, the filtered count once per counted language, and the
 * category-wide count — the comparison `LANDING_DUPLICATES_CATEGORY` needs — once per counted
 * language too. A request with nothing to count reads no subtree at all.
 */

const CHANNEL = '11111111-1111-4111-8111-111111111111';
const CATEGORY = '22222222-2222-4222-8222-222222222222';

const channel: LandingChannel = {
  id: CHANNEL,
  code: 'web',
  active: true,
  languages: ['pl-PL', 'en-US', 'de-DE'],
  defaultLanguage: 'pl-PL',
  prefixDefaultLanguage: false,
};

interface Reads {
  subtree: number;
  membership: number;
  counts: Array<{ language: string | null | undefined; all: boolean }>;
}

function service(
  options: { paths?: Map<string, string> | null; filtered?: number; all?: number; redirectShadows?: LandingRedirectShadowSource } = {},
): { service: LandingPageAdminService; reads: Reads } {
  const reads: Reads = { subtree: 0, membership: 0, counts: [] };
  const paths = options.paths === undefined ? new Map([['pl-PL', '/c/wiertarki'], ['en-US', '/c/drills'], ['de-DE', '/c/bohrer']]) : options.paths;
  const catalog: LandingCatalog = {
    attributes: async () => [],
    categories: async () => [],
    allCategories: async () => [],
    reachablePaths: async () => (paths === null ? new Map() : new Map([[CATEGORY, paths]])),
    productIdsInSubtree: async () => {
      reads.subtree += 1;
      return ['p1', 'p2', 'p3'];
    },
    countSellable: async (query: Omit<CatalogSellableProductQuery, 'afterId' | 'limit'>) => {
      const all = query.filter.kind === 'all';
      reads.counts.push({ language: query.scope?.languageTag, all });
      return all ? (options.all ?? 3) : (options.filtered ?? 2);
    },
  };
  const channels: LandingChannels = {
    listAll: async () => [],
    storefrontOrigin: async () => null,
    getById: async (id) => (id === CHANNEL ? channel : null),
    productsInChannel: async (_channelId, ids) => {
      reads.membership += 1;
      return [...ids];
    },
  };
  const writer = { check: async () => ({ refusals: [], prepared: null }) } as unknown as LandingPageWriter;
  return {
    reads,
    service: new LandingPageAdminService({
      emFactory: () => {
        throw new Error('validate of a new page reads none of the module tables');
      },
      commandBus: {} as never,
      writer,
      catalog,
      channels,
      ...(options.redirectShadows === undefined ? {} : { redirectShadows: options.redirectShadows }),
    }),
  };
}

const version = (languageCode: string, slug: string) => ({
  languageCode,
  slug,
  title: slug,
  metaDescription: null,
  heading: slug,
  introContent: null,
  footerContent: null,
});

function request(languages: ReturnType<typeof version>[]): FilterLandingPageValidateRequest {
  return {
    salesChannelId: CHANNEL,
    categoryId: CATEGORY,
    code: 'drills-bosch',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    isActive: true,
    position: 0,
    languages,
    acceptedRedirectWarnings: [],
  };
}

describe('LandingPageAdminService.validate — reads per request (research R-11)', () => {
  it('reads the subtree and its channel membership once for every language of the request', async () => {
    const { service: s, reads } = service();
    const answer = await s.validate(request([version('pl-PL', 'bosch'), version('en-US', 'bosch'), version('de-DE', 'bosch')]));
    expect(reads.subtree).toBe(1);
    expect(reads.membership).toBe(1);
    expect(answer.matchingProducts).toEqual([
      { languageCode: 'pl-PL', count: 2, categoryCount: 3, approximate: true },
      { languageCode: 'en-US', count: 2, categoryCount: 3, approximate: true },
      { languageCode: 'de-DE', count: 2, categoryCount: 3, approximate: true },
    ]);
  });

  it('counts the filter and the whole category once per counted language, never more', async () => {
    const { service: s, reads } = service();
    await s.validate(request([version('pl-PL', 'bosch'), version('en-US', 'bosch')]));
    const filtered = reads.counts.filter((read) => !read.all).map((read) => read.language);
    const categoryWide = reads.counts.filter((read) => read.all).map((read) => read.language);
    expect(filtered.sort()).toEqual(['en-US', 'pl-PL']);
    expect(categoryWide.sort()).toEqual(['en-US', 'pl-PL']);
  });

  it('reads no subtree when no language of the request is one the channel offers', async () => {
    const { service: s, reads } = service();
    const answer = await s.validate(request([version('fr-FR', 'bosch')]));
    expect(reads.subtree).toBe(0);
    expect(reads.membership).toBe(0);
    expect(reads.counts).toEqual([]);
    expect(answer.matchingProducts).toEqual([]);
    expect(answer.warnings).toEqual([]);
  });

  it('reads no subtree while the category is unavailable on the channel, and answers no counts', async () => {
    const { service: s, reads } = service({ paths: null });
    const answer = await s.validate(request([version('pl-PL', 'bosch')]));
    expect(reads.subtree).toBe(0);
    expect(answer.matchingProducts).toBeNull();
  });

  it('warns per language: nothing matches, or exactly what the bare category lists', async () => {
    const none = service({ filtered: 0 });
    expect((await none.service.validate(request([version('pl-PL', 'bosch')]))).warnings).toEqual([
      { code: 'LANDING_NO_MATCHING_PRODUCTS', languageCode: 'pl-PL' },
    ]);
    const same = service({ filtered: 3, all: 3 });
    expect((await same.service.validate(request([version('en-US', 'bosch')]))).warnings).toEqual([
      { code: 'LANDING_DUPLICATES_CATEGORY', languageCode: 'en-US' },
    ]);
  });
});

describe('LandingPageAdminService.validate — redirect rules at the new addresses (T072, FR-031)', () => {
  const RULE = '33333333-3333-4333-8333-333333333333';
  const shadows = (present: boolean): LandingRedirectShadowSource => ({
    isPresent: () => present,
    port: () => ({
      rulesAtSources: async (_channelId, items) =>
        items.map((item) => (item.languageCode === 'pl-PL' && item.logicalPath === '/c/wiertarki/bosch' ? [{ ruleId: RULE, applies: 'always' as const }] : [])),
    }),
  });

  it('warns LANDING_ADDRESS_SHADOWS_REDIRECT per rule at an address the save gives the page', async () => {
    const { service: s } = service({ filtered: 2, all: 3, redirectShadows: shadows(true) });
    expect((await s.validate(request([version('pl-PL', 'bosch'), version('en-US', 'bosch')]))).warnings).toEqual([
      { code: 'LANDING_ADDRESS_SHADOWS_REDIRECT', languageCode: 'pl-PL', ruleId: RULE, applies: 'always' },
    ]);
  });

  it('warns nothing of redirects while URL redirects is absent', async () => {
    const { service: s } = service({ filtered: 2, all: 3, redirectShadows: shadows(false) });
    expect((await s.validate(request([version('pl-PL', 'bosch')]))).warnings).toEqual([]);
  });
});
