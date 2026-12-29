import { compareDecimals, type CartApprovalLimit as CartApprovalLimitValue } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { CartApprovalLimit } from '../entities/cart-approval-limit.entity.js';

/** Who sets a limit: a member of the Organization who approves its carts, or an operator. */
export type CartApprovalLimitSetter =
  | { readonly customerAccountId: string }
  | { readonly adminUserId: string };

/**
 * `cart.approval_limit_set` — an Organization's approval limit, set or taken away
 * (`limit: null`). The last change wins; two at once take turns on a lock of the
 * Organization, because there may be no row to lock. A limit set to what it is
 * records nothing.
 *
 * The audit entry says whether there was a limit before and after and which of its
 * two fields changed, never the amount (`specs/conventions/audit-state.md` §2).
 */
export function makeCartApprovalLimitSetCommand(input: {
  readonly organizationId: string;
  readonly limit: CartApprovalLimitValue | null;
  readonly by: CartApprovalLimitSetter;
}): Command<CartApprovalLimit | null> {
  const { organizationId, limit } = input;
  return {
    action: 'cart.approval_limit_set',
    objectType: 'organization',
    objectId: organizationId,
    async run({ em }) {
      await em.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [
        `cart_approval_limit:${organizationId}`,
      ]);
      const row = await em.findOne(CartApprovalLimit, { organizationId });
      const changedFields = [
        ...(row && limit && compareDecimals(row.amount, limit.amount) === 0 ? [] : ['amount']),
        ...(row && limit && row.currency === limit.currency ? [] : ['currency']),
      ];
      if ((!row && !limit) || changedFields.length === 0) return { result: row, skipAudit: true };

      const setBy = {
        setByCustomerAccountId: 'customerAccountId' in input.by ? input.by.customerAccountId : null,
        setByAdminUserId: 'adminUserId' in input.by ? input.by.adminUserId : null,
      };
      let stored: CartApprovalLimit | null = null;
      if (!limit) {
        em.remove(row!);
      } else {
        const values = { amount: limit.amount.toFixed(2), currency: limit.currency, ...setBy };
        stored = row ? em.assign(row, values) : em.create(CartApprovalLimit, { organizationId, ...values });
        em.persist(stored);
      }
      await em.flush();
      return {
        result: stored,
        before: { isSet: row !== null },
        after: { isSet: stored !== null, changedFields },
      };
    },
  };
}
