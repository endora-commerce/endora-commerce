import { createElement, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';

import { EmailOrderTotals } from './config.js';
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
