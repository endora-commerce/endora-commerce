import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { Data } from '@puckeditor/core';
import { apiClient } from '@endora-commerce/admin-kit/lib';
import {
  orderSummaryColumnLabels,
  sampleOrderDiscountsText,
  sampleOrderSummaryText,
} from '@endora-commerce/email-components';
import {
  previewOrderLabelsFrom,
  usePreviewCoreMessages,
} from '../../../../packages/page-builder-admin/src/email/preview-order-labels';
import { buildPreviewHtml } from '../../../../packages/page-builder-admin/src/email/EmailEditorPane';

/**
 * Issue #2457 — the e-mail builder's preview draws the order labels in the
 * language being edited, from the `core` bundle of that language (the
 * instance's wording), and keeps the built-in English or Polish while the
 * bundle loads and when it cannot be fetched.
 */

const GERMAN_CORE: Record<string, string> = {
  'emailComponents.orderSummary.column.sku': 'Art.-Nr.',
  'emailComponents.orderSummary.column.item': 'Artikel',
  'emailComponents.orderSummary.column.qty': 'Menge',
  'emailComponents.orderSummary.column.price': 'Preis',
  'emailComponents.orderTotals.subtotal': 'Zwischensumme',
  'emailComponents.orderTotals.tax': 'MwSt.',
  'emailComponents.orderTotals.delivery': 'Versand',
  'emailComponents.orderTotals.total': 'Gesamt',
  'emailComponents.orderTotals.none': 'keine',
  'emailComponents.previewHint.orderTotals': 'Zwischensumme: …\nMwSt.: …\nGesamt: …',
};

const data = {
  root: { props: {} },
  content: [
    {
      type: 'orders.EmailOrderSummary',
      props: {
        id: 's-1',
        title: 'Order',
        showSku: true,
        showName: true,
        showQuantity: true,
        showPrice: true,
        showTotals: true,
      },
    },
    {
      type: 'orders.EmailAppliedDiscounts',
      props: { id: 'd-1', title: 'Discounts', marginTop: 12, marginBottom: 12 },
    },
  ],
} as unknown as Data;

function headers(html: string): string[] {
  return [...html.matchAll(/<th [^>]*>([^<]*)<\/th>/g)].map((m) => m[1] ?? '');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('e-mail preview — order labels in the edited language (issue #2457)', () => {
  it('fetches the core bundle of the primary language and draws German headers and samples', async () => {
    const get = vi.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
      if (path === '/api/v1/admin/i18n/bundles?language=de') {
        return { data: { language: 'de', version: 1, bundles: { core: GERMAN_CORE } } } as never;
      }
      throw new Error(`unexpected ${path}`);
    });

    const { result } = renderHook(() => usePreviewCoreMessages('de-DE'));
    await waitFor(() => expect(result.current).not.toBeNull());
    expect(get).toHaveBeenCalledWith('/api/v1/admin/i18n/bundles?language=de');

    const labels = previewOrderLabelsFrom(result.current);
    expect(labels.summaryColumns).toEqual({ sku: 'Art.-Nr.', item: 'Artikel', qty: 'Menge', price: 'Preis' });

    const html = buildPreviewHtml(data, [], '', {}, undefined, 'de-DE', {}, 'email', labels);
    expect(headers(html)).toEqual(['Art.-Nr.', 'Artikel', 'Menge', 'Preis']);
    expect(html).toContain('Zwischensumme: 100.00 PLN');
    expect(html).toContain('Gesamt: 141.49 PLN');
    expect(html).toContain('  keine');
  });

  it('keeps the code tier for a key the bundle does not carry', () => {
    const labels = previewOrderLabelsFrom({ 'emailComponents.orderTotals.total': 'Gesamt' });
    const html = buildPreviewHtml(data, [], '', {}, undefined, 'de-DE', {}, 'email', labels);
    expect(headers(html)).toEqual(['SKU', 'Item', 'Qty', 'Price']);
    expect(html).toContain('Subtotal net: 100.00 PLN');
    expect(html).toContain('Gesamt: 141.49 PLN');
  });

  it('falls back to the code tier when the bundle cannot be fetched', async () => {
    vi.spyOn(apiClient, 'get').mockRejectedValue(new Error('offline'));

    const { result } = renderHook(() => usePreviewCoreMessages('pl-PL'));
    await waitFor(() => expect(result.current).not.toBeNull());

    const labels = previewOrderLabelsFrom(result.current);
    const html = buildPreviewHtml(data, [], '', {}, undefined, 'pl-PL', {}, 'email', labels);
    expect(headers(html)).toEqual(Object.values(orderSummaryColumnLabels('pl-PL')));
    expect(html).toContain(sampleOrderSummaryText('pl-PL').split('\n')[0]!.trim());
    expect(html).toContain(sampleOrderDiscountsText('pl-PL').trim());
  });

  it('draws the code tier while the bundle is loading', () => {
    vi.spyOn(apiClient, 'get').mockReturnValue(new Promise(() => undefined) as never);
    const { result } = renderHook(() => usePreviewCoreMessages('en-US'));
    expect(result.current).toBeNull();
    const html = buildPreviewHtml(
      data,
      [],
      '',
      {},
      undefined,
      'en-US',
      {},
      'email',
      previewOrderLabelsFrom(result.current),
    );
    expect(headers(html)).toEqual(['SKU', 'Item', 'Qty', 'Price']);
  });
});
