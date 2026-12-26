import type {
  CatalogProductReadPort,
  ListingPriceDetailPort,
  OrganizationDetailsPort,
  ProductSummary,
  ProductTaxRateResolver,
  SearchSuggestItem,
} from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { SuggestionPricingEnricher } from '../routes.public.js';

/**
 * Builds the {@link SuggestionPricingEnricher} the suggest route uses to
 * attach the per-customer price-list resolution to each typeahead hit.
 *
 * The search module stays isolated from the price-lists module's concrete
 * service: it depends only on the published `ListingPriceDetailPort` slice,
 * which the container's `pricingService` satisfies with the price-lists
 * `PricingService`. (Constitution I — modules talk through ports.)
 *
 * D-287 P0 — the hits are priced in **one** batched call. This used to be one
 * `resolveEngine` per hit in parallel — about seven statements each on a cache
 * miss, the popup's whole limit at once (`specs/pricing/read-paths-and-performance.md`
 * §4). The batch is the catalogue listing's own resolution, so a suggestion
 * and the card it leads to quote one figure: the base price is the base
 * partition's, else the Product's own price exactly as the card's, and the
 * customer's own group applies. A resolver *refusal* degrades the popup to the
 * plain summaries — the popup never fails over a pricing hiccup — but the
 * module-presence answer is not a hiccup and is re-thrown (issue #84): a
 * suggest popup with every price missing reads to a buyer as a catalogue
 * without prices, not as `price_lists` being switched off.
 */

/** The slice of `pricingService` the popup resolves. */
export type SuggestionPriceResolverPort = ListingPriceDetailPort;

const showsGross = (item: SearchSuggestItem): boolean =>
  Boolean(item.basePrice ?? item.salePrice) &&
  (item.priceDisplayMode === 'gross_only' || item.priceDisplayMode === 'both');

export function createSuggestionPricingEnricher(deps: {
  /**
   * Feature 075, Phase C — the two rows a priced suggestion needs, each read
   * from the module that owns it instead of out of its table. `em.find(Product,
   * …)` and `em.findOne(Organization, …)` from inside this module went on
   * answering after an operator had switched either owner off, because
   * deactivation drops no tables; the ports fail closed instead.
   */
  catalogProducts: CatalogProductReadPort;
  organizations: OrganizationDetailsPort;
  pricingService: SuggestionPriceResolverPort;
  /**
   * Issue #3195 — the buyer's VAT rate per product type, by the rule the listing,
   * the cart and the order use, so a suggestion can show the gross its card shows.
   */
  productTaxRates: ProductTaxRateResolver;
}): SuggestionPricingEnricher {
  const { catalogProducts, organizations, pricingService, productTaxRates } = deps;

  /**
   * Read only where an item shows a gross: this runs on every key, and a net price needs no rate.
   * `null` on every item where the rates could not be read: the net is shown, never an assumed gross.
   */
  const withVatRates = async (
    items: SearchSuggestItem[],
    organizationId: string | null,
  ): Promise<SearchSuggestItem[]> => {
    if (!items.some(showsGross)) return items;
    let rates: Awaited<ReturnType<ProductTaxRateResolver>> | null;
    try {
      rates = await productTaxRates({ organizationId, productTypes: items.map((item) => item.type) });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      rates = null;
    }
    return items.map((item) => ({ ...item, vatRate: rates === null ? null : (rates.get(item.type) ?? 0) }));
  };

  return async (items: ProductSummary[], ctx): Promise<SearchSuggestItem[]> => {
    if (items.length === 0) return [];

    // Feature 053 / FR-002: the channel is resolved once upstream and handed in.
    const channel = ctx.resolvedChannel;

    // `specs/182-related-payers/` FR-115 — the payer on its terms, else the viewer.
    const payer = ctx.pricingOrganizationId && ctx.organizationId ? ctx.pricingOrganizationId : null;
    const organization = ctx.organizationId
      ? await organizations.findById(payer ?? ctx.organizationId)
      : null;

    const products = await catalogProducts.findByIds(items.map((i) => i.id));
    if (products.length === 0) return items.map((item) => ({ ...item }));

    let details: Awaited<ReturnType<SuggestionPriceResolverPort['resolveListingPriceDetails']>>;
    try {
      details = await pricingService.resolveListingPriceDetails({
        products,
        context: {
          organization: organization ? { id: organization.id, customerGroupId: organization.customerGroupId } : null,
          ...(payer
            ? { displayModeOrganization: { id: ctx.organizationId! } }
            : organization && ctx.customerAccountId
              ? { customerAccountId: ctx.customerAccountId }
              : {}),
          salesChannel: channel,
          // Feature 160 — the request's currency, as the result cards are priced.
          ...(ctx.currencyCode ? { currencyCode: ctx.currencyCode } : {}),
        },
      });
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return items.map((item) => ({ ...item }));
    }

    const priced = items.map((item): SearchSuggestItem => {
      const detail = details.get(item.id);
      if (!detail) return { ...item };
      return {
        ...item,
        basePrice: detail.basePrice,
        salePrice: detail.salePrice,
        priceDisplayMode: detail.displayMode,
        // Feature 161 (G19) — the list price beside a lower buyer price, as on the result cards.
        ...(detail.listPrice ? { listPrice: { amount: detail.listPrice.amount, currency: detail.listPrice.currency } } : {}),
      };
    });
    return withVatRates(priced, payer ?? ctx.organizationId ?? null);
  };
}
