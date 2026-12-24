import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import {
  ApiError,
  apiClient,
  SaveSessionProvider,
  useSaveSession,
  type SaveOutcomePart,
  type SavePart,
} from '@endora-commerce/admin-kit/lib';
import { AdminZone, type AdminZoneSettlement } from '@endora-commerce/admin-kit/zones';

export interface DeleteCustomerDialogProps {
  readonly customerId: string;
  readonly name: string;
  readonly email: string;
  /** Closed with nothing deleted. */
  readonly onCancel: () => void;
  /** Closed with the account deleted. */
  readonly onDeleted: () => void;
}

/** How long a confirm waits for the code of the contributed questions before it says they are missing. */
const QUESTIONS_WAIT_MS = 10_000;

/**
 * The question before a customer is deleted, and beside it what other modules ask to end with the
 * account (`customer.delete.choices`).
 *
 * The dialog is a save session of its own: the deletion is the host's blocking part, so a refused
 * deletion runs no choice, and every choice is written after it by the module that contributed it.
 * A choice that fails leaves the dialog open and says so; *Retry* then runs only what is left,
 * because the account is already deleted and the route refuses a second deletion.
 *
 * A contributed question is code that loads after the dialog opened. A confirm waits for it, and
 * where it does not arrive the dialog says so and deletes nothing until the operator confirms again.
 */
export function DeleteCustomerDialog(props: DeleteCustomerDialogProps): ReactNode {
  return (
    <SaveSessionProvider resetKey={props.customerId} hostModule="customers">
      <Dialog {...props} />
    </SaveSessionProvider>
  );
}

function Dialog({ customerId, name, email, onCancel, onDeleted }: DeleteCustomerDialogProps): ReactNode {
  const t = useTranslation('customers');
  const tCore = useTranslation('core');
  const session = useSaveSession();
  const [busy, setBusy] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [problems, setProblems] = useState<readonly SaveOutcomePart[]>([]);
  // The modules whose question did not load; `null` until the dialog has said it.
  const [missing, setMissing] = useState<readonly string[] | null>(null);
  const settlement = useRef<AdminZoneSettlement | null>(null);
  const waiting = useRef<((settled: AdminZoneSettlement) => void) | null>(null);
  const onSettled = useCallback((settled: AdminZoneSettlement): void => {
    settlement.current = settled;
    setMissing(settled.failed.length === 0 ? null : settled.failed);
    waiting.current?.(settled);
  }, []);
  const questionsSettled = (): Promise<AdminZoneSettlement | null> => {
    if (settlement.current !== null) return Promise.resolve(settlement.current);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), QUESTIONS_WAIT_MS);
      waiting.current = (settled): void => {
        clearTimeout(timer);
        resolve(settled);
      };
    });
  };
  const zoneProps = useMemo(() => ({ customerId, saveSession: session.handle }), [customerId, session.handle]);

  const deletion: SavePart = {
    id: 'customers:delete',
    label: t('detail.confirm.delete.part'),
    blocking: true,
    validate: () => Promise.resolve({ fields: {} }),
    save: async () => {
      try {
        await apiClient.delete(`/api/v1/admin/customers/${customerId}`);
      } catch (err) {
        throw err instanceof ApiError ? err : new Error(t('detail.actionError'));
      }
      setDeleted(true);
    },
  };

  const run = async (): Promise<void> => {
    setBusy(true);
    setProblems([]);
    if (!deleted && missing === null) {
      const settled = await questionsSettled();
      if (settled === null || settled.failed.length > 0) {
        setMissing(settled?.failed ?? []);
        setBusy(false);
        return;
      }
    }
    const outcome = await session.run(deleted ? null : deletion);
    setBusy(false);
    if (outcome.result === 'saved') onDeleted();
    else setProblems(outcome.parts.filter((part) => part.result === 'refused' || part.result === 'failed'));
  };

  const describe = (part: SaveOutcomePart): string => {
    const reason = part.message ?? t('detail.actionError');
    return deleted ? t('detail.confirm.delete.partial.failed', { label: part.label, reason }) : reason;
  };

  let missingText: string | null = null;
  if (missing !== null && !deleted) {
    missingText =
      missing.length === 0
        ? t('detail.confirm.delete.questionsLate')
        : t('detail.confirm.delete.questionsMissing', { modules: missing.join(', ') });
  }

  return (
    <ConfirmDialog
      title={deleted ? t('detail.confirm.delete.partial.title', { name }) : t('detail.confirm.delete.title', { name })}
      message={
        <div className="space-y-3">
          <p>
            {deleted
              ? t('detail.confirm.delete.partial.message')
              : t('detail.confirm.delete.message', { name, email })}
          </p>
          {/* Every choice is locked while it is being written; an answer that changes is judged anew. */}
          <fieldset disabled={busy} className="min-w-0 empty:hidden" onChange={(): void => setProblems([])}>
            <AdminZone name="customer.delete.choices" props={zoneProps} onSettled={onSettled} />
          </fieldset>
        </div>
      }
      confirmLabel={
        deleted
          ? tCore('common.action.retry')
          : t(missing === null ? 'detail.confirm.delete.action' : 'detail.confirm.delete.anyway')
      }
      {...(deleted ? { cancelLabel: tCore('common.action.close') } : {})}
      destructive={!deleted}
      busy={busy}
      error={
        problems.length > 0
          ? problems.map((part) => (
              <span key={part.id} className="block">
                {describe(part)}
              </span>
            ))
          : missingText
      }
      onConfirm={(): void => void run()}
      onCancel={deleted ? onDeleted : onCancel}
    />
  );
}
