import type { OrderItemRecord, OrderRecord } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { INVOICES_SETTING_CODES, invoicesSettingsManifest } from '../../manifest.js';
import {
  createInvoiceLanguagesResolver,
  languagePair,
  orderItemName,
  orderItemUnit,
  paymentMethodName,
  storedLanguages,
} from './invoice-languages.js';

/** Issue #2556 — which languages an invoice is issued in, and which name of an order goes to which. */
const PAIR = { primary: 'pl-PL', secondary: 'en-US' };
const item = (over: Partial<OrderItemRecord>): OrderItemRecord =>
  ({ productSnapshot: { sku: 'S', name: 'Drill' }, ...over }) as OrderItemRecord;

describe('the languages', () => {
  it.each([
    ['pl-PL', 'en-US', 'en-US'],
    ['pl-PL', 'pl-PL', null],
    ['en-US', 'en-GB', null],
    ['pl-PL', null, null],
  ])('%s beside %s', (primary, buyer, secondary) => {
    expect(languagePair(primary, buyer)).toEqual({ primary, secondary });
  });

  it('are the setting of the order’s channel and the order’s language', async () => {
    const asked: unknown[] = [];
    const resolver = createInvoiceLanguagesResolver(
      { get: async (code: string, channel: string | null) => (asked.push([code, channel]), 'en-US') } as never,
      async () => 'de-DE',
    );
    expect(await resolver.forOrder({ salesChannelId: 'ch-1' } as OrderRecord)).toEqual({ primary: 'en-US', secondary: 'de-DE' });
    expect(asked).toEqual([['invoices.primary_language', 'ch-1']]);
  });

  it('are Polish only for a document that stores none', () => {
    expect(storedLanguages({ primaryLanguage: null, secondaryLanguage: null })).toEqual({ primary: 'pl-PL', secondary: null });
  });

  it('the setting offers only languages the invoice’s own texts are delivered in', () => {
    const setting = invoicesSettingsManifest.settings.find((s) => s.code === INVOICES_SETTING_CODES.PRIMARY_LANGUAGE)!;
    expect(setting).toMatchObject({ defaultValue: 'pl-PL', enumOptions: ['pl-PL', 'en-US'] });
  });
});

describe('the names of an order', () => {
  const names = { 'pl-PL': 'First drill', 'en-US': 'Drill' };

  it('puts the primary language’s name first and the order’s own second', () => {
    expect(orderItemName(item({ productNames: names }), 'Item', PAIR)).toEqual({ primary: 'First drill', secondary: 'Drill' });
    expect(orderItemName(item({ productNames: { pl: 'First drill' } }), 'Item', PAIR).primary).toBe('First drill');
    expect(orderItemName(item({ productNames: names }), 'Item', { primary: 'pl-PL', secondary: null })).toEqual({
      primary: 'First drill',
      secondary: null,
    });
  });

  it('adds the variant’s label after the name, each in its own language (issue #3558)', () => {
    const variantSnapshot = { sku: 'S-RED', label: 'Colour: Red', labels: { 'pl-PL': 'Kolor: Czerwony', 'en-US': 'Colour: Red' } };
    expect(orderItemName(item({ productNames: names, variantSnapshot }), 'Item', PAIR)).toEqual({
      primary: 'First drill — Kolor: Czerwony',
      secondary: 'Drill — Colour: Red',
    });
    expect(orderItemName(item({ variantSnapshot: { sku: 'S-RED', label: 'Colour: Red' } }), 'Item', PAIR)).toEqual({
      primary: 'Drill — Colour: Red',
      secondary: null,
    });
    const long = item({ productNames: { 'pl-PL': 'x'.repeat(600) }, variantSnapshot });
    expect(orderItemName(long, 'Item', PAIR).primary).toMatch(/x — Kolor: Czerwony$/);
    expect(orderItemName(long, 'Item', PAIR).primary).toHaveLength(512);
  });

  it('prints the one name of an older line, or of a channel without the primary language', () => {
    const kept: Array<Partial<OrderItemRecord>> = [{}, { productNames: null }, { productNames: {} }, { productNames: { 'en-US': 'Drill', 'de-DE': 'Bohrer' } }];
    for (const over of kept) {
      expect(orderItemName(item(over), 'Item', PAIR)).toEqual({ primary: 'Drill', secondary: null });
    }
  });

  it('prints a name that is the same in both once', () => {
    expect(orderItemName(item({ productNames: { 'pl-PL': 'Drill' } }), 'Item', PAIR)).toEqual({ primary: 'Drill', secondary: null });
  });

  it('names the packaging unit with the product and in the unit column', () => {
    const packed = item({
      productSnapshot: { sku: 'S', name: 'Drill (Pack)' },
      productNames: names,
      packagingUnitSnapshot: { name: 'Pack', baseQuantity: 10, names: { 'pl-PL': 'First pack', 'en-US': 'Pack' } } as never,
    });
    expect(orderItemName(packed, 'Item', PAIR)).toEqual({ primary: 'First drill (First pack)', secondary: 'Drill (Pack)' });
    expect(orderItemUnit(packed, PAIR)).toEqual({ primary: 'First pack', secondary: 'Pack' });
    expect(orderItemUnit(item({}), PAIR)).toBeNull();
  });

  it('names the payment method', () => {
    const order = (names?: Record<string, string>) =>
      ({ paymentMethodSnapshot: { code: 'pm', name: 'Transfer', kind: 'bank_transfer', ...(names ? { names } : {}) } }) as unknown as OrderRecord;
    expect(paymentMethodName(order({ 'pl-PL': 'First transfer' }), PAIR)).toEqual({ primary: 'First transfer', secondary: 'Transfer' });
    expect(paymentMethodName(order(), PAIR)).toEqual({ primary: 'Transfer', secondary: null });
    expect(paymentMethodName({} as OrderRecord, PAIR)).toBeNull();
  });
});
