import type { RejectedQuickOrderItem } from '../api/quick-order-client.js';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * Feature 155 — a rejected row's reason. A buyer-style `below_minimum` row names
 * the minimum and the file total the verdict used (FR-011 (a)): "below the
 * minimum" alone would leave the operator to work out by how much.
 *
 * Issue #3410 — a `product_not_found` row whose SKU more than one product has in
 * a different letter case says so, and asks for the SKU exactly as written.
 */
export function rejectionReasonLabel(row: RejectedQuickOrderItem, t: Translate): string {
  if (row.reason === 'below_minimum' && row.minimum !== undefined && row.productTotal !== undefined) {
    return t('onBehalf.reason.below_minimumDetail', { minimum: row.minimum, productTotal: row.productTotal });
  }
  if (row.reason === 'product_not_found' && row.ambiguousLetterCase === true) {
    return t('onBehalf.reason.ambiguousLetterCase');
  }
  return t(`onBehalf.reason.${row.reason}`);
}
