import type { ReactNode } from 'react';
import { CartSubmitButton } from '../../../components/CartSubmitButton';
import { getSessionCookie } from '../../../lib/session';
import type { Metadata } from 'next';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { localizedPath } from '../../../lib/i18n/navigation';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('auth.verify.heading'), robots: { index: false, follow: false } };
}

/**
 * The page a verification e-mail links to, `/verify?token=…`: of a company
 * registration, of a request to join a company and of a private customer.
 *
 * - **With a token**, it shows one button, which posts the token to
 *   `/verify/continue`. The page itself redeems nothing and never submits
 *   itself, so a mail scanner or a link preview, which fetch and may even run
 *   it, verify no address. It is the same for every token, valid or not, and
 *   works without JavaScript.
 * - **`?status=`** is where the post lands: `done`, or `invalid` for a link that
 *   is unknown, expired or replaced. One that could not be answered comes back
 *   to the button with `?error=failed`.
 */
export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; status?: string; error?: string }>;
}): Promise<ReactNode> {
  const { token, status, error } = await searchParams;
  const { locale } = await getServerContext();
  const t = tForLocale(locale);

  if (status === 'done' || status === 'invalid') {
    // A private customer is signed in from registration on.
    const signedIn = Boolean(await getSessionCookie());
    return (
      <div className="b2b-auth">
        <h1>{t('auth.verify.heading')}</h1>
        {status === 'done' ? (
          <>
            <p className="b2b-auth__success" role="status">
              {t('auth.verify.success')}
            </p>
            <p>
              {signedIn ? (
                <LocalizedLink href="/account">{t('auth.verify.toAccount')}</LocalizedLink>
              ) : (
                <LocalizedLink href="/login">{t('auth.verify.continue')}</LocalizedLink>
              )}
              .
            </p>
          </>
        ) : (
          <>
            <p className="b2b-auth__error" role="alert">
              {t('auth.error.TOKEN_INVALID_OR_EXPIRED')}
            </p>
            <p className="b2b-auth__hint">
              {t('auth.verify.newLinkPrompt')}{' '}
              <LocalizedLink href={signedIn ? '/account' : '/login?next=/account'}>{t('auth.verify.sendAgain')}</LocalizedLink>
              {t('auth.verify.contactSupport')}
            </p>
          </>
        )}
      </div>
    );
  }

  if (!token) {
    return (
      <div className="b2b-auth">
        <h1>{t('auth.verify.missing.heading')}</h1>
        <p className="b2b-auth__error">
          {t('auth.common.tokenMissingBefore')} <code>?token=</code>{' '}
          {t('auth.verify.missing.after')}
        </p>
      </div>
    );
  }

  return (
    <div className="b2b-auth">
      <h1>{t('auth.verify.heading')}</h1>
      <p>{t('auth.verify.body')}</p>
      {error ? (
        <p className="b2b-auth__error" role="alert">
          {t('auth.verify.failed')}
        </p>
      ) : null}
      <form method="post" action={await localizedPath('/verify/continue')} className="b2b-auth__form">
        <input type="hidden" name="token" value={token} />
        <CartSubmitButton trackNativeSubmit className="btn btn--primary btn--block" label={t('auth.verify.submit')} />
      </form>
    </div>
  );
}
