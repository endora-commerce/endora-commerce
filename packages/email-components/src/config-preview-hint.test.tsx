import { createElement, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { EmailOrderSummary, EmailOrderTotals } from './config.js';
import { EmailPreviewMessagesProvider } from './components/email-preview-messages-context.js';
import { EMAIL_ORDER_LABELED_FIELDS } from './schema/component-types.js';

/**
 * Issue #2457 — the canvas hint of an order block is translated from the
 * `core` bundle when its block declares a `previewHintKey` and the editor
 * supplies the messages; without them it shows the declared `previewHint`.
 */

// This package carries no `react-dom` types (`types: []`, no `@types/react-dom`),
// so the server renderer is reached by a specifier the compiler does not resolve.
const REACT_DOM_SERVER: string = 'react-dom/server';
const { renderToStaticMarkup } = (await import(REACT_DOM_SERVER)) as {
  renderToStaticMarkup: (element: ReactElement) => string;
};

function canvas(messages?: Record<string, string>): string {
  const element = createElement(EmailOrderTotals.render as never, {
    title: 'Summary',
    marginTop: 12,
    marginBottom: 12,
  } as never);
  return renderToStaticMarkup(
    messages ? createElement(EmailPreviewMessagesProvider, { value: messages }, element) : element,
  );
}

describe('order block preview hint', () => {
  it('shows the translated hint when the editor supplies the key', () => {
    const html = canvas({ 'emailComponents.previewHint.orderTotals': 'Zwischensumme: …' });
    expect(html).toContain('Zwischensumme: …');
    expect(html).not.toContain('Suma częściowa');
  });

  it('shows the declared hint when no messages are supplied', () => {
    expect(canvas()).toContain(EMAIL_ORDER_LABELED_FIELDS['orders.EmailOrderTotals'].previewHint);
  });

  it('shows the declared hint when the messages lack the key', () => {
    expect(canvas({})).toContain(EMAIL_ORDER_LABELED_FIELDS['orders.EmailOrderTotals'].previewHint);
  });
});

/**
 * Issue #2579 — the order-summary block's column captions and its totals
 * caption on the canvas read the same `core` keys the rendered e-mail does,
 * in the language being edited; the built-in English stands in for a key the
 * editor does not supply.
 */
function summaryCanvas(messages?: Record<string, string>): string {
  const element = createElement(EmailOrderSummary.render as never, {
    title: 'Summary',
    showSku: true,
    showName: true,
    showQuantity: true,
    showPrice: true,
    showTotals: true,
    marginTop: 12,
    marginBottom: 12,
  } as never);
  return renderToStaticMarkup(
    messages ? createElement(EmailPreviewMessagesProvider, { value: messages }, element) : element,
  );
}

function headers(html: string): string[] {
  return [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((match) => match[1]!);
}

const GERMAN: Record<string, string> = {
  'emailComponents.orderSummary.column.sku': 'Artikelnummer',
  'emailComponents.orderSummary.column.item': 'Artikel',
  'emailComponents.orderSummary.column.qty': 'Menge',
  'emailComponents.orderSummary.column.price': 'Preis',
  'emailComponents.previewHint.orderSummaryTotals': 'Summen (order.summaryText)',
};

describe('order summary canvas captions (#2579)', () => {
  it('reads the column captions and the totals caption in the edited language', () => {
    const html = summaryCanvas(GERMAN);
    expect(headers(html)).toEqual(['Artikelnummer', 'Artikel', 'Menge', 'Preis']);
    expect(html).toContain('Summen (order.summaryText)');
    expect(html).not.toContain('Totals (order.summaryText)');
  });

  it('keeps the built-in English captions when no messages are supplied', () => {
    const html = summaryCanvas();
    expect(headers(html)).toEqual(['SKU', 'Item', 'Qty', 'Price']);
    expect(html).toContain('Totals (order.summaryText)');
  });

  it('keeps the built-in caption of a key the messages lack', () => {
    const html = summaryCanvas({ 'emailComponents.orderSummary.column.qty': 'Menge' });
    expect(headers(html)).toEqual(['SKU', 'Item', 'Menge', 'Price']);
    expect(html).toContain('Totals (order.summaryText)');
  });

  it('keys the cells by column, so two captions that translate alike both draw', () => {
    const html = summaryCanvas({
      'emailComponents.orderSummary.column.item': 'Position',
      'emailComponents.orderSummary.column.qty': 'Position',
    });
    expect(headers(html)).toEqual(['SKU', 'Position', 'Position', 'Price']);
    expect(html.match(/<td /g)).toHaveLength(4);
  });
});
