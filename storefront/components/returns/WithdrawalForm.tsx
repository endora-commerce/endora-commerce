import type { ReactNode } from 'react';
import { BANK_ACCOUNT_NUMBER_INPUT_MAX, type WithdrawalAvailability } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { LocalizedForm, LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale, type MessageKey } from '../../lib/i18n/messages';
import { WITHDRAWAL_ERRORS_ID, isPastStatutoryPeriod, openLines, runningShopPeriod, withdrawalDate, withdrawalHref, type WithdrawalDraft } from '../../lib/returns/withdrawal';

type T = (key: MessageKey) => string;

const FIELD_ERRORS: Readonly<Record<string, MessageKey>> = {
  consumerName: 'account.withdraw.error.consumerName',
  confirmationEmail: 'account.withdraw.error.confirmationEmail',
  lines: 'account.withdraw.error.lines',
};
const FORM_ERRORS: Readonly<Record<string, MessageKey>> = {
  cancelled: 'account.withdraw.error.cancelled',
  too_many_lines: 'account.withdraw.error.tooManyLines',
  changed: 'account.withdraw.error.changed',
  customer_only: 'account.withdraw.error.customerOnly',
  refused: 'account.withdraw.error.refused',
};

/** Why the function is not offered, and where to go instead: never a bare refusal (issue #905). */
export function WithdrawalUnavailable({
  orderId,
  availability,
  locale,
  contact,
}: {
  orderId: string;
  availability: WithdrawalAvailability;
  locale: string;
  /** How to reach the shop, on an order the form is not for. */
  contact?: { readonly email: string; readonly phone: string };
}): ReactNode {
  const t = tForLocale(locale);
  const reason = availability.reason ?? 'nothing_to_withdraw';
  const until = availability.availableUntil;
  // Issue #905 — what is left is in a complaint the shop has not settled: only the shop can help.
  const complained = reason === 'nothing_to_withdraw' ? availability.lines.filter((line) => line.underComplaintQty) : [];
  return (
    <>
      <p role="note" className="b2b-auth__notice">
        {reason === 'period_ended' && until
          ? format(t('account.withdraw.unavailable.period_ended'), { date: withdrawalDate(until, locale, availability.timeZone) })
          : complained.length > 0
          ? format(t('account.withdraw.unavailable.complaint_open'), { products: complained.map((line) => line.name).join(', ') })
          : t(reason === 'period_ended' ? 'account.withdraw.unavailable.ended' : `account.withdraw.unavailable.${reason}`)}
      </p>
      {(reason === 'not_consumer' || reason === 'period_ended' || complained.length > 0) && (contact?.email || contact?.phone) ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1">
          {contact.email ? <a href={`mailto:${contact.email}`} className="b2b-account__link">{contact.email}</a> : null}
          {contact.phone ? <a href={`tel:${contact.phone.replace(/[^+\d]/g, '')}`} className="b2b-account__link">{contact.phone}</a> : null}
        </p>
      ) : null}
      <p className="flex flex-wrap gap-2">
        {reason === 'nothing_to_withdraw' ? (
          <LocalizedLink href="/returns" className="btn btn--outline">{t('account.withdraw.yourReturns')}</LocalizedLink>
        ) : reason === 'order_cancelled' ? null : (
          <LocalizedLink href={`/returns/new?orderId=${encodeURIComponent(orderId)}`} className="btn btn--outline">
            {t('account.withdraw.returnOrComplaint')}
          </LocalizedLink>
        )}
        <LocalizedLink href={`/orders/${orderId}`} className="btn btn--ghost">{t('account.withdraw.backToOrder')}</LocalizedLink>
      </p>
    </>
  );
}

/** How long there is: nothing while the period has not started but that it can be done already. */
function periodSentence(availability: WithdrawalAvailability, locale: string, t: T): string {
  if (availability.periodEndsAt === null) return t('account.withdraw.period.notStarted');
  const shopPeriod = runningShopPeriod(availability);
  const date = withdrawalDate(shopPeriod ?? availability.periodEndsAt, locale, availability.timeZone);
  if (shopPeriod) return format(t('account.withdraw.period.shop'), { date });
  return format(t(isPastStatutoryPeriod(availability) ? 'account.withdraw.period.grace' : 'account.withdraw.period.running'), { date });
}

/**
 * The withdrawal form (Directive 2011/83 art. 11a): who, from what, and where the receipt goes. A
 * Server Component whose post works without JavaScript; it files nothing, the review after it does.
 * No reason is asked. The account number and the consent are asked only when the payment may not go
 * back the way it came, are optional, and hold nothing back.
 */
export function WithdrawalForm({
  orderId,
  availability,
  draft,
  locale,
}: {
  orderId: string;
  availability: WithdrawalAvailability;
  draft: WithdrawalDraft | null;
  locale: string;
}): ReactNode {
  const t = tForLocale(locale);
  const open = openLines(availability);
  const closed = availability.lines.filter((line) => !open.includes(line));
  const complained = availability.lines.filter((line) => line.returnable && line.underComplaintQty);
  // The draft also keeps what only the review says (`rate_limited:N`): nothing to correct here.
  const errors = (draft?.errors ?? []).filter((code) => code in FIELD_ERRORS || code in FORM_ERRORS);
  const has = (field: string): boolean => errors.includes(field);
  const one = open.length === 1 && open[0]!.remainingReturnableQty === 1;
  const errorOf = (field: string): ReactNode =>
    has(field) ? <p id={`${field}-error`} className="text-[13px] text-bad">{t(FIELD_ERRORS[field]!)}</p> : null;
  const invalid = (field: string) => (has(field) ? { 'aria-invalid': true, 'aria-describedby': `${field}-error` } : {});
  const picked = new Map((draft?.lines ?? []).map((l) => [l.orderItemId, l.quantity]));

  return (
    <>
      <p>{format(t('account.withdraw.intro'), { number: availability.prefill.orderNumber })}</p>
      <p role="note" className="b2b-auth__notice">{periodSentence(availability, locale, t)}</p>
      {draft?.errors.includes('failed') ? (
        <p role="alert" className="b2b-auth__error mb-4">{t('account.withdraw.error.maybeSent')}</p>
      ) : null}
      {errors.length > 0 ? (
        <div id={WITHDRAWAL_ERRORS_ID} tabIndex={-1} role="alert" className="b2b-auth__error mb-4">
          <p className="font-semibold">{t('account.withdraw.error.heading')}</p>
          <ul>
            {errors.map((code) => (
              <li key={code}>
                {FIELD_ERRORS[code] ? <a href={`#${code}`}>{t(FIELD_ERRORS[code])}</a> : t(FORM_ERRORS[code]!)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <LocalizedForm method="post" action={`${withdrawalHref(orderId)}/submit`} noValidate className="b2b-auth__form">
        <fieldset id="lines" className="b2b-withdraw__scope" aria-describedby={has('lines') ? 'lines-error' : undefined}>
          <legend>{t('account.withdraw.what')}</legend>
          {one ? (
            <p>{open[0]!.name}</p>
          ) : (
            <>
              <label className="b2b-withdraw__choice">
                <input type="radio" name="scope" value="whole_order" defaultChecked={draft?.scope !== 'lines'} />
                {closed.length > 0 || complained.length > 0 ? t('account.withdraw.scope.allOpen') : t('account.withdraw.scope.wholeOrder')}
              </label>
              <label className="b2b-withdraw__choice">
                <input type="radio" name="scope" value="lines" defaultChecked={draft?.scope === 'lines'} />
                {t('account.withdraw.scope.lines')}
              </label>
              <ul className="b2b-withdraw__lines">
                {open.map((line) => (
                  <li key={line.orderItemId}>
                    <label className="b2b-withdraw__choice">
                      <input type="checkbox" name={`include_${line.orderItemId}`} defaultChecked={picked.has(line.orderItemId)} />
                      {line.name}
                    </label>
                    <span className="b2b-withdraw__qty">
                      <input
                        type="number"
                        name={`qty_${line.orderItemId}`}
                        min={1}
                        max={line.remainingReturnableQty}
                        defaultValue={picked.get(line.orderItemId) ?? line.remainingReturnableQty}
                        aria-label={`${t('account.common.quantity')}: ${line.name}`}
                      />
                      <span className="text-muted">{format(t('account.withdraw.ofCount'), { count: line.remainingReturnableQty.toLocaleString(locale) })}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {errorOf('lines')}
          {closed.length > 0 || complained.length > 0 ? (
            <div className="text-[13px] text-muted">
              <p>{t('account.withdraw.notOpen')}</p>
              <ul>
                {complained.map((line) => (
                  <li key={`complaint-${line.orderItemId}`}>
                    {line.name} — {format(t('account.withdraw.lineComplaint'), { count: line.underComplaintQty!.toLocaleString(locale) })}
                  </li>
                ))}
                {closed.filter((line) => !complained.includes(line)).map((line) => (
                  <li key={line.orderItemId}>
                    {line.name} — {t(!line.returnable ? 'account.withdraw.lineNotReturnable' : line.refundedQty ? 'account.withdraw.lineRefunded' : 'account.withdraw.lineReturned')}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend>{t('account.withdraw.who')}</legend>
          <div className="b2b-auth__field">
            <label htmlFor="consumerName">{t('account.withdraw.name')}</label>
            <input
              id="consumerName"
              name="consumerName"
              autoComplete="name"
              maxLength={200}
              required
              defaultValue={draft?.consumerName ?? availability.prefill.consumerName}
              {...invalid('consumerName')}
            />
            {errorOf('consumerName')}
          </div>
          <div className="b2b-auth__field">
            <label htmlFor="confirmationEmail">{t('account.withdraw.email')}</label>
            <input
              id="confirmationEmail"
              name="confirmationEmail"
              type="email"
              autoComplete="email"
              maxLength={320}
              required
              defaultValue={draft?.confirmationEmail ?? availability.prefill.confirmationEmail}
              {...invalid('confirmationEmail')}
            />
            {errorOf('confirmationEmail')}
          </div>
        </fieldset>

        {availability.refundDetails === 'none' ? null : (
          <fieldset>
            <legend>{t('account.withdraw.refund.heading')}</legend>
            <p className="text-[13px] text-fg-soft">
              {/* Issue #905 — with nothing paid, nothing says that money comes back; a transfer may still be on its way. */}
              {t(
                availability.nothingPaid
                  ? 'account.withdraw.refund.introNothingPaid'
                  : availability.refundDetails === 'account'
                  ? 'account.withdraw.refund.introAccount'
                  : 'account.withdraw.refund.introConsent',
              )}
            </p>
            <div className="b2b-auth__field">
              <label htmlFor="accountNumber">{t('account.withdraw.refund.account')}</label>
              <input
                id="accountNumber"
                name="accountNumber"
                autoComplete="off"
                maxLength={BANK_ACCOUNT_NUMBER_INPUT_MAX}
                defaultValue={draft?.accountNumber ?? ''}
              />
            </div>
            {availability.refundDetails === 'account_and_consent' ? (
              <label className="b2b-withdraw__choice">
                <input type="checkbox" name="transferConsent" defaultChecked={draft?.transferConsent ?? false} />
                {t('account.withdraw.refund.consent')}
              </label>
            ) : null}
          </fieldset>
        )}

        <p className="text-[13px] text-muted">{t('account.withdraw.nothingSentYet')}</p>
        <div className="b2b-stacked__actions">
          <button type="submit" className="btn btn--primary btn--lg">{t('account.withdraw.toReview')}</button>
          <LocalizedLink href={`/orders/${orderId}`} className="btn btn--ghost btn--lg">{t('account.common.cancel')}</LocalizedLink>
        </div>
      </LocalizedForm>
    </>
  );
}
