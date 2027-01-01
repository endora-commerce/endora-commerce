import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { VariantPicker } from '../../components/VariantPicker';

/**
 * T043 — Server-rendering test for the VariantPicker (feature 002 US2).
 * Mirrors the foundation `seo/components.test.tsx` pattern: pure
 * `react-dom/server.renderToString` calls so the assertions run on the
 * SSR HTML — no JSDOM / RTL boot needed (foundation doesn't ship one).
 *
 * Constitution Principle VII (SEO/discoverability) requires variants to
 * be crawlable + functional without JavaScript; these tests pin that
 * contract.
 */

const labels = {
  heading: 'Variants',
  sku: 'SKU',
  selectThisVariant: 'Currently selected',
} as const;

describe('VariantPicker — SSR contract', () => {
  it('renders nothing when there are zero variants', () => {
    const html = renderToString(
      <VariantPicker productSlug="widget" variants={[]} labels={labels} />,
    );
    expect(html).toBe('');
  });

  it('emits one anchor per variant with /p/<slug>?variant=<sku>', () => {
    const html = renderToString(
      <VariantPicker
        productSlug="widget"
        variants={[
          { id: 'a', sku: 'WID-RED-M', values: { color: 'red', size: 'M' } },
          { id: 'b', sku: 'WID-BLUE-L', values: { color: 'blue', size: 'L' } },
        ]}
        labels={labels}
      />,
    );
    expect(html).toContain('href="/p/widget?variant=WID-RED-M"');
    expect(html).toContain('href="/p/widget?variant=WID-BLUE-L"');
  });

  it('marks exactly one (the selected) variant with aria-current="true"', () => {
    const html = renderToString(
      <VariantPicker
        productSlug="widget"
        variants={[
          { id: 'a', sku: 'WID-A', values: { color: 'red' } },
          { id: 'b', sku: 'WID-B', values: { color: 'blue' } },
        ]}
        selectedSku="WID-A"
        labels={labels}
      />,
    );
    // Exactly one anchor carries aria-current="true" — the selected one.
    expect(html.match(/aria-current="true"/g)?.length ?? 0).toBe(1);
    // The selected anchor MUST be the one whose href ends with the
    // selected SKU. Match the anchor open tag and check it's WID-A's.
    const aMatch = html.match(/<a[^>]*aria-current="true"[^>]*>/);
    expect(aMatch?.[0] ?? '').toContain('href="/p/widget?variant=WID-A"');
  });

  it('leaves out a variant the shop does not offer, unless it is the one selected (#3579)', () => {
    const variants = [
      { id: 'a', sku: 'WID-WHOLE', values: { color: 'red' }, offered: true },
      { id: 'b', sku: 'WID-EMPTY', values: {}, offered: false },
    ];
    const render = (selectedSku: string | null) =>
      renderToString(<VariantPicker productSlug="widget" variants={variants} selectedSku={selectedSku} labels={labels} />);
    expect(render(null)).toContain('WID-WHOLE');
    expect(render(null)).not.toContain('WID-EMPTY');
    expect(render('WID-EMPTY')).toContain('WID-EMPTY');
  });

  it('names a variant by its attributes, else by its SKU, never by a key or a stored value (#377)', () => {
    const axes = [{ key: 'clr', label: 'Colour', valueType: 'enum', options: [{ value: 'r1', label: 'Red' }] }];
    const variants = [
      { id: 'a', sku: 'WID-A', values: { clr: 'r1', gone_key: 'x9' } },
      { id: 'b', sku: 'WID-B', values: { clr: 'z7' } },
    ];
    const html = renderToString(<VariantPicker productSlug="widget" variants={variants} axes={axes} labels={labels} />);
    expect(html).toContain('Colour: Red');
    expect(html).toContain('WID-B');
    for (const raw of ['clr', 'r1', 'gone_key', 'Gone key', 'x9', 'z7']) expect(html).not.toContain(raw);
  });

  it('says nothing about stock, not even for a record that carries a level (#3558)', () => {
    // The level on the product record is not the inventory: every variant without one read as
    // sold out. The stock is said by the page, from the inventory.
    const variants = [
      { id: 'a', sku: 'WID-A', values: {}, stockLevel: 0 },
      { id: 'b', sku: 'WID-B', values: {}, stockLevel: 5 },
    ] as unknown as Parameters<typeof VariantPicker>[0]['variants'];
    const html = renderToString(<VariantPicker productSlug="widget" variants={variants} labels={labels} />);
    expect(html).not.toContain('aria-disabled');
    expect(html).not.toMatch(/stock/i);
  });

  it('never shows a variant price_override, which is never charged (D-287 P0)', () => {
    // `product_variants.price_override` is read by no price list: a variant
    // line is charged the product's resolved price, which the product page's
    // price block shows. A figure here was a price the cart would not charge.
    const variants = [
      { id: 'a', sku: 'WID-PRICED', values: {}, priceOverride: 49.99 },
    ] as unknown as Parameters<typeof VariantPicker>[0]['variants'];
    const html = renderToString(
      <VariantPicker productSlug="widget" variants={variants} labels={labels} />,
    );
    expect(html).not.toContain('49.99');
    expect(html).not.toContain('Price');
  });

  it('SKU is shown inside a <code> for crawler-friendly identification', () => {
    const html = renderToString(
      <VariantPicker
        productSlug="widget"
        variants={[
          { id: 'a', sku: 'WID-SEMANTIC', values: {} },
        ]}
        labels={labels}
      />,
    );
    expect(html).toContain('<code>WID-SEMANTIC</code>');
  });
});
