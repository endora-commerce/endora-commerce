import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogCategoryRecord } from '@endora-commerce/contracts';
import { StorefrontResolver } from './storefront-resolver.js';
import type { MegamenuCrossModulePorts } from './cross-module-ports.js';

/**
 * Feature 214 (FR-011; review of #2740, L-1) — a menu's category links use the category's effective
 * URL key in the **channel language the request names**, resolved as every storefront read resolves
 * it (`resolveScopeLanguage`): `en` on a channel offering `en-US` is `en-US`, so the link is the
 * en-US key, not the Global key one redirect away.
 */

const DRILLS = '00000000-0000-4000-8000-0000000000d1';

const record: CatalogCategoryRecord = {
  id: DRILLS,
  parentCategoryId: null,
  name: { 'pl-PL': 'Wiertarki', 'en-US': 'Drills' },
  slug: 'drills',
  sortOrder: 0,
  metaTitleOverride: null,
  metaDescriptionOverride: null,
  customFieldValues: {},
  isActive: true,
  inventoryThresholdHigh: null,
  inventoryThresholdMedium: null,
  inventoryThresholdLow: null,
  mainImageAssetId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  deletedAt: null,
};

function resolverFor(): StorefrontResolver {
  const answers: unknown[][] = [
    [{ id: 'menu-1', name: 'Main' }],
    [
      {
        id: 'item-1',
        parent_id: null,
        position: 0,
        kind: 'category-link',
        labels: {},
        descriptions: {},
        target: { categoryId: DRILLS },
        presentation: null,
        alignment: null,
        audience: null,
        click_navigates: true,
      },
    ],
  ];
  const em = { execute: vi.fn(async () => answers.shift() ?? []) } as unknown as EntityManager;
  const ports = {
    categories: {
      findById: vi.fn(),
      listAll: vi.fn(async () => [record]),
      effectiveUrlKeys: vi.fn(async () => new Map([[DRILLS, new Map([['pl-PL', 'wiertarki'], ['en-US', 'drills-en']])]])),
    },
    pages: { findStorefrontLinks: vi.fn(async () => []) },
  } as unknown as MegamenuCrossModulePorts;
  return new StorefrontResolver(() => em, ports);
}

const channel = { id: 'ch-web', code: 'web', defaultLanguage: 'pl-PL' };

describe('StorefrontResolver — category links on the request language\'s effective key', () => {
  it.each([
    ['en-US', '/c/drills-en'],
    ['en', '/c/drills-en'],
    ['EN-us', '/c/drills-en'],
    ['pl-PL', '/c/wiertarki'],
    ['pl', '/c/wiertarki'],
  ])('language %s links on %s', async (language, url) => {
    const menu = await resolverFor().resolveByChannelAndLanguage({ resolvedChannel: channel, language });
    expect(menu?.items.map((item) => item.url)).toEqual([url]);
  });
});
