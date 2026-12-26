import { describe, expect, it } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';
import { orgCartErrorKey, orgCartFailureCode } from '../../lib/account/org-cart-approval';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3384 (5) — an approver had the cart open, the buyer changed it, and *Approve cart* said
 * that a decision had already been made. None was: changing a cart that awaits approval withdraws
 * it (`pending → not_required`), and the buyer has to submit it again. The refusal's
 * `details.approvalStatus` tells the two apart.
 */
function notPending(approvalStatus: string): StorefrontApiError {
  return new StorefrontApiError(422, 'CART_APPROVAL_NOT_PENDING', 'This cart is not awaiting approval.', undefined, {
    cartId: 'c1',
    approvalStatus,
  });
}

describe('approving a cart the buyer changed meanwhile', () => {
  it('reports a withdrawn submission, not a decision', () => {
    expect(orgCartFailureCode(notPending('not_required'))).toBe('CART_APPROVAL_WITHDRAWN');
  });

  it('keeps the decision for a cart that was approved or rejected', () => {
    expect(orgCartFailureCode(notPending('approved'))).toBe('CART_APPROVAL_NOT_PENDING');
    expect(orgCartFailureCode(notPending('rejected_by_org_admin'))).toBe('CART_APPROVAL_NOT_PENDING');
  });

  it.each([
    ['en-US', 'The buyer changed this cart after sending it for approval. It will be back here once they send it again.'],
    ['pl-PL', 'Kupujący zmienił ten koszyk po wysłaniu go do akceptacji. Wróci tutaj, gdy wyśle go ponownie.'],
  ])('says so in %s', (locale, said) => {
    const key = orgCartErrorKey('CART_APPROVAL_WITHDRAWN');
    expect(key).not.toBeNull();
    expect(tForLocale(locale)(key!)).toBe(said);
  });
});
