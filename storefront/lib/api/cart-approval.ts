import { approvalWithdrawn } from '../cart-approval-return';
import { CART_UNAVAILABLE, getCart } from './cart';
import type { RequestContext } from './client';

/**
 * Whether the signed-in buyer's cart has to be sent for approval again, for a page that has just put
 * lines in it. A cart that cannot be read says nothing: the cart page does.
 */
export async function cartApprovalWithdrawn(session: string, ctx: RequestContext): Promise<boolean> {
  const read = await getCart({ session }, ctx).catch(() => CART_UNAVAILABLE);
  return read !== CART_UNAVAILABLE && approvalWithdrawn(read.cart);
}
