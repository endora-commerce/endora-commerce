import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { ApiError, useAuth, useSaveParticipant, type SaveParticipantHandlers } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { returnsClient } from '../api/returns-client.js';

/** Whether the answer was still to come when the operator confirmed. Nothing is ever written. */
interface Unread {
  readonly unread: boolean;
}

type Read = { readonly phase: 'loading' } | { readonly phase: 'none' } | { readonly phase: 'failed' } | { readonly phase: 'owed' };

const READ: Unread = { unread: false };
const UNREAD: Unread = { unread: true };

async function readOwed(customerAccountId: string): Promise<Read> {
  try {
    const { count } = await returnsClient.refundAccountsKept(customerAccountId);
    return count > 0 ? { phase: 'owed' } : { phase: 'none' };
  } catch (err) {
    // Switched off since the dialog opened: there is nothing to say.
    if (err instanceof ApiError && err.envelope.error.code === 'MODULE_DISABLED') return { phase: 'none' };
    return { phase: 'failed' };
  }
}

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — `returns`' word in the dialog that deletes a customer
 * (`customer.delete.choices`): when a refund is still owed to them, the operator tells the customer
 * that its account number stays until 30 days after it is paid out.
 *
 * Issue #905 — it fails as the newsletter's question beside it does. A read that failed says so and
 * holds nothing back. An operator who confirms before the answer is back waits for it, and is told
 * what it said — the note, or that it could not be read — before the account goes on a second confirm.
 * For that the panel joins the dialog's save session while it reads, and writes nothing.
 */
export function CustomerDeleteRefundAccount({ customerId, saveSession }: AdminZoneProps<'customer.delete.choices'>): ReactNode {
  const t = useTranslation('returns');
  const canRead = useAuth().hasPermission('returns:read');
  const [read, setRead] = useState<Read>({ phase: 'loading' });
  const shown = useRef<Read['phase']>('loading');
  shown.current = read.phase;
  const pending = useRef<Promise<Read> | null>(null);

  const handlers = useMemo<SaveParticipantHandlers<Unread>>(
    () => ({
      changeCount: (draft) => Number(draft.unread),
      validate: async () => {
        const seen = shown.current;
        const answer = await pending.current;
        if (seen !== 'loading' || answer === null || answer.phase === 'none') return { fields: {} };
        return {
          fields: {},
          message: answer.phase === 'owed' ? t('customerDelete.refundAccountFound') : t('customerDelete.refundAccountReadFailed'),
        };
      },
      save: async (draft) => draft,
    }),
    [t],
  );
  const { setDraft } = useSaveParticipant(
    saveSession,
    { key: 'refund-account-kept', label: t('customerDelete.refundAccountPart'), writable: canRead, loaded: READ },
    handlers,
  );

  const setUnread = useRef(setDraft);
  setUnread.current = setDraft;
  useEffect(() => {
    if (!canRead) return undefined;
    let alive = true;
    const request = readOwed(customerId);
    pending.current = request;
    setRead({ phase: 'loading' });
    setUnread.current(UNREAD);
    void request.then((answer) => {
      if (!alive) return;
      setUnread.current(READ);
      setRead(answer);
    });
    return (): void => {
      alive = false;
    };
  }, [customerId, canRead]);

  if (read.phase === 'failed') return <p role="alert">{t('customerDelete.refundAccountReadFailed')}</p>;
  if (read.phase !== 'owed') return null;
  return (
    <Alert>
      <AlertDescription>{t('customerDelete.refundAccountKept')}</AlertDescription>
    </Alert>
  );
}

/** The default export the zone declaration's dynamic-import factory resolves. */
export default CustomerDeleteRefundAccount;
