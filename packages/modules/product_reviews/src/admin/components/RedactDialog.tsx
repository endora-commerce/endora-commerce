import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { ProductReviewAdminRow, ProductReviewRedactInput, ProductReviewRedactionReason } from '@endora-commerce/contracts';
import { ConfirmDialog, ModalDialog } from '@endora-commerce/admin-kit/components';
import { Alert, AlertDescription, Button, FormField, Input, Select, Textarea } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { redactionReasonLabels } from '../lib/labels.js';

/** What a redaction sends, without the version: the drawer adds the one it read. */
export type RedactChange = Omit<ProductReviewRedactInput, 'expectedVersion'>;

/**
 * *Edit text* — a redaction (FR-027): the title, the text and the display name, prefilled, a reason
 * (*Personal data*, *Offensive*, *Other* with a note) and no rating field: the shop never changes a
 * rating. Only the fields the operator changed are sent, and only after a confirmation that the original
 * is not kept anywhere (research R-15).
 */
export function RedactDialog({
  review,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  readonly review: Pick<ProductReviewAdminRow, 'title' | 'body' | 'displayName'>;
  readonly busy: boolean;
  readonly error: ReactNode;
  readonly onCancel: () => void;
  readonly onSubmit: (change: RedactChange) => void;
}): ReactNode {
  const t = useTranslation('product_reviews');
  const core = useTranslation('core');
  const formId = useId();
  const [title, setTitle] = useState(review.title ?? '');
  const [body, setBody] = useState(review.body ?? '');
  const [displayName, setDisplayName] = useState(review.displayName ?? '');
  const [reason, setReason] = useState<ProductReviewRedactionReason | ''>('');
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const [confirming, setConfirming] = useState<RedactChange | null>(null);

  const changed = (value: string, original: string | null): string | null | undefined =>
    value.trim() === (original ?? '').trim() ? undefined : value.trim() === '' ? null : value.trim();
  const changes = {
    title: changed(title, review.title),
    body: changed(body, review.body),
    displayName: changed(displayName, review.displayName),
  };
  const nothingChanged = changes.title === undefined && changes.body === undefined && changes.displayName === undefined;
  const reasonError = tried && reason === '' ? t('redact.reasonRequired') : undefined;
  const noteError = tried && reason === 'other' && note.trim() === '' ? t('redact.noteRequired') : undefined;

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setTried(true);
    if (nothingChanged || reason === '' || (reason === 'other' && note.trim() === '')) return;
    setConfirming({
      reason,
      ...(note.trim() === '' ? {} : { internalNote: note.trim() }),
      ...(changes.title === undefined ? {} : { title: changes.title }),
      ...(changes.body === undefined ? {} : { body: changes.body }),
      ...(changes.displayName === undefined ? {} : { displayName: changes.displayName }),
    });
  };

  return (
    <>
      <ModalDialog
        title={t('redact.title')}
        onClose={onCancel}
        dismissOnScrim={false}
        busy={busy}
        widthClassName="max-w-2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
              {core('common.action.cancel')}
            </Button>
            <Button type="submit" form={formId} disabled={busy}>
              {t('redact.submit')}
            </Button>
          </>
        }
      >
        <form id={formId} noValidate onSubmit={submit} className="space-y-4">
          <p className="text-sm text-muted-foreground">{t('redact.intro')}</p>
          <p className="text-sm text-muted-foreground">{t('redact.ratingFixed')}</p>
          <FormField label={t('redact.titleField')}>
            <Input value={title} maxLength={120} onChange={(event): void => setTitle(event.target.value)} />
          </FormField>
          <FormField label={t('redact.body')}>
            <Textarea value={body} maxLength={5000} rows={6} onChange={(event): void => setBody(event.target.value)} />
          </FormField>
          <FormField label={t('redact.displayName')} hint={t('redact.displayNameHint')}>
            <Input value={displayName} maxLength={60} onChange={(event): void => setDisplayName(event.target.value)} />
          </FormField>
          <FormField label={t('redact.reason')} required error={reasonError}>
            <Select value={reason} onChange={(event): void => setReason(event.target.value as ProductReviewRedactionReason | '')}>
              <option value="">{t('redact.reasonPlaceholder')}</option>
              {redactionReasonLabels.options(t).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label={t('redact.note')} required={reason === 'other'} error={noteError}>
            <Textarea value={note} maxLength={1000} rows={2} onChange={(event): void => setNote(event.target.value)} />
          </FormField>
          {tried && nothingChanged ? (
            <Alert variant="destructive">
              <AlertDescription>{t('redact.unchanged')}</AlertDescription>
            </Alert>
          ) : null}
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </form>
      </ModalDialog>
      {confirming ? (
        <ConfirmDialog
          title={t('redact.confirmTitle')}
          message={t('redact.confirmMessage')}
          confirmLabel={t('redact.submit')}
          destructive
          busy={busy}
          layer="overlay"
          onCancel={(): void => setConfirming(null)}
          onConfirm={(): void => {
            const change = confirming;
            setConfirming(null);
            onSubmit(change);
          }}
        />
      ) : null}
    </>
  );
}
