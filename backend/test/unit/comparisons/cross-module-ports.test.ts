import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type {
  CatalogAttributeReadPort,
  CatalogAttributeView,
  CatalogGalleryPort,
  CatalogProductReadPort,
  CatalogProductRecord,
  CustomerAccountReadPort,
  CustomerAccountRecord,
} from '@endora-commerce/contracts';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { ComparableAttributeProjection } from '../../../../packages/modules/comparisons/src/backend/services/comparable-attribute-projection.js';
import { ComparisonAdminService } from '../../../../packages/modules/comparisons/src/backend/services/comparison-admin.service.js';
import {
  ComparisonService,
  ProductNotFoundError,
  type ComparisonOwner,
} from '../../../../packages/modules/comparisons/src/backend/services/comparison-service.js';
import { ShareTokenGenerator } from '../../../../packages/modules/comparisons/src/backend/services/share-token-generator.js';

/**
 * Issue #259 — `addProduct` narrows to the channel it was handed, through the
 * kernel bridge accessor. These cases never reach that call (the product is
 * absent, or the exercise is a read), so a port that throws on every method is
 * the assertion that they do not.
 */
/**
 * Feature 163 — `catalog`'s availability answer, which replaced the channel
 * bridge in this service: every column is available, so the cases here read
 * as they did.
 */
const availableEverywhere = {
  filterAvailable: async (ids: readonly string[]) => new Set(ids),
  // Feature 163 (FR-100) — no channel rule here: each record's own minimum stands.
  effectiveOrderRules: async () => new Map<string, { minOrderQuantity: number | null; returnable: boolean }>(),
  // Feature 163 (SEC-2) — consulted only for an id `filterAvailable` dropped, and it drops none here.
  describeChannelAvailability: async () => new Map(),
};


/**
 * Feature 075, Phase C — `comparisons` asks `catalog` and `customer_accounts`
 * for their rows instead of querying their tables (FR-012).
 *
 * Both reads used to be `em.find(<their entity>, …)` from inside this module,
 * which is the shape Principle XVII cannot gate: deactivation drops no tables,
 * so a comparison kept resolving product names and owner e-mails out of a
 * module an operator had switched off. Through a port the same read answers
 * 503 `MODULE_DISABLED`, and both edges are binding dependencies this module's
 * manifest already declares.
 *
 * These cases assert the demand, not the plumbing: an `EntityManager` that
 * **refuses** to serve a foreign entity, plus stub ports, must be enough. A
 * fake that would notice the old query is what makes the test able to fail.
 */

const OWNER: ComparisonOwner = { kind: 'customer', customerAccountId: '00000000-0000-4000-8000-781000000106' };

function productRecord(id: string): CatalogProductRecord {
  return {
    id,
    sku: `SKU-${id}`,
    slug: `slug-${id}`,
    type: 'simple',
    status: 'active',
    name: `Product ${id}`,
    description: null,
    stockMode: null,
    visibility: 'public',
    attributeValues: {},
    allowedOrganizationIds: [],
    attributeSetId: 'set-1',
    downloadAssetId: null,
    downloadUrl: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    archivedAt: null,
    deletedAt: null,
    manageStock: false,
    backorderEnabled: false,
    lowStockThreshold: null,
    lowStockThresholdMode: 'cumulative',
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    minOrderQuantity: null,
    returnable: false,
  };
}

function accountRecord(id: string, email: string): CustomerAccountRecord {
  return {
    id,
    organizationId: 'org-1',
    email,
    firstName: 'Ada',
    lastName: 'Lovelace',
    organizationRoleId: '00000000-0000-4000-8000-0000000170b2',
    emailVerifiedAt: null,
    twoFactorEnabled: false,
    lastLoginAt: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    customFieldValues: {},
    deletedAt: null,
    customerGroupId: null,
    subtreeRollupEnabled: false,
    blockedAt: null,
    blockReason: null,
    blockSource: null,
    blockedByAdminUserId: null,
    blockedByCustomerAccountId: null,
    deletionRequestedByAdminUserId: null,
    anonymizedAt: null,
    preferredLanguage: null,
  };
}

/**
 * An `EntityManager` that serves this module's own rows and refuses every
 * other module's. `handlers` is keyed by entity class name.
 */
function fakeEm(handlers: Record<string, unknown>): () => EntityManager {
  const dispatch = (entity: { name?: string }, fallback: unknown): unknown => {
    const name = entity.name ?? '(anonymous)';
    if (!(name in handlers)) {
      throw new Error(
        `comparisons queried '${name}' directly — that row belongs to another module`,
      );
    }
    return handlers[name] ?? fallback;
  };
  const em = {
    findOne: async (entity: { name?: string }) => dispatch(entity, null),
    find: async (entity: { name?: string }) => dispatch(entity, []),
    getConnection: () => ({ execute: async () => [] }),
  };
  return () => em as unknown as EntityManager;
}

const settingsStub = {
  get: async () => 4,
} as unknown as SettingsService;

/**
 * Feature 075 / D-87 — `catalog`'s gallery port. These cases are about
 * entitlement and prices, so a port that answers "no base image" for every
 * requested id is all they need from it; the map holding one entry per
 * requested id is the part of the contract the view indexes on.
 */
const imagelessGallery = {
  baseImageUrls: async (ids: readonly string[]) =>
    new Map<string, string | null>(ids.map((id) => [id, null])),
  baseImages: async (ids: readonly string[]) =>
    new Map<string, { assetId: string; url: string } | null>(ids.map((id) => [id, null])),
} as unknown as CatalogGalleryPort;

const attributePortStub: CatalogAttributeReadPort = {
  listAll: async () => [],
  getByIdOrKey: async () => null,
  listByFlag: async () => [] as CatalogAttributeView[],
  optionLabelIndex: async () => new Map(),
};

describe('comparisons — catalog rows arrive over catalogProductReadPort', () => {
  it('asks the port whether the product exists, and never the catalog table', async () => {
    const asked: string[] = [];
    const catalogProducts: CatalogProductReadPort = {
      findById: async (id) => {
        asked.push(id);
        return null;
      },
      findByIds: async () => [],
      findBySku: async () => null,
      findBySkus: async () => [],
      countByIds: async () => 0,
      listAll: async () => [],
      listPricingRefs: async () => [],
      findPricingRefsByIds: async () => [],
      listVariantsByProductIds: async () => [],
      describeVariants: async () => [],
      findVariantsBySkus: async () => [],
      findVariantInProduct: async () => null,
      findPackagingUnitInProduct: async () => null,
      listPackagingUnitsByProductIds: async () => [],
      listLinksBySourceIds: async () => [],
      listAccessoryLinksBySourceIds: async () => [],
      listValueOverridesByProductIds: async () => [],
      listProductIdsByAttributeValue: async () => [],
      pageProductsByAdminName: async () => ({ ids: [], total: 0 }),
      listChannelStatuses: async () => new Map(),
    };

    const service = new ComparisonService(
      fakeEm({ Comparison: null, ComparisonProduct: [] }),
      new ComparableAttributeProjection(),
      new ShareTokenGenerator(),
      catalogProducts,
      availableEverywhere,
      imagelessGallery,
      settingsStub,
      attributePortStub,
    );

    await expect(service.addProduct(OWNER, 'channel-1', 'prod-9')).rejects.toBeInstanceOf(
      ProductNotFoundError,
    );
    expect(asked).toEqual(['prod-9']);
  });

  it('reads the comparison columns through findByIds', async () => {
    const asked: string[][] = [];
    const catalogProducts: CatalogProductReadPort = {
      findById: async () => null,
      findByIds: async (ids) => {
        asked.push([...ids]);
        return ids.map((id) => productRecord(id));
      },
      findBySku: async () => null,
      findBySkus: async () => [],
      countByIds: async () => 0,
      listAll: async () => [],
      listPricingRefs: async () => [],
      findPricingRefsByIds: async () => [],
      listVariantsByProductIds: async () => [],
      describeVariants: async () => [],
      findVariantsBySkus: async () => [],
      findVariantInProduct: async () => null,
      findPackagingUnitInProduct: async () => null,
      listPackagingUnitsByProductIds: async () => [],
      listLinksBySourceIds: async () => [],
      listAccessoryLinksBySourceIds: async () => [],
      listValueOverridesByProductIds: async () => [],
      listProductIdsByAttributeValue: async () => [],
      pageProductsByAdminName: async () => ({ ids: [], total: 0 }),
      listChannelStatuses: async () => new Map(),
    };

    const service = new ComparisonService(
      fakeEm({
        ComparisonProduct: [
          { productId: 'prod-1', position: 0, addedAt: new Date('2026-02-01T00:00:00.000Z') },
        ],
        SalesChannel: null,
      }),
      new ComparableAttributeProjection(),
      new ShareTokenGenerator(),
      catalogProducts,
      availableEverywhere,
      imagelessGallery,
      settingsStub,
      attributePortStub,
      { resolveListingPriceDetails: async () => new Map() },
    );

    const view = await service.buildOwnerView(
      {
        id: '00000000-0000-4000-8000-781000000107',
        shareToken: 'tok',
        displayMode: 'all',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as never,
      'channel-1',
    );

    expect(asked).toEqual([['prod-1']]);
    expect(view.products.map((p) => p.sku)).toEqual(['SKU-prod-1']);
  });
});

describe('comparisons — owner e-mail arrives over customerAccountReadPort', () => {
  it('resolves the owner through the port rather than the customer_accounts table', async () => {
    const asked: string[] = [];
    const customerAccounts = {
      findById: async (id: string) => {
        asked.push(id);
        return accountRecord(id, 'buyer@example.test');
      },
      findByIds: async () => [],
    } as unknown as CustomerAccountReadPort;

    const admin = new ComparisonAdminService(
      fakeEm({
        Comparison: {
          id: '00000000-0000-4000-8000-781000000107',
          shareToken: 'tok',
          customerAccountId: '00000000-0000-4000-8000-781000000106',
          anonymousToken: null,
          salesChannelId: 'channel-1',
          displayMode: 'all',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        SalesChannel: { id: 'channel-1', code: 'web' },
      }),
      {
        buildOwnerView: async () => ({
          id: '00000000-0000-4000-8000-781000000107',
          shareToken: 'tok',
          displayMode: 'all' as const,
          maxProducts: 4,
          products: [],
          comparableAttributes: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        }),
      } as never,
      customerAccounts,
    );

    const detail = await admin.detail('00000000-0000-4000-8000-781000000107');

    expect(asked).toEqual(['00000000-0000-4000-8000-781000000106']);
    expect(detail.owner).toEqual({
      kind: 'customer',
      customerAccountId: '00000000-0000-4000-8000-781000000106',
      email: 'buyer@example.test',
      anonymousToken: null,
    });
    expect(detail.salesChannel.code).toBe('web');
  });
});

describe('comparisons — a column carries the product’s values in the reader’s channel (spec 163)', () => {
  it('T113a links to the effective key at (channel, language); FR-100 shows the channel’s minimum', async () => {
    const catalogProducts = {
      findByIds: async (ids: readonly string[]) => ids.map((id) => productRecord(id)),
      listValueOverridesByProductIds: async () => [],
    } as unknown as CatalogProductReadPort;
    const askedKeys: Array<[string[], string]> = [];
    const service = new ComparisonService(
      fakeEm({
        ComparisonProduct: [{ productId: 'prod-1', position: 0, addedAt: new Date('2026-02-01T00:00:00.000Z') }],
        SalesChannel: { id: 'channel-1', defaultCurrency: 'PLN', defaultLanguage: 'de-DE' },
      }),
      new ComparableAttributeProjection(),
      new ShareTokenGenerator(),
      catalogProducts,
      {
        filterAvailable: async (ids: readonly string[]) => new Set(ids),
        effectiveOrderRules: async (ids: readonly string[]) =>
          new Map(ids.map((id) => [id, { minOrderQuantity: 7, returnable: false }] as const)),

        describeChannelAvailability: async () => new Map(),
      },
      imagelessGallery,
      settingsStub,
      attributePortStub,
      { resolveListingPriceDetails: async () => new Map() },
      undefined,
      undefined,
      {
        effectiveKeys: async (ids: readonly string[], channelId: string) => {
          askedKeys.push([[...ids], channelId]);
          return new Map([['prod-1', new Map([['de-DE', 'bohrer-kit'], ['pl-PL', 'zestaw']])]]);
        },
      },
    );
    const view = await service.buildOwnerView(
      {
        id: '00000000-0000-4000-8000-781000000107',
        shareToken: 'tok',
        displayMode: 'all',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      } as never,
      'channel-1',
    );
    expect(askedKeys).toEqual([[['prod-1'], 'channel-1']]);
    expect(view.products[0]).toMatchObject({ slug: 'bohrer-kit', minOrderQuantity: 7 });
  });
});
