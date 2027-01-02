import { readFileSync } from 'node:fs';

import type { SupportedLanguage, TranslateOptions } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';

import { ORDERS_PROSE_EN } from '../orders-prose.js';
import { noCarrierShippingLineRenderer, noGatewayPaymentLineRenderer } from './adapter-line-baselines.js';
import { buildOrderConfirmationEmail, resolveOrderConfirmationProse } from './order-confirmation.js';

/**
 * Issue #95 (`orders`) — the in-code order-confirmation builder chose between
 * a Polish and an English literal per line on a boolean. The language is a
 * parameter now and the sentences are this module's bundle's, so a third
 * shipped language has somewhere to go. The Polish e-mail is what a Polish
 * buyer received before, byte for byte; so is the English one.
 */

const bundle = (language: SupportedLanguage): Record<string, string> =>
  JSON.parse(
    readFileSync(new URL(`../../../i18n/${language}.json`, import.meta.url), 'utf8'),
  ) as Record<string, string>;

const bundleTranslate = (key: string, language: string): Promise<string> =>
  Promise.resolve(bundle(language as SupportedLanguage)[key] ?? bundle('en')[key] ?? `orders.${key}`);

const renderers = { payment: noGatewayPaymentLineRenderer, shipping: noCarrierShippingLineRenderer };

const input = (language: string, discount = true) => ({
  to: 'b@example.com',
  language,
  order: {
    id: 'o-1',
    businessId: 'ORD-1042',
    deliveryMethodSnapshot: { code: 'courier', name: 'Kurier', cost: 12 },
    paymentMethodSnapshot: {
      code: 'cod',
      name: 'Za pobraniem',
      kind: 'pickup',
      adapter: 'pickup',
      additionalPrice: 5,
    },
    paymentRendererKey: null,
    subtotal: '100.00',
    taxTotal: '24.31',
    discountTotal: discount ? '10.00' : '0.00',
    discountNet: discount ? 8.13 : 0,
    deliveryTotal: '12.00',
    total: '130.00',
    side: 'net' as const,
    subtotalGross: 123,
    deliveryNet: 9.76,
    paymentSurchargeNet: 4.06,
    vatRows: [{ taxRate: 0.23, netTotal: 113.83, vatAmount: 24.31, grossTotal: 140 }],
    currency: 'PLN',
    promotionCode: discount ? 'SAVE10' : null,
    deliveryAddress: {
      recipientName: 'Jan Kowalski',
      street: 'ul. Wysyłkowa 1',
      city: 'Warszawa',
      postalCode: '00-001',
      country: 'PL',
      phone: '500600700',
    },
    billingAddress: {
      recipientName: 'Jan Kowalski',
      companyName: 'Firma Sp. z o.o.',
      taxId: '5260001246',
      street: 'ul. Rozliczeniowa 2',
      city: 'Kraków',
      postalCode: '30-002',
      country: 'PL',
    },
  },
  items: [{ productSnapshot: { sku: 'SKU-1', name: 'Widget' }, quantity: 2, unitPrice: '40.00', lineTotal: '98.40' }],
});

const ADDRESSES_PL =
  '\n\nAdres dostawy:\n  Jan Kowalski\n  ul. Wysyłkowa 1\n  00-001 Warszawa\n  PL\n  tel. 500600700' +
  '\n\nAdres rozliczeniowy:\n  Firma Sp. z o.o.\n  NIP: 5260001246\n  Jan Kowalski\n  ul. Rozliczeniowa 2\n  30-002 Kraków\n  PL';

describe('order confirmation — the language is a parameter (issue #95)', () => {
  it('writes the Polish e-mail byte for byte as before, from the Polish bundle', async () => {
    const prose = await resolveOrderConfirmationProse(bundleTranslate, 'pl-PL');
    const mail = buildOrderConfirmationEmail(input('pl-PL'), renderers, prose);

    expect(mail.subject).toBe('Potwierdzenie zamówienia ORD-1042');
    expect(mail.text).toBe(
      'Dziękujemy za zamówienie.\n\nZamówienie: ORD-1042\n\nProdukty:\n  2 × Widget (SKU-1) — 98,40\u00a0zł' +
        '\n\nMetoda dostawy: Kurier — 12,00\u00a0zł\nMetoda płatności: Za pobraniem (+5,00\u00a0zł)' +
        '\n\nZastosowane rabaty:\n  SAVE10: -10,00\u00a0zł brutto' +
        '\n\nPodsumowanie:\n  Suma częściowa netto: 100,00\u00a0zł\n  Rabat netto: -8,13\u00a0zł\n  Dostawa netto: 9,76\u00a0zł\n  Dopłata za płatność netto: 4,06\u00a0zł\n  VAT 23%: 24,31\u00a0zł\n  Razem brutto: 130,00\u00a0zł' +
        ADDRESSES_PL,
    );
    expect(buildOrderConfirmationEmail(input('pl-PL', false), renderers, prose).text).toContain(
      '\n\nZastosowane rabaty:\n  brak\n\nPodsumowanie:\n',
    );
  });

  it('writes the English e-mail as before, from the English bundle', async () => {
    const prose = await resolveOrderConfirmationProse(bundleTranslate, 'en-US');
    const mail = buildOrderConfirmationEmail(input('en-US'), renderers, prose);

    expect(mail.subject).toBe('Order confirmation ORD-1042');
    expect(mail.text.split('\n\n').slice(0, 5)).toEqual([
      'Thank you for your order.',
      'Order: ORD-1042',
      'Products:\n  2 × Widget (SKU-1) — PLN\u00a098.40',
      'Delivery method: Kurier — PLN\u00a012.00\nPayment method: Za pobraniem (+PLN\u00a05.00)',
      'Applied discounts:\n  SAVE10: -PLN\u00a010.00 gross',
    ]);
    expect(mail.text).toContain('\n\nSummary:\n');
    expect(mail.text).toContain('\n\nShipping address:\n');
    expect(mail.text).toContain('\n\nBilling address:\n');
  });

  it('writes a language no bundle ships for in English', async () => {
    const prose = await resolveOrderConfirmationProse(bundleTranslate, 'de-DE');
    expect(buildOrderConfirmationEmail(input('de-DE'), renderers, prose).subject).toBe(
      'Order confirmation ORD-1042',
    );
  });

  it('writes English in code when no translator is wired', async () => {
    const prose = await resolveOrderConfirmationProse(undefined, 'pl-PL');
    expect(buildOrderConfirmationEmail(input('pl-PL'), renderers, prose).subject).toBe(
      'Order confirmation ORD-1042',
    );
  });

  it("keeps the in-code English tier equal to the English bundle, and ships Polish", () => {
    const en = bundle('en');
    const pl = bundle('pl');
    for (const [key, english] of Object.entries(ORDERS_PROSE_EN)) {
      expect(en[key], key).toBe(english);
      expect(pl[key], key).toBeTypeOf('string');
    }
  });
});

// Spec 206 (FR-008 c; WP-6 review) — the confirmation is about an order on a channel and is
// addressed to its buyer: worded for the order's channel, named explicitly rather than taken
// from whatever request (or none) the send runs in.
describe("order confirmation — worded for the order's channel (spec 206)", () => {
  it.each([
    ['ch-order-a', 'Thanks from channel A'],
    ['ch-order-b', 'Thanks from channel B'],
    ['ch-without-override', 'Instance thanks'],
    [null, 'Instance thanks'],
  ])('resolves observable prose for record channel %s (#2444 control)', async (channel, expected) => {
    const prose = await resolveOrderConfirmationProse(
      async (key, _language, _params, options?: TranslateOptions) => {
        if (key !== 'email.orderConfirmation.thanks') return `orders.${key}`;
        // If options are omitted, a conflicting ambient channel would win.
        const scope = options?.channel === undefined ? 'ch-order-a' : options.channel;
        return scope === 'ch-order-a' ? 'Thanks from channel A' : scope === 'ch-order-b' ? 'Thanks from channel B' : 'Instance thanks';
      },
      'pl-PL',
      channel,
    );
    expect(prose['email.orderConfirmation.thanks']).toBe(expected);
  });

  it('asks for the channel it is given', async () => {
    const asked: unknown[] = [];
    const translate = async (key: string, _language: string, _params?: unknown, options?: unknown) => {
      asked.push(options);
      return `orders.${key}`;
    };
    await resolveOrderConfirmationProse(translate as never, 'pl-PL', 'ch-order');
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((options) => (options as { channel?: unknown } | undefined)?.channel === 'ch-order')).toBe(true);
  });
});
