import type { ReactNode } from 'react';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';

/** The order is not this account's, or does not exist: the backend answers the same for both. */
export function WithdrawalNotYours({ locale }: { locale: string }): ReactNode {
  const t = tForLocale(locale);
  return (
    <div className="b2b-auth b2b-stacked max-w-[720px]">
      <h1>{t('account.withdraw.heading')}</h1>
      <p role="note" className="b2b-auth__notice">{t('account.withdraw.notYours')}</p>
      <p>
        <LocalizedLink href="/withdraw" className="btn btn--outline">{t('account.withdraw.chooseOrder')}</LocalizedLink>
      </p>
    </div>
  );
}
