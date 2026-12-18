import type { EntityManager } from '@mikro-orm/postgresql';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CatalogCategoryReadPort,
  CatalogCategoryRecord,
  CatalogProductReadPort,
  ChannelMemberEntityType,
  CmsPageReadPort,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { SitemapGeneratorService } from './sitemap-generator.service.js';
import { StorefrontAddressService } from './storefront-address.service.js';

/**
 * Feature 214 (T028; `contracts/storefront-api.md` §5; FR-011) — the backend sitemap lists each
 * category once per channel language, on its **effective** URL key there (`catalogCategoryReadPort
 * .effectiveUrlKeys`), under the language's prefix through `categoryPath`. The membership filter and
 * the activation filter are unchanged: only the channel's member categories, only active ones.
 */

const CHANNEL = {
  id: 'chan-1',
  code: 'web',
  name: { 'en-US': 'Web' },
  defaultLanguage: 'pl-PL',
  languages: ['pl-PL', 'en-US'],
  prefixDefaultLanguage: true,
  active: true,
  systemDefault: true,
};

function categoryRecord(id: string, overrides: Partial<CatalogCategoryRecord> = {}): CatalogCategoryRecord {
  return {
    id,
    parentCategoryId: null,
    name: { 'en-US': `Category ${id}` },
    slug: `cat-${id}`,
    sortOrder: 0,
    metaTitleOverride: null,
    metaDescriptionOverride: null,
    customFieldValues: {},
    isActive: true,
    inventoryThresholdHigh: null,
    inventoryThresholdMedium: null,
    inventoryThresholdLow: null,
    mainImageAssetId: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    ...overrides,
  };
}

function fakeEm(): () => EntityManager {
  const rows: Record<string, unknown> = { SalesChannel: CHANNEL, SitemapCache: null };
  const em = {
    findOne: async (entity: { name?: string }) => rows[entity.name ?? ''] ?? null,
    find: async () => [],
    create: (_entity: unknown, data: Record<string, unknown>) => ({ id: 'row-1', ...data }),
    persist: () => ({ flush: async () => undefined }),
    flush: async () => undefined,
  };
  return () => em as unknown as EntityManager;
}

function membership(categories: string[]): SalesChannelMembershipPort {
  return {
    listEntityIdsForChannel: async (_channelId: string, entityType: ChannelMemberEntityType, page = 0, pageSize = 100) => {
      const all = entityType === 'category' ? categories : [];
      return { entityIds: all.slice(page * pageSize, (page + 1) * pageSize), total: all.length };
    },
  } as unknown as SalesChannelMembershipPort;
}

describe('the sitemap\'s category URLs on effective keys (feature 214)', () => {
  beforeEach(() => {
    vi.stubEnv('STOREFRONT_BASE_URL', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('one URL per channel language on the effective key there; membership and activation filter as before', async () => {
    const asked: Array<{ ids: readonly string[]; channelId: string }> = [];
    const categories = {
      findByIds: async (ids: readonly string[]) =>
        ids.map((id) => (id === 'c-off' ? categoryRecord(id, { isActive: false, slug: 'off' }) : categoryRecord(id, { slug: 'drills' }))),
      listAll: async () => [categoryRecord('c-1', { slug: 'drills' }), categoryRecord('c-off', { isActive: false, slug: 'off' })],
      effectiveUrlKeys: async (ids: readonly string[], channelId: string) => {
        asked.push({ ids, channelId });
        return new Map([['c-1', new Map([['pl-PL', 'wiertarki'], ['en-US', 'drills-en']])]]);
      },
    } as unknown as CatalogCategoryReadPort;

    const service = new SitemapGeneratorService(
      fakeEm(),
      new StorefrontAddressService(null, { fallbackUrl: 'https://shop.test' }),
      membership(['c-1', 'c-off']),
      { findByIds: async () => [] } as unknown as CatalogProductReadPort,
      categories,
      { findByIds: async () => [] } as unknown as CmsPageReadPort,
      { describeChannelAvailability: async () => new Map() },
      { effectiveKeys: async () => new Map() },
      { baseUrl: 'https://shop.test', staleAfterMs: 0 },
    );

    const { payload } = await service.regenerateForChannel('web');

    expect(asked).toEqual([{ ids: ['c-1'], channelId: 'chan-1' }]);
    expect(payload).toContain('<loc>https://shop.test/pl/c/wiertarki</loc>');
    expect(payload).toContain('<loc>https://shop.test/en/c/drills-en</loc>');
    // Neither the Global key nor the inactive member is listed.
    expect(payload).not.toContain('/c/drills<');
    expect(payload).not.toContain('/c/off');
  });

  it('a category the key map does not answer is listed on its Global key', async () => {
    const service = new SitemapGeneratorService(
      fakeEm(),
      new StorefrontAddressService(null, { fallbackUrl: 'https://shop.test' }),
      membership(['c-1']),
      { findByIds: async () => [] } as unknown as CatalogProductReadPort,
      {
        findByIds: async (ids: readonly string[]) => ids.map((id) => categoryRecord(id, { slug: 'drills' })),
        listAll: async () => [categoryRecord('c-1', { slug: 'drills' })],
        effectiveUrlKeys: async () => new Map(),
      } as unknown as CatalogCategoryReadPort,
      { findByIds: async () => [] } as unknown as CmsPageReadPort,
      { describeChannelAvailability: async () => new Map() },
      { effectiveKeys: async () => new Map() },
      { baseUrl: 'https://shop.test', staleAfterMs: 0 },
    );

    const { payload } = await service.regenerateForChannel('web');

    expect(payload).toContain('<loc>https://shop.test/pl/c/drills</loc>');
    expect(payload).toContain('<loc>https://shop.test/en/c/drills</loc>');
  });

  it('a member category under an inactive or deleted ancestor is not listed: its key answers 404 (review of #2740, L-2)', async () => {
    const tree = [
      categoryRecord('p-off', { isActive: false, slug: 'hidden' }),
      categoryRecord('c-under-off', { parentCategoryId: 'p-off', slug: 'under-hidden' }),
      categoryRecord('c-under-missing', { parentCategoryId: 'p-deleted', slug: 'under-deleted' }),
      categoryRecord('p-on', { slug: 'tools' }),
      categoryRecord('c-under-on', { parentCategoryId: 'p-on', slug: 'drills' }),
    ];
    const asked: string[][] = [];
    const service = new SitemapGeneratorService(
      fakeEm(),
      new StorefrontAddressService(null, { fallbackUrl: 'https://shop.test' }),
      membership(['c-under-off', 'c-under-missing', 'c-under-on']),
      { findByIds: async () => [] } as unknown as CatalogProductReadPort,
      {
        findByIds: async (ids: readonly string[]) => tree.filter((c) => ids.includes(c.id)),
        // `liveOnly`: the soft-deleted parent `p-deleted` is not in the answer.
        listAll: async () => tree,
        effectiveUrlKeys: async (ids: readonly string[]) => {
          asked.push([...ids]);
          return new Map();
        },
      } as unknown as CatalogCategoryReadPort,
      { findByIds: async () => [] } as unknown as CmsPageReadPort,
      { describeChannelAvailability: async () => new Map() },
      { effectiveKeys: async () => new Map() },
      { baseUrl: 'https://shop.test', staleAfterMs: 0 },
    );

    const { payload } = await service.regenerateForChannel('web');

    expect(payload).toContain('<loc>https://shop.test/pl/c/drills</loc>');
    expect(payload).not.toContain('/c/under-hidden');
    expect(payload).not.toContain('/c/under-deleted');
    expect(asked).toEqual([['c-under-on']]);
  });
});
