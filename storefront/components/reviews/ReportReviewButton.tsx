'use client';

import { startTransition, useActionState, useEffect, useId, useRef, type FormEvent, type ReactNode } from 'react';
import { PRODUCT_REVIEW_REPORT_REASONS } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { REVIEW_ERRORS, type ReportReviewState } from '../../lib/reviews/review-form-state';

const IDLE: ReportReviewState = { kind: 'idle' };

/**
 * *Report* under a review (`specs/215-product-reviews/` US5): a disclosure with one question. It
 * works without JavaScript; the status region is mounted empty, so what arrives in it is announced.
 */
export function ReportReviewButton({
  reviewId,
  author,
  locale,
  action,
}: {
  reviewId: string;
  author: string;
  locale: string;
  action: (state: ReportReviewState, formData: FormData) => Promise<ReportReviewState>;
}): ReactNode {
  const t = useTranslator(locale);
  const selectId = useId();
  const [state, formAction, pending] = useActionState(action, IDLE);
  const regionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.kind !== 'idle') regionRef.current?.focus();
  }, [state]);

  // Dispatched from here, not by the `action` prop, which would reset the chosen reason.
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };
  const errorKey = state.kind === 'refused' ? REVIEW_ERRORS.errorKey(state.error) : null;

  return (
    <details className="text-[13px]">
      <summary
        aria-label={format(t('reviews.report.openNamed'), { author })}
        className="inline-flex min-h-touch cursor-pointer items-center text-muted underline underline-offset-2"
      >
        {t('reviews.report.open')}
      </summary>
      <div className="grid max-w-[360px] gap-2">
        <div ref={regionRef} role="status" tabIndex={-1} className={`focus:outline-none ${errorKey ? 'text-bad' : 'text-ok'}`}>
          {errorKey ? t(errorKey) : state.kind === 'sent' ? t('reviews.report.sent') : ''}
        </div>
        {state.kind === 'sent' ? null : (
          <form action={formAction} onSubmit={onSubmit} className="grid justify-items-start gap-2">
            <input type="hidden" name="reviewId" value={reviewId} />
            <label htmlFor={selectId}>{t('reviews.report.reason')}</label>
            <select
              id={selectId}
              name="reason"
              required
              defaultValue=""
              className="min-h-touch w-full rounded-sm border border-line-strong bg-surface px-2 text-[14px] text-fg"
            >
              <option value="">{t('reviews.report.choose')}</option>
              {PRODUCT_REVIEW_REPORT_REASONS.map((reason) => (
                <option key={reason} value={reason}>
                  {t(`reviews.report.reasons.${reason}`)}
                </option>
              ))}
            </select>
            <button type="submit" className="btn btn--outline btn--sm min-h-touch" aria-disabled={pending || undefined} aria-busy={pending || undefined}>
              {pending ? t('reviews.report.sending') : t('reviews.report.send')}
            </button>
          </form>
        )}
      </div>
    </details>
  );
}
