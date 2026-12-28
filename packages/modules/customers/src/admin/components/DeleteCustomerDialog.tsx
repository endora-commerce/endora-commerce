import type { ReactNode } from 'react';
import { ConfirmWithChoicesDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { apiClient } from '@endora-commerce/admin-kit/lib';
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
 * account (`customer.delete.choices`). {@link ConfirmWithChoicesDialog} writes the choices after the
 * deletion and says what is left where one fails: the route refuses a second deletion.
 */
export function DeleteCustomerDialog({
  customerId,
  name,
  email,
  onCancel,
  onDeleted,
}: DeleteCustomerDialogProps): ReactNode {
  const t = useTranslation('customers');
  return (
    <ConfirmWithChoicesDialog
      recordId={customerId}
      hostModule="customers"
      question={{
        title: t('detail.confirm.delete.title', { name }),
        message: t('detail.confirm.delete.message', { name, email }),
        confirmLabel: t('detail.confirm.delete.action'),
        confirmAnywayLabel: t('detail.confirm.delete.anyway'),
      }}
      partial={{
        title: t('detail.confirm.delete.partial.title', { name }),
        message: t('detail.confirm.delete.partial.message'),
        failed: (label, reason) => t('detail.confirm.delete.partial.failed', { label, reason }),
      }}
      questionsMissing={(modules) =>
        modules === null
          ? t('detail.confirm.delete.questionsLate')
          : t('detail.confirm.delete.questionsMissing', { modules: modules.join(', ') })
      }
      actionLabel={t('detail.confirm.delete.part')}
      action={() => apiClient.delete(`/api/v1/admin/customers/${customerId}`).then(() => undefined)}
      actionFailed={t('detail.actionError')}
      choices={({ saveSession, onSettled }) => (
        <AdminZone name="customer.delete.choices" props={{ customerId, saveSession }} onSettled={onSettled} />
      )}
      onCancel={onCancel}
      onDone={onDeleted}
    />
  );
}
