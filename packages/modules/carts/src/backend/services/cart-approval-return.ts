import type { EntityManager } from '@mikro-orm/postgresql';
import { cartApprovalReturnSchema, type CartApprovalReturn } from '@endora-commerce/contracts';
import { CartAuditEntry } from '../entities/cart-audit-entry.entity.js';

/** `cause` on the history row of a cart whose coupon the system took off. */
export const COUPON_DROPPED = 'coupon_dropped' as const;

/**
 * Why a cart that awaits approval is back with its approver, or `null`: its last
 * step in approval is a return the system made, because a coupon stopped
 * counting after the approval. Read from the cart's history, for a cart the
 * caller has already read in its own scope.
 */
export async function approvalReturnOf(
  em: EntityManager,
  cart: { readonly id: string | null; readonly approvalStatus: string },
): Promise<CartApprovalReturn | null> {
  if (!cart.id || cart.approvalStatus !== 'pending') return null;
  const last = await em.findOne(
    CartAuditEntry,
    { cartId: cart.id, action: { $in: ['approval_submitted', 'approval_approved', 'approval_resubmission_required'] } },
    { orderBy: { occurredAt: 'desc', id: 'desc' } },
  );
  if (last?.metadata['cause'] !== COUPON_DROPPED) return null;
  const parsed = cartApprovalReturnSchema.safeParse({ ...last.metadata, returnedAt: last.occurredAt.toISOString() });
  return parsed.success ? parsed.data : null;
}
