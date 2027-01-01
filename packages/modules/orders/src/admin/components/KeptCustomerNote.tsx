import { useState, type FormEvent, type ReactNode } from 'react';
import type { KeptCustomerNoteReadReason, KeptCustomerNoteReadResponse } from '@endora-commerce/contracts';
import { ApiError, apiClient, defineEnumLabels, formatDate, useAuth } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, FormField, Select } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

const reasonLabels = defineEnumLabels<KeptCustomerNoteReadReason>({
  customer_request: 'keptNote.reason.customerRequest',
  complaint: 'keptNote.reason.complaint',
  authority_request: 'keptNote.reason.authorityRequest',
  legal_claim: 'keptNote.reason.legalClaim',
});

/**
 * A customer's note that was put away with the anonymisation of their account (issue #3938). It is shown only
 * after a reason, and the reading is recorded. The text stays in this component and goes with it.
 */
export function KeptCustomerNote({ orderId, putAwayAt }: { orderId: string; putAwayAt: string }): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const [reason, setReason] = useState<KeptCustomerNoteReadReason | ''>('');
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);

  const read = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setMissing(reason === '');
    if (reason === '') return;
    setBusy(true);
    setError(null);
    try {
      const answer = await apiClient.post<KeptCustomerNoteReadResponse>(
        `/api/v1/admin/orders/${orderId}/kept-customer-note/read`,
        { reason },
      );
      setNote(answer.data.customerNote);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.envelope.error.message : t('keptNote.error'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {t('keptNote.putAway', { date: formatDate(putAwayAt, language) })}{' '}
        {t(hasPermission('order_customer_notes:read') ? 'keptNote.recorded' : 'keptNote.noPermission')}
      </p>
      <div role="status">{note !== null ? <p className="whitespace-pre-wrap text-sm">{note}</p> : null}</div>
      {error ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {note === null && hasPermission('order_customer_notes:read') ? (
        <form className="flex flex-wrap items-end gap-3" noValidate onSubmit={(event) => void read(event)}>
          <FormField
            label={t('keptNote.reason.label')}
            required
            error={missing ? t('keptNote.reason.required') : undefined}
          >
            <Select
              value={reason}
              onChange={(event) => {
                setReason(event.target.value as KeptCustomerNoteReadReason | '');
                setMissing(false);
              }}
            >
              <option value="">{t('keptNote.reason.choose')}</option>
              {reasonLabels.options(t).map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </FormField>
          <Button type="submit" variant="outline" disabled={busy} aria-busy={busy}>
            {t('keptNote.show')}
          </Button>
        </form>
      ) : null}
    </div>
  );
}
