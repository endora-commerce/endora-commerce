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
import { pageTitle } from '../../../../lib/seo/page-title';

/** Not indexed: the end of a link that does not work. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('communicationConsents.withdrawInvalid.title'), robots: { index: false, follow: false } };
}

/**
 * *This link no longer works* (`specs/215-product-reviews/` contracts/communication-consents.md §9):
 * the one answer for every withdrawal link that cannot be used. It does not say why, and it takes no
 * props, so nothing of the address can reach it. The one action leads to the customer's own consents,
 * through sign-in when they are signed out; a customer this store is closed to is offered none, because
 * their consents would be refused there.
 */
export default async function ConsentLinkInvalidPage(): Promise<ReactNode> {
  const { locale, urlState } = await getServerContext();
  const t = tForLocale(locale);
  const viewer = await readViewer();
  const action = viewer === 'no_access' ? null : landingAction(viewer === 'signed_in', urlState);
  return (
    <div className="px-4">
      <div className="b2b-auth">
        <h1>{t('communicationConsents.withdrawInvalid.heading')}</h1>
        <p>{t(BODY[viewer])}</p>
        {action ? (
          <Link href={action.href} className="btn btn--primary btn--block min-h-[44px]">
            {t(action.labelKey)}
          </Link>
        ) : null}
        {viewer !== 'signed_out' ? null : (
          <p className="b2b-auth__hint">
            <LocalizedLink href="/password-reset/request">{t('communicationConsents.withdrawInvalid.forgotPassword')}</LocalizedLink>
          </p>
        )}
      </div>
    </div>
  );
}

type Viewer = 'signed_in' | 'signed_out' | 'no_access';

const BODY = {
  signed_in: 'communicationConsents.withdrawInvalid.bodySignedIn',
  signed_out: 'communicationConsents.withdrawInvalid.body',
  no_access: 'communicationConsents.withdrawInvalid.bodyNoAccess',
} as const;

/** A session that has ended is signed out; one that cannot be read now is still taken for a session. */
async function readViewer(): Promise<Viewer> {
  const session = await getSessionCookie();
  if (!session) return 'signed_out';
  try {
    await getMe(session);
    return 'signed_in';
  } catch (err) {
    if (!(err instanceof StorefrontApiError)) return 'signed_in';
    if (err.code === 'SALES_CHANNEL_NOT_PERMITTED') return 'no_access';
    return err.status === 401 || err.code === 'SALES_CHANNEL_SIGN_IN_REQUIRED' ? 'signed_out' : 'signed_in';
  }
}
