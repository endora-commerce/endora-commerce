import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ShoppingListProductCell } from '../../components/shopping-lists/ShoppingListProductCell';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3384 (4) — a line whose product left the sales channel showed the start of its database
 * id. It says that the product is no longer available, as the report after adding the list to the
 * cart does.
 */
const PRODUCT_ID = '51ef56be-0000-4000-8000-000000000001';

describe('ShoppingListProductCell', () => {
  it.each([
    ['en-US', 'Product no longer available'],
    ['pl-PL', 'Produkt nie jest już dostępny'],
  ])('says a product that no longer resolves is no longer available (%s)', (locale, said) => {
    const html = renderToString(
      <ShoppingListProductCell product={null} productId={PRODUCT_ID} variantId={null} t={tForLocale(locale)} />,
    );
    expect(html).toContain(said);
    expect(html).not.toContain('51ef56be');
  });

  it('names a product that resolves, with its SKU and link', () => {
    const html = renderToString(
      <ShoppingListProductCell
        product={{ name: 'Hex bolt', sku: 'BOLT-M8', slug: 'hex-bolt' }}
        productId={PRODUCT_ID}
        variantId={null}
        t={tForLocale('en-US')}
      />,
    );
    expect(html).toContain('href="/p/hex-bolt"');
    expect(html).toContain('Hex bolt');
    expect(html).toContain('BOLT-M8');
  });
});
