import { describe, expect, it } from 'vitest';
import { ApiError, productVisibilityLineRefusalOf } from '@endora-commerce/admin-kit/lib';

/**
 * `specs/202-product-visibility-rules/` T087a (FR-037, FR-041) — the one reader of the order
 * and quote line refusal, shared by the order create, quote create and quote detail screens.
 * `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` names each offending line as `{ path: 'items.<i>' }`,
 * the index of the line in the `items` the screen sent; it names no product (TM-15). The
 * sentence is the server's, already in the operator's language.
 */

function refusal(details: unknown, message = 'Some lines name a product outside your visibility category.'): ApiError {
  return new ApiError(422, {
    error: { code: 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY', message, details: details as never },
  });
}

describe('productVisibilityLineRefusalOf', () => {
  it('reads the sentence and the indexes of the lines named, in order', () => {
    expect(productVisibilityLineRefusalOf(refusal([{ path: 'items.2' }, { path: 'items.0' }]))).toEqual({
      message: 'Some lines name a product outside your visibility category.',
      lineIndexes: [2, 0],
    });
  });

  it('keeps the sentence and names no line when the details are missing or malformed', () => {
    for (const details of [undefined, null, 'items.0', {}, [{ path: 3 }], [{ path: 'items.x' }], [{ path: 'items.-1' }], [{ path: 'lines.0' }], [{ path: 'items.0.productId' }]]) {
      expect(productVisibilityLineRefusalOf(refusal(details))).toEqual({
        message: 'Some lines name a product outside your visibility category.',
        lineIndexes: [],
      });
    }
  });

  it('drops a repeated index', () => {
    expect(productVisibilityLineRefusalOf(refusal([{ path: 'items.1' }, { path: 'items.1' }]))?.lineIndexes).toEqual([1]);
  });

  it('is null for any other refusal and for a failure without an envelope', () => {
    expect(
      productVisibilityLineRefusalOf(
        new ApiError(422, { error: { code: 'VALIDATION_FAILED', message: 'Bad.', details: [{ path: 'items.0' }] } }),
      ),
    ).toBeNull();
    expect(productVisibilityLineRefusalOf(new Error('network down'))).toBeNull();
    expect(productVisibilityLineRefusalOf(undefined)).toBeNull();
  });
});
