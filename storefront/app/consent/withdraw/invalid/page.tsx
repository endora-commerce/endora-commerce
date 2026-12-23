import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { getMe } from '../../../../lib/api/account';
import { StorefrontApiError } from '../../../../lib/api/client';
import { landingAction } from '../../../../lib/consent/withdraw-landing';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { tForLocale } from '../../../../lib/i18n/messages';
import { getServerContext } from '../../../../lib/server-context';
import { getSessionCookie } from '../../../../lib/session';

/** Not indexed: the end of a link that does not work. */
export async function generateMetadata(): Promise<Metadata> {
  const { locale } = await getServerContext();
  return { title: tForLocale(locale)('communicationConsents.withdrawInvalid.title'), robots: { index: false, follow: false } };
}

/**
 * *This link no longer works* (`specs/215-product-reviews/` contracts/communication-consents.md §9):
 * the one answer for every withdrawal link that cannot be used. It does not say why, and it takes no
 * props, so nothing of the address can reach it. The one action leads to the customer's own consents,
 * through sign-in when they are signed out.
 */
export default async function ConsentLinkInvalidPage(): Promise<ReactNode> {
  const { locale, urlState } = await getServerContext();
  const t = tForLocale(locale);
  const signedIn = await isSignedIn();
  const action = landingAction(signedIn, urlState);
  return (
    <div className="px-4">
      <div className="b2b-auth">
        <h1>{t('communicationConsents.withdrawInvalid.heading')}</h1>
        <p>{t(signedIn ? 'communicationConsents.withdrawInvalid.bodySignedIn' : 'communicationConsents.withdrawInvalid.body')}</p>
        <Link href={action.href} className="btn btn--primary btn--block min-h-[44px]">
          {t(action.labelKey)}
        </Link>
        {signedIn ? null : (
          <p className="b2b-auth__hint">
            <LocalizedLink href="/password-reset/request">{t('communicationConsents.withdrawInvalid.forgotPassword')}</LocalizedLink>
          </p>
        )}
      </div>
    </div>
  );
}

/** A session that has ended is signed out; one that cannot be read now is still taken for a session. */
async function isSignedIn(): Promise<boolean> {
  const session = await getSessionCookie();
  if (!session) return false;
  try {
    await getMe(session);
    return true;
  } catch (err) {
    return !(err instanceof StorefrontApiError && err.status === 401);
  }
}
