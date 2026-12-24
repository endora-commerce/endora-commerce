import { useMemo, useState, type ReactNode } from 'react';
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
import { AdminZone } from '@endora-commerce/admin-kit/zones';

export interface DeleteCustomerDialogProps {
  readonly customerId: string;
  readonly name: string;
  readonly email: string;
  /** Closed with nothing deleted. */
  readonly onCancel: () => void;
  /** Closed with the account deleted. */
  readonly onDeleted: () => void;
}

/**
 * The question before a customer is deleted, and beside it what other modules ask to end with the
 * account (`customer.delete.choices`).
 *
 * The dialog is a save session of its own: the deletion is the host's blocking part, so a refused
 * deletion runs no choice, and every choice is written after it by the module that contributed it.
 * A choice that fails leaves the dialog open and says so; *Retry* then runs only what is left,
 * because the account is already deleted and the route refuses a second deletion.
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
    const outcome = await session.run(deleted ? null : deletion);
    setBusy(false);
    if (outcome.result === 'saved') onDeleted();
    else setProblems(outcome.parts.filter((part) => part.result === 'refused' || part.result === 'failed'));
  };

  const describe = (part: SaveOutcomePart): string => {
    const reason = part.message ?? t('detail.actionError');
    return deleted ? t('detail.confirm.delete.partial.failed', { label: part.label, reason }) : reason;
  };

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
          <div className="empty:hidden">
            <AdminZone name="customer.delete.choices" props={zoneProps} />
          </div>
        </div>
      }
      confirmLabel={deleted ? tCore('common.action.retry') : t('detail.confirm.delete.action')}
      {...(deleted ? { cancelLabel: tCore('common.action.close') } : {})}
      destructive={!deleted}
      busy={busy}
      error={
        problems.length === 0
          ? null
          : problems.map((part) => (
              <span key={part.id} className="block">
                {describe(part)}
              </span>
            ))
      }
      onConfirm={(): void => void run()}
      onCancel={deleted ? onDeleted : onCancel}
    />
  );
}
