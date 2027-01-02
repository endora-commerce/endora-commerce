import { describe, expect, it } from 'vitest';

import coreEn from '../../../modules/_i18n/i18n/en.json' with { type: 'json' };
import corePl from '../../../modules/_i18n/i18n/pl.json' with { type: 'json' };

import { renderDirectives } from '../directives/directive-engine.js';
import type { PuckDataTree } from '../schema/envelope.js';
import { EMAIL_ORDER_LABELED_FIELDS } from '../schema/component-types.js';
import {
  ORDER_LABEL_KEYS,
  orderSummaryColumnLabels,
  orderTotalsLabels,
  type OrderTotalsLabels,
  sampleOrderDiscountsText,
  sampleOrderSummaryText,
} from './order-labels.js';
import { renderEmailHtml } from './render-email-html.js';
import { renderEmailText } from './render-email-text.js';

/**
 * Issue #2457 — the order e-mail labels follow every enabled language. The
 * code tier answers English and Polish; a caller that resolved the labels from
 * the `core` bundle hands them in, and a supplied field wins over the code tier
 * one field at a time.
 */

function coreBundle(language: 'en' | 'pl'): Record<string, string> {
  return (language === 'en' ? coreEn : corePl) as Record<string, string>;
}

const summaryTree: PuckDataTree = {
  root: { props: {} },
  content: [
    {
      type: 'orders.EmailOrderSummary',
      props: {
        id: 'summary-1',
        title: 'Order summary',
        showSku: true,
        showName: true,
        showQuantity: true,
        showPrice: true,
        showTotals: false,
      },
    },
  ],
  zones: {},
};

function headers(html: string): string[] {
  return [...html.matchAll(/<th [^>]*>([^<]*)<\/th>/g)].map((m) => m[1] ?? '');
}

describe('order labels — a supplied field wins (issue #2457)', () => {
  it('a label that opens a directive is printed, and the order lines after it stay', () => {
    const html = renderDirectives(
      renderEmailHtml(summaryTree, {
        document: false,
        language: 'en-US',
        orderLabels: { summaryColumns: { item: 'Item {{if x}}' } },
      }),
      { order: { items: [{ sku: 'CH-1', name: 'Oak chair', quantity: 1, price: '10.00' }] } },
    );
    expect(headers(html)).toEqual(['SKU', 'Item { {if x}}', 'Qty', 'Price']);
    expect(html).toContain('Oak chair');
  });

  it('renders a supplied column label and keeps the code tier for the fields not supplied', () => {
    const html = renderEmailHtml(summaryTree, {
      document: false,
      language: 'de-DE',
      orderLabels: { summaryColumns: { item: 'Artikel', qty: 'Menge' } },
    });
    expect(headers(html)).toEqual(['SKU', 'Artikel', 'Menge', 'Price']);
  });

  it('renders every supplied column label', () => {
    const html = renderEmailHtml(summaryTree, {
      document: false,
      language: 'de-DE',
      orderLabels: { summaryColumns: { sku: 'Art.-Nr.', item: 'Artikel', qty: 'Menge', price: 'Preis' } },
    });
    expect(headers(html)).toEqual(['Art.-Nr.', 'Artikel', 'Menge', 'Preis']);
  });

  it('hands the supplied labels to a contributed block whose text is derived from its HTML', () => {
    const tree: PuckDataTree = {
      root: { props: {} },
      content: [
        {
          type: 'crm.Box',
          props: { id: 'box-1', content: summaryTree.content },
        },
      ],
      zones: {},
    };
    const text = renderEmailText(tree, {
      language: 'de-DE',
      orderLabels: { summaryColumns: { item: 'Artikel' } },
      blockRenderers: {
        'crm.Box': {
          html: (props, ctx) => ctx.renderSlot((props as { content?: unknown }).content),
        },
      },
    });
    expect(text).toContain('Artikel');
  });
});

describe('order labels — without supplied labels the output is unchanged', () => {
  it('renders the English headers byte for byte', () => {
    const html = renderEmailHtml(summaryTree, { document: false, language: 'en-US' });
    expect(headers(html)).toEqual(['SKU', 'Item', 'Qty', 'Price']);
    expect(html).toBe(
      renderEmailHtml(summaryTree, { document: false, language: 'en-US', orderLabels: {} }),
    );
  });

  it('renders the Polish headers byte for byte', () => {
    const html = renderEmailHtml(summaryTree, { document: false, language: 'pl-PL' });
    expect(headers(html)).toEqual(['SKU', 'Produkt', 'Ilość', 'Cena']);
    expect(html).toBe(
      renderEmailHtml(summaryTree, {
        document: false,
        language: 'pl-PL',
        orderLabels: { summaryColumns: {} },
      }),
    );
  });
});

describe('orderTotalsLabels — overrides', () => {
  it('merges supplied fields over the code tier', () => {
    expect(orderTotalsLabels('de-DE', { subtotal: 'Zwischensumme', taxId: 'USt-IdNr.' })).toEqual({
      ...orderTotalsLabels('de-DE'),
      subtotal: 'Zwischensumme',
      taxId: 'USt-IdNr.',
    });
  });

  it('ignores a field supplied as undefined', () => {
    // A caller compiled without `exactOptionalPropertyTypes` may pass one.
    const overrides = { total: undefined } as unknown as Partial<OrderTotalsLabels>;
    expect(orderTotalsLabels('pl-PL', overrides)).toEqual(orderTotalsLabels('pl-PL'));
  });
});

describe('sample order texts accept labels', () => {
  it('builds the sample summary from the supplied labels', () => {
    const text = sampleOrderSummaryText('de-DE', {
      subtotal: 'Zwischensumme',
      tax: 'MwSt.',
      delivery: 'Versand',
      paymentSurcharge: 'Zahlungszuschlag',
      total: 'Gesamt',
    });
    expect(text).toBe(
      [
        '  Zwischensumme: 100.00 PLN',
        '  Versand net: 13.00 PLN',
        '  Zahlungszuschlag net: 2.03 PLN',
        '  MwSt. 23%: 26.46 PLN',
        '  Gesamt: 141.49 PLN',
      ].join('\n'),
    );
  });

  it('builds the sample discounts from the supplied labels', () => {
    expect(sampleOrderDiscountsText('de-DE', { none: 'keine' })).toBe('  keine');
  });

  it('keeps the code tier without labels', () => {
    expect(sampleOrderSummaryText('pl-PL')).toContain('  Suma częściowa netto: 100.00 PLN');
    expect(sampleOrderDiscountsText('en-US')).toBe('  none');
  });
});

describe('ORDER_LABEL_KEYS — the code tier equals the core bundle', () => {
  const en = coreBundle('en');
  const pl = coreBundle('pl');

  it('maps every column and totals field to a core key', () => {
    expect(Object.keys(ORDER_LABEL_KEYS.summaryColumns).sort()).toEqual(
      Object.keys(orderSummaryColumnLabels('en-US')).sort(),
    );
    expect(Object.keys(ORDER_LABEL_KEYS.totals).sort()).toEqual(
      Object.keys(orderTotalsLabels('en-US')).sort(),
    );
  });

  for (const [field, key] of Object.entries(ORDER_LABEL_KEYS.summaryColumns)) {
    it(`summary column "${field}" (${key})`, () => {
      const f = field as keyof typeof ORDER_LABEL_KEYS.summaryColumns;
      expect(en[key]).toBe(orderSummaryColumnLabels('en-US')[f]);
      expect(pl[key]).toBe(orderSummaryColumnLabels('pl-PL')[f]);
    });
  }

  for (const [field, key] of Object.entries(ORDER_LABEL_KEYS.totals)) {
    it(`totals "${field}" (${key})`, () => {
      const f = field as keyof typeof ORDER_LABEL_KEYS.totals;
      expect(en[key]).toBe(orderTotalsLabels('en-US')[f]);
      expect(pl[key]).toBe(orderTotalsLabels('pl-PL')[f]);
    });
  }

  it('the order-totals preview hint key carries the shipped hint in Polish', () => {
    const meta = EMAIL_ORDER_LABELED_FIELDS['orders.EmailOrderTotals'];
    expect(meta.previewHintKey).toBe('emailComponents.previewHint.orderTotals');
    expect(pl[meta.previewHintKey]).toBe(meta.previewHint);
    expect(en[meta.previewHintKey]).toBeTruthy();
  });

  // Issue #2579 — the order-summary canvas's totals caption: the built-in English
  // the canvas falls back to is the shipped English.
  it('the order-summary totals caption key carries the canvas caption in both languages', () => {
    const key = 'emailComponents.previewHint.orderSummaryTotals';
    expect(en[key]).toBe('Totals (order.summaryText)');
    expect(pl[key]).toBeTruthy();
  });
});
