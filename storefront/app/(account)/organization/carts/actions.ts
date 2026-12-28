'use server';

import {
  cartApprovalLimitOf,
  type CartApprovalLimitFormState,
} from '../../../../lib/account/cart-approval-limit';
import { setCartApprovalLimit } from '../../../../lib/api/cart-approval-limit';
import { StorefrontApiError } from '../../../../lib/api/client';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { getServerContext } from '../../../../lib/server-context';
import { getSessionCookie } from '../../../../lib/session';

/**
 * Saves the Organization's approval limit (`specs/225-cart-approval-limit/`). An
 * emptied amount removes it. A success lands on the page with `?limit=saved`; a
 * refusal answers as `useActionState` state, everything as typed. Whether the
 * member may set it is the API's to judge.
 */
export async function setCartApprovalLimitAction(
  _previous: CartApprovalLimitFormState,
  formData: FormData,
): Promise<CartApprovalLimitFormState> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const typed = { amount: textOf(formData, 'amount'), currency: textOf(formData, 'currency') };
  const limit = cartApprovalLimitOf(typed);
  if (limit === undefined) return { error: 'AMOUNT_INVALID', typed };
  const { ctx } = await getServerContext();
  try {
    await setCartApprovalLimit(session, ctx, limit);
  } catch (err) {
    const refused = err instanceof StorefrontApiError && err.code === 'ORGANIZATION_PERMISSION_REQUIRED';
    return { error: refused ? 'ORGANIZATION_PERMISSION_REQUIRED' : 'FAILED', typed };
  }
  return await localeRedirect('/organization/carts?limit=saved');
}

function textOf(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}
