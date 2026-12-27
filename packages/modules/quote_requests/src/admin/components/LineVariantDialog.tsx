import { useEffect, useId, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { ApiError, apiClient, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { Button, Input, Label, Select } from '@endora-commerce/admin-kit/ui';
import {
  QUOTE_VALIDITY_DAYS_MAX,
  type AdminQuoteRequestCreateDefaults,
  type QuoteLineVariantOption,
} from '@endora-commerce/contracts';
import { MS_PER_DAY, deadlineForDays, parseValidityDays, rfqValidity, validityDeadlineDays } from '../validity.js';

/** A date this near is proposed anew: the customer still has to read the message and order. */
const NEAR_DAYS = 7;
/** Proposed when the store has no default validity. */
const FALLBACK_DAYS = 14;

type Options = 'loading' | 'failed' | readonly QuoteLineVariantOption[];

/**
 * Issue #3558 — sets the variant of a quote line that has none (or whose variant was deleted). Not a
 * revision: the price, the quantity and the customer's acceptance stay. A quote with a date may get a
 * later one with it, proposed when the date has passed or is near, because the customer waited for us.
 */
export function LineVariantDialog(props: {
  quoteRequestId: string;
  version: number;
  /** The quote's validity date; `null` = none, and none can be set here. */
  expiresAt: string | null;
  line: { id: string; productName: string };
  onClose: () => void;
  onSaved: () => void;
}): ReactNode {
  const { quoteRequestId, version, expiresAt, line, onClose, onSaved } = props;
  const t = useTranslation('quote_requests');
  const { language } = useTranslationContext();
  const fieldId = useId();
  const [options, setOptions] = useState<Options>('loading');
  const [variantId, setVariantId] = useState('');
  const [days, setDays] = useState('');
  const [now] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/v1/admin/quote-requests/${quoteRequestId}/items/${line.id}`;

  useEffect(() => {
    let current = true;
    apiClient.get<{ data: QuoteLineVariantOption[] }>(`${path}/variants`).then(
      (answer) => {
        if (current) setOptions(answer.data);
      },
      () => {
        if (current) setOptions('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [path]);

  useEffect(() => {
    if (expiresAt === null || new Date(expiresAt).getTime() - now.getTime() > NEAR_DAYS * MS_PER_DAY) return;
    let current = true;
    const propose = (stored: number | null): void => {
      // Never over what the operator typed, and never a date that is not later than the present one.
      const proposed = Math.max(validityDeadlineDays(stored) ?? FALLBACK_DAYS, NEAR_DAYS + 1);
      if (current) setDays((typed) => (typed === '' ? String(proposed) : typed));
    };
    apiClient.get<{ data: AdminQuoteRequestCreateDefaults }>('/api/v1/admin/quote-requests/create-defaults').then(
      (answer) => propose(answer.data.validityDays),
      () => propose(null),
    );
    return () => {
      current = false;
    };
  }, [expiresAt, now]);

  const typedDays = parseValidityDays(days);
  const nextDate = deadlineForDays(days, now);
  const daysError =
    expiresAt === null || typedDays.kind === 'blank'
      ? null
      : nextDate === null
        ? t('lineVariant.dialog.days.invalid', { max: QUOTE_VALIDITY_DAYS_MAX })
        : nextDate.getTime() <= new Date(expiresAt).getTime()
          ? t('lineVariant.dialog.days.notLater', { date: formatDateTime(expiresAt, language) })
          : null;
  const daysHint =
    expiresAt === null
      ? ''
      : nextDate !== null
        ? t('lineVariant.dialog.days.next', { date: formatDateTime(nextDate.toISOString(), language) })
        : t(
            rfqValidity(expiresAt, now).kind === 'lapsed'
              ? 'lineVariant.dialog.days.lapsed'
              : 'lineVariant.dialog.days.current',
            { date: formatDateTime(expiresAt, language) },
          );

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const extension = expiresAt !== null && typedDays.kind === 'days' ? { expiresInDays: typedDays.days } : {};
      await apiClient.put(`${path}/variant`, { variantId, ...extension }, { headers: { 'If-Match': `"${version}"` } });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.envelope.error.message : t('lineVariant.dialog.error'));
      setBusy(false);
    }
  };

  const loaded = typeof options === 'string' ? null : options;
  return (
    <ModalDialog
      title={t('lineVariant.dialog.title', { product: line.productName })}
      onClose={onClose}
      busy={busy}
      dismissOnScrim={false}
      widthClassName="max-w-md"
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t('lineVariant.dialog.cancel')}
          </Button>
          <Button onClick={(): void => void save()} disabled={busy || variantId === '' || daysError !== null} aria-busy={busy || undefined}>
            {busy ? <Loader2 aria-hidden="true" className="motion-safe:animate-spin" /> : null}
            {t('lineVariant.dialog.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {/* Mounted before it has text, so the read and its outcome are announced. */}
        <p role="status" className="text-sm text-muted-foreground empty:hidden">
          {options === 'loading' ? t('lineVariant.dialog.loading') : null}
          {loaded?.length === 0 ? t('lineVariant.dialog.none') : null}
        </p>
        {loaded !== null && loaded.length > 0 ? (
          <>
            <Label htmlFor={fieldId}>{t('lineVariant.dialog.label')}</Label>
            <Select
              id={fieldId}
              value={variantId}
              disabled={busy}
              onChange={(event): void => setVariantId(event.target.value)}
            >
              <option value="">{t('lineVariant.dialog.choose')}</option>
              {loaded.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label === option.sku
                    ? option.sku
                    : t('lineVariant.dialog.option', { label: option.label, sku: option.sku })}
                </option>
              ))}
            </Select>
            {expiresAt !== null ? (
              <div className="space-y-2 pt-2">
                <Label htmlFor={`${fieldId}-days`}>{t('lineVariant.dialog.days')}</Label>
                <Input
                  id={`${fieldId}-days`}
                  inputMode="numeric"
                  value={days}
                  disabled={busy}
                  aria-invalid={daysError !== null || undefined}
                  aria-describedby={`${fieldId}-days-hint`}
                  onChange={(event): void => setDays(event.target.value)}
                />
                <p
                  id={`${fieldId}-days-hint`}
                  aria-live="polite"
                  className={daysError !== null ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
                >
                  {daysError ?? daysHint}
                </p>
              </div>
            ) : null}
          </>
        ) : null}
        <p role="alert" className="text-sm text-destructive empty:hidden">
          {options === 'failed' ? t('lineVariant.dialog.loadError') : error}
        </p>
      </div>
    </ModalDialog>
  );
}
