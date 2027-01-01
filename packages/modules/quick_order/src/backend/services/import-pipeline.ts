import {
  type CatalogSkuMatchOptions,
  evaluateOrderMinimums,
  LINE_QUANTITY_MAX,
  type OrderMinimumLine,
  type OrderMinimumProduct,
  type ProductAudience,
  type QuickOrderImportResponse,
  type RecognizedQuickOrderItem,
  type RejectedQuickOrderItem,
} from '@endora-commerce/contracts';
import { resolveVariant, type VariantLike } from './variant-resolver.js';
import type { NormalizedRow, ParseOutcome } from './import-rows.js';

/**
 * Catalog lookups the pipeline needs, injected so the row-resolution logic
 * stays unit-testable without a database (mirrors the repo's injected-draw
 * pattern, e.g. BusinessIdGenerator). The DB-backed implementation lives in
 * `catalog-lookup.ts`.
 */
export interface ProductLike {
  id: string;
  sku: string;
  status: string;
  deletedAt?: Date | null;
  /**
   * Feature 163 — set when the product is archived (the Archive action). The one
   * reading of "archived": the status is not one (FR-010, FR-019).
   */
  archivedAt?: Date | null;
  /** Feature 155 — the product type; minimums apply to `simple` / `configurable` only. */
  type?: string;
  /** Feature 155 — the pieces minimum; `null` or absent = none. */
  minOrderQuantity?: number | null;
  /**
   * Issue #3410 — on a `matchCase: 'insensitive'` answer only: the requested SKUs this product
   * equals ignoring letter case, as the database lowers them (`CatalogSkuMatch`). The pipeline
   * groups candidates by it, never by `toLowerCase()`.
   */
  matchedSkus?: readonly string[];
}

/** Feature 155 — the two fields of a parent product the minimum rule reads. */
export interface ParentMinimumRule {
  type: string;
  minOrderQuantity: number | null;
}

export interface VariantBySku {
  id: string;
  sku: string;
  parentProductId: string;
  /**
   * Feature 155 — the parent's minimum rule, so a row naming a variant by its
   * own SKU is judged against its product's minimum. Absent = no rule known.
   */
  parent?: ParentMinimumRule;
  /**
   * Issue #3410 — set when the variant is deleted. A variant is deleted only with its product, at
   * the same instant (issue #693), so the lookup reads it off the parent. Absent for a live one.
   */
  deletedAt?: Date | null;
  /** Issue #3410 — as {@link ProductLike.matchedSkus}. */
  matchedSkus?: readonly string[];
}

/**
 * Feature 155 (research R20, threat F4) — the most rows one preview reads,
 * whatever `quick_order.import_max_rows` is set to, so the evaluation is
 * bounded. A module constant, not a contract.
 */
export const QUICK_ORDER_IMPORT_ROWS_CEILING = 10_000;

/** Clamps a resolved row cap to `[1, QUICK_ORDER_IMPORT_ROWS_CEILING]`; absent = the ceiling. */
export function clampImportMaxRows(maxRows: number | undefined): number {
  if (typeof maxRows !== 'number' || !Number.isFinite(maxRows)) return QUICK_ORDER_IMPORT_ROWS_CEILING;
  return Math.min(QUICK_ORDER_IMPORT_ROWS_CEILING, Math.max(1, Math.floor(maxRows)));
}

/**
 * Who an import run answers for (issue #227) — a buyer's audience, or the
 * operator surface `'unrestricted'`.
 *
 * The second arm is not a bypass looking for a home: `POST
 * /api/v1/admin/quick-order/import` is gated by `orders:write` and the operator
 * names the organisation on the *build* call, one step later, so at import time
 * there is no buyer to answer for and the permission is the enforcement. It is
 * spelled as a literal rather than as an optional argument because an optional
 * one is the same bypass with nothing to grep for.
 *
 * **`'unrestricted'` waives the sales-channel narrowing too** (issue #259), and
 * on the same ground rather than as a second exemption: the operator names the
 * organisation one step later, so at import time there is no buyer *and*
 * therefore no storefront this paste is happening on. The channel the admin's
 * own request resolved to is the resolver's step-4 default unless the SPA sent
 * `X-Sales-Channel`, and narrowing an operator's paste against a channel nobody
 * chose would refuse SKUs the operator can see on every admin screen. The waiver
 * lives in one place — `CatalogPortLookup.#publishedHere`, which reads this
 * literal — so it cannot drift apart from the audience half it travels with.
 */
export type QuickOrderImportAudience = ProductAudience | 'unrestricted';

export interface QuickOrderCatalogLookup {
  /**
   * Products whose own SKU matches one of `skus`, **and that this buyer may
   * see** (issue #227).
   *
   * The audience is a parameter rather than a filter the pipeline applies
   * afterwards because that is what keeps the two answers identical: a SKU
   * nobody sells and a SKU restricted to another distributor both come back
   * absent, and the pipeline rejects both as `product_not_found` without
   * knowing there was a difference. A pasted SKU list is otherwise an
   * enumeration oracle over an operator's private assortment — the same defect
   * as issue #174's type-ahead, on the surface next to it.
   */
  findProductsBySku(
    skus: string[],
    audience: QuickOrderImportAudience,
    /**
     * Feature 163 — the channel the buyer's route resolved, asked explicitly so
     * a buyer paste is never answered by audience alone. Absent only for a
     * caller outside a request (a worker, a fixture), which reads the request
     * scope and, finding none, falls back to the audience filter.
     */
    salesChannelId?: string,
    /**
     * Issue #3410 — exact when absent. `matchCase: 'insensitive'` answers every live product whose
     * SKU equals one of `skus` ignoring letter case, each with its stored SKU, filtered exactly as
     * an exact match is, so the pipeline can count the candidates of a requested SKU.
     */
    options?: CatalogSkuMatchOptions,
  ): Promise<ProductLike[]>;
  /**
   * Variants whose own SKU matches one of `skus` (row referenced a variant
   * directly), restricted by the **parent** product's answer — a variant has no
   * visibility of its own.
   */
  findVariantsBySku(
    skus: string[],
    audience: QuickOrderImportAudience,
    /** As {@link findProductsBySku}. */
    salesChannelId?: string,
    /** As {@link findProductsBySku}: every live variant, when `'insensitive'`. */
    options?: CatalogSkuMatchOptions,
  ): Promise<VariantBySku[]>;
  /** All variants under the given parent products (for attribute-column resolution). */
  findVariantsByParent(productIds: string[]): Promise<Array<VariantLike & { parentProductId: string }>>;
  /**
   * Feature 163 (FR-100) — the minimum order quantity of each product in the
   * buyer's channel, where it differs from nothing: the channel's effective
   * value. Empty for the operator (`'unrestricted'`, no channel at import time)
   * and outside a request with no channel named, where the global minimum stands.
   */
  channelMinimums(
    productIds: string[],
    audience: QuickOrderImportAudience,
    /** As {@link findProductsBySku}. */
    salesChannelId?: string,
  ): Promise<ReadonlyMap<string, number | null>>;
}

/**
 * Spec `product-visibility-rules` FR-104 (D19, US5-16; research R-26 decision 2; threat TM-21) —
 * the narrowing of the operator's import for the administrator who makes the request: the ids among
 * those given that this administrator may see. The admin route supplies it through this module's
 * shell over `adminProductVisibilityPort.filterVisible`; the buyer's import never does. A failure is
 * not caught: an import whose scope cannot be read answers 5xx, never unfiltered (TM-3 (4)).
 */
export interface QuickOrderImportVisibility {
  filterVisible(ids: {
    productIds: readonly string[];
    variantIds: readonly string[];
  }): Promise<{ productIds: ReadonlySet<string>; variantIds: ReadonlySet<string> }>;
}

/** What one pass of {@link QuickOrderImportPipeline} found, after the visibility filter. */
interface Found {
  products: ProductLike[];
  variantsBySku: VariantBySku[];
  /** Every variant of each product found, hidden ones included: whether a product has variants. */
  parentVariants: Array<VariantLike & { parentProductId: string }>;
  visibleParentVariants: Array<VariantLike & { parentProductId: string }>;
  /** The product and variant ids the visibility filter was asked about, in this pass or before. */
  asked: ReadonlySet<string>;
  /** Those of {@link asked} it let through (all of them without a filter). */
  visible: ReadonlySet<string>;
}

/** Issue #3410 — a live product or variant whose SKU equals a requested one ignoring letter case. */
type LetterCaseMatch = { product: ProductLike } | { variant: VariantBySku };

/** The two passes together, each row once. */
function merge(exact: Found, letterCase: Found): Found {
  const unique = <T extends { id: string }>(rows: readonly T[]): T[] => [...new Map(rows.map((r) => [r.id, r])).values()];
  return {
    products: unique([...exact.products, ...letterCase.products]),
    variantsBySku: unique([...exact.variantsBySku, ...letterCase.variantsBySku]),
    parentVariants: unique([...exact.parentVariants, ...letterCase.parentVariants]),
    visibleParentVariants: unique([...exact.visibleParentVariants, ...letterCase.visibleParentVariants]),
    asked: letterCase.asked,
    visible: letterCase.visible,
  };
}

interface Candidate {
  line: number;
  raw: string;
  sku: string;
  quantity: number;
  attributes: Record<string, string>;
}

interface ResolvedLine {
  line: number;
  raw: string;
  sku: string;
  productId: string;
  variantId: string | null;
  resolvedVariantSku: string | null;
  quantity: number;
}

function isPurchasable(product: ProductLike): boolean {
  // Feature 163 (FR-010, FR-019) — `product_archived` means archived: `archivedAt`
  // is set, whatever the status. A product merely switched off (`inactive`) is not
  // judged here — on a channel the lookup's availability filter answers it
  // not-found, like any product the buyer may not acquire there.
  return !product.archivedAt && !product.deletedAt;
}

/**
 * QuickOrderImportPipeline (feature 039, FR-004/FR-009/FR-010). Turns parsed
 * rows into the recognized/rejected partition + summary:
 *   - validates sku + integer quantity,
 *   - resolves a concrete variant from attribute columns (or a direct variant SKU),
 *   - merges duplicate (product, variant) lines summing quantity,
 *   - caps the row count and reports overflow as `row_limit_exceeded`.
 */
export class QuickOrderImportPipeline {
  constructor(private readonly lookup: QuickOrderCatalogLookup) {}

  async run(
    parse: ParseOutcome,
    opts: {
      maxRows?: number;
      audience: QuickOrderImportAudience;
      /** Feature 163 — the channel the buyer's route resolved (see `findProductsBySku`). */
      salesChannelId?: string;
      /**
       * Spec `product-visibility-rules` FR-104 — the operator's narrowing ({@link
       * QuickOrderImportVisibility}). Absent: nothing is narrowed (the buyer, and the operator
       * while the admin route supplies none).
       */
      visibility?: QuickOrderImportVisibility;
    },
  ): Promise<QuickOrderImportResponse> {
    const rejected: RejectedQuickOrderItem[] = [];
    // Feature 155 — the operator's summary always carries `warningCount`.
    const noWarnings = opts.audience === 'unrestricted' ? 0 : undefined;

    if (!parse.headerOk) {
      for (const row of parse.rows) {
        rejected.push({ line: row.rowNumber, raw: row.raw, reason: 'malformed_row' });
      }
      // Issue #3384 — the file as a whole lacks the `sku,quantity` header row, which a one-line
      // paste (read as a header with no rows under it) would otherwise answer with nothing at all.
      const answer = this.finalize([], rejected, 0, false, noWarnings);
      return { ...answer, summary: { ...answer.summary, missingHeader: true } };
    }

    // Row cap (FR-010): overflow rows are reported, not silently dropped.
    // Feature 155 (R20) — never above the ceiling, however the Setting is set.
    let rows = parse.rows;
    let truncated = false;
    const maxRows = clampImportMaxRows(opts.maxRows);
    if (rows.length > maxRows) {
      for (const row of rows.slice(maxRows)) {
        rejected.push({ line: row.rowNumber, raw: row.raw, reason: 'row_limit_exceeded' });
      }
      rows = rows.slice(0, maxRows);
      truncated = true;
    }

    const candidates = this.toCandidates(rows, rejected);
    if (candidates.length === 0) return this.finalize([], rejected, 0, truncated, noWarnings);

    const skus = Array.from(new Set(candidates.map((c) => c.sku)));
    const exact = await this.find(skus, opts);

    // Issue #3410 — a SKU no live row answered as written is asked again ignoring letter case.
    // Only a candidate this requester may see counts, so a SKU whose only exact match is hidden
    // answers as if that product did not exist. A deleted exact match — which only the operator's
    // lookup answers — does not count either: it is the answer (`product_archived`) only when no
    // single live candidate in another letter case is.
    const live = (row: { deletedAt?: Date | null }): boolean => !row.deletedAt;
    const productBySku = new Map(exact.products.filter(live).map((p) => [p.sku, p]));
    const variantBySku = new Map(exact.variantsBySku.filter(live).map((v) => [v.sku, v]));
    const deletedProductBySku = new Map(exact.products.filter((p) => !live(p)).map((p) => [p.sku, p]));
    const deletedVariantBySku = new Map(exact.variantsBySku.filter((v) => !live(v)).map((v) => [v.sku, v]));
    const unmatched = skus.filter((sku) => !productBySku.has(sku) && !variantBySku.has(sku));
    const letterCase = unmatched.length > 0 ? await this.find(unmatched, opts, exact) : null;
    const found = letterCase ? merge(exact, letterCase) : exact;
    // The candidates of each requested SKU, as the database grouped them (`matchedSkus`): its
    // `lower()` and JavaScript's `toLowerCase()` disagree on some characters, so the pipeline
    // lowers nothing itself.
    const byRequestedSku = new Map<string, LetterCaseMatch[]>();
    if (letterCase) {
      const add = (requested: readonly string[] | undefined, match: LetterCaseMatch): void => {
        for (const sku of requested ?? []) byRequestedSku.set(sku, [...(byRequestedSku.get(sku) ?? []), match]);
      };
      for (const product of letterCase.products) add(product.matchedSkus, { product });
      for (const variant of letterCase.variantsBySku) add(variant.matchedSkus, { variant });
    }

    const { products, variantsBySku } = found;
    const hasVariants = new Set(found.parentVariants.map((v) => v.parentProductId));
    const variantsByParent = new Map<string, Array<VariantLike & { parentProductId: string }>>();
    for (const v of found.visibleParentVariants) {
      const list = variantsByParent.get(v.parentProductId) ?? [];
      list.push(v);
      variantsByParent.set(v.parentProductId, list);
    }
    // Parent products of variants referenced directly by their own SKU, for the
    // purchasable check.
    const productById = new Map(products.map((p) => [p.id, p]));

    const resolvedLines: ResolvedLine[] = [];
    const judgeProduct = (c: Candidate, product: ProductLike): void => {
      if (!isPurchasable(product)) {
        rejected.push({ line: c.line, raw: c.raw, reason: 'product_archived' });
        return;
      }
      const variants = variantsByParent.get(product.id) ?? [];
      const resolution = resolveVariant(variants, c.attributes);
      if (resolution.kind === 'no_variants' && (product.type === 'configurable' || hasVariants.has(product.id))) {
        // Issue #3558 — sold in variants and none is left to name, or every variant it has is
        // hidden from this administrator.
        rejected.push({ line: c.line, raw: c.raw, reason: 'variant_not_resolved' });
      } else if (resolution.kind === 'no_variants') {
        resolvedLines.push({
          line: c.line,
          raw: c.raw,
          sku: product.sku,
          productId: product.id,
          variantId: null,
          resolvedVariantSku: null,
          quantity: c.quantity,
        });
      } else if (resolution.kind === 'resolved') {
        resolvedLines.push({
          line: c.line,
          raw: c.raw,
          sku: product.sku,
          productId: product.id,
          variantId: resolution.variantId,
          resolvedVariantSku: resolution.variantSku,
          quantity: c.quantity,
        });
      } else if (resolution.kind === 'ambiguous') {
        rejected.push({ line: c.line, raw: c.raw, reason: 'variant_ambiguous' });
      } else {
        rejected.push({ line: c.line, raw: c.raw, reason: 'variant_not_resolved' });
      }
    };
    const judgeVariant = (c: Candidate, variant: VariantBySku): void => {
      const parent = productById.get(variant.parentProductId);
      if (variant.deletedAt || (parent && !isPurchasable(parent))) {
        rejected.push({ line: c.line, raw: c.raw, reason: 'product_archived' });
        return;
      }
      resolvedLines.push({
        line: c.line,
        raw: c.raw,
        sku: variant.sku,
        productId: variant.parentProductId,
        variantId: variant.id,
        resolvedVariantSku: variant.sku,
        quantity: c.quantity,
      });
    };

    for (const c of candidates) {
      const product = productBySku.get(c.sku);
      if (product) {
        judgeProduct(c, product);
        continue;
      }
      const variant = variantBySku.get(c.sku);
      if (variant) {
        judgeVariant(c, variant);
        continue;
      }
      // Issue #3410 — without a live exact match, one candidate in another letter case is the
      // match; two or more are not, and the row says why — unless the SKU names a deleted row as
      // written, which then answers `product_archived`, as it did before.
      const matches = byRequestedSku.get(c.sku) ?? [];
      const [only] = matches;
      if (matches.length === 1 && only) {
        if ('product' in only) judgeProduct(c, only.product);
        else judgeVariant(c, only.variant);
        continue;
      }
      const deletedProduct = deletedProductBySku.get(c.sku);
      if (deletedProduct) {
        judgeProduct(c, deletedProduct);
        continue;
      }
      const deletedVariant = deletedVariantBySku.get(c.sku);
      if (deletedVariant) {
        judgeVariant(c, deletedVariant);
        continue;
      }
      rejected.push({
        line: c.line,
        raw: c.raw,
        reason: 'product_not_found',
        ...(matches.length > 1 ? { ambiguousLetterCase: true } : {}),
      });
    }

    const { recognized: merged, mergedCount } = this.mergeDuplicates(resolvedLines, rejected);

    // Feature 155 (P1, R12.1) — the minimum rules of every product a
    // recognised row resolved to, from the records already loaded above.
    const rules = new Map<string, OrderMinimumProduct>();
    for (const product of products) rules.set(product.id, ruleOf(product.id, product));
    for (const variant of variantsBySku) {
      if (!rules.has(variant.parentProductId) && variant.parent) {
        rules.set(variant.parentProductId, ruleOf(variant.parentProductId, variant.parent));
      }
    }
    // Feature 163 (FR-100) — the buyer's channel's minimum replaces the global one.
    const channelMinimums = await this.lookup.channelMinimums([...rules.keys()], opts.audience, opts.salesChannelId);
    for (const [productId, minOrderQuantity] of channelMinimums) {
      const rule = rules.get(productId);
      if (rule) rules.set(productId, { ...rule, minOrderQuantity });
    }
    const judged = this.judgeMinimums(merged, rules, opts.audience);
    rejected.push(...judged.rejected);
    return this.finalize(judged.recognized, rejected, mergedCount, truncated, judged.warningCount);
  }

  /**
   * The products and variants `skus` name — exactly, or ignoring letter case when `earlier` (the
   * exact pass) is given — with every variant of each product found, narrowed for a restricted
   * administrator (spec `product-visibility-rules` FR-104, D19, US5-16).
   *
   * A product or variant the filter hides is dropped here, before any row is judged, so its row
   * falls through to the unknown-SKU answer at its own place in `rejected`, and nothing after it —
   * archived, ambiguous or unresolved, the merge, the minimums, the counts — can tell it from a SKU
   * nobody sells. Through attribute columns (D1, FR-005, FR-033) a hidden variant of a visible
   * product is dropped before the columns are matched, so it answers exactly as a combination no
   * variant has (`variant_not_resolved`) and never makes a row ambiguous. A product that has
   * variants but none the administrator may see is never taken for a simple product: its rows
   * answer `variant_not_resolved`.
   *
   * Issue #3410 — the letter-case pass asks the filter only about what the exact pass did not
   * already judge: a row it found again keeps that verdict.
   */
  private async find(
    skus: string[],
    opts: { audience: QuickOrderImportAudience; salesChannelId?: string; visibility?: QuickOrderImportVisibility },
    earlier?: Found,
  ): Promise<Found> {
    const [foundProducts, foundVariantsBySku] = earlier
      ? await Promise.all([
          this.lookup.findProductsBySku(skus, opts.audience, opts.salesChannelId, { matchCase: 'insensitive' }),
          this.lookup.findVariantsBySku(skus, opts.audience, opts.salesChannelId, { matchCase: 'insensitive' }),
        ])
      : await Promise.all([
          this.lookup.findProductsBySku(skus, opts.audience, opts.salesChannelId),
          this.lookup.findVariantsBySku(skus, opts.audience, opts.salesChannelId),
        ]);
    const judged = (id: string): boolean => earlier?.asked.has(id) ?? false;

    // Variants of every parent product referenced by SKU (for attribute resolution).
    const parentIds = [...new Set(foundProducts.map((p) => p.id).filter((id) => !judged(id)))];
    const parentVariants = parentIds.length > 0 ? await this.lookup.findVariantsByParent(parentIds) : [];

    const productIds = parentIds;
    const variantIds = [
      ...new Set([...foundVariantsBySku.map((v) => v.id).filter((id) => !judged(id)), ...parentVariants.map((v) => v.id)]),
    ];
    const visible =
      opts.visibility && (!earlier || productIds.length > 0 || variantIds.length > 0)
        ? await opts.visibility.filterVisible({ productIds, variantIds })
        : null;
    const sees = (id: string, ids: ReadonlySet<string> | undefined): boolean =>
      judged(id) ? (earlier?.visible.has(id) ?? false) : !ids || ids.has(id);

    return {
      products: foundProducts.filter((p) => sees(p.id, visible?.productIds)),
      variantsBySku: foundVariantsBySku.filter((v) => sees(v.id, visible?.variantIds)),
      parentVariants,
      visibleParentVariants: visible ? parentVariants.filter((v) => visible.variantIds.has(v.id)) : parentVariants,
      asked: new Set([...(earlier?.asked ?? []), ...productIds, ...variantIds]),
      visible: new Set([
        ...(earlier?.visible ?? []),
        ...productIds.filter((id) => !visible || visible.productIds.has(id)),
        ...variantIds.filter((id) => !visible || visible.variantIds.has(id)),
      ]),
    };
  }

  /**
   * Feature 155 (FR-011 (a), P1, R12.1) — one evaluation over every recognised
   * row of the file after the merge, pieces only and without the cart, so a
   * product's total is the sum over all its rows and variants. Rows rejected
   * for another reason are not here and count toward nothing.
   *
   * A buyer's rows of a product below its minimum move to `rejected`; the
   * operator's (`'unrestricted'`) stay recognised with a `warning` — the build
   * judges them (US4 #1d). `warningCount` is the operator's alone.
   */
  private judgeMinimums(
    merged: Array<RecognizedQuickOrderItem & { raw: string }>,
    rules: ReadonlyMap<string, OrderMinimumProduct>,
    audience: QuickOrderImportAudience,
  ): { recognized: RecognizedQuickOrderItem[]; rejected: RejectedQuickOrderItem[]; warningCount?: number } {
    const lines: OrderMinimumLine[] = [];
    const evaluated: OrderMinimumProduct[] = [];
    for (const [index, item] of merged.entries()) {
      // A product with no known rule has no minimum here; the build judges it.
      if (!rules.has(item.productId)) continue;
      lines.push({
        key: String(index),
        productId: item.productId,
        quantity: item.quantity,
        packagingUnitId: null,
        packagingUnitBaseQuantity: null,
        exempt: false,
      });
    }
    for (const rule of rules.values()) evaluated.push(rule);
    const below = new Map<number, { minimum: number; productTotal: number }>();
    for (const violation of evaluateOrderMinimums(lines, { products: evaluated, packagingUnits: [] })) {
      if (violation.kind !== 'pieces') continue;
      below.set(Number(violation.key), { minimum: violation.minimum, productTotal: violation.total });
    }

    const operator = audience === 'unrestricted';
    const recognized: RecognizedQuickOrderItem[] = [];
    const rejected: RejectedQuickOrderItem[] = [];
    let warningCount = 0;
    for (const [index, item] of merged.entries()) {
      const { raw, ...row } = item;
      const verdict = below.get(index);
      if (verdict === undefined) {
        recognized.push(row);
      } else if (operator) {
        recognized.push({ ...row, warning: { reason: 'below_minimum', ...verdict } });
        warningCount += 1;
      } else {
        rejected.push({ line: row.line, raw, reason: 'below_minimum', ...verdict });
      }
    }
    return operator ? { recognized, rejected, warningCount } : { recognized, rejected };
  }

  /** Validate sku + integer quantity (1…`LINE_QUANTITY_MAX`), rejecting malformed rows with a reason. */
  private toCandidates(rows: NormalizedRow[], rejected: RejectedQuickOrderItem[]): Candidate[] {
    const candidates: Candidate[] = [];
    for (const row of rows) {
      if (!row.sku) {
        rejected.push({ line: row.rowNumber, raw: row.raw, reason: 'sku_missing' });
        continue;
      }
      const quantity = Number.parseInt(row.quantityRaw, 10);
      // Issue #351 — past the line bound the build would refuse the row, so it is
      // refused here, by row, instead of being recognised into a failing build.
      if (
        !Number.isFinite(quantity) ||
        quantity < 1 ||
        quantity > LINE_QUANTITY_MAX ||
        String(quantity) !== row.quantityRaw
      ) {
        rejected.push({ line: row.rowNumber, raw: row.raw, reason: 'quantity_invalid' });
        continue;
      }
      candidates.push({
        line: row.rowNumber,
        raw: row.raw,
        sku: row.sku,
        quantity,
        attributes: row.attributes,
      });
    }
    return candidates;
  }

  /** Merge duplicate (productId, variantId) lines, summing quantity (FR-009). */
  /**
   * Issue #351 (architect ruling R3 on PR #1009) — a duplicate whose sum passes
   * `LINE_QUANTITY_MAX` is not recognised: every one of its rows is rejected as
   * `quantity_invalid`, the outcome a single row past the bound already has. The
   * import report is per row, so the rest of the file is still recognised.
   */
  private mergeDuplicates(
    lines: ResolvedLine[],
    rejected: RejectedQuickOrderItem[],
  ): {
    recognized: Array<RecognizedQuickOrderItem & { raw: string }>;
    mergedCount: number;
  } {
    type Merged = RecognizedQuickOrderItem & { raw: string; mergedFromLines: number[]; sources: ResolvedLine[] };
    const byKey = new Map<string, Merged>();
    for (const line of lines) {
      const key = `${line.productId}::${line.variantId ?? ''}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.quantity += line.quantity;
        existing.mergedFromLines.push(line.line);
        existing.sources.push(line);
      } else {
        byKey.set(key, {
          line: line.line,
          raw: line.raw,
          sku: line.sku,
          productId: line.productId,
          variantId: line.variantId,
          resolvedVariantSku: line.resolvedVariantSku,
          quantity: line.quantity,
          mergedFromLines: [],
          sources: [line],
        });
      }
    }
    let mergedCount = 0;
    const recognized: Array<RecognizedQuickOrderItem & { raw: string }> = [];
    for (const item of byKey.values()) {
      const { mergedFromLines, sources, ...rest } = item;
      if (rest.quantity > LINE_QUANTITY_MAX) {
        for (const source of sources) rejected.push({ line: source.line, raw: source.raw, reason: 'quantity_invalid' });
        continue;
      }
      mergedCount += mergedFromLines.length;
      recognized.push(mergedFromLines.length > 0 ? { ...rest, mergedFromLines } : rest);
    }
    return { recognized, mergedCount };
  }

  private finalize(
    recognized: RecognizedQuickOrderItem[],
    rejected: RejectedQuickOrderItem[],
    mergedCount: number,
    truncated: boolean,
    warningCount?: number,
  ): QuickOrderImportResponse {
    return {
      recognized,
      rejected,
      summary: {
        recognizedCount: recognized.length,
        rejectedCount: rejected.length,
        mergedCount,
        truncated,
        ...(warningCount !== undefined ? { warningCount } : {}),
      },
    };
  }
}

function ruleOf(
  productId: string,
  source: { type?: string; minOrderQuantity?: number | null },
): OrderMinimumProduct {
  return { id: productId, type: source.type ?? '', minOrderQuantity: source.minOrderQuantity ?? null };
}
