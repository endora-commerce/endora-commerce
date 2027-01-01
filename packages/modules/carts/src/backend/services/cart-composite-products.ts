import { ERROR_CODES, type CartDroppedLineReason, type CatalogProductRecord } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Issue #3376 — a bundle or a grouped set is sold as the products it consists of:
 * its product page adds a line per product. A line of the parent alone says
 * nothing about them, so no cart line may name it.
 */
export function isCompositeProduct(product: Pick<CatalogProductRecord, 'type'>): boolean {
  return product.type === 'bundle' || product.type === 'grouped';
}

export function refuseCompositeProduct(product: Pick<CatalogProductRecord, 'id' | 'type'>): void {
  if (!isCompositeProduct(product)) return;
  throw new HttpError(
    422,
    ERROR_CODES.CART_PRODUCT_COMPOSITE,
    'This product is a set. Choose its contents on its product page and add it from there.',
    { productId: product.id, productType: product.type },
  );
}

/** Why a line `addItems` refused is left out, as a conversion into a cart reports it. */
export function droppedReasonOf(error: { status: number; code: string }): CartDroppedLineReason {
  if (error.code === ERROR_CODES.CART_PRODUCT_COMPOSITE) return 'composite_product';
  // Issue #3558
  if (error.code === ERROR_CODES.PRODUCT_VARIANT_REQUIRED) return 'variant_required';
  if (error.code === ERROR_CODES.PRODUCT_VARIANT_NOT_FOUND) return 'variant_unavailable';
  return error.status === 404 ? 'not_purchasable' : 'no_price_in_customer_list';
}
