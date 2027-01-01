import type { TranslateOptions } from '@endora-commerce/contracts';
import { orderTotalsLabels } from '@endora-commerce/email-components/render/order-labels';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { noCarrierShippingLineRenderer, noGatewayPaymentLineRenderer } from './adapter-line-baselines.js';
import {
  buildOrderConfirmationEmail,
  buildOrderConfirmationVariables,
  ORDER_CONFIRMATION_PROSE_EN,
  resolveOrderTotalsLabels,
} from './order-confirmation.js';

/**
 * Issue #2457 — the totals and address labels of the order e-mail follow every
 * enabled language: they are the `core` bundle's, resolved in the order's
 * language and on the order's sales channel, one key at a time, with the
 * `email-components` code tier answering a key the bundle cannot and a bundle
 * that cannot be reached.
 */

let unregister: (() => void) | undefined;

beforeEach(() => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
});

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const GERMAN: Record<string, string> = {
  'emailComponents.orderTotals.subtotal': 'Zwischensumme',
  'emailComponents.orderTotals.subtotalGross': 'Zwischensumme brutto',
  'emailComponents.orderTotals.tax': 'MwSt.',
  'emailComponents.orderTotals.taxIncluded': 'inkl. MwSt.',
  'emailComponents.orderTotals.net': 'netto',
  'emailComponents.orderTotals.gross': 'brutto',
  'emailComponents.orderTotals.delivery': 'Versand',
  'emailComponents.orderTotals.paymentSurcharge': 'Zahlungszuschlag',
  'emailComponents.orderTotals.discount': 'Rabatt',
  'emailComponents.orderTotals.total': 'Gesamt',
  'emailComponents.orderTotals.none': 'keine',
  'emailComponents.orderTotals.taxId': 'USt-IdNr.',
};

interface Call {
  key: string;
  language: string;
  options: TranslateOptions | undefined;
}

/** `adminI18nService.translate` bound to `core`, answering German and the placeholder otherwise. */
function germanCore(calls: Call[] = [], bundle: Record<string, string> = GERMAN) {
  return async (
    key: string,
    language: string,
    _params?: Record<string, string | number>,
    options?: TranslateOptions,
  ): Promise<string> => {
    calls.push({ key, language, options });
    return language === 'de' ? (bundle[key] ?? `core.${key}`) : `core.${key}`;
  };
}

const renderers = { payment: noGatewayPaymentLineRenderer, shipping: noCarrierShippingLineRenderer };

const input = (discount: boolean) => ({
  to: 'b@example.com',
  language: 'de-DE',
  order: {
    id: 'o-1',
    businessId: 'ORD-1042',
    deliveryMethodSnapshot: { code: 'courier', name: 'Kurier', cost: 12 },
    paymentMethodSnapshot: { code: 'cod', name: 'Nachnahme', kind: 'pickup', additionalPrice: 0 },
    paymentRendererKey: null,
    subtotal: '100.00',
    taxTotal: '25.24',
    discountTotal: discount ? '10.00' : '0.00',
    discountNet: discount ? 8.13 : 0,
    deliveryTotal: '12.00',
    total: '125.00',
    side: 'net' as const,
    subtotalGross: 123,
    deliveryNet: 9.76,
    paymentSurchargeNet: 0,
    vatRows: [{ taxRate: 0.23, netTotal: 109.76, vatAmount: 25.24, grossTotal: 135 }],
    currency: 'EUR',
    promotionCode: null,
    deliveryAddress: {
      recipientName: 'Hans Muster',
      street: 'Hauptstr. 1',
      city: 'Berlin',
      postalCode: '10115',
      country: 'DE',
    },
    billingAddress: {
      recipientName: 'Hans Muster',
      companyName: 'Muster GmbH',
      taxId: 'DE123456789',
      street: 'Hauptstr. 1',
      city: 'Berlin',
      postalCode: '10115',
      country: 'DE',
    },
  },
  items: [{ productSnapshot: { sku: 'SKU-1', name: 'Widget' }, quantity: 1, unitPrice: '100.00', lineTotal: '100.00' }],
});

describe('resolveOrderTotalsLabels (issue #2457)', () => {
  it('answers German labels for a German order when German is enabled', async () => {
    const labels = await resolveOrderTotalsLabels(germanCore(), 'de-DE', 'ch-de');
    expect(labels).toEqual({
      subtotal: 'Zwischensumme',
      subtotalGross: 'Zwischensumme brutto',
      tax: 'MwSt.',
      taxIncluded: 'inkl. MwSt.',
      net: 'netto',
      gross: 'brutto',
      delivery: 'Versand',
      paymentSurcharge: 'Zahlungszuschlag',
      discount: 'Rabatt',
      total: 'Gesamt',
      none: 'keine',
      taxId: 'USt-IdNr.',
    });
  });

  it('asks in the enabled primary language and forwards the sales channel', async () => {
    const calls: Call[] = [];
    await resolveOrderTotalsLabels(germanCore(calls), 'de-AT', 'ch-at');
    expect(calls).toHaveLength(12);
    for (const call of calls) {
      expect(call.language).toBe('de');
      expect(call.options).toEqual({ channel: 'ch-at' });
    }
  });

  it('falls back to the code tier one key at a time', async () => {
    const labels = await resolveOrderTotalsLabels(
      germanCore([], { 'emailComponents.orderTotals.total': 'Gesamt' }),
      'de-DE',
      'ch-de',
    );
    expect(labels).toEqual({ ...orderTotalsLabels('de-DE'), total: 'Gesamt' });
  });

  it('falls back to the code tier when the translate throws', async () => {
    const throwing = async (): Promise<string> => {
      throw new Error('bundle unreachable');
    };
    expect(await resolveOrderTotalsLabels(throwing, 'pl-PL', 'ch-pl')).toEqual(orderTotalsLabels('pl-PL'));
    expect(await resolveOrderTotalsLabels(throwing, 'de-DE', 'ch-de')).toEqual(orderTotalsLabels('de-DE'));
  });

  it('answers the code tier with no translate', async () => {
    expect(await resolveOrderTotalsLabels(undefined, 'pl-PL', 'ch-pl')).toEqual(orderTotalsLabels('pl-PL'));
  });
});

describe('order confirmation — German labels (issue #2457)', () => {
  it('writes the template variables with the German labels', async () => {
    const labels = await resolveOrderTotalsLabels(germanCore(), 'de-DE', 'ch-de');
    const vars = buildOrderConfirmationVariables(input(false), renderers, labels) as {
      order: { summaryText: string; discountsText: string; billingAddressText: string };
    };
    expect(vars.order.summaryText).toBe(
      ['  Zwischensumme: 100,00\u00a0€', '  Versand netto: 9,76\u00a0€', '  MwSt. 23%: 25,24\u00a0€', '  Gesamt: 125,00\u00a0€'].join('\n'),
    );
    expect(vars.order.discountsText).toBe('  keine');
    expect(vars.order.billingAddressText).toContain('  USt-IdNr.: DE123456789');
  });

  it('writes the in-code e-mail with the German labels', async () => {
    const labels = await resolveOrderTotalsLabels(germanCore(), 'de-DE', 'ch-de');
    const mail = buildOrderConfirmationEmail(input(true), renderers, ORDER_CONFIRMATION_PROSE_EN, labels);
    expect(mail.text).toContain('  Rabatt netto: -8,13\u00a0€');
    expect(mail.text).toContain('  Zwischensumme: 100,00\u00a0€');
    expect(mail.text).toContain('  USt-IdNr.: DE123456789');
  });

  it('keeps the code tier when no labels are handed in', () => {
    const vars = buildOrderConfirmationVariables(input(false), renderers) as {
      order: { summaryText: string; discountsText: string };
    };
    expect(vars.order.summaryText).toContain('  Subtotal net: 100,00\u00a0€');
    expect(vars.order.discountsText).toBe('  none');
  });
});
