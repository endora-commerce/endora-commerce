import { formatDate } from '@endora-commerce/admin-kit/lib';
import { MS_PER_DAY, validityDeadlineDays } from './validity.js';

type Translate = (key: string, params?: Record<string, string | number>) => string;
/** The kit's `tPlural` bound to `quote_requests`. */
type TranslatePlural = (key: string, count: number, params?: Record<string, string | number>) => string;

/** Who the share reaches, as the confirm names them: a name, else the e-mail, else "the customer". */
export function shareCustomerName(
  t: Translate,
  customer: { firstName?: string | null; lastName?: string | null; email?: string | null } | null | undefined,
): string {
  const name = [customer?.firstName, customer?.lastName].filter((part) => part && part.trim() !== '').join(' ');
  if (name !== '') return name;
  if (customer?.email) return customer.email;
  return t('share.confirm.customerFallback');
}

/**
 * `specs/192-quote-request-draft-share/` — the question before a share, on the
 * detail screen and before *Create and share*. Sharing tells the customer and
 * cannot be undone (FR-025), so the question names who is told and the
 * validity the share writes — the date the customer is held to, counted from
 * the share (FR-032) — before the operator commits to it. Read with
 * `useTranslation('quote_requests')`, and its plural groups with the kit's
 * `tPlural` bound to the same scope.
 */
export function shareConfirmMessage(
  t: Translate,
  plural: TranslatePlural,
  input: { customer: string; days: number | null; now: Date; language: string },
): string {
  const days = validityDeadlineDays(input.days);
  const validity =
    days !== null
      ? plural('share.confirm.validityDays', days, {
          days,
          // The day the customer is held to; the time of day would be the second the operator pressed Yes.
          date: formatDate(new Date(input.now.getTime() + days * MS_PER_DAY).toISOString(), input.language),
        })
      : t('share.confirm.validityNone');
  return t('share.confirm.message', { customer: input.customer, validity });
}
