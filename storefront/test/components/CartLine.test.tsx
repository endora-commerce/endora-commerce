import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { LINE_QUANTITY_MAX } from '@endora-commerce/contracts';
import { CartLine, type CartLineViewModel } from '../../components/CartLine';

/**
 * Feature 027 US1 — SSR contract for CartLine.
 *
 * Server-component-friendly per-line row. The typed quantity's auto-save
 * (issue #1252) is browser-side and exercised in
 * `cart-quantity-autosave.test.tsx`; the SSR shell renders three forms so
 * qty update / remove / save-to-list all work even with JS disabled.
 */

const noopAction = async (): Promise<void> => undefined;

const STRINGS = {
  qtyLabel: 'Quantity',
  unitPriceLabel: 'Unit price',
  lineTotalLabel: 'Line total',
  removeLabel: 'Remove',
  saveToListLabel: 'Save to list',
  netSuffix: 'net',
  grossSuffix: 'gross',
  unavailable: {
    out_of_stock: 'Out of stock.',
    not_purchasable: 'No longer available.',
    no_price_in_customer_list: 'Pricing unavailable.',
    variant_required: 'Choose a variant.',
    variant_unavailable: 'The variant is gone.',
    no_variants: 'No variant for sale.',
    awaiting_seller: 'The seller has to complete the quote.',
  },
};

const LINE: CartLineViewModel = {
  id: 'line-1',
  productId: 'p-1',
  variantId: null,
  productName: 'Brass widget',
  quantity: 3,
  unitPrice: { amount: 12.5, currency: 'PLN' },
  lineTotal: { amount: 37.5, currency: 'PLN' },
};

describe('CartLine — SSR rendering', () => {
  // Issue #3799 — every line drew the placeholder.
  it("shows the product's picture, and the placeholder only without one", () => {
    const media = (thumbnailUrl?: string | null) =>
      renderToString(
        <CartLine line={{ ...LINE, ...(thumbnailUrl === undefined ? {} : { thumbnailUrl }) }} updateAction={noopAction} removeAction={noopAction} saveToListAction={noopAction} locale="pl-PL" strings={STRINGS} />,
      );
    const placeholder = 'M8 6V4h8v2';
    expect(media('https://cdn.test/widget.jpg')).toMatch(/<img src="https:\/\/cdn\.test\/widget\.jpg" alt=""/);
    expect(media('https://cdn.test/widget.jpg')).not.toContain(placeholder);
    for (const none of [null, undefined]) {
      expect(media(none)).toContain(placeholder);
      expect(media(none)).not.toContain('<img');
    }
  });

  it('renders the product name, quantity, unit and line totals', () => {
    const html = renderToString(
      <CartLine
        line={LINE}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        locale="pl-PL"
        strings={STRINGS}
      />,
    );
    expect(html).toContain('Brass widget');
    expect(html).toContain('value="3"');
    expect(html).toMatch(/12,50\s*zł/);
    expect(html).toMatch(/37,50\s*zł/);
  });

  // Issue #436 — the line's own rate from the cart read, never a flat 23 %.
  it("renders gross unit and line prices at the line's own rate in gross_only mode", () => {
    const html = renderToString(
      <CartLine
        line={{
          ...LINE,
          unitPrice: { amount: 8.25, currency: 'PLN' },
          quantity: 2,
          lineTotal: { amount: 16.5, currency: 'PLN' },
          taxRate: 0.08,
          lineGross: { amount: 17.82, currency: 'PLN' },
        }}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        locale="pl-PL"
        displayMode="gross_only"
        strings={STRINGS}
      />,
    );
    // 8,25 net at 8 % → `8,91 zł`; the line's gross is the backend's `17,82 zł`.
    expect(html).toMatch(/8,91\s*zł/);
    expect(html).toMatch(/17,82\s*zł/);
    expect(html).toContain('gross');
    // The flat 23 % would read 10,15 and 20,30.
    expect(html).not.toMatch(/10,15\s*zł/);
    expect(html).not.toMatch(/20,30\s*zł/);
  });

  it('renders the net, tagged net, when the line carries no rate — no invented gross', () => {
    const html = renderToString(
      <CartLine
        line={LINE}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        locale="pl-PL"
        displayMode="gross_only"
        strings={STRINGS}
      />,
    );
    expect(html).toMatch(/12,50\s*zł/);
    expect(html).toMatch(/37,50\s*zł/);
    expect(html).not.toMatch(/15,38\s*zł/);
    expect(html).not.toMatch(/46,13\s*zł/);
    expect(html).not.toContain('gross');
  });

  // Issue #351, ruling R3 (c) / R4 — the line edit takes up to the bound, and the
  // browser refuses more on submit.
  it('bounds the quantity input at LINE_QUANTITY_MAX', () => {
    const html = renderToString(
      <CartLine
        line={LINE}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        locale="en-US"
        strings={STRINGS}
      />,
    );
    const input = html.match(/<input[^>]*name="quantity"[^>]*>/)?.[0] ?? '';
    expect(input).toContain(`max="${LINE_QUANTITY_MAX}"`);
  });

  it('renders three forms (qty / remove / save-to-list) so SSR/no-JS still works', () => {
    const html = renderToString(
      <CartLine
        line={LINE}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        strings={STRINGS}
      />,
    );
    // Three <form> tags rendered.
    const formCount = (html.match(/<form/g) ?? []).length;
    expect(formCount).toBe(3);
    expect(html).toContain('Save to list');
    expect(html).toContain('Remove');
  });

  it('surfaces the localised unavailable label when the line is flagged', () => {
    const html = renderToString(
      <CartLine
        line={{ ...LINE, unavailable: true, unavailableReason: 'out_of_stock' }}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        strings={STRINGS}
      />,
    );
    expect(html).toContain('Out of stock.');
  });

  it('emits no unavailable label on a healthy line', () => {
    const html = renderToString(
      <CartLine
        line={LINE}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        strings={STRINGS}
      />,
    );
    expect(html).not.toContain('Out of stock.');
    expect(html).not.toContain('No longer available.');
  });

  it('hidden inputs carry the itemId on every form', () => {
    const html = renderToString(
      <CartLine
        line={LINE}
        updateAction={noopAction}
        removeAction={noopAction}
        saveToListAction={noopAction}
        strings={STRINGS}
      />,
    );
    // 3 forms × 1 hidden itemId input each = 3 hidden inputs with value="line-1"
    const hiddenCount = (html.match(/type="hidden"[^>]*name="itemId"[^>]*value="line-1"/g) ?? [])
      .length;
    expect(hiddenCount).toBe(3);
  });

  it('a line without a variant leads to the product page to choose one; a quoted one waits for the seller (#3558)', () => {
    const html = (reason: 'variant_required' | 'variant_unavailable' | 'no_variants' | 'awaiting_seller'): string =>
      renderToString(
        <CartLine
          line={{ ...LINE, productSlug: 'widget', unavailable: true, unavailableReason: reason }}
          updateAction={noopAction}
          removeAction={noopAction}
          saveToListAction={noopAction}
          locale="en-US"
          strings={STRINGS}
        />,
      );
    for (const reason of ['variant_required', 'variant_unavailable'] as const) {
      expect(html(reason)).toContain(STRINGS.unavailable[reason]);
      expect(html(reason)).toContain('/p/widget#variants');
      expect(html(reason)).toContain('Remove');
    }
    for (const reason of ['no_variants', 'awaiting_seller'] as const) {
      expect(html(reason)).toContain(STRINGS.unavailable[reason]);
      expect(html(reason)).not.toContain('#variants');
      expect(html(reason)).toContain('Remove');
    }
  });
});
