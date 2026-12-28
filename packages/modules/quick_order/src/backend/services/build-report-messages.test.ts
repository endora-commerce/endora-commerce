import { readFileSync } from 'node:fs';
import type { QuickOrderBuildReportLine } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { withBuildReportMessages } from './build-report-messages.js';

/** Issue #2143 — a line a build did not add, worded for the reader. */
type Request = Parameters<typeof withBuildReportMessages>[0];
type Ref = Parameters<Request['responseMessage']>[0];

const base = { index: 0, productId: '00000000-0000-4000-8000-000000000001', variantId: null, quantity: 5 };
const below = { ...base, reason: 'below_minimum', productName: 'Bolt', minimum: 2, productTotal: 1 } as const;
const LINES: Array<[QuickOrderBuildReportLine, Ref]> = [
  [{ ...base, reason: 'refused', code: 'CART_PRODUCT_UNPRICED' }, { code: 'CART_PRODUCT_UNPRICED' }],
  [{ ...base, reason: 'product_not_found' }, { moduleId: 'quick_order', key: 'buildReport.product_not_found' }],
  [{ ...below, kind: 'pieces' }, { moduleId: 'quick_order', key: 'buildReport.belowMinimumPieces', params: { minimum: 2 } }],
  [
    { ...below, kind: 'packaging_unit', packagingUnitName: 'Pallet' },
    { moduleId: 'quick_order', key: 'buildReport.belowMinimumUnits', params: { minimum: 2, unit: 'Pallet' } },
  ],
  [
    { ...below, kind: 'packaging_unit' },
    { moduleId: 'quick_order', key: 'buildReport.belowMinimumUnitsUnnamed', params: { minimum: 2 } },
  ],
];

const response = (line: QuickOrderBuildReportLine) => ({ target: 'cart' as const, cartId: base.productId, addedCount: 0, rejected: [line] });

describe('withBuildReportMessages', () => {
  it.each(LINES)('words %o from the bundle that owns the sentence', async (line, expected) => {
    const asked: Ref[] = [];
    const request: Request = {
      responseMessage: async (ref) => {
        asked.push(ref);
        return 'A sentence.';
      },
    };
    const worded = await withBuildReportMessages(request, response(line));
    expect(asked).toEqual([expected]);
    expect(worded.rejected).toEqual([{ ...line, message: 'A sentence.' }]);
    for (const language of 'key' in expected ? ['en', 'pl'] : []) {
      const url = new URL(`../../../i18n/${language}.json`, import.meta.url);
      const bundle = JSON.parse(readFileSync(url, 'utf8')) as Record<string, string>;
      expect('key' in expected && bundle[expected.key], language).toMatch(/\S/);
    }
  });

  it('sends no message when there is no sentence', async () => {
    const [[line]] = LINES as [(typeof LINES)[0]];
    expect((await withBuildReportMessages({ responseMessage: async () => null }, response(line))).rejected).toEqual([line]);
  });
});
