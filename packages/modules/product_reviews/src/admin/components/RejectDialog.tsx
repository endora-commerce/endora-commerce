import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { ProductReviewRejectionReason } from '@endora-commerce/contracts';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, Button, FormField, Select, Textarea } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { rejectionReasonLabels } from '../lib/labels.js';

export interface RejectDecision {
  readonly reason: ProductReviewRejectionReason;
  readonly internalNote?: string;
}

/**
 * The reason a review is rejected for (FR-021, FR-094): one of the closed set, none of them about the
 * rating, and an internal note, required with *Other*. `count` is the number of selected reviews of a
 * bulk rejection; absent, it rejects the one review open.
 */
export function RejectDialog({
  count,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  readonly count?: number;
  readonly busy: boolean;
  readonly error: ReactNode;
  readonly onCancel: () => void;
  readonly onSubmit: (decision: RejectDecision) => void;
}): ReactNode {
  const t = useTranslation('product_reviews');
  const core = useTranslation('core');
  const formId = useId();
  const [reason, setReason] = useState<ProductReviewRejectionReason | ''>('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);

  const reasonError = tried && reason === '' ? t('reject.reasonRequired') : undefined;
  const noteError = tried && reason === 'other' && note.trim() === '' ? t('reject.noteRequired') : undefined;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setTried(true);
    if (reason === '' || (reason === 'other' && note.trim() === '')) return;
    onSubmit({ reason, ...(note.trim() === '' ? {} : { internalNote: note.trim() }) });
  };

  return (
    <ModalDialog
      title={count === undefined ? t('reject.title') : t('reject.titleBulk', { count })}
      onClose={onCancel}
      dismissOnScrim={false}
      busy={busy}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            {core('common.action.cancel')}
          </Button>
          <Button type="submit" form={formId} variant="destructive" disabled={busy}>
            {t('reject.submit')}
          </Button>
        </>
      }
    >
      <form id={formId} noValidate onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('reject.warning')}</p>
        <FormField label={t('reject.reason')} required error={reasonError}>
          <Select value={reason} onChange={(event): void => setReason(event.target.value as ProductReviewRejectionReason | '')}>
            <option value="">{t('reject.reasonPlaceholder')}</option>
            {rejectionReasonLabels.options(t).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label={t('reject.note')} hint={t('reject.noteHint')} required={reason === 'other'} error={noteError}>
          <Textarea value={note} maxLength={1000} rows={3} onChange={(event): void => setNote(event.target.value)} />
        </FormField>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </form>
    </ModalDialog>
  );
}
