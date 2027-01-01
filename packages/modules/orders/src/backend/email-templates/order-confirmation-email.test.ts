import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { OrderTransferDetails } from '@endora-commerce/contracts';
import {
  buildOrderConfirmationEmail,
  buildOrderConfirmationVariables,
  resolveOrderConfirmationProse,
  type OrderConfirmationProse,
} from './order-confirmation.js';
import {
  noCarrierShippingLineRenderer,
  noGatewayPaymentLineRenderer,
} from './adapter-line-baselines.js';

/**
 * Feature 075 — the builder takes the two renderer contracts instead of
 * importing `payments`' and `shipments`' resolvers. With neither module
 * present these are the baselines the module falls back to, so this suite is
 * also the proof that the degrade renders the same two lines it always did.
 */
const renderers = {
  payment: noGatewayPaymentLineRenderer,
  shipping: noCarrierShippingLineRenderer,
};

/**
 * Order-confirmation e-mail builder — covers every section required by the
 * spec: products + amounts, delivery method + cost, payment method + surcharge,
 * applied discounts, total summary, and both addresses.
 */
const input = () => ({
  to: 'buyer@example.com',
  order: {
    id: 'abcdef12-0000-4000-8000-000000000001',
    businessId: 'ORD-1042',
    deliveryMethodSnapshot: { code: 'courier', name: 'Courier', cost: 12 },
    paymentMethodSnapshot: {
      code: 'cod',
      name: 'Cash on delivery',
      kind: 'pickup',
      adapter: 'pickup',
      additionalPrice: 5,
    },
    paymentRendererKey: null,
    subtotal: '100.00',
    taxTotal: '24.31',
    discountTotal: '10.00',
    discountNet: 8.13,
    deliveryTotal: '12.00',
    total: '130.00',
    side: 'net' as 'net' | 'gross',
    subtotalGross: 123,
    deliveryNet: 9.76,
    paymentSurchargeNet: 4.06,
    vatRows: [{ taxRate: 0.23, netTotal: 113.83, vatAmount: 24.31, grossTotal: 140 }],
    currency: 'PLN',
    promotionCode: 'SAVE10',
    deliveryAddress: {
      recipientName: 'Jan Kowalski',
      street: 'ul. Wysyłkowa 1',
      city: 'Warszawa',
      postalCode: '00-001',
      country: 'PL',
    },
    billingAddress: {
      recipientName: 'Firma Sp. z o.o.',
      street: 'ul. Rozliczeniowa 2',
      city: 'Kraków',
      postalCode: '30-002',
      country: 'PL',
    },
  },
  items: [
    {
      productSnapshot: { sku: 'SKU-1', name: 'Widget' },
      quantity: 2,
      unitPrice: '40.00',
      lineTotal: '98.40',
    },
  ],
});

describe('buildOrderConfirmationEmail', () => {
  it('renders all required sections', () => {
    const mail = buildOrderConfirmationEmail(input(), renderers);
    expect(mail.to).toBe('buyer@example.com');
    expect(mail.messageId).toBe('order_confirmation:abcdef12-0000-4000-8000-000000000001');

    const body = mail.text;
    expect(body).toContain('2 × Widget (SKU-1) — 98.40 PLN');
    expect(body).toContain('Delivery method: Courier — 12.00 PLN');
    expect(body).toContain('Payment method: Cash on delivery (+5.00 PLN)');
    expect(body).toContain('SAVE10: -10.00 PLN');
    expect(body).toContain('Total gross: 130.00 PLN');
    expect(body).toContain('Shipping address:');
    expect(body).toContain('Jan Kowalski');
    expect(body).toContain('Billing address:');
    expect(body).toContain('Firma Sp. z o.o.');
  });

  it('identifies the order by its business Order ID (feature 036)', () => {
    const mail = buildOrderConfirmationEmail(input(), renderers);
    expect(mail.subject).toContain('ORD-1042');
    expect(mail.text).toContain('Order: ORD-1042');
    expect(mail.subject).not.toContain('abcdef12');
    expect(mail.text).not.toContain('Order: abcdef12');
  });

  it('shows "none" when there is no discount', () => {
    const i = input();
    i.order.discountTotal = '0.00';
    i.order.promotionCode = null as unknown as string;
    const body = buildOrderConfirmationEmail(i, renderers).text;
    expect(body).toContain('Applied discounts:');
    expect(body).toContain('none');
  });

  it('localizes summary labels for pl-PL', async () => {
    const pl = JSON.parse(
      readFileSync(new URL('../../../i18n/pl.json', import.meta.url), 'utf8'),
    ) as Record<string, string>;
    const prose = await resolveOrderConfirmationProse(async (key) => pl[key] ?? `orders.${key}`, 'pl-PL');
    const mail = buildOrderConfirmationEmail({ ...input(), language: 'pl-PL' }, renderers, prose);
    expect(mail.subject).toContain('Potwierdzenie zamówienia');
    expect(mail.text).toContain('Suma częściowa netto: 100,00\u00a0zł');
    expect(mail.text).toContain('Dostawa netto: 9,76\u00a0zł');
    expect(mail.text).toContain('VAT 23%: 24,31\u00a0zł');
    expect(mail.text).toContain('Razem brutto: 130,00\u00a0zł');
    expect(mail.text).toContain('Podsumowanie:');
  });
});

/** Issue #3253 — the surcharge had no row, so the summary did not add up to its total. */
describe('the summary adds up to its total', () => {
  const summaries = (change: (order: ReturnType<typeof input>['order']) => void = () => undefined): string[][] => {
    const i = input();
    change(i.order);
    const text = buildOrderConfirmationEmail(i, renderers).text.split('Summary:\n')[1]!.split('\n\n')[0]!;
    const { summaryText } = buildOrderConfirmationVariables(i, renderers)['order'] as { summaryText: string };
    return [text.split('\n'), summaryText.split('\n')];
  };

  it('names the surcharge in a row of its own, in both forms of the e-mail', () => {
    for (const rows of summaries()) {
      expect(rows).toEqual([
        '  Subtotal net: 100.00 PLN',
        '  Discount net: -8.13 PLN',
        '  Delivery net: 9.76 PLN',
        '  Payment surcharge net: 4.06 PLN',
        '  Tax 23%: 24.31 PLN',
        '  Total gross: 130.00 PLN',
      ]);
      const amounts = rows.map((row) => Number(/-?[\d.]+(?= PLN)/.exec(row)![0]));
      expect(amounts.slice(0, -1).reduce((sum, amount) => sum + amount, 0)).toBeCloseTo(amounts.at(-1)!, 2);
    }
  });

  it('has no such row when the method costs nothing extra', () => {
    const rows = summaries((order) => {
      order.paymentMethodSnapshot.additionalPrice = 0;
    });
    for (const summary of rows) expect(summary.join()).not.toContain('surcharge');
  });

  // Issue #904 — the e-mail follows the side the shop shows the buyer prices on.
  it('for a buyer who sees gross prices, writes gross rows and the VAT the total includes', () => {
    const rows = summaries((order) => {
      order.side = 'gross';
    });
    for (const summary of rows) {
      expect(summary).toEqual([
        '  Subtotal gross: 123.00 PLN',
        '  Discount gross: -10.00 PLN',
        '  Delivery gross: 12.00 PLN',
        '  Payment surcharge gross: 5.00 PLN',
        '  Total gross: 130.00 PLN',
        '  including tax 23%: 24.31 PLN',
      ]);
    }
  });

  it('writes the VAT as one amount on an order without its VAT per rate', () => {
    const rows = summaries((order) => Object.assign(order, { vatRows: null }));
    for (const summary of rows) expect(summary).toContain('  Tax: 24.31 PLN');
  });

  // Issue #926 — a coupon is worth a gross amount; a buyer who reads net rows is told so.
  it('says that a coupon is gross to a buyer whose summary states the discount net', () => {
    const i = input();
    expect(buildOrderConfirmationEmail(i, renderers).text).toContain(`: -10.00 PLN gross`);
    i.order.side = 'gross';
    expect(buildOrderConfirmationEmail(i, renderers).text).not.toContain(`: -10.00 PLN gross`);
  });

  it('names a promotion that made the delivery free without an amount of 0.00', () => {
    const i = input();
    Object.assign(i.order, { discountTotal: '0.00', deliveryTotal: '0.00', deliveryNet: 0, promotionCode: 'FREESHIP' });
    expect(buildOrderConfirmationEmail(i, renderers).text).toContain('discounts:\n  FREESHIP\n');
    expect(buildOrderConfirmationVariables(i, renderers)['order']).toMatchObject({ discountsText: '  FREESHIP' });
  });
});

describe('buildOrderConfirmationVariables', () => {
  it('uses English totals labels by default', () => {
    const vars = buildOrderConfirmationVariables(input(), renderers);
    const order = vars['order'] as { summaryText: string };
    expect(order.summaryText).toContain('Subtotal net:');
    expect(order.summaryText).toContain('Tax 23%:');
  });

  it('uses Polish totals labels for pl-PL', () => {
    const vars = buildOrderConfirmationVariables({ ...input(), language: 'pl-PL' }, renderers);
    const order = vars['order'] as { summaryText: string };
    expect(order.summaryText).toContain('Suma częściowa netto:');
    expect(order.summaryText).toContain('VAT 23%:');
    expect(order.summaryText).toContain('Razem brutto:');
    expect(order.summaryText).not.toContain('Subtotal net:');
  });
});

/** Owner ruling of 2026-10-25 (§10.18) — a unit price shows its significant places, up to four. */
describe('buildOrderConfirmationVariables — unit prices', () => {
  it('writes a sub-cent unit price at its places and the line value at two', () => {
    const base = input();
    const vars = buildOrderConfirmationVariables(
      { ...base, items: [{ productSnapshot: { sku: 'S', name: 'Screw' }, quantity: 10_000, unitPrice: '0.0125', lineTotal: '153.75' }] },
      renderers,
    );
    const [item] = (vars['order'] as { items: Array<{ unitPrice: string; lineTotal: string }> }).items;
    expect(item).toMatchObject({ unitPrice: '0.0125 PLN', lineTotal: '153.75 PLN' });
  });

  it('writes a unit price with zero third and fourth places at two', () => {
    const vars = buildOrderConfirmationVariables(input(), renderers);
    const [item] = (vars['order'] as { items: Array<{ unitPrice: string }> }).items;
    expect(item!.unitPrice).toBe('40.00 PLN');
  });
});

describe('how to pay by bank transfer (issue #3302)', () => {
  const account = { kind: 'account', bankName: 'Example Bank', bankAccount: '00 1111 2222', swift: '', title: 'ORD-7' } as const;
  const paying = (transfer: OrderTransferDetails | null) => {
    const i = input();
    return { ...i, order: { ...i.order, transfer } };
  };
  const lineOf = (transfer: OrderTransferDetails | null, prose?: OrderConfirmationProse): string =>
    (buildOrderConfirmationVariables(paying(transfer), renderers, undefined, prose) as { order: { paymentLine: string } }).order.paymentLine;

  it('shows the account under the payment method, without a line for what the shop left empty', () => {
    const line = lineOf(account);
    expect(line).toContain('\nPlease pay by bank transfer to this account:\n  Account number: 00 1111 2222\n  Bank: Example Bank\n  Transfer title: ORD-7\n  Amount: ');
    expect(line).not.toContain('SWIFT');
  });

  it('names a ready proforma, and says that the shop sends the details when there is neither', () => {
    expect(lineOf({ kind: 'proforma', number: 'PF 1/2026' })).toContain('proforma invoice PF 1/2026');
    expect(lineOf({ kind: 'sent_by_shop' })).toMatch(/\nThe shop will send you the details of the transfer\.$/);
  });

  it('adds nothing for an order that awaits no transfer', () => {
    expect(lineOf(null)).toBe(lineOf(undefined as never));
    expect(lineOf(null)).not.toContain('\n');
  });

  it('is in the language of the e-mail, in the template and in the in-code e-mail', async () => {
    const pl = JSON.parse(readFileSync(new URL('../../../i18n/pl.json', import.meta.url), 'utf8')) as Record<string, string>;
    const prose = await resolveOrderConfirmationProse(async (key) => pl[key] ?? key, 'pl-PL');
    expect(lineOf(account, prose)).toContain('Tytuł przelewu: ORD-7');
    expect(buildOrderConfirmationEmail(paying(account), renderers, prose).text).toContain('Numer konta: 00 1111 2222');
  });
});
