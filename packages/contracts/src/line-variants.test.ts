import { describe, expect, it, vi } from 'vitest';
import { findLineVariantProblems, findLinesBySku, lineVariantRefusal } from './line-variants.js';

const shirt = { id: 'shirt', type: 'configurable' as const, sku: 'SHIRT' };
const mug = { id: 'mug', type: 'simple' as const, sku: 'MUG' };

function reads(variants: Array<{ id: string; parentProductId: string }>) {
  return { listVariantsByProductIds: vi.fn(async () => variants as never) };
}

describe('findLineVariantProblems (issue #3558)', () => {
  it('asks for a variant of a configurable product, and reads nothing for it', async () => {
    const port = reads([]);
    expect(await findLineVariantProblems(port, [{ product: mug }, { product: shirt, variantId: null }])).toEqual([
      { index: 1, code: 'PRODUCT_VARIANT_REQUIRED', productId: 'shirt', variantId: null, sku: 'SHIRT' },
    ]);
    expect(port.listVariantsByProductIds).not.toHaveBeenCalled();
  });

  it('accepts a variant the product has, whatever the case of its id, in one read', async () => {
    const port = reads([{ id: 'red', parentProductId: 'shirt' }]);
    expect(
      await findLineVariantProblems(port, [
        { product: shirt, variantId: 'red' },
        { product: shirt, variantId: 'RED' },
      ]),
    ).toEqual([]);
    expect(port.listVariantsByProductIds).toHaveBeenCalledTimes(1);
  });

  it('refuses a deleted variant, a variant of another product, and any variant of a simple product', async () => {
    const port = reads([{ id: 'other', parentProductId: 'trousers' }]);
    const problems = await findLineVariantProblems(port, [
      { product: shirt, variantId: 'gone' },
      { product: shirt, variantId: 'other' },
      { product: mug, variantId: 'other' },
    ]);
    expect(problems.map((problem) => [problem.index, problem.code])).toEqual([
      [0, 'PRODUCT_VARIANT_NOT_FOUND'],
      [1, 'PRODUCT_VARIANT_NOT_FOUND'],
      [2, 'PRODUCT_VARIANT_NOT_FOUND'],
    ]);
  });
});

describe('lineVariantRefusal', () => {
  it('is null without a problem', () => {
    expect(lineVariantRefusal([])).toBeNull();
  });

  it('answers for the first line and names every one', async () => {
    const problems = await findLineVariantProblems(reads([]), [{ product: shirt }, { product: shirt, variantId: 'gone' }]);
    expect(lineVariantRefusal(problems)).toMatchObject({
      status: 422,
      code: 'PRODUCT_VARIANT_REQUIRED',
      details: { productId: 'shirt', variantId: null, sku: 'SHIRT', lines: [{ index: 0 }, { index: 1 }] },
    });
  });
});

describe('findLinesBySku (issue #3558)', () => {
  const catalogue = (variants: Array<{ id: string; parentProductId: string; sku: string }>, products = [shirt, mug]) => ({
    findBySkus: vi.fn(async (skus: readonly string[]) => products.filter((p) => skus.includes(p.sku)) as never),
    findByIds: vi.fn(async (ids: readonly string[]) => products.filter((p) => ids.includes(p.id)) as never),
    findVariantsBySkus: vi.fn(async (skus: readonly string[]) => variants.filter((v) => skus.includes(v.sku)) as never),
    listVariantsByProductIds: vi.fn(async (ids: readonly string[]) => variants.filter((v) => ids.includes(v.parentProductId)) as never),
  });
  const red = { id: 'red', parentProductId: 'shirt', sku: 'SHIRT-RED' };
  const blue = { id: 'blue', parentProductId: 'shirt', sku: 'SHIRT-BLUE' };
  const named = async (port: ReturnType<typeof catalogue>, ...skus: string[]) =>
    Object.fromEntries([...(await findLinesBySku(port, skus))].map(([sku, line]) => [sku, [line.product.id, line.variantId]]));

  it('a SKU names a product, or a variant of one', async () => {
    expect(await named(catalogue([red, blue]), 'MUG', 'SHIRT-BLUE', 'NONE')).toEqual({ MUG: ['mug', null], 'SHIRT-BLUE': ['shirt', 'blue'] });
  });

  it('the SKU of a product sold in variants names its only variant, and leaves several to choose from', async () => {
    expect(await named(catalogue([red]), 'SHIRT')).toEqual({ SHIRT: ['shirt', 'red'] });
    expect(await named(catalogue([red, blue]), 'SHIRT')).toEqual({ SHIRT: ['shirt', null] });
  });

  it('a variant of a deleted product is no answer', async () => {
    expect(await named(catalogue([red], [mug]), 'SHIRT-RED')).toEqual({});
  });

  it('reads no variants for simple products', async () => {
    const port = catalogue([red]);
    await named(port, 'MUG', 'MUG');
    expect(port.findVariantsBySkus).not.toHaveBeenCalled();
    expect(port.listVariantsByProductIds).not.toHaveBeenCalled();
  });
});
