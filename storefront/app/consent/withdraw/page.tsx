import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { ConsentWithdrawForm } from '../../../components/consent/ConsentWithdrawForm';
import { tForLocale } from '../../../lib/i18n/messages';
import { getServerContext } from '../../../lib/server-context';
import { withdrawConsentAction } from './actions';

/** Not indexed: a step of one customer's own withdrawal. */
export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await getServerContext();
  return { title: tForLocale(locale)('communicationConsents.withdraw.title'), robots: { index: false, follow: false } };
}

/**
 * Where an e-mail's withdrawal link leads (`specs/215-product-reviews/`
 * contracts/communication-consents.md §7): one button, and nothing withdrawn before it is pressed. It
 * renders without the token's cookie, which the browser does not send on the way in from a mail program.
 * Part of no module that can be switched off: a consent can always be withdrawn.
 */
export default async function ConsentWithdrawPage(): Promise<ReactNode> {
  const { locale } = await getServerContext();
  return (
    <div className="px-4">
      <ConsentWithdrawForm action={withdrawConsentAction} locale={locale} />
    </div>
  );
}
