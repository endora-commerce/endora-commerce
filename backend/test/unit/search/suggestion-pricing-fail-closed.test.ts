import { describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  type CatalogProductReadPort,
  type OrganizationDetailsPort,
  type ProductTaxRateResolver,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import {
  createSuggestionPricingEnricher,
  type SuggestionPriceResolverPort,
} from '../../../../packages/modules/search/src/backend/services/suggestion-pricing-enricher.js';

/**
 * The typeahead's pricing tolerance stops at the presence answer (issue #84).
 *
 * The enricher deliberately degrades a hit to its plain summary when the
 * pricing engine refuses it — a popup that 500s because one product has an
 * unresolvable bracket is worse than a popup without a price on it. That is a
 * real decision and it stays.
 *
 * What it must not absorb is `ModuleDisabledError`. A buyer reading a suggest
 * popup with no prices on it does not conclude "`price_lists` is switched
 * off"; they conclude the shop shows no prices, which for a B2B catalogue is
 * indistinguishable from "ask for a quote". The caller has to see the 503.
 */

const PRODUCT = { id: 'p1' } as never;

/** Feature 075, Phase C — the rows come from the owners' ports now. */
const catalogProducts = {
  findByIds: async () => [PRODUCT],
} as unknown as CatalogProductReadPort;

const organizations = {
  findById: async () => null,
} as unknown as OrganizationDetailsPort;

const CTX = {
  organizationId: null,
  resolvedChannel: { id: 'ch1', defaultCurrency: 'PLN' },
} as never;

const ITEMS = [{ id: 'p1', name: 'Widget', slug: 'widget', type: 'simple' }] as never;

function enricherWith(
  resolveListingPriceDetails: SuggestionPriceResolverPort['resolveListingPriceDetails'],
  productTaxRates: ProductTaxRateResolver = async () => new Map([['simple', 0.08]]),
) {
  return createSuggestionPricingEnricher({
    catalogProducts,
    organizations,
    pricingService: { resolveListingPriceDetails },
    productTaxRates,
  });
}

describe('suggestion pricing enricher', () => {
  it('degrades the hits to the plain summaries when the pricing engine refuses them', async () => {
    const enrich = enricherWith(async () => {
      throw new Error('no bracket for this quantity');
    });
    const out = await enrich(ITEMS, CTX);
    expect(out).toHaveLength(1);
    expect(out[0]?.basePrice).toBeUndefined();
  });

  it('propagates ModuleDisabledError instead of showing a priceless suggestion', async () => {
    const enrich = enricherWith(async () => {
      throw new ModuleDisabledError('price_lists');
    });
    let thrown: unknown;
    try {
      await enrich(ITEMS, CTX);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(ModuleDisabledError);
    expect((thrown as ModuleDisabledError).statusCode).toBe(503);
    expect((thrown as ModuleDisabledError).code).toBe(ERROR_CODES.MODULE_DISABLED);
  });

  /** Issue #3195 — on a store that shows gross prices a suggestion shows what its card shows. */
  describe('the VAT rate of a suggestion', () => {
    const priced: SuggestionPriceResolverPort['resolveListingPriceDetails'] = async () =>
      new Map([['p1', { basePrice: { amount: '10.00', currency: 'PLN' }, salePrice: null, displayMode: 'gross_only' }]]) as never;

    it('is the rate of the product type for the Organization that is priced', async () => {
      const rates = vi.fn<ProductTaxRateResolver>(async () => new Map([['simple', 0.08]]));
      const [item] = await enricherWith(priced, rates)(ITEMS, {
        ...(CTX as object),
        organizationId: 'viewer',
        pricingOrganizationId: 'payer',
      } as never);
      expect(item).toMatchObject({ basePrice: { amount: '10.00' }, priceDisplayMode: 'gross_only', vatRate: 0.08 });
      expect(rates).toHaveBeenCalledWith({ organizationId: 'payer', productTypes: ['simple'] });
    });

    it('is not read when no suggestion shows a gross price', async () => {
      const rates = vi.fn<ProductTaxRateResolver>(async () => new Map([['simple', 0.08]]));
      const net: typeof priced = async () =>
        new Map([['p1', { basePrice: { amount: '10.00', currency: 'PLN' }, salePrice: null, displayMode: 'net_only' }]]) as never;
      const withheld: typeof priced = async () =>
        new Map([['p1', { basePrice: null, salePrice: null, displayMode: 'none' }]]) as never;
      expect((await enricherWith(net, rates)(ITEMS, CTX))[0]?.vatRate).toBeUndefined();
      expect((await enricherWith(withheld, rates)(ITEMS, CTX))[0]?.vatRate).toBeUndefined();
      expect(rates).not.toHaveBeenCalled();
    });

    it('is null where it could not be read, and the price stays', async () => {
      const [item] = await enricherWith(priced, async () => {
        throw new Error('no connection');
      })(ITEMS, CTX);
      expect(item).toMatchObject({ basePrice: { amount: '10.00' }, vatRate: null });
    });

    it('does not hide that its owner is switched off', async () => {
      const enrich = enricherWith(priced, async () => {
        throw new ModuleDisabledError('taxes');
      });
      await expect(enrich(ITEMS, CTX)).rejects.toBeInstanceOf(ModuleDisabledError);
    });
  });
});
