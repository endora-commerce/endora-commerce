import {
  isProductVisibleTo,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogSkuMatchOptions,
} from '@endora-commerce/contracts';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import type {
  ProductLike,
  QuickOrderCatalogLookup,
  QuickOrderImportAudience,
  VariantBySku,
} from './import-pipeline.js';
import type { VariantLike } from './variant-resolver.js';

/**
 * {@link QuickOrderCatalogLookup} over `catalog`'s published read port
 * (feature 075, Phase C).
 *
 * It used to run three `em.find` calls against `Product` and `ProductVariant`
 * — two tables `catalog` owns — so a switched-off `catalog` still resolved
 * SKUs out of rows deactivation leaves in place, and a CSV import went on
 * recognising products the platform had stopped serving. Each call is now the
 * port's own batched equivalent, and an absent owner refuses at the seam.
 *
 * The three mappings stay here: the pipeline owns the resolution logic and
 * wants only the four or five fields below, so what crosses is narrower than
 * the record.
 */
export class CatalogPortLookup implements QuickOrderCatalogLookup {
  constructor(
    private readonly catalogProducts: CatalogProductReadPort,
    /**
     * Feature 163 — `catalog`'s availability answer, which holds the channel
     * half of the same answer (issue #259, through the sanctioned bridge
     * accessor) together with the effective status at (channel, L), the
     * window and the effective audience.
     */
    private readonly availability: Pick<CatalogProductAvailabilityPort, 'filterAvailable' | 'effectiveOrderRules'>,
  ) {}

  /**
   * Narrow to what the request's channel publishes — the second filter
   * `isProductVisibleTo` says it is not (issue #259).
   *
   * A pasted SKU list is the cheapest enumeration oracle on the platform, which
   * is why issue #227 gave this file an audience. The channel is the other axis
   * of the same oracle: without it a buyer shopping one storefront could paste
   * another's private assortment and have every line come back recognised.
   *
   * `'unrestricted'` skips it for the same reason it skips the audience filter:
   * `POST /api/v1/admin/quick-order/import` is gated by `orders:write` and the
   * operator names the organisation — and therefore the buyer, and therefore
   * the channel — one step later on the *build* call. At import time there is
   * nobody to answer for on either axis, and the permission is the enforcement.
   */
  async #publishedHere(
    audience: QuickOrderImportAudience,
    productIds: string[],
    salesChannelId: string | undefined,
  ): Promise<ReadonlySet<string> | null> {
    if (audience === 'unrestricted') return null;
    // Feature 163 — the buyer's route names the channel it resolved, so its
    // paste is always asked at a channel. Outside a request, with no channel
    // named, there is none to ask about (FR-007); the audience filter the
    // callers apply first is the whole answer there, as before.
    const channelId = salesChannelId ?? currentSalesChannel()?.id ?? null;
    if (channelId === null) return null;
    if (productIds.length === 0) return new Set();
    // Feature 163 — the channel's default language: a pasted list carries no
    // language of its own.
    return this.availability.filterAvailable(productIds, {
      channelId,
      languageCode: null,
      audience,
    });
  }

  /**
   * Feature 163 (FR-100) — the buyer's channel's effective minimum per product,
   * from `catalog`. The operator's import has no channel yet and keeps the global
   * minimum (a warning only, judged again by the build at the chosen channel).
   */
  async channelMinimums(
    productIds: string[],
    audience: QuickOrderImportAudience,
    salesChannelId?: string,
  ): Promise<ReadonlyMap<string, number | null>> {
    if (audience === 'unrestricted' || productIds.length === 0) return new Map();
    const channelId = salesChannelId ?? currentSalesChannel()?.id ?? null;
    if (channelId === null) return new Map();
    const rules = await this.availability.effectiveOrderRules(productIds, channelId);
    return new Map([...rules].map(([productId, rule]) => [productId, rule.minOrderQuantity]));
  }

  async findProductsBySku(
    skus: string[],
    audience: QuickOrderImportAudience,
    salesChannelId?: string,
    options?: CatalogSkuMatchOptions,
  ): Promise<ProductLike[]> {
    if (skus.length === 0) return [];
    // Issue #3410 — exact unless asked otherwise, and then asked in exactly the old form.
    const found = ignoresCase(options)
      ? await this.catalogProducts.findBySkus(skus, { matchCase: 'insensitive' })
      : await this.catalogProducts.findBySkus(skus);
    const products = found.filter(
      (p) => audience === 'unrestricted' || isProductVisibleTo(p, audience),
    );
    const publishedHere = await this.#publishedHere(
      audience,
      products.map((p) => p.id),
      salesChannelId,
    );
    return products
      .filter((p) => publishedHere === null || publishedHere.has(p.id))
      .map((p) => ({
        id: p.id,
        sku: p.sku,
        status: p.status,
        deletedAt: p.deletedAt,
        // Feature 163 — what `product_archived` reads.
        archivedAt: p.archivedAt,
        // Feature 155 (R12.1) — what the preview's minimum evaluation reads.
        type: p.type,
        minOrderQuantity: p.minOrderQuantity,
        // Issue #3410 — on an insensitive answer, the requested SKUs it matched.
        ...(p.matchedSkus ? { matchedSkus: p.matchedSkus } : {}),
      }));
  }

  async findVariantsBySku(
    skus: string[],
    audience: QuickOrderImportAudience,
    salesChannelId?: string,
    options?: CatalogSkuMatchOptions,
  ): Promise<VariantBySku[]> {
    if (skus.length === 0) return [];
    const variants = ignoresCase(options)
      ? await this.catalogProducts.findVariantsBySkus(skus, { matchCase: 'insensitive' })
      : await this.catalogProducts.findVariantsBySkus(skus);
    if (variants.length === 0) return [];
    // The parents are read for every audience: feature 155 (R12.1) judges a
    // row naming a variant against its product's minimum, so the preview needs
    // the parent's rule even where `'unrestricted'` waives the filters below.
    const parents = await this.catalogProducts.findByIds(
      Array.from(new Set(variants.map((v) => v.parentProductId))),
    );
    const ruleOf = new Map(
      parents.map((p) => [p.id, { type: p.type, minOrderQuantity: p.minOrderQuantity }]),
    );
    // Issue #3410 — a variant is deleted only with its product (issue #693): the parent's
    // deletion is the variant's, which the pipeline needs to let a live SKU in another letter
    // case answer instead.
    const deletedAtOf = new Map(parents.filter((p) => p.deletedAt).map((p) => [p.id, p.deletedAt]));
    const toVariant = (v: (typeof variants)[number]): VariantBySku => {
      const parent = ruleOf.get(v.parentProductId);
      const deletedAt = deletedAtOf.get(v.parentProductId);
      return {
        id: v.id,
        sku: v.sku,
        parentProductId: v.parentProductId,
        ...(parent ? { parent } : {}),
        ...(deletedAt ? { deletedAt } : {}),
        ...(v.matchedSkus ? { matchedSkus: v.matchedSkus } : {}),
      };
    };
    if (audience === 'unrestricted') return variants.map(toVariant);
    // A variant carries no visibility of its own — its parent's answer is the
    // whole answer (issue #227). Without this pass a pasted *variant* SKU
    // resolved a restricted parent's id, which is the same oracle by one more
    // hop; the parents are fetched here rather than left to the pipeline
    // because only the record carries the two columns.
    const visibleParents = parents.filter((p) => isProductVisibleTo(p, audience));
    // Issue #259 — and the channel answer is the parent's too. A variant SKU
    // that resolved a parent this channel does not publish is the same oracle
    // by one more hop, which is the reason the parents are fetched at all.
    const publishedHere = await this.#publishedHere(
      audience,
      visibleParents.map((p) => p.id),
      salesChannelId,
    );
    const acquirableParents = new Set(
      visibleParents
        .filter((p) => publishedHere === null || publishedHere.has(p.id))
        .map((p) => p.id),
    );
    return variants.filter((v) => acquirableParents.has(v.parentProductId)).map(toVariant);
  }

  async findVariantsByParent(
    productIds: string[],
  ): Promise<Array<VariantLike & { parentProductId: string }>> {
    if (productIds.length === 0) return [];
    const variants = await this.catalogProducts.listVariantsByProductIds(productIds);
    return variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      parentProductId: v.parentProductId,
      variantAttributeValues: v.variantAttributeValues,
    }));
  }
}

function ignoresCase(options: CatalogSkuMatchOptions | undefined): boolean {
  return options?.matchCase === 'insensitive';
}
