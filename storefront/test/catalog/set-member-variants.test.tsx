import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BundleConfigurator } from '../../components/BundleConfigurator';
import { GroupedSummary } from '../../components/GroupedSummary';
import { bundleSetLines, groupedSetLines } from '../../lib/set-members';

/** Issue #3558 — a set whose member is sold in variants: the variant is chosen on the set's page. */
const axes = [{ key: 'colour', label: 'Colour', valueType: 'enum', options: [{ value: 'red', label: 'Crimson' }] }];
const noop = (): void => undefined;
const member = (id: string, name: string, variants?: string[]) => ({
  id,
  sku: id.toUpperCase(),
  slug: id,
  name,
  primaryAssetUrl: null,
  price: null,
  ...(variants ? { variants: variants.map((colour) => ({ id: `${id}-${colour}`, sku: `${id}-${colour}`, values: { colour } })), variantAxes: axes } : {}),
});
const text = (node: Parameters<typeof renderToString>[0]): string => renderToString(node).replace(/<!-- -->/g, '').replace(/&quot;/g, '"');

describe('a grouped product', () => {
  const render = (...products: ReturnType<typeof member>[]) =>
    text(
      <GroupedSummary
        items={products.map((product, position) => ({ id: `i${position}`, position, quantity: 2, product }))}
        addToCartLabel="Add"
        addToCartAction={noop}
        locale="en-US"
      />,
    );

  it('asks for the variant of a child sold in variants, and posts the other children as before', () => {
    const html = render(member('mug', 'Mug'), member('shirt', 'Shirt', ['red', 'blue']));
    expect(html).toContain('aria-label="Choose a variant: Shirt"');
    expect(html).toMatch(/<select name="item" required=""/);
    expect(html).toContain('<option value="shirt:2:shirt-red">Colour: Crimson (shirt-red)</option>');
    // A value without a name is not shown: the SKU names the variant.
    expect(html).toContain('<option value="shirt:2:shirt-blue">shirt-blue</option>');
    expect(html).toContain('<input type="hidden" name="item" value="mug:2"/>');
    expect(html).not.toContain('value="shirt:2"');
  });

  it('is not for sale while a child has no variant left, and says which', () => {
    const html = render(member('mug', 'Mug'), member('shirt', 'Shirt', []));
    expect(html).toContain('This set is not for sale right now: “Shirt” has nothing to choose from.');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('<button');
  });

  it('adds nothing when a variant was not chosen', () => {
    const posted = (...items: string[]) => {
      const data = new FormData();
      for (const item of items) data.append('item', item);
      return groupedSetLines(data);
    };
    expect(posted('mug:2', '')).toBeNull();
    expect(posted('mug:2', 'shirt:1:shirt-red')).toEqual([
      { productId: 'mug', quantity: 2 },
      { productId: 'shirt', variantId: 'shirt-red', quantity: 1 },
    ]);
  });
});

describe('a bundle', () => {
  const slot = (id: string, minQuantity: number, ...products: ReturnType<typeof member>[]) => ({
    id,
    name: { 'en-US': `Slot ${id}` },
    minQuantity,
    maxQuantity: 5,
    position: 0,
    options: products.map((product, position) => ({ id: `${id}-${position}`, defaultQuantity: 1, position, product })),
  });
  const render = (...slots: ReturnType<typeof slot>[]) =>
    text(
      <BundleConfigurator productSlug="b" slots={slots} labels={{ addToCart: 'Add', requiredSlot: 'required' }} locale="en-US" addToCartAction={noop} />,
    );

  it('offers an option sold in variants as each of them, never alone', () => {
    const html = render(slot('s', 1, member('mug', 'Mug'), member('shirt', 'Shirt', ['red'])));
    expect(html).toContain('<option value="shirt:shirt-red">Shirt — Colour: Crimson (shirt-red)</option>');
    expect(html).toContain('<option value="mug">Mug</option>');
    expect(html).not.toContain('<option value="shirt">');
  });

  it('leaves out an option without variants, and an optional slot with nothing else', () => {
    const html = render(slot('a', 1, member('mug', 'Mug'), member('shirt', 'Shirt', [])), slot('b', 0, member('cap', 'Cap', [])));
    expect(html).toContain('>Mug<');
    expect(html).not.toContain('Shirt');
    expect(html).not.toContain('Slot b');
  });

  it('is not for sale when a required slot has nothing to choose, and says which', () => {
    const html = render(slot('a', 1, member('shirt', 'Shirt', [])), slot('b', 1, member('mug', 'Mug')));
    expect(html).toContain('“Slot a” has nothing to choose from');
    expect(html).not.toContain('<form');
  });

  it('posts the chosen variant with its quantity', () => {
    const data = new FormData();
    data.set('slot_s_product', 'shirt:shirt-red');
    data.set('slot_s_qty', '3');
    data.set('slot_o_product', '');
    data.set('slot_o_qty', '1');
    expect(bundleSetLines(data)).toEqual([{ productId: 'shirt', variantId: 'shirt-red', quantity: 3 }]);
  });
});
