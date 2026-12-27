import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type {
  CatalogAttributeReadPort,
  CatalogProductReadPort,
  CatalogProductRecord,
  OrganizationDetailsPort,
  OrganizationRecord,
  ProductSummary,
} from '@endora-commerce/contracts';
import { SearchIndexer } from './search-indexer.js';
import {
  createSuggestionPricingEnricher,
  type SuggestionPriceResolverPort,
} from './suggestion-pricing-enricher.js';

/**
 * Feature 075, Phase C — `search` asks `catalog` and `organizations` for their
 * rows instead of querying their tables (FR-012).
 *
 * Both reads used to be `em.find(<their entity>, …)` from inside this module,
 * which is the shape Principle XVII cannot gate: deactivation drops no tables,
 * so the indexer kept rewriting Meilisearch documents and the typeahead kept
 * pricing hits out of modules an operator had switched off. Through a port the
 * same read answers 503 `MODULE_DISABLED`, and both owners are binding
 * `dependencies` of this module's manifest.
 *
 * These cases assert the demand, not the plumbing: an `EntityManager` that
 * **refuses** to serve any entity, plus stub ports, must be enough. A fake that
 * would notice the old query is what makes the test able to fail — before the
 * cut, `upsertProduct` threw out of the fake's `findOne(Product, …)` and the
 * enricher threw out of its `find`.
 */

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

function organizationRecord(id: string, customerGroupId: string | null): OrganizationRecord {
  return {
    id,
    name: 'Acme',
    legalName: null,
    taxId: '1234567890',
    status: 'active',
    vatStatus: 'vat_payer',
    isPersonal: false,
    customerGroupId,
    registeredAddress: { street: 'Main 1', city: 'Warsaw', postalCode: '00-001', country: 'PL' },
    orderConfirmationEmails: [],
    vatValidatedAt: null,
    vatValidationProvider: null,
    vatValidationOutcome: null,
    blockedReason: null,
    blockedAt: null,
    rejectedReason: null,
    rejectedAt: null,
    approvedAt: null,
    approvedByAdminUserId: null,
    fulfilmentStrategy: null,
    fulfilmentStrategyWarehouseOrder: null,
    parentId: null,
    path: `/${id}/`,
    creditInheritanceMode: null,
    customFieldValues: {},
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
    convertedToCompanyAt: null,
  };
}

/**
 * An `EntityManager` that refuses every entity read. `search` owns one table
 * (`search_phrase_records`) and neither path here touches it, so "refuse
 * everything" is the sharpest fake available: any surviving `em.find` /
 * `em.findOne` of another module's row fails loudly, naming the class.
 */
function refusingEm(): EntityManager {
  const refuse = (entity: { name?: string }): never => {
    throw new Error(
      `search queried '${entity.name ?? '(anonymous)'}' directly — that row belongs to another module`,
    );
  };
  return {
    findOne: async (entity: { name?: string }) => refuse(entity),
    find: async (entity: { name?: string }) => refuse(entity),
    // A raw statement is refused rather than answered with `[]`: this module's
    // remaining boundary crossings were SQL (D-87), and a fake that hands back
    // "no rows" hides the crossing instead of failing on it.
    execute: async (sql: string) => {
      throw new Error(`search ran raw SQL across a module boundary: ${sql}`);
    },
    getConnection: () => ({
      execute: async (sql: string) => {
        throw new Error(`search ran raw SQL across a module boundary: ${sql}`);
      },
    }),
  } as unknown as EntityManager;
}

/**
 * A port that must not be consulted on the path under test. It answers with a
 * throw rather than an empty result: "nobody asked" and "the owner had nothing"
 * are different facts, and a stub that renders the first as the second is the
 * fixture-substitution shape `check:fixture-substitution` refuses.
 */
function notReached<T>(name: string): T {
  return new Proxy({} as object, {
    get: (_target, property) => () => {
      throw new Error(`search reached ${name}.${String(property)} on a path that must not`);
    },
  }) as T;
}

const attributeRead = {
  listAll: async () => [],
  listByFlag: async () => [],
  getByIdOrKey: async () => null,
  optionLabelIndex: async () => new Map(),
} as unknown as CatalogAttributeReadPort;

describe('search — the catalog and organizations reads go through ports', () => {
  it('resolves a product for the incremental index upsert from catalogProductReadPort', async () => {
    const asked: string[][] = [];
    const products = {
      findByIds: async (ids: readonly string[]) => {
        asked.push([...ids]);
        return [];
      },
      listValueOverridesByProductIds: async () => [],
    } as unknown as CatalogProductReadPort;

    const indexer = new SearchIndexer({
      attributeRead,
      products,
      // None is reached: the product read answers "no such product", and with
      // no channel to reconcile there is nobody else to ask.
      categories: notReached('catalogCategoryReadPort'),
      channelMembership: notReached('salesChannelMembershipPort'),
      availability: notReached('catalogProductAvailabilityPort'),
    });
    // Spec 202 (R-22): the upsert is `syncProducts` of one id, which reads the
    // product in its batched form and reconciles every channel index. The one
    // `SalesChannel` read is the kernel's table; it answers no channel, so the
    // method returns before it reaches Meilisearch — the reach this case needs,
    // since the read under test happens first.
    const refusing = refusingEm();
    const em = {
      ...refusing,
      find: async (entity: { name?: string }, ...rest: unknown[]) =>
        entity.name === 'SalesChannel' ? [] : (refusing.find as (...a: unknown[]) => unknown)(entity, ...rest),
    } as unknown as EntityManager;
    const touched = await indexer.upsertProduct(em, 'p1');

    expect(touched).toEqual([]);
    expect(asked).toEqual([['p1']]);
  });

  it('prices a suggestion from the product and organisation rows the owners hand over', async () => {
    const askedProductIds: string[][] = [];
    const askedOrgIds: string[] = [];
    const products = {
      findByIds: async (ids: readonly string[]) => {
        askedProductIds.push([...ids]);
        return ids.map((id) => productRecord(id));
      },
    } as unknown as CatalogProductReadPort;
    const organizations = {
      findById: async (id: string) => {
        askedOrgIds.push(id);
        return organizationRecord(id, 'group-1');
      },
    } as unknown as OrganizationDetailsPort;

    // D-287 P0 — the popup prices its hits in one batched call; it was one
    // `resolveEngine` per hit.
    const seen: Array<{ productIds: string[]; organizationId: string | null; customerAccountId: string | null }> = [];
    const pricingService: SuggestionPriceResolverPort = {
      resolveListingPriceDetails: async (input) => {
        seen.push({
          productIds: input.products.map((p) => p.id),
          organizationId: input.context.organization?.id ?? null,
          customerAccountId: input.context.customerAccountId ?? null,
        });
        return new Map(
          input.products.map((p) => [
            p.id,
            {
              price: { source: 'price_list', amount: '12.00', currency: 'PLN', priceListId: 'l', isSale: false },
              basePrice: { amount: '12.00', currency: 'PLN' },
              salePrice: null,
              displayMode: 'net_only',
            },
          ]),
        );
      },
    };

    const enrich = createSuggestionPricingEnricher({
      catalogProducts: products,
      organizations,
      pricingService,
      productTaxRates: async () => new Map(),
    });

    const items = [{ id: 'p1' }, { id: 'p2' }] as unknown as ProductSummary[];
    const out = await enrich(items, {
      organizationId: 'org-1',
      customerAccountId: 'cust-1',
      resolvedChannel: { id: 'ch-1', defaultCurrency: 'PLN' },
    } as never);

    expect(askedProductIds).toEqual([['p1', 'p2']]);
    expect(askedOrgIds).toEqual(['org-1']);
    expect(seen).toEqual([
      { productIds: ['p1', 'p2'], organizationId: 'org-1', customerAccountId: 'cust-1' },
    ]);
    expect(out.map((i) => i.priceDisplayMode)).toEqual(['net_only', 'net_only']);
    expect(out.map((i) => i.basePrice)).toEqual([
      { amount: '12.00', currency: 'PLN' },
      { amount: '12.00', currency: 'PLN' },
    ]);
  });

  it('asks nobody for an organisation when the suggestion is anonymous', async () => {
    const askedOrgIds: string[] = [];
    const products = {
      findByIds: async (ids: readonly string[]) => ids.map((id) => productRecord(id)),
    } as unknown as CatalogProductReadPort;
    const organizations = {
      findById: async (id: string) => {
        askedOrgIds.push(id);
        return null;
      },
    } as unknown as OrganizationDetailsPort;

    const enrich = createSuggestionPricingEnricher({
      catalogProducts: products,
      organizations,
      pricingService: {
        resolveListingPriceDetails: async (input) =>
          new Map(
            input.products.map((p) => [
              p.id,
              { price: { source: 'none' }, basePrice: null, salePrice: null, displayMode: 'net_only' },
            ]),
          ),
      },
      productTaxRates: async () => new Map(),
    });

    const out = await enrich([{ id: 'p1' }] as unknown as ProductSummary[], {
      organizationId: null,
      resolvedChannel: { id: 'ch-1', defaultCurrency: 'PLN' },
    } as never);

    expect(askedOrgIds).toEqual([]);
    expect(out[0]?.basePrice).toBeNull();
  });
});
