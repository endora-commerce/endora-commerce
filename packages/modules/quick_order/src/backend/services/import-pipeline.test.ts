import { describe, expect, it, vi } from 'vitest';
import { ANONYMOUS_PRODUCT_AUDIENCE, LINE_QUANTITY_MAX } from '@endora-commerce/contracts';
import { parseCsvRows } from './import-rows.js';
import {
  QUICK_ORDER_IMPORT_ROWS_CEILING,
  QuickOrderImportPipeline,
  type ProductLike,
  type QuickOrderCatalogLookup,
  type QuickOrderImportVisibility,
  type VariantBySku,
} from './import-pipeline.js';
import type { VariantLike } from './variant-resolver.js';

/**
 * Issue #3410 — Postgres `lower()` as this database lowers: `İ` (U+0130) becomes `i`, where
 * JavaScript's `toLowerCase()` gives `i` + U+0307. The stub lowers as the database does, so a test
 * can tell grouping by the port's answer from grouping by `toLowerCase()`.
 */
const sqlLower = (sku: string): string => sku.replaceAll('İ', 'i').toLowerCase();

/** Issue #3410 — the stub compares SKUs as the catalog port does: exactly unless asked otherwise. */
function skuMatches(sku: string, skus: string[], options?: { matchCase?: 'exact' | 'insensitive' }): boolean {
  if (options?.matchCase !== 'insensitive') return skus.includes(sku);
  return skus.some((requested) => sqlLower(requested) === sqlLower(sku));
}

/** Issue #3410 — as the port: an insensitive answer names the requested SKUs each row matched. */
function withMatched<T extends { sku: string }>(
  rows: T[],
  skus: string[],
  options?: { matchCase?: 'exact' | 'insensitive' },
): T[] {
  if (options?.matchCase !== 'insensitive') return rows;
  return rows.map((row) => ({ ...row, matchedSkus: skus.filter((requested) => sqlLower(requested) === sqlLower(row.sku)) }));
}

/** In-memory catalog stub — no DB. */
function lookupOf(opts: {
  products?: ProductLike[];
  variantsBySku?: VariantBySku[];
  variantsByParent?: Array<VariantLike & { parentProductId: string }>;
  /** Feature 163 (FR-100) — channel id → product id → the channel's minimum. */
  channelMinimums?: Record<string, Record<string, number | null>>;
}): QuickOrderCatalogLookup {
  const products = opts.products ?? [];
  const variantsBySku = opts.variantsBySku ?? [];
  const variantsByParent = opts.variantsByParent ?? [];
  // Issue #3410 — as the port: an exact lookup may answer a deleted row, an insensitive one never.
  const live = (row: { deletedAt?: Date | null }, options?: { matchCase?: 'exact' | 'insensitive' }): boolean =>
    options?.matchCase !== 'insensitive' || !row.deletedAt;
  return {
    findProductsBySku: async (skus, _audience, _channel, options) =>
      withMatched(products.filter((p) => skuMatches(p.sku, skus, options) && live(p, options)), skus, options),
    findVariantsBySku: async (skus, _audience, _channel, options) =>
      withMatched(variantsBySku.filter((v) => skuMatches(v.sku, skus, options) && live(v, options)), skus, options),
    findVariantsByParent: async (ids) =>
      variantsByParent.filter((v) => ids.includes(v.parentProductId)),
    channelMinimums: async (ids, _audience, salesChannelId) => {
      const byProduct = (salesChannelId && opts.channelMinimums?.[salesChannelId]) || {};
      return new Map(ids.filter((id) => id in byProduct).map((id) => [id, byProduct[id] ?? null]));
    },
  };
}

/**
 * The pipeline's stub lookup applies no visibility of its own, so the audience
 * these tests pass is inert here — the filtering lives in `CatalogPortLookup`,
 * which is where the record's two columns are. What this constant pins is that
 * the audience is a *required* argument: a `run` that could be called without
 * one would fail open on every path that forgot it.
 */
const AUDIENCE = ANONYMOUS_PRODUCT_AUDIENCE;

const ACTIVE = (id: string, sku: string): ProductLike => ({ id, sku, status: 'active', deletedAt: null });

describe('QuickOrderImportPipeline', () => {
  it('recognizes valid rows and rejects unknown / archived / bad-qty / missing-sku rows', async () => {
    const pipeline = new QuickOrderImportPipeline(
      lookupOf({
        products: [ACTIVE('p1', 'ABC'), { id: 'p2', sku: 'OLD', status: 'active', deletedAt: null, archivedAt: new Date() }],
      }),
    );
    const csv = ['sku,quantity', 'ABC,2', 'NOPE,1', 'OLD,1', 'ABC,0', ',3'].join('\n');
    const result = await pipeline.run(parseCsvRows(csv), { maxRows: 100, audience: AUDIENCE });

    expect(result.recognized).toHaveLength(1);
    expect(result.recognized[0]).toMatchObject({ productId: 'p1', variantId: null, quantity: 2 });
    const reasons = result.rejected.map((r) => r.reason).sort();
    expect(reasons).toEqual(['product_archived', 'product_not_found', 'quantity_invalid', 'sku_missing']);
  });

  it('rejects a row past LINE_QUANTITY_MAX as quantity_invalid and recognises the bound (issue #351)', async () => {
    const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [ACTIVE('p1', 'ABC'), ACTIVE('p2', 'DEF')] }));
    const csv = ['sku,quantity', `ABC,${LINE_QUANTITY_MAX + 1}`, `DEF,${LINE_QUANTITY_MAX}`, 'ABC,2147483648'].join('\n');
    const result = await pipeline.run(parseCsvRows(csv), { maxRows: 100, audience: AUDIENCE });

    expect(result.rejected.map((r) => [r.line, r.reason])).toEqual([
      [2, 'quantity_invalid'],
      [4, 'quantity_invalid'],
    ]);
    expect(result.recognized.map((r) => [r.productId, r.quantity])).toEqual([['p2', LINE_QUANTITY_MAX]]);
  });

  it('rejects every row of a duplicate whose sum passes LINE_QUANTITY_MAX as quantity_invalid (issue #351, R3)', async () => {
    const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [ACTIVE('p1', 'ABC'), ACTIVE('p2', 'DEF')] }));
    const half = LINE_QUANTITY_MAX / 2;
    const csv = ['sku,quantity', `ABC,${half}`, `DEF,${half}`, `ABC,${half + 1}`, `DEF,${half}`].join('\n');
    const result = await pipeline.run(parseCsvRows(csv), { maxRows: 100, audience: AUDIENCE });

    expect(result.rejected.map((r) => [r.line, r.reason, r.raw])).toEqual([
      [2, 'quantity_invalid', `ABC,${half}`],
      [4, 'quantity_invalid', `ABC,${half + 1}`],
    ]);
    // A sum exactly at the bound is still one recognised line.
    expect(result.recognized.map((r) => [r.productId, r.quantity, r.mergedFromLines])).toEqual([
      ['p2', LINE_QUANTITY_MAX, [5]],
    ]);
  });

  it('reads "archived" from archivedAt, never from the status (spec 163, FR-010, FR-019)', async () => {
    const pipeline = new QuickOrderImportPipeline(
      lookupOf({
        products: [
          { id: 'a1', sku: 'ARCH-ON', status: 'active', deletedAt: null, archivedAt: new Date() },
          { id: 'a2', sku: 'ARCH-OFF', status: 'inactive', deletedAt: null, archivedAt: new Date() },
          // Switched off but not archived: the pipeline does not judge the status —
          // on a channel the lookup's availability filter answers it not-found (P6).
          { id: 'i1', sku: 'OFF', status: 'inactive', deletedAt: null, archivedAt: null },
        ],
      }),
    );
    const csv = ['sku,quantity', 'ARCH-ON,1', 'ARCH-OFF,1', 'OFF,1'].join('\n');
    const result = await pipeline.run(parseCsvRows(csv), { maxRows: 100, audience: AUDIENCE });

    expect(result.rejected.map((r) => r.reason)).toEqual(['product_archived', 'product_archived']);
    expect(result.recognized.map((r) => r.productId)).toEqual(['i1']);
  });

  it('rejects every row as malformed when the header is unusable, the first one too', async () => {
    const pipeline = new QuickOrderImportPipeline(lookupOf({}));
    const result = await pipeline.run(parseCsvRows('foo,bar\n1,2\n3,4'), { audience: AUDIENCE });
    expect(result.recognized).toHaveLength(0);
    expect(result.rejected.map((r) => [r.line, r.reason])).toEqual([1, 2, 3].map((line) => [line, 'malformed_row']));
    expect(result.summary.rejectedCount).toBe(3);
  });

  // Issue #3384 (1) — a paste with no header row is said to lack one, not to match nothing.
  it('says that the header row is missing: a one-line paste, and a file with an unusable header', async () => {
    const pipeline = new QuickOrderImportPipeline(lookupOf({}));
    const oneLine = await pipeline.run(parseCsvRows('DEMO-BOLTS-0193,2'), { audience: AUDIENCE });
    expect(oneLine.summary.missingHeader).toBe(true);
    expect(oneLine.rejected).toEqual([expect.objectContaining({ line: 1, raw: 'DEMO-BOLTS-0193,2', reason: 'malformed_row' })]);
    const unusable = await pipeline.run(parseCsvRows('foo,bar\n1,2'), { audience: AUDIENCE });
    expect(unusable.summary.missingHeader).toBe(true);
  });

  it('leaves the header flag off when the header is there', async () => {
    const pipeline = new QuickOrderImportPipeline(lookupOf({}));
    const result = await pipeline.run(parseCsvRows('sku,quantity\nNOPE,1'), { audience: AUDIENCE });
    expect(result.summary.missingHeader).toBeUndefined();
  });

  it('resolves a variant from attribute columns', async () => {
    const pipeline = new QuickOrderImportPipeline(
      lookupOf({
        products: [ACTIVE('p1', 'TS')],
        variantsByParent: [
          { id: 'v1', sku: 'TS-RED', parentProductId: 'p1', variantAttributeValues: { color: 'Red' } },
          { id: 'v2', sku: 'TS-BLUE', parentProductId: 'p1', variantAttributeValues: { color: 'Blue' } },
        ],
      }),
    );
    const result = await pipeline.run(parseCsvRows('sku,quantity,color\nTS,1,Blue'), { maxRows: 100, audience: AUDIENCE });
    expect(result.recognized[0]).toMatchObject({
      productId: 'p1',
      variantId: 'v2',
      resolvedVariantSku: 'TS-BLUE',
    });
  });

  it('rejects ambiguous and unresolvable variant rows', async () => {
    const pipeline = new QuickOrderImportPipeline(
      lookupOf({
        products: [ACTIVE('p1', 'TS')],
        variantsByParent: [
          { id: 'v1', sku: 'TS-RED-S', parentProductId: 'p1', variantAttributeValues: { color: 'Red', size: 'S' } },
          { id: 'v2', sku: 'TS-RED-L', parentProductId: 'p1', variantAttributeValues: { color: 'Red', size: 'L' } },
        ],
      }),
    );
    const result = await pipeline.run(parseCsvRows('sku,quantity,color\nTS,1,Red\nTS,1,Green'), {
      maxRows: 100,
      audience: AUDIENCE,
    });
    expect(result.recognized).toHaveLength(0);
    expect(result.rejected.map((r) => r.reason).sort()).toEqual([
      'variant_ambiguous',
      'variant_not_resolved',
    ]);
  });

  it('resolves a row whose SKU is itself a variant SKU', async () => {
    const pipeline = new QuickOrderImportPipeline(
      lookupOf({
        variantsBySku: [{ id: 'v9', sku: 'TS-RED-L', parentProductId: 'p1' }],
        products: [],
      }),
    );
    const result = await pipeline.run(parseCsvRows('sku,quantity\nTS-RED-L,4'), { maxRows: 100, audience: AUDIENCE });
    expect(result.recognized[0]).toMatchObject({
      productId: 'p1',
      variantId: 'v9',
      resolvedVariantSku: 'TS-RED-L',
      quantity: 4,
    });
  });

  it('merges duplicate SKUs summing quantity', async () => {
    const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [ACTIVE('p1', 'ABC')] }));
    const result = await pipeline.run(parseCsvRows('sku,quantity\nABC,2\nABC,3'), { maxRows: 100, audience: AUDIENCE });
    expect(result.recognized).toHaveLength(1);
    expect(result.recognized[0]).toMatchObject({ quantity: 5, mergedFromLines: [3] });
    expect(result.summary.mergedCount).toBe(1);
  });

  it('caps rows and reports overflow as row_limit_exceeded', async () => {
    const pipeline = new QuickOrderImportPipeline(
      lookupOf({ products: [ACTIVE('p1', 'A'), ACTIVE('p2', 'B'), ACTIVE('p3', 'C')] }),
    );
    const result = await pipeline.run(parseCsvRows('sku,quantity\nA,1\nB,1\nC,1'), { maxRows: 2, audience: AUDIENCE });
    expect(result.summary.truncated).toBe(true);
    expect(result.rejected.map((r) => r.reason)).toEqual(['row_limit_exceeded']);
    expect(result.recognized).toHaveLength(2);
  });

  /**
   * Feature 155 (P1, US4 #1a–#1d, FR-011 (a)) — the preview judges each
   * product's total across the file, all variants summed after the merge,
   * never with the cart.
   */
  describe('order minimums (feature 155)', () => {
    const A = (minOrderQuantity: number | null = 10): ProductLike => ({
      id: 'pA',
      sku: 'A',
      status: 'active',
      deletedAt: null,
      type: 'configurable',
      minOrderQuantity,
    });
    /** The same minimum on a product ordered by its own SKU: a configurable one names a variant (#3558). */
    const S = (minOrderQuantity: number | null = 10): ProductLike => ({ ...A(minOrderQuantity), type: 'simple' });
    const D: ProductLike = { id: 'pD', sku: 'D', status: 'active', deletedAt: null, type: 'simple', minOrderQuantity: null };
    const VARIANTS: VariantBySku[] = [
      { id: 'vRed', sku: 'A-RED', parentProductId: 'pA', parent: { type: 'configurable', minOrderQuantity: 10 } },
      { id: 'vBlue', sku: 'A-BLUE', parentProductId: 'pA', parent: { type: 'configurable', minOrderQuantity: 10 } },
    ];
    const BUYER = { organizationId: 'org-1', authenticated: true } as const;

    it('recognises A-red × 4 and A-blue × 6 — the file total is 10', async () => {
      const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [A()], variantsBySku: VARIANTS }));
      const result = await pipeline.run(parseCsvRows('sku,quantity\nA-RED,4\nA-BLUE,6'), { audience: BUYER });
      expect(result.recognized.map((r) => [r.variantId, r.quantity])).toEqual([
        ['vRed', 4],
        ['vBlue', 6],
      ]);
      expect(result.recognized.every((r) => r.warning === undefined)).toBe(true);
      expect(result.rejected).toEqual([]);
    });

    it('buyer: rejects both A-red × 4 and A-blue × 3 below_minimum with minimum 10 and productTotal 7', async () => {
      const pipeline = new QuickOrderImportPipeline(
        lookupOf({ products: [A(), D], variantsBySku: VARIANTS }),
      );
      const result = await pipeline.run(parseCsvRows('sku,quantity\nA-RED,4\nA-BLUE,3\nD,1'), {
        audience: BUYER,
      });
      expect(result.recognized.map((r) => r.productId)).toEqual(['pD']);
      expect(result.rejected).toEqual([
        { line: 2, raw: 'A-RED,4', reason: 'below_minimum', minimum: 10, productTotal: 7 },
        { line: 3, raw: 'A-BLUE,3', reason: 'below_minimum', minimum: 10, productTotal: 7 },
      ]);
      expect(result.summary).toMatchObject({ recognizedCount: 1, rejectedCount: 2, mergedCount: 0 });
      expect(result.summary.warningCount).toBeUndefined();
    });

    it('sums duplicate rows before judging; the merged row is rejected once, at its first line', async () => {
      const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [S()] }));
      const ok = await pipeline.run(parseCsvRows('sku,quantity\nA,5\nA,5'), { audience: BUYER });
      expect(ok.recognized).toHaveLength(1);
      expect(ok.recognized[0]).toMatchObject({ quantity: 10, mergedFromLines: [3] });

      const below = await pipeline.run(parseCsvRows('sku,quantity\nA,2\nA,3'), { audience: BUYER });
      expect(below.recognized).toEqual([]);
      expect(below.rejected).toEqual([
        { line: 2, raw: 'A,2', reason: 'below_minimum', minimum: 10, productTotal: 5 },
      ]);
      expect(below.summary).toMatchObject({ recognizedCount: 0, rejectedCount: 1, mergedCount: 1 });
    });

    it('a row rejected for an existing reason counts toward no total', async () => {
      const pipeline = new QuickOrderImportPipeline(
        lookupOf({
          products: [A()],
          variantsByParent: [
            { id: 'vRed', sku: 'A-RED', parentProductId: 'pA', variantAttributeValues: { color: 'Red' } },
          ],
        }),
      );
      // Line 3 names a colour A does not have — rejected `variant_not_resolved`,
      // so its 6 pieces never reach A's total.
      const csv = 'sku,quantity,color\nA,4,Red\nA,6,Green';
      const result = await pipeline.run(parseCsvRows(csv), { audience: BUYER });
      const byReason = new Map(result.rejected.map((r) => [r.reason, r]));
      expect(byReason.get('variant_not_resolved')).toMatchObject({ line: 3 });
      expect(byReason.get('below_minimum')).toMatchObject({ line: 2, minimum: 10, productTotal: 4 });
    });

    it('judges the minimum of the buyer’s channel, not the global one (spec 163, FR-100)', async () => {
      const lookup = lookupOf({
        products: [S(null), D],
        channelMinimums: { b2b: { pA: 10 }, b2c: { pA: 1 } },
      });
      const pipeline = new QuickOrderImportPipeline(lookup);
      const csv = 'sku,quantity\nA,5';
      const inB2b = await pipeline.run(parseCsvRows(csv), { audience: BUYER, salesChannelId: 'b2b' });
      expect(inB2b.rejected).toEqual([{ line: 2, raw: 'A,5', reason: 'below_minimum', minimum: 10, productTotal: 5 }]);
      const inB2c = await pipeline.run(parseCsvRows(csv), { audience: BUYER, salesChannelId: 'b2c' });
      expect(inB2c.rejected).toEqual([]);
      // A channel that overrides nothing keeps the global minimum.
      const global10 = new QuickOrderImportPipeline(lookupOf({ products: [S(10)], channelMinimums: { b2c: { pA: 1 } } }));
      expect((await global10.run(parseCsvRows(csv), { audience: BUYER, salesChannelId: 'b2b' })).rejected).toHaveLength(1);
      expect((await global10.run(parseCsvRows(csv), { audience: BUYER, salesChannelId: 'b2c' })).rejected).toEqual([]);
    });

    it('ignores a product with no minimum, a minimum of 1, and a stored minimum on an ineligible type', async () => {
      const bundle: ProductLike = { id: 'pB', sku: 'B', status: 'active', deletedAt: null, type: 'bundle', minOrderQuantity: 10 };
      const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [S(1), D, bundle] }));
      const result = await pipeline.run(parseCsvRows('sku,quantity\nA,1\nD,1\nB,1'), { audience: BUYER });
      expect(result.recognized).toHaveLength(3);
      expect(result.rejected).toEqual([]);
    });

    it('operator (unrestricted): keeps the rows recognised with a warning and counts warningCount', async () => {
      const pipeline = new QuickOrderImportPipeline(
        lookupOf({ products: [A(), D], variantsBySku: VARIANTS }),
      );
      const result = await pipeline.run(parseCsvRows('sku,quantity\nA-RED,4\nA-BLUE,3\nD,1'), {
        audience: 'unrestricted',
      });
      expect(result.rejected).toEqual([]);
      expect(result.recognized.map((r) => [r.variantId ?? r.productId, r.warning ?? null])).toEqual([
        ['vRed', { reason: 'below_minimum', minimum: 10, productTotal: 7 }],
        ['vBlue', { reason: 'below_minimum', minimum: 10, productTotal: 7 }],
        ['pD', null],
      ]);
      expect(result.summary).toMatchObject({ recognizedCount: 3, rejectedCount: 0, warningCount: 2 });
    });

    it('a product sold in variants is refused without one, for the buyer and for the operator (#3558)', async () => {
      const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [A(null)] }));
      for (const audience of [BUYER, 'unrestricted'] as const) {
        const result = await pipeline.run(parseCsvRows('sku,quantity\nA,5'), { audience });
        expect(result.recognized).toEqual([]);
        expect(result.rejected).toEqual([{ line: 2, raw: 'A,5', reason: 'variant_not_resolved' }]);
      }
    });

    it('operator: warningCount is 0 when nothing is below a minimum', async () => {
      const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [S()] }));
      const result = await pipeline.run(parseCsvRows('sku,quantity\nA,10'), { audience: 'unrestricted' });
      expect(result.summary.warningCount).toBe(0);
    });
  });

  /** Feature 155 (R20, threat F4) — the resolved row cap never exceeds the ceiling. */
  it('clamps maxRows to the 10 000-row ceiling', async () => {
    expect(QUICK_ORDER_IMPORT_ROWS_CEILING).toBe(10_000);
    const pipeline = new QuickOrderImportPipeline(lookupOf({ products: [ACTIVE('p1', 'A')] }));
    const rows = Array.from({ length: QUICK_ORDER_IMPORT_ROWS_CEILING + 2 }, () => 'A,1');
    const result = await pipeline.run(parseCsvRows(['sku,quantity', ...rows].join('\n')), {
      maxRows: 1_000_000,
      audience: AUDIENCE,
    });
    expect(result.summary.truncated).toBe(true);
    expect(result.rejected.filter((r) => r.reason === 'row_limit_exceeded')).toHaveLength(2);
  });
});

/**
 * Spec `product-visibility-rules` FR-104 (D19, US5-16, US5-17; D1, FR-005, FR-033; research R-26
 * decision 2; threat TM-21) — the operator's import narrowed for a restricted administrator: a row
 * whose product or variant is hidden — named by its SKU or by a variant SKU — is answered exactly as
 * a row whose SKU is unknown: `product_not_found`, the same `line` and `raw`, at the same place in
 * `rejected`, and counted as an unknown SKU is. No other reason (archived, ambiguous, unresolved) may
 * tell a hidden SKU from an unknown one. Through attribute columns a hidden variant of a visible
 * product is answered exactly as a combination no variant has (`variant_not_resolved`): it is never
 * matched and never makes a row ambiguous. Without a filter (the buyer's import, an unrestricted
 * administrator, the module absent) nothing changes.
 */
describe('QuickOrderImportPipeline — the visibility filter (FR-104)', () => {
  const OPERATOR = 'unrestricted' as const;
  const VISIBLE = ACTIVE('pV', 'VIS');
  const HIDDEN = ACTIVE('pH', 'HID');
  const HIDDEN_ARCHIVED: ProductLike = { id: 'pHA', sku: 'HID-ARCH', status: 'active', deletedAt: null, archivedAt: new Date() };
  const CONFIG = ACTIVE('pC', 'CFG');
  const CONFIG_VARIANTS = [
    { id: 'vRed', sku: 'CFG-RED', parentProductId: 'pC', variantAttributeValues: { color: 'Red' } },
    { id: 'vBlue', sku: 'CFG-BLUE', parentProductId: 'pC', variantAttributeValues: { color: 'Blue' } },
  ];
  const HIDDEN_CONFIG = ACTIVE('pHC', 'HCFG');
  const HIDDEN_CONFIG_VARIANTS = [
    { id: 'vH1', sku: 'HCFG-S', parentProductId: 'pHC', variantAttributeValues: { size: 'S' } },
    { id: 'vH2', sku: 'HCFG-S2', parentProductId: 'pHC', variantAttributeValues: { size: 'S' } },
  ];
  const ARCHIVED_VISIBLE: ProductLike = { id: 'pAV', sku: 'ARCH', status: 'active', deletedAt: null, archivedAt: new Date() };
  /** Visible, with two visible variants and one hidden variant. */
  const MIXED = ACTIVE('pM', 'MIX');
  const MIXED_VARIANTS = [
    { id: 'vMS', sku: 'MIX-RED-S', parentProductId: 'pM', variantAttributeValues: { color: 'Red', size: 'S' } },
    { id: 'vML', sku: 'MIX-RED-L', parentProductId: 'pM', variantAttributeValues: { color: 'Red', size: 'L' } },
    { id: 'vMH', sku: 'MIX-BLUE-S', parentProductId: 'pM', variantAttributeValues: { color: 'Blue', size: 'S' } },
  ];
  /** Visible, and every variant it has is hidden. */
  const ALL_HIDDEN = ACTIVE('pAH', 'AHV');
  const ALL_HIDDEN_VARIANTS = [
    { id: 'vAH1', sku: 'AHV-S', parentProductId: 'pAH', variantAttributeValues: { size: 'S' } },
    { id: 'vAH2', sku: 'AHV-L', parentProductId: 'pAH', variantAttributeValues: { size: 'L' } },
  ];

  /** Everything the catalogue holds, hidden products included: the lookup is not the filter. */
  const fullCatalog = () =>
    lookupOf({
      products: [VISIBLE, HIDDEN, HIDDEN_ARCHIVED, CONFIG, HIDDEN_CONFIG, ARCHIVED_VISIBLE, MIXED, ALL_HIDDEN],
      variantsBySku: [
        { id: 'vBlue', sku: 'CFG-BLUE', parentProductId: 'pC' },
        { id: 'vRed', sku: 'CFG-RED', parentProductId: 'pC' },
      ],
      variantsByParent: [...CONFIG_VARIANTS, ...HIDDEN_CONFIG_VARIANTS, ...MIXED_VARIANTS, ...ALL_HIDDEN_VARIANTS],
    });
  /** The same catalogue with the hidden things removed, as if they did not exist. */
  const withoutHidden = () =>
    lookupOf({
      products: [VISIBLE, CONFIG, ARCHIVED_VISIBLE, MIXED],
      variantsBySku: [{ id: 'vRed', sku: 'CFG-RED', parentProductId: 'pC' }],
      variantsByParent: [CONFIG_VARIANTS[0]!, MIXED_VARIANTS[0]!, MIXED_VARIANTS[1]!],
    });
  /**
   * A restricted administrator who sees `pV`, `pC` and its red variant, `pM` and its two red
   * variants, `pAH` without any of its variants, and nothing else.
   */
  const restricted = (): QuickOrderImportVisibility & { filterVisible: ReturnType<typeof vi.fn> } => {
    const products = new Set(['pV', 'pC', 'pAV', 'pM', 'pAH']);
    const variants = new Set(['vRed', 'vMS', 'vML']);
    return {
      filterVisible: vi.fn(async (ids: { productIds?: readonly string[]; variantIds?: readonly string[] }) => ({
        productIds: new Set((ids.productIds ?? []).filter((id) => products.has(id))),
        variantIds: new Set((ids.variantIds ?? []).filter((id) => variants.has(id))),
      })),
    };
  };
  const failClosed = (): QuickOrderImportVisibility => ({
    filterVisible: async () => ({ productIds: new Set<string>(), variantIds: new Set<string>() }),
  });

  it('answers a hidden product SKU, a hidden variant SKU, and a hidden archived product exactly as unknown SKUs — the whole response', async () => {
    // Hidden rows sit before, between and after rows rejected for other reasons, so their place in
    // `rejected` is pinned too.
    const csv = ['sku,quantity', 'HID,1', 'ARCH,1', 'VIS,2', 'CFG-BLUE,3', 'NOPE,1', 'HID-ARCH,1', 'VIS,0', 'CFG-RED,1'].join('\n');
    const narrowed = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: restricted(),
    });
    const unknown = await new QuickOrderImportPipeline(withoutHidden()).run(parseCsvRows(csv), { maxRows: 100, audience: OPERATOR });
    expect(narrowed).toEqual(unknown);
    // Rows refused before any lookup (`quantity_invalid`) come first, as they always have.
    expect(narrowed.rejected.map((r) => [r.line, r.reason, r.raw])).toEqual([
      [8, 'quantity_invalid', 'VIS,0'],
      [2, 'product_not_found', 'HID,1'],
      [3, 'product_archived', 'ARCH,1'],
      [5, 'product_not_found', 'CFG-BLUE,3'],
      [6, 'product_not_found', 'NOPE,1'],
      [7, 'product_not_found', 'HID-ARCH,1'],
    ]);
    expect(narrowed.recognized.map((r) => [r.line, r.productId, r.variantId])).toEqual([
      [4, 'pV', null],
      [9, 'pC', 'vRed'],
    ]);
    expect(narrowed.summary).toEqual({ recognizedCount: 2, rejectedCount: 6, mergedCount: 0, truncated: false, warningCount: 0 });
  });

  it('answers attribute columns naming a hidden variant exactly as a combination no variant has (D1, FR-005)', async () => {
    const csv = ['sku,quantity,color', 'CFG,1,Blue', 'CFG,2,Red', 'CFG,1,Green'].join('\n');
    const narrowed = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: restricted(),
    });
    const absent = await new QuickOrderImportPipeline(withoutHidden()).run(parseCsvRows(csv), { maxRows: 100, audience: OPERATOR });
    expect(narrowed).toEqual(absent);
    expect(narrowed.rejected).toEqual([
      { line: 2, raw: 'CFG,1,Blue', reason: 'variant_not_resolved' },
      { line: 4, raw: 'CFG,1,Green', reason: 'variant_not_resolved' },
    ]);
    expect(narrowed.recognized.map((r) => [r.line, r.variantId])).toEqual([[3, 'vRed']]);
    expect(narrowed.summary).toMatchObject({ recognizedCount: 1, rejectedCount: 2 });
  });

  it('never counts a hidden variant toward ambiguity: columns matching one visible and one hidden variant resolve to the visible one', async () => {
    const csv = ['sku,quantity,size,color', 'MIX,1,S,', 'MIX,1,,Red', 'MIX,1,S,Blue'].join('\n');
    const narrowed = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: restricted(),
    });
    const absent = await new QuickOrderImportPipeline(withoutHidden()).run(parseCsvRows(csv), { maxRows: 100, audience: OPERATOR });
    expect(narrowed).toEqual(absent);
    // `size=S` matches the visible red S and the hidden blue S: the visible one, not ambiguous.
    expect(narrowed.recognized.map((r) => [r.line, r.variantId])).toEqual([[2, 'vMS']]);
    // Two visible red variants are still ambiguous; the hidden blue S is a combination nobody has.
    expect(narrowed.rejected).toEqual([
      { line: 3, raw: 'MIX,1,,Red', reason: 'variant_ambiguous' },
      { line: 4, raw: 'MIX,1,S,Blue', reason: 'variant_not_resolved' },
    ]);
  });

  it('a visible product whose variants are all hidden is never accepted as a simple product: variant_not_resolved', async () => {
    const csv = ['sku,quantity,size', 'AHV,1,', 'AHV,1,S', 'AHV,1,XL'].join('\n');
    const result = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: restricted(),
    });
    expect(result.recognized).toEqual([]);
    expect(result.rejected).toEqual([
      { line: 2, raw: 'AHV,1,', reason: 'variant_not_resolved' },
      { line: 3, raw: 'AHV,1,S', reason: 'variant_not_resolved' },
      { line: 4, raw: 'AHV,1,XL', reason: 'variant_not_resolved' },
    ]);
  });

  it('never answers a hidden product as ambiguous or unresolved: its rows are unknown SKUs', async () => {
    const csv = ['sku,quantity,size', 'HCFG,1,S', 'HCFG,1,XL'].join('\n');
    const result = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: restricted(),
    });
    expect(result.rejected).toEqual([
      { line: 2, raw: 'HCFG,1,S', reason: 'product_not_found' },
      { line: 3, raw: 'HCFG,1,XL', reason: 'product_not_found' },
    ]);
  });

  it('rejects each row of a duplicated hidden SKU under its own line, and merges nothing', async () => {
    const csv = ['sku,quantity', 'HID,1', 'VIS,1', 'HID,2'].join('\n');
    const result = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: restricted(),
    });
    expect(result.rejected).toEqual([
      { line: 2, raw: 'HID,1', reason: 'product_not_found' },
      { line: 4, raw: 'HID,2', reason: 'product_not_found' },
    ]);
    expect(result.summary).toMatchObject({ recognizedCount: 1, rejectedCount: 2, mergedCount: 0 });
  });

  it('asks the filter once, with the ids the lookups found', async () => {
    const visibility = restricted();
    await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows('sku,quantity\nVIS,1\nCFG-BLUE,1\nCFG,1'), {
      maxRows: 100,
      audience: OPERATOR,
      visibility,
    });
    expect(visibility.filterVisible).toHaveBeenCalledTimes(1);
    const [ids] = visibility.filterVisible.mock.calls[0] as [{ productIds: string[]; variantIds: string[] }];
    expect([...ids.productIds].sort()).toEqual(['pC', 'pV']);
    expect([...ids.variantIds].sort()).toEqual(['vBlue', 'vRed']);
  });

  it('fail-closed (FR-023): every pasted row with a SKU is an unknown SKU, recognizedCount 0', async () => {
    const csv = ['sku,quantity,color', 'VIS,1,', 'CFG,1,Red', 'CFG-RED,1,', 'ARCH,1,', 'NOPE,1,', ',1,'].join('\n');
    const result = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows(csv), {
      maxRows: 100,
      audience: OPERATOR,
      visibility: failClosed(),
    });
    expect(result.recognized).toEqual([]);
    expect(result.rejected.map((r) => [r.line, r.reason])).toEqual([
      [7, 'sku_missing'],
      [2, 'product_not_found'],
      [3, 'product_not_found'],
      [4, 'product_not_found'],
      [5, 'product_not_found'],
      [6, 'product_not_found'],
    ]);
    expect(result.summary).toMatchObject({ recognizedCount: 0, rejectedCount: 6 });
  });

  it('a filter that fails rejects the import — never an unfiltered answer (TM-3 (4))', async () => {
    const failing: QuickOrderImportVisibility = {
      filterVisible: async () => {
        throw new Error('scope unreadable');
      },
    };
    await expect(
      new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows('sku,quantity\nVIS,1'), {
        maxRows: 100,
        audience: OPERATOR,
        visibility: failing,
      }),
    ).rejects.toThrow('scope unreadable');
  });

  it('without a filter the import is today’s: hidden SKUs are recognised (regression pin)', async () => {
    const result = await new QuickOrderImportPipeline(fullCatalog()).run(parseCsvRows('sku,quantity\nHID,1\nCFG-BLUE,1'), {
      maxRows: 100,
      audience: OPERATOR,
    });
    expect(result.recognized.map((r) => [r.productId, r.variantId])).toEqual([
      ['pH', null],
      ['pC', 'vBlue'],
    ]);
  });
});

/**
 * Issue #3410 — a SKU is matched regardless of letter case when only one product matches.
 *
 * An exact match wins. Without one, the SKUs still unmatched are asked again ignoring letter case,
 * and a single candidate — product or variant — counts, the row showing its real SKU. Two or more
 * candidates stay `product_not_found` with `ambiguousLetterCase: true`. Only candidates the
 * requester may see are counted.
 */
describe('QuickOrderImportPipeline — SKU letter case (issue #3410)', () => {
  const UPPER = ACTIVE('pU', 'DEMO-X');
  const LOWER = ACTIVE('pL', 'demo-x');
  const BOLTS = ACTIVE('pB', 'DEMO-BOLTS-0193');

  it('an exact match wins over a product whose SKU differs only in letter case', async () => {
    const result = await new QuickOrderImportPipeline(lookupOf({ products: [UPPER, LOWER] })).run(
      parseCsvRows('sku,quantity\nDEMO-X,1\ndemo-x,2'),
      { maxRows: 100, audience: AUDIENCE },
    );
    expect(result.recognized.map((r) => [r.line, r.sku, r.productId, r.quantity])).toEqual([
      [2, 'DEMO-X', 'pU', 1],
      [3, 'demo-x', 'pL', 2],
    ]);
    expect(result.rejected).toEqual([]);
  });

  it('matches the one product whose SKU differs only in letter case, showing its real SKU', async () => {
    const result = await new QuickOrderImportPipeline(lookupOf({ products: [BOLTS] })).run(
      parseCsvRows('sku,quantity\ndemo-bolts-0193,3'),
      { maxRows: 100, audience: AUDIENCE },
    );
    expect(result.recognized).toEqual([
      { line: 2, sku: 'DEMO-BOLTS-0193', productId: 'pB', variantId: null, resolvedVariantSku: null, quantity: 3 },
    ]);
    expect(result.summary).toMatchObject({ recognizedCount: 1, rejectedCount: 0 });
  });

  it('matches the one variant whose SKU differs only in letter case', async () => {
    const result = await new QuickOrderImportPipeline(
      lookupOf({ variantsBySku: [{ id: 'vR', sku: 'SHIRT-RED', parentProductId: 'pS' }] }),
    ).run(parseCsvRows('sku,quantity\nshirt-red,2'), { maxRows: 100, audience: AUDIENCE });
    expect(result.recognized.map((r) => [r.sku, r.productId, r.variantId, r.resolvedVariantSku])).toEqual([
      ['SHIRT-RED', 'pS', 'vR', 'SHIRT-RED'],
    ]);
  });

  it('two candidates stay product_not_found, saying that the SKU is ambiguous in letter case', async () => {
    const result = await new QuickOrderImportPipeline(
      lookupOf({
        products: [UPPER, LOWER, ACTIVE('pP', 'PART-1')],
        variantsBySku: [{ id: 'vP', sku: 'part-1', parentProductId: 'pQ' }],
      }),
    ).run(parseCsvRows('sku,quantity\nDemo-X,1\nPart-1,1\nNOPE,1'), { maxRows: 100, audience: AUDIENCE });
    expect(result.recognized).toEqual([]);
    expect(result.rejected).toEqual([
      { line: 2, raw: 'Demo-X,1', reason: 'product_not_found', ambiguousLetterCase: true },
      { line: 3, raw: 'Part-1,1', reason: 'product_not_found', ambiguousLetterCase: true },
      { line: 4, raw: 'NOPE,1', reason: 'product_not_found' },
    ]);
  });

  it('judges a single case-insensitive candidate as any match: archived, variants, merging', async () => {
    const result = await new QuickOrderImportPipeline(
      lookupOf({
        products: [
          { id: 'pA', sku: 'OLD-1', status: 'active', deletedAt: null, archivedAt: new Date() },
          ACTIVE('pC', 'CFG-1'),
          BOLTS,
        ],
        variantsByParent: [
          { id: 'vRed', sku: 'CFG-1-RED', parentProductId: 'pC', variantAttributeValues: { color: 'Red' } },
          { id: 'vBlue', sku: 'CFG-1-BLUE', parentProductId: 'pC', variantAttributeValues: { color: 'Blue' } },
        ],
      }),
    ).run(parseCsvRows('sku,quantity,color\nold-1,1,\ncfg-1,2,Red\nDEMO-BOLTS-0193,1,\ndemo-bolts-0193,4,'), {
      maxRows: 100,
      audience: AUDIENCE,
    });
    expect(result.rejected.map((r) => [r.line, r.reason])).toEqual([[2, 'product_archived']]);
    expect(result.recognized.map((r) => [r.sku, r.variantId, r.resolvedVariantSku, r.quantity, r.mergedFromLines])).toEqual([
      ['CFG-1', 'vRed', 'CFG-1-RED', 2, undefined],
      ['DEMO-BOLTS-0193', null, null, 5, [5]],
    ]);
  });

  it('asks exactly first, then ignoring letter case only for the SKUs still unmatched', async () => {
    const lookup = lookupOf({ products: [UPPER, BOLTS] });
    const products = vi.spyOn(lookup, 'findProductsBySku');
    const variants = vi.spyOn(lookup, 'findVariantsBySku');
    await new QuickOrderImportPipeline(lookup).run(parseCsvRows('sku,quantity\nDEMO-X,1\ndemo-bolts-0193,1'), {
      maxRows: 100,
      audience: AUDIENCE,
      salesChannelId: 'ch-1',
    });
    expect(products.mock.calls).toEqual([
      [['DEMO-X', 'demo-bolts-0193'], AUDIENCE, 'ch-1'],
      [['demo-bolts-0193'], AUDIENCE, 'ch-1', { matchCase: 'insensitive' }],
    ]);
    expect(variants.mock.calls).toEqual([
      [['DEMO-X', 'demo-bolts-0193'], AUDIENCE, 'ch-1'],
      [['demo-bolts-0193'], AUDIENCE, 'ch-1', { matchCase: 'insensitive' }],
    ]);
  });

  it('asks nothing more when every SKU matched as written', async () => {
    const lookup = lookupOf({ products: [UPPER, LOWER] });
    const products = vi.spyOn(lookup, 'findProductsBySku');
    await new QuickOrderImportPipeline(lookup).run(parseCsvRows('sku,quantity\nDEMO-X,1\ndemo-x,1'), {
      maxRows: 100,
      audience: AUDIENCE,
    });
    expect(products).toHaveBeenCalledTimes(1);
  });

  it('counts only the candidates a restricted administrator may see; a hidden exact match is as absent', async () => {
    const visibility: QuickOrderImportVisibility = {
      filterVisible: vi.fn(async (ids: { productIds: readonly string[]; variantIds: readonly string[] }) => ({
        productIds: new Set(ids.productIds.filter((id) => id !== 'pU')),
        variantIds: new Set(ids.variantIds),
      })),
    };
    const result = await new QuickOrderImportPipeline(lookupOf({ products: [UPPER, LOWER] })).run(
      parseCsvRows('sku,quantity\nDemo-X,1\nDEMO-X,2'),
      { maxRows: 100, audience: 'unrestricted', visibility },
    );
    // `DEMO-X` is hidden: the one visible candidate answers both rows, as if `DEMO-X` did not exist.
    expect(result.recognized.map((r) => [r.sku, r.productId, r.quantity, r.mergedFromLines])).toEqual([
      ['demo-x', 'pL', 3, [3]],
    ]);
    expect(result.rejected).toEqual([]);
  });

  describe('candidates are grouped by the requested SKUs the port matched, never by toLowerCase()', () => {
    it('matches a SKU the database lowers to the requested one while JavaScript does not', async () => {
      expect('DEMO-İ'.toLowerCase()).not.toBe('demo-i');
      const result = await new QuickOrderImportPipeline(lookupOf({ products: [ACTIVE('pI', 'DEMO-İ')] })).run(
        parseCsvRows('sku,quantity\ndemo-i,1'),
        { maxRows: 100, audience: AUDIENCE },
      );
      expect(result.recognized.map((r) => [r.sku, r.productId])).toEqual([['DEMO-İ', 'pI']]);
      expect(result.rejected).toEqual([]);
    });

    it('counts two products the database lowers alike as two, however JavaScript lowers them', async () => {
      const result = await new QuickOrderImportPipeline(
        lookupOf({ products: [ACTIVE('pI', 'DEMO-İ'), ACTIVE('pJ', 'DEMO-I')] }),
      ).run(parseCsvRows('sku,quantity\ndemo-i,1'), { maxRows: 100, audience: AUDIENCE });
      expect(result.recognized).toEqual([]);
      expect(result.rejected).toEqual([{ line: 2, raw: 'demo-i,1', reason: 'product_not_found', ambiguousLetterCase: true }]);
    });

    it('does the same for variants', async () => {
      const result = await new QuickOrderImportPipeline(
        lookupOf({ variantsBySku: [{ id: 'vI', sku: 'SHIRT-İ', parentProductId: 'pS' }] }),
      ).run(parseCsvRows('sku,quantity\nshirt-i,1'), { maxRows: 100, audience: AUDIENCE });
      expect(result.recognized.map((r) => [r.sku, r.variantId])).toEqual([['SHIRT-İ', 'vI']]);
    });
  });

  describe('a deleted exact match does not block a live product in another letter case', () => {
    const OPERATOR = 'unrestricted' as const;
    const DELETED_AT = new Date('2026-12-01T10:00:00.000Z');
    const GONE = (id: string, sku: string): ProductLike => ({ id, sku, status: 'active', deletedAt: DELETED_AT });

    it('the operator gets the one live product whose SKU differs only in letter case', async () => {
      const result = await new QuickOrderImportPipeline(lookupOf({ products: [GONE('pG', 'abc'), ACTIVE('pA', 'ABC')] })).run(
        parseCsvRows('sku,quantity\nabc,2'),
        { maxRows: 100, audience: OPERATOR },
      );
      expect(result.recognized.map((r) => [r.line, r.sku, r.productId, r.quantity])).toEqual([[2, 'ABC', 'pA', 2]]);
      expect(result.rejected).toEqual([]);
    });

    it('the operator gets the one live variant whose SKU differs only in letter case', async () => {
      const result = await new QuickOrderImportPipeline(
        lookupOf({
          variantsBySku: [
            { id: 'vG', sku: 'shirt-red', parentProductId: 'pG', deletedAt: DELETED_AT },
            { id: 'vL', sku: 'SHIRT-RED', parentProductId: 'pL' },
          ],
        }),
      ).run(parseCsvRows('sku,quantity\nshirt-red,1'), { maxRows: 100, audience: OPERATOR });
      expect(result.recognized.map((r) => [r.sku, r.productId, r.variantId])).toEqual([['SHIRT-RED', 'pL', 'vL']]);
      expect(result.rejected).toEqual([]);
    });

    it('a live exact variant wins over a deleted exact product', async () => {
      const result = await new QuickOrderImportPipeline(
        lookupOf({
          products: [GONE('pG', 'SAME-1')],
          variantsBySku: [{ id: 'vS', sku: 'SAME-1', parentProductId: 'pP' }],
        }),
      ).run(parseCsvRows('sku,quantity\nSAME-1,1'), { maxRows: 100, audience: OPERATOR });
      expect(result.recognized.map((r) => [r.sku, r.productId, r.variantId])).toEqual([['SAME-1', 'pP', 'vS']]);
    });

    it('with no live candidate, or several, the deleted exact match answers archived', async () => {
      const result = await new QuickOrderImportPipeline(
        lookupOf({
          products: [GONE('pG', 'alone'), GONE('pT', 'twice'), ACTIVE('pT1', 'TWICE'), ACTIVE('pT2', 'Twice')],
          variantsBySku: [
            { id: 'vG', sku: 'var-alone', parentProductId: 'pVG', deletedAt: DELETED_AT },
            { id: 'vT', sku: 'var-twice', parentProductId: 'pVT', deletedAt: DELETED_AT },
            { id: 'vT1', sku: 'VAR-TWICE', parentProductId: 'pV1' },
            { id: 'vT2', sku: 'Var-Twice', parentProductId: 'pV2' },
          ],
        }),
      ).run(parseCsvRows('sku,quantity\nalone,1\ntwice,1\nvar-alone,1\nvar-twice,1'), { maxRows: 100, audience: OPERATOR });
      expect(result.recognized).toEqual([]);
      expect(result.rejected).toEqual([
        { line: 2, raw: 'alone,1', reason: 'product_archived' },
        { line: 3, raw: 'twice,1', reason: 'product_archived' },
        { line: 4, raw: 'var-alone,1', reason: 'product_archived' },
        { line: 5, raw: 'var-twice,1', reason: 'product_archived' },
      ]);
    });

    it('the buyer, whose lookup never answers a deleted product, gets the same live product', async () => {
      const result = await new QuickOrderImportPipeline(lookupOf({ products: [ACTIVE('pA', 'ABC')] })).run(
        parseCsvRows('sku,quantity\nabc,2'),
        { maxRows: 100, audience: AUDIENCE },
      );
      expect(result.recognized.map((r) => [r.sku, r.productId])).toEqual([['ABC', 'pA']]);
    });
  });
});
