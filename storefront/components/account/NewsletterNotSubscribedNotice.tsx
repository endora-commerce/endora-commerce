import type { ReactNode } from 'react';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * `specs/196-newsletter-consents/` US6-2, FR-019 — on the account home after a registration whose
 * newsletter consents were partial: the account exists, the subscription was not made, and the
 * newsletter page is where to make it.
 */
export function NewsletterNotSubscribedNotice({ locale }: { locale: string }): ReactNode {
  const t = tForLocale(locale);
  return (
    <p className="b2b-account__notice text-sm" role="status">
      {t('account.newsletter.notSubscribedAfterRegistration')}
    </p>
  );
}
