import { useEffect, useState, type ReactNode } from 'react';
import type { AdminCustomerCommunicationConsentsResponse, CommunicationConsentProofKeeping } from '@endora-commerce/contracts';
import { ConfirmWithChoicesDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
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
  const { tPlural, t: translate } = useTranslationContext();
  // Issue #3998 — a module by the name the Modules screen shows, from its own bundle; its id only when
  // no bundle names it.
  const moduleName = (moduleId: string): string => {
    const label = translate(moduleId, 'module.name');
    return label === `${moduleId}.module.name` || label === '' ? moduleId : label;
  };
  const keeping = useConsentProofKeeping(customerId);
  const message = t('detail.confirm.delete.message', { name, email });
  return (
    <ConfirmWithChoicesDialog
      recordId={customerId}
      hostModule="customers"
      question={{
        title: t('detail.confirm.delete.title', { name }),
        message:
          keeping === null
            ? message
            : `${message} ${tPlural(
                'customers',
                keeping.addressKept ? 'detail.confirm.delete.consentProof.address' : 'detail.confirm.delete.consentProof.noAddress',
                keeping.years,
              )}`,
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
          : t('detail.confirm.delete.questionsMissing', { modules: modules.map(moduleName).join(', ') })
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

/**
 * Issue #3755 — how the record of the customer's e-mail consents is kept after the deletion, as
 * `customer_accounts` states it through this module's own route. `null` for a customer who never gave a
 * consent, from a backend that states nothing, and while or where it cannot be read: the dialog then names
 * no period rather than a wrong one.
 */
function useConsentProofKeeping(customerId: string): CommunicationConsentProofKeeping | null {
  const [keeping, setKeeping] = useState<CommunicationConsentProofKeeping | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() =>
        apiClient.get<AdminCustomerCommunicationConsentsResponse>(`/api/v1/admin/customers/${customerId}/communication-consents`),
      )
      .then((answer) => {
        if (live) setKeeping(answer.data.length > 0 ? (answer.proofKeeping ?? null) : null);
      })
      .catch(() => undefined);
    return (): void => {
      live = false;
    };
  }, [customerId]);
  return keeping;
}
