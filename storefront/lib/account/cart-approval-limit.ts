import { cartApprovalLimitSchema, type CartApprovalLimit } from '@endora-commerce/contracts';
import type { MessageKey } from '../i18n/messages';

/**
 * The approval-limit form of `/organization/carts` (`specs/225-cart-approval-limit/`):
 * its `useActionState` state, and a posted form read into the limit it names.
 */
export interface CartApprovalLimitFormState {
  /** The refusal, or `null` before any. */
  error: keyof typeof ERROR_KEYS | null;
  /** What was typed; `null` before a refusal, when the form shows the stored limit. */
  typed: { amount: string; currency: string } | null;
}

export const IDLE_CART_APPROVAL_LIMIT: CartApprovalLimitFormState = { error: null, typed: null };

const ERROR_KEYS = {
  AMOUNT_INVALID: 'account.orgCarts.limit.error.AMOUNT_INVALID',
  ORGANIZATION_PERMISSION_REQUIRED: 'account.orgCarts.limit.error.ORGANIZATION_PERMISSION_REQUIRED',
  FAILED: 'account.orgCarts.limit.error.FAILED',
} as const satisfies Record<string, MessageKey>;

export function cartApprovalLimitErrorKey(error: CartApprovalLimitFormState['error']): MessageKey | null {
  return error ? ERROR_KEYS[error] : null;
}

/** The limit the form names, `null` for an emptied amount, or `undefined` when the amount is not one. */
export function cartApprovalLimitOf(typed: { amount: string; currency: string }): CartApprovalLimit | null | undefined {
  const amount = typed.amount.replace(/\s/g, '').replace(',', '.');
  if (amount === '') return null;
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) return undefined;
  const parsed = cartApprovalLimitSchema.safeParse({ amount: Number(amount), currency: typed.currency });
  return parsed.success ? parsed.data : undefined;
}
