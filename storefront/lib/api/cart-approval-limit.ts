import type { CartApprovalLimit, CartApprovalLimitView } from '@endora-commerce/contracts';
import { apiGetAuthed, apiMutate } from './mutations';
import type { RequestContext } from './client';

/**
 * The approval limit of the caller's Organization (`specs/225-cart-approval-limit/`):
 * up to what net value of goods its members' carts need no approval. Both calls are
 * the API's to refuse without `carts.approve`.
 */
const PATH = '/api/v1/organization/cart-approval-limit';

export async function getCartApprovalLimit(sessionCookie: string, ctx: RequestContext): Promise<CartApprovalLimit | null> {
  return (await apiGetAuthed<CartApprovalLimitView>({ path: PATH, sessionCookie, ctx })).limit;
}

/** Sets the limit, or removes it with `null`. */
export async function setCartApprovalLimit(
  sessionCookie: string,
  ctx: RequestContext,
  limit: CartApprovalLimit | null,
): Promise<void> {
  await apiMutate({ method: 'PUT', path: PATH, body: { limit }, sessionCookie, ctx });
}
