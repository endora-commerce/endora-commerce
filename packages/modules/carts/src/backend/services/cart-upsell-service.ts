import type { EntityManager } from '@mikro-orm/postgresql';
import {
  isProductVisibleTo,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type CatalogProductUrlKeyReadPort,
  type ProductAudience,
  type ProductType,
  type UpsellProduct,
} from '@endora-commerce/contracts';
import { CartItem } from '../entities/cart-item.entity.js';
import { basketNamesAt, effectiveKeysAt } from './cart-availability.js';

/**
 * Cart up-sell aggregator (feature 027 §R9 / FR-039).
 *
 * Walks `product_links` (kind = `up_sell`) for every product currently in
 * the cart, aggregates by target product, drops candidates that are
 * already in the cart, and ranks by match-count (most-linked-from first),
 * tie-breaking by older `created_at`.
 *
 * The catalog module's `ProductLink.kind = 'up_sell'` is the source the
 * spec calls "Up-sell" (the same relation surfaced on PDP). The strip's
 * placement is the cart UI; the relation type is the same.
 */

/**
 * One up-sell, as `GET /api/v1/cart/upsells` answers it — the published
 * `upsellProductSchema` (issue #599). `unitPrice` is the price the
 * catalogue shows this basket's buyer (issue #3195); `null` for a product sold on
 * request only or without a price, where the storefront shows its "no price" label.
 */
export type CartUpsellCandidate = UpsellProduct;

export type UpsellPrice = Pick<UpsellProduct, 'unitPrice' | 'priceVariesByVariant'>;

export class CartUpsellService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * `catalog`'s product read model (feature 075, Phase C). Both reads this
     * replaced — the `up_sell` links and the target rows — were `em.find`
     * against `catalog`'s tables, so a switched-off `catalog` still filled the
     * cart's up-sell strip with products the platform had stopped serving.
     */
    private readonly catalogProducts: CatalogProductReadPort,
    /**
     * Feature 163 — `catalog`'s availability answer for the strip's targets.
     * Optional only in the signature: a call that names a channel without it
     * fails loudly rather than showing the strip unfiltered.
     */
    private readonly availability?: Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveTexts'>,
    /**
     * Feature 163 (T113a, R28) — with a scope, a target links to its effective
     * key at the basket's (channel, language); without one, its global key.
     */
    private readonly urlKeys?: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>,
  ) {}

  async forCart(
    cartId: string,
    limit: number,
    /**
     * Who is looking at the strip (issue #227). Required: this method returns
     * a product's name, slug and thumbnail for rows the buyer never asked for
     * by id, which makes it a listing rather than a lookup, and a listing that
     * defaulted its audience would silently show the wrong one.
     */
    audience: ProductAudience,
    /**
     * Feature 163 — the basket's channel and scope language. A target is shown
     * only where it is effectively available there to `audience`, now.
     */
    scope?: { channelId: string; languageCode: string | null },
    /** Issue #3164 — the basket's VAT rates by product type; absent, a candidate carries none. */
    vatRates?: (productTypes: readonly ProductType[]) => Promise<ReadonlyMap<ProductType, number> | null>,
    /** Issue #3195 — the price of each product for the basket's buyer; absent, a candidate has no price. */
    unitPrices?: (products: readonly CatalogProductRecord[]) => Promise<ReadonlyMap<string, UpsellPrice>>,
  ): Promise<CartUpsellCandidate[]> {
    if (limit <= 0) return [];
    const em = this.emFactory();

    const items = await em.find(CartItem, { cartId });
    if (items.length === 0) return [];

    const sourceProductIds = Array.from(new Set(items.map((it) => it.productId)));

    // One query: every up_sell link emanating from any of the source
    // products. The target set is deduplicated in app code so we can
    // attach match-counts cheaply.
    const links = await this.catalogProducts.listLinksBySourceIds(sourceProductIds, 'up_sell');
    if (links.length === 0) return [];

    const matchCountByTarget = new Map<string, number>();
    for (const link of links) {
      // Exclude products already in the cart.
      if (sourceProductIds.includes(link.targetProductId)) continue;
      matchCountByTarget.set(
        link.targetProductId,
        (matchCountByTarget.get(link.targetProductId) ?? 0) + 1,
      );
    }
    if (matchCountByTarget.size === 0) return [];

    const targetIds = Array.from(matchCountByTarget.keys());
    // Issue #227 — an up-sell target is a product the buyer never named, so
    // the strip is a listing. A link from a product they may see to one they
    // may not does not make the second one theirs to see.
    // Feature 163 — with a scope, `catalog`'s availability answer holds the
    // channel-effective audience already, so it is the whole filter; without
    // one (outside a request) the global audience rule is, as before.
    let products = await this.catalogProducts.findByIds(targetIds);
    if (scope) {
      if (!this.availability) {
        throw new Error('[carts] CartUpsellService: the availability port is not wired.');
      }
      const available = await this.availability.filterAvailable(
        products.map((p) => p.id),
        { channelId: scope.channelId, languageCode: scope.languageCode, audience },
      );
      products = products.filter((p) => available.has(p.id));
    } else {
      products = products.filter((p) => isProductVisibleTo(p, audience));
    }
    const byId = new Map(products.map((p) => [p.id, p]));
    // Feature 174 (FR-030) — a candidate is named as the basket's (channel, language) shows it.
    const names =
      scope && this.availability
        ? await basketNamesAt(this.availability, products.map((p) => p.id), scope.channelId, scope.languageCode)
        : new Map<string, string>();
    const keys =
      scope && this.urlKeys
        ? await effectiveKeysAt(this.urlKeys, products.map((p) => p.id), scope.channelId, scope.languageCode)
        : new Map<string, string>();

    const candidates: CartUpsellCandidate[] = targetIds
      .map((id) => byId.get(id))
      .filter((p): p is CatalogProductRecord => Boolean(p))
      .map((p) => ({
        productId: p.id,
        productName: names.get(p.id) || this.globalName(p),
        productSlug: keys.get(p.id) ?? p.slug,
        productThumbnailUrl: this.thumbnailFor(p),
        // Priced below, for the candidates that are shown; the contract's `null`, never an absent key.
        unitPrice: null,
        matchCount: matchCountByTarget.get(p.id) ?? 0,
      }));

    candidates.sort((a, b) => {
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      // Tie-break by older `created_at` (the existing product wins over
      // a newly-added one). Sorted post-mapping for clarity.
      const aProduct = byId.get(a.productId);
      const bProduct = byId.get(b.productId);
      const aTime = aProduct?.createdAt?.getTime() ?? 0;
      const bTime = bProduct?.createdAt?.getTime() ?? 0;
      return aTime - bTime;
    });

    const shortlist = candidates.slice(0, limit);
    const prices = unitPrices
      ? await unitPrices(shortlist.flatMap((c) => byId.get(c.productId) ?? []))
      : new Map<string, UpsellPrice>();
    const shown = shortlist.map((c) => ({ ...c, ...prices.get(c.productId) }));
    if (!vatRates) return shown;
    const typeOf = (id: string): ProductType => byId.get(id)?.type ?? 'simple';
    const rates = await vatRates(shown.map((c) => typeOf(c.productId)));
    return shown.map((c) => ({ ...c, vatRate: rates === null ? null : (rates.get(typeOf(c.productId)) ?? 0) }));
  }

  private thumbnailFor(product: CatalogProductRecord): string | null {
    // The product record carries the `attributeValues` JSONB blob that
    // foundation code reads for `primaryAssetUrl`. We mirror that read
    // path; if missing, the caller's UI hides the thumbnail.
    const url = (product.attributeValues as Record<string, unknown> | null | undefined)?.[
      'primaryAssetUrl'
    ];
    return typeof url === 'string' && url.length > 0 ? url : null;
  }

  /** Feature 174 (FR-031) — outside a basket scope, the Global name. */
  private globalName(product: CatalogProductRecord): string {
    return product.name || product.id;
  }
}
