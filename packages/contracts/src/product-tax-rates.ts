import type { ProductType } from './catalog.js';
import type { OrganizationTaxProfilePort } from './organizations.js';
import type { TaxServicePort } from './taxes.js';

type VatStatus = NonNullable<Awaited<ReturnType<OrganizationTaxProfilePort['taxProfileOf']>>>['vatStatus'];

/**
 * The rate `taxes` answers for one product class, as a fraction: `PL` without a
 * country, and 0 where no rule applies (the resolver's `none`).
 */
export function createProductTypeRateReader(
  taxes: TaxServicePort,
): (input: { country: string | null; productType: string; vatStatus: string }) => Promise<number> {
  return async ({ country, productType, vatStatus }) => {
    const resolved = await taxes.taxRateFor({
      country: country ?? 'PL',
      productType: productType as ProductType,
      vatStatus: vatStatus as VatStatus,
    });
    return resolved.source === 'none' ? 0 : resolved.rate;
  };
}

/**
 * The rate of each product class for a buyer whose VAT status and country are
 * known: 0 for a buyer who is not a VAT payer, else what `rateOf` answers, asked
 * once per class. Placement, the order previews, the cart, the catalogue and an
 * open quote all go through here, so one buyer has one rate for one product.
 */
export async function taxRatesByProductType<T extends string>(
  buyer: { readonly vatStatus: string; readonly country: string | null },
  productTypes: Iterable<T>,
  rateOf: (input: { country: string | null; productType: string; vatStatus: string }) => Promise<number>,
): Promise<Map<T, number>> {
  const rates = new Map<T, number>();
  for (const productType of new Set(productTypes)) {
    rates.set(productType, buyer.vatStatus === 'vat_payer' ? await rateOf({ ...buyer, productType }) : 0);
  }
  return rates;
}

/**
 * The VAT rate of each product tax class a buyer is charged, as a fraction —
 * issue #436 (the cart) and issue #852 (the catalogue). A product's class is
 * its `type`.
 */
export type ProductTaxRateResolver = (input: {
  organizationId: string | null;
  /** The country of the address the purchase is billed to, where it is known; absent, the Organization's registered one (issue #3309). */
  country?: string;
  productTypes: readonly ProductType[];
}) => Promise<Map<ProductType, number>>;

/**
 * Resolves a buyer's rates the way placement resolves an order's
 * (`OrderService.computeMonetaryTotals`): the product's class against the
 * Organization's VAT status and country, a VAT-exempt or reverse-charge
 * Organization at 0, and a deployment holding no rule that applies — the
 * resolver's `none` — at 0. The checkout preview's defaults stand for what a
 * read before checkout cannot know yet: a buyer with no Organization is a VAT
 * payer, and the country is the Organization's registered one, `PL` without
 * one; placement prefers the billing address chosen at checkout.
 *
 * **One rule, several readers.** It was `carts`' own (`cart-tax-rates.ts`, issue
 * #436) until the catalogue needed the same answer for a product's gross price
 * (issue #852). A second copy in `catalog` would be a second chance to answer
 * the same buyer two rates for the same product, so the rule lives here, over
 * the two contract ports both modules already resolve, and each module wires
 * it with its own `lazyPort`s — no module imports the other.
 *
 * No `catch` (issue #84): the only errors that reach here are a failing
 * database and a switched-off owner, and a rate invented for either would be a
 * VAT figure no rule supports. The caller decides what a failure means.
 */
export function createProductTaxRateResolver(ports: ProductTaxRatePorts): ProductTaxRateResolver {
  const buyerRates = createBuyerTaxRateReader(ports);
  return ({ organizationId, country, productTypes }) => buyerRates(organizationId, country)(productTypes);
}

export interface ProductTaxRatePorts {
  taxProfiles: OrganizationTaxProfilePort;
  taxes: TaxServicePort;
}

/** Names the buyer once and answers the rates of any number of product lists for them. */
export type BuyerTaxRateReader = (
  organizationId: string | null,
  country?: string,
) => (productTypes: readonly ProductType[]) => Promise<Map<ProductType, number>>;

/**
 * {@link createProductTaxRateResolver}'s rule for a request that asks more than
 * once: a product page answers the product, its links and the lines of a set
 * (issue #3195). The reader of one buyer reads the tax profile once and each
 * product class once, whatever is asked of it. It keeps its answers, a failure
 * included, so take a new one per request.
 */
export function createBuyerTaxRateReader(ports: ProductTaxRatePorts): BuyerTaxRateReader {
  const readRate = createProductTypeRateReader(ports.taxes);
  return (organizationId, country) => {
    let profile: ReturnType<OrganizationTaxProfilePort['taxProfileOf']> | undefined;
    const rates = new Map<string, Promise<number>>();
    const rateOf: typeof readRate = (input) => {
      const known = rates.get(input.productType) ?? readRate(input);
      rates.set(input.productType, known);
      return known;
    };
    return async (productTypes) => {
      if (productTypes.length === 0) return new Map();
      if (organizationId) profile ??= ports.taxProfiles.taxProfileOf(organizationId);
      const buyer = await profile;
      return taxRatesByProductType(
        { vatStatus: buyer?.vatStatus ?? 'vat_payer', country: country ?? buyer?.country ?? null },
        productTypes,
        rateOf,
      );
    };
  };
}
