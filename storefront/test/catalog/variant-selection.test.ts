import { describe, expect, it } from 'vitest';
import type { ProductVariant, ProductVariantAxis } from '@endora-commerce/contracts';
import { holdsOptions, lowestPrice, resolveSelection } from '../../lib/catalog/variant-selection';

const axis = (key: string, ...values: string[]): ProductVariantAxis => ({
  key,
  label: key,
  valueType: 'select',
  options: values.map((value) => ({ value, label: value.toUpperCase() })),
});
const variant = (values: Record<string, string>, more: Partial<ProductVariant> = {}): ProductVariant => {
  const sku = Object.values(values).join('-');
  return { id: sku, sku, variantAttributeValues: values, stockLevel: null, offered: true, values, ...more };
};
const shirt = {
  variantAxes: [axis('colour', 'red', 'blue'), axis('size', 's', 'm', 'l'), axis('cut', 'slim')],
  variants: [
    variant({ colour: 'red', size: 's', cut: 'slim' }),
    variant({ colour: 'red', size: 'm', cut: 'slim' }),
    variant({ colour: 'blue', size: 'l', cut: 'slim' }),
    variant({}, { id: 'old', sku: 'old', offered: false }),
  ],
};
const seen = (query: Record<string, string>) => {
  const s = resolveSelection(shirt, query)!;
  return {
    chosen: s.axes.map((a) => a.chosen?.value ?? null),
    variant: s.variant?.sku ?? null,
    missing: s.missing.map((a) => a.key),
    cleared: s.cleared.map((c) => `${c.axis.key}=${c.option.value}`),
    unknown: s.unknownVariant,
  };
};

describe('resolveSelection (#377)', () => {
  it('chooses nothing for the buyer but a value that is the only one', () => {
    expect(seen({})).toEqual({ chosen: [null, null, 'slim'], variant: null, missing: ['colour', 'size'], cleared: [], unknown: false });
  });

  it('checks every option of the variant the address names', () => {
    expect(seen({ variant: 'red-m-slim' })).toMatchObject({ chosen: ['red', 'm', 'slim'], variant: 'red-m-slim', missing: [] });
  });

  it('still sells a variant that no choice leads to, when the address names it', () => {
    expect(seen({ variant: 'old' })).toMatchObject({ variant: 'old', missing: [], unknown: false });
  });

  it('says that the variant of an old link is gone, and starts without a choice', () => {
    expect(seen({ variant: 'gone' })).toMatchObject({ variant: null, missing: ['colour', 'size'], unknown: true });
  });

  it('keeps a choice that is not complete, and finds the variant of a complete one', () => {
    expect(seen({ 'opt.colour': 'red' })).toMatchObject({ chosen: ['red', null, 'slim'], variant: null, missing: ['size'] });
    expect(seen({ 'opt.colour': 'red', 'opt.size': 's' })).toMatchObject({ variant: 'red-s-slim', missing: [] });
  });

  it('ignores an axis and a value the product does not have, and a value sent twice', () => {
    expect(seen({ 'opt.colour': 'green', 'opt.weight': '3', __proto__: 'x' })).toMatchObject({ chosen: [null, null, 'slim'], cleared: [] });
    expect(resolveSelection(shirt, { 'opt.colour': ['red', 'blue'] })!.axes[0]!.chosen).toBeNull();
  });

  it('takes back the older of two choices no variant has together, whichever axis it is on', () => {
    expect(seen({ 'opt.colour': 'red', 'was.colour': 'red', 'opt.size': 'l', 'was.size': 'm' })).toMatchObject({
      chosen: [null, 'l', 'slim'], cleared: ['colour=red'], missing: ['colour'],
    });
    expect(seen({ 'opt.colour': 'blue', 'was.colour': 'red', 'opt.size': 'm', 'was.size': 'm' })).toMatchObject({
      chosen: ['blue', null, 'slim'], cleared: ['size=m'], missing: ['size'],
    });
  });

  it('takes back the later axis when both choices are new', () => {
    expect(seen({ 'opt.colour': 'red', 'opt.size': 'l' })).toMatchObject({ chosen: ['red', null, 'slim'], cleared: ['size=l'] });
  });

  it('says of each option which variants it leaves with the other choices', () => {
    const [colour, size] = resolveSelection(shirt, { 'opt.colour': 'red' })!.axes;
    expect(size!.options.map((o) => o.variants.map((v) => v.sku))).toEqual([['red-s-slim'], ['red-m-slim'], []]);
    expect(colour!.options.map((o) => o.variants.length)).toEqual([2, 1]);
  });

  it('chooses the only variant there is', () => {
    const one = { variantAxes: [axis('colour', 'red')], variants: [variant({ colour: 'red' })] };
    expect(resolveSelection(one, {})!.variant?.sku).toBe('red');
  });

  it('has nothing to choose by without axes, or without a variant a buyer can tell apart', () => {
    expect(resolveSelection({ variants: shirt.variants }, {})).toBeNull();
    expect(resolveSelection({ variantAxes: shirt.variantAxes, variants: [shirt.variants[3]!] }, {})).toBeNull();
  });

  it('leaves the choice to the list when the shop offers variants that are incomplete or the same', () => {
    const variantAxes = [axis('colour', 'red')];
    const same = [variant({ colour: 'red' }), variant({ colour: 'red' }, { id: 'b', sku: 'b' })];
    expect(resolveSelection({ variantAxes, variants: same }, {})).toBeNull();
    expect(resolveSelection({ variantAxes, variants: [variant({}, { id: 'c', sku: 'c' })] }, {})).toBeNull();
    expect(resolveSelection({ variantAxes, variants: [variant({ colour: 'red' }, { values: undefined })] }, {})).toBeNull();
  });
});

describe('holdsOptions', () => {
  it('is true for any option in the address, known or not', () => {
    expect(holdsOptions({ 'opt.x': 'y' })).toBe(true);
    expect(holdsOptions({ variant: 'red', page: '2' })).toBe(false);
  });
});

describe('lowestPrice', () => {
  const priced = (amount: string | null) => variant({ a: String(amount) }, { price: amount === null ? null : { amount, currency: 'PLN' } });
  it('names the lowest and whether another costs more', () => {
    expect(lowestPrice([priced('100.0000'), priced(null), priced('9.5000')])).toEqual({ price: { amount: '9.5000', currency: 'PLN' }, varies: true });
    expect(lowestPrice([priced('9.5'), priced('9.5000')])).toMatchObject({ varies: false });
    expect(lowestPrice([priced(null)])).toBeNull();
  });
});
