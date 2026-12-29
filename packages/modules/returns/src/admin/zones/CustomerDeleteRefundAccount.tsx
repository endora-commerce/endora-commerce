import { useEffect, useState, type ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { returnsClient } from '../api/returns-client.js';

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — `returns`' word in the dialog that deletes a customer
 * (`customer.delete.choices`): when a refund is still owed to them, the operator tells the customer
 * that its account number stays until 30 days after it is paid out. Nothing is asked and nothing is
 * staged, so the panel joins no save session. It says nothing while it reads, when nothing is owed,
 * and when it cannot read: the deletion does not depend on it.
 */
export function CustomerDeleteRefundAccount({ customerId }: AdminZoneProps<'customer.delete.choices'>): ReactNode {
  const t = useTranslation('returns');
  const [owed, setOwed] = useState(false);
  useEffect(() => {
    let alive = true;
    setOwed(false);
    returnsClient
      .refundAccountsKept(customerId)
      .then(({ count }) => {
        if (alive) setOwed(count > 0);
      })
      .catch(() => undefined);
    return (): void => {
      alive = false;
    };
  }, [customerId]);
  if (!owed) return null;
  return (
    <Alert>
      <AlertDescription>{t('customerDelete.refundAccountKept')}</AlertDescription>
    </Alert>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default CustomerDeleteRefundAccount;
