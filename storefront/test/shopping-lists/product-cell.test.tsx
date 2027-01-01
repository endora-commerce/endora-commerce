import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ShoppingListProductCell } from '../../components/shopping-lists/ShoppingListProductCell';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3384 (4) — a line whose product left the sales channel showed the start of its database
 * id. It says that the product is no longer available, as the report after adding the list to the
 * cart does.
 */
describe('ShoppingListProductCell', () => {
  it.each([
    ['en-US', 'Product no longer available'],
    ['pl-PL', 'Produkt nie jest już dostępny'],
  ])('says a product that no longer resolves is no longer available (%s)', (locale, said) => {
    const html = renderToString(
      <ShoppingListProductCell product={null} variantId="7a2c90d1-0000-4000-8000-000000000002" t={tForLocale(locale)} />,
    );
    expect(html).toContain(said);
    expect(html).not.toMatch(/[0-9a-f]{8}/);
  });

  it('names a product that resolves, with its SKU and link', () => {
    const html = renderToString(
      <ShoppingListProductCell
        product={{ name: 'Hex bolt', sku: 'BOLT-M8', slug: 'hex-bolt', variants: [] }}
        variantId={null}
        t={tForLocale('en-US')}
      />,
    );
    expect(html).toContain('href="/p/hex-bolt"');
    expect(html).toContain('Hex bolt');
    expect(html).toContain('BOLT-M8');
  });

  // Issue #3414 — a variant showed the start of its record id.
  it.each([
    ['en-US', '7a2c90d1-0000-4000-8000-000000000002', 'variant BOLT-M8-ZN'],
    ['pl-PL', '7a2c90d1-0000-4000-8000-000000000002', 'wariant BOLT-M8-ZN'],
    ['en-US', '7a2c90d1-0000-4000-8000-000000000009', 'Variant no longer available'],
    ['pl-PL', '7a2c90d1-0000-4000-8000-000000000009', 'Wariant nie jest już dostępny'],
  ])('names a variant nothing else names by its SKU, or says that it is gone (%s, %s)', (locale, variantId, said) => {
    const html = renderToString(
      <ShoppingListProductCell
        product={{ name: 'Hex bolt', sku: 'BOLT-M8', slug: 'hex-bolt', variants: [{ id: '7a2c90d1-0000-4000-8000-000000000002', sku: 'BOLT-M8-ZN', name: null }] }}
        variantId={variantId}
        t={tForLocale(locale)}
      />,
    );
    expect(html).toContain(said);
    expect(html).not.toContain('7a2c90d1');
  });

  it('names a variant by what it is chosen by', () => {
    const html = renderToString(
      <ShoppingListProductCell
        product={{ name: 'Hex bolt', sku: 'BOLT-M8', slug: 'hex-bolt', variants: [{ id: 'v1', sku: 'BOLT-M8-ZN', name: 'Finish: Zinc · Length: 40' }] }}
        variantId="v1"
        t={tForLocale('en-US')}
      />,
    );
    expect(html).toContain('Finish: Zinc · Length: 40');
    expect(html).not.toContain('BOLT-M8-ZN');
  });
});
