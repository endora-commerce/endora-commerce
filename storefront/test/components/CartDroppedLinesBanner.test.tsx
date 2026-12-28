import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { CartDroppedLinesBanner } from '../../components/CartDroppedLinesBanner';

/**
 * Feature 027 US3 — SSR contract for CartDroppedLinesBanner.
 *
 * Renders nothing on an empty list. Renders a yellow banner with the
 * intro line and a `<li>` per dropped product with a reason-specific
 * localised label.
 */

const STRINGS = {
  heading: 'Some lines were skipped',
  intro: 'These products were not added because:',
  reasonNotPurchasable: 'no longer available',
  reasonOutOfStock: 'out of stock',
  reasonNoPriceInCustomerList: 'no price available',
  reasonCompositeProduct: 'it is a set',
  reasonVariantRequired: 'choose a variant',
  reasonVariantUnavailable: 'the variant is gone',
  reasonRemovedByConversion: 'skipped during conversion',
  reasonBelowMinimum: (minimum: number | undefined) => `below the minimum (${String(minimum)})`,
};

describe('CartDroppedLinesBanner — SSR rendering', () => {
  it('renders nothing on an empty list', () => {
    const html = renderToString(
      <CartDroppedLinesBanner droppedLines={[]} strings={STRINGS} />,
    );
    expect(html).toBe('');
  });

  it('renders one row per dropped line with the typed reason', () => {
    const html = renderToString(
      <CartDroppedLinesBanner
        droppedLines={[
          {
            productId: '00000000-0000-4000-8000-000000000101',
            productName: 'Brass widget',
            reason: 'not_purchasable',
          },
          {
            productId: '00000000-0000-4000-8000-000000000102',
            productName: 'Steel gear',
            reason: 'out_of_stock',
          },
        ]}
        strings={STRINGS}
      />,
    );
    expect(html).toContain('Some lines were skipped');
    expect(html).toContain('Brass widget');
    expect(html).toContain('no longer available');
    expect(html).toContain('Steel gear');
    expect(html).toContain('out of stock');
  });

  it('words a reason it knows itself, and one it does not know with the backend’s sentence (#2143)', () => {
    const line = { productId: '00000000-0000-4000-8000-000000000103', productName: 'Copper pipe' };
    const html = renderToString(
      <CartDroppedLinesBanner
        droppedLines={[
          { ...line, reason: 'out_of_stock', message: 'Brak w magazynie' },
          { ...line, reason: 'recalled' as 'out_of_stock', message: 'Wycofany przez producenta' },
        ]}
        strings={STRINGS}
      />,
    );
    expect(html).toContain('out of stock');
    expect(html).not.toContain('Brak w magazynie');
    expect(html).toContain('Wycofany przez producenta');
  });

  it('renders the no_price_in_customer_list reason label', () => {
    const html = renderToString(
      <CartDroppedLinesBanner
        droppedLines={[
          {
            productId: '00000000-0000-4000-8000-000000000101',
            productName: 'Bronze part',
            reason: 'no_price_in_customer_list',
          },
        ]}
        strings={STRINGS}
      />,
    );
    expect(html).toContain('Bronze part');
    expect(html).toContain('no price available');
  });
});
