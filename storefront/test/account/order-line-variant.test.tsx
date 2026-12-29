import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { OrderItemRows } from '../../components/orders/OrderItemRows';
import type { OrderItem } from '../../lib/api/orders';

/** Issue #3558 — the buyer reads which variant they ordered. */
function text(extra: Partial<OrderItem>, locale = 'en-US'): string {
  const line: OrderItem = {
    id: 'l1',
    productId: 'p1',
    variantId: 'v1',
    quantity: 1,
    unitPrice: 10,
    taxRate: 0.23,
    lineTotal: 12.3,
    productSnapshot: { sku: 'SHIRT', name: 'Shirt', primaryAssetUrl: null },
    variantSnapshot: null,
    ...extra,
  };
  return renderToString(
    <table>
      <tbody>
        <OrderItemRows order={{ items: [line], currency: 'PLN' }} locale={locale} />
      </tbody>
    </table>,
  ).replace(/<[^>]+>/g, '|');
}

describe('the variant of an order line', () => {
  it('is its label and its own SKU, as the order recorded them', () => {
    const shown = text({ variantSnapshot: { sku: 'SHIRT-RED', label: 'Colour: Red' } });
    expect(shown).toContain('Colour: Red');
    expect(shown).toContain('SKU: SHIRT-RED');
    expect(shown).not.toContain('SKU: SHIRT|');
  });

  it('is said to be the present one on an order that recorded none', () => {
    const variantCurrent = { sku: 'SHIRT-RED', label: 'Kolor: Czerwony' };
    expect(text({ variantCurrent })).toContain('SKU: SHIRT|');
    expect(text({ variantCurrent })).toContain('Variant: Kolor: Czerwony (SKU SHIRT-RED). These are its present details');
    expect(text({ variantCurrent }, 'pl-PL')).toContain('To obecne dane wariantu');
  });

  it('is said to be deleted, and not mentioned where the reply does not answer it', () => {
    expect(text({ variantCurrent: null })).toContain('The variant ordered was deleted');
    expect(text({})).not.toMatch(/variant/i);
  });
});
