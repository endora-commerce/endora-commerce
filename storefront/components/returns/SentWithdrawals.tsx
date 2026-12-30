import type { ReactNode } from 'react';
import type { WithdrawalAvailability } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { withdrawalDate } from '../../lib/returns/withdrawal';

/** What the customer already withdrew from, on the page of the order: when, where the case stands, the way to it (issue #905). */
export function SentWithdrawals({ availability, locale }: { availability: WithdrawalAvailability | null; locale: string }): ReactNode {
  if (!availability?.sent?.length) return null;
  const t = tForLocale(locale);
  return (
    <ul className="mb-6 list-none p-0">
      {availability.sent.map((sent) => (
        <li key={sent.returnCaseId}>
          {format(t('account.withdraw.sent'), {
            date: withdrawalDate(sent.submittedAt, locale, availability.timeZone),
            status: sent.statusLabel,
          })}{' '}
          <LocalizedLink href={`/returns/${sent.returnCaseId}`} className="b2b-account__link">
            {format(t('account.withdraw.sentLink'), { reference: sent.reference })}
          </LocalizedLink>
        </li>
      ))}
    </ul>
  );
}
