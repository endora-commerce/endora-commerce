import type { ReactNode } from 'react';
import type { RegistrantJoinRequestView } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { WithdrawJoinRequestButton } from './WithdrawJoinRequestButton';

/**
 * `specs/191-membership-join-requests/` (`contracts/storefront-api.md` §4;
 * FR-051, FR-052) — the account home's notice of the registrant's own request
 * to join a company: "Waiting to join {requestedName} (tax ID …)" — what the
 * registrant typed, never the company's stored name (SC-006) — its state, a
 * withdraw behind a confirmation while it is open, and the decided states for
 * the 30 days the API keeps answering them. Nothing without a request; a
 * failed read says so with a retry rather than hiding (ux-laws: error state).
 */
export function JoinRequestNotice({
  request,
  locale,
  withdrawAction,
}: {
  request: RegistrantJoinRequestView | null | 'unavailable';
  locale: string;
  withdrawAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  const t = tForLocale(locale);
  if (request === null) return null;
  if (request === 'unavailable') {
    return (
      <section className="b2b-account__notice mb-[16px]" aria-labelledby="join-request-heading">
        <h3 id="join-request-heading">{t('account.joinRequest.heading')}</h3>
        <p className="b2b-auth__error" role="alert">
          {t('account.joinRequest.unavailable')}{' '}
          <LocalizedLink href="/account" className="b2b-account__link">
            {t('account.joinRequest.retry')}
          </LocalizedLink>
        </p>
      </section>
    );
  }
  const subject = request.requestedName
    ? format(t('account.joinRequest.subjectNamed'), { name: request.requestedName, taxId: request.requestedTaxId })
    : format(t('account.joinRequest.subjectTaxId'), { taxId: request.requestedTaxId });
  const open = request.state === 'awaiting_email_confirmation' || request.state === 'pending';
  return (
    <section className="b2b-account__notice mb-[16px]" aria-labelledby="join-request-heading">
      <h3 id="join-request-heading">{t('account.joinRequest.heading')}</h3>
      <p className="m-0">{format(t(open ? 'account.joinRequest.waitingFor' : 'account.joinRequest.requestFor'), { subject })}</p>
      <p className="mt-1 mb-0 text-muted">{t(`account.joinRequest.state.${request.state}`)}</p>
      {request.state === 'rejected' && request.rejectionReason ? (
        <p className="mt-1 mb-0">{format(t('account.joinRequest.reason'), { reason: request.rejectionReason })}</p>
      ) : null}
      {open ? (
        <div className="mt-2">
          <WithdrawJoinRequestButton requestId={request.id} version={request.version} locale={locale} withdrawAction={withdrawAction} />
        </div>
      ) : null}
    </section>
  );
}
