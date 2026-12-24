import type { ReactNode } from 'react';
import { registerStandaloneCustomer } from '../../../lib/api/auth';
import { StorefrontApiError } from '../../../lib/api/client';
import { clearAnonCartCookie, setCartMergeFlash, setSessionCookie } from '../../../lib/session';
import { getServerContext } from '../../../lib/server-context';
import { NewsletterConsentRequiredError, selfSubscribeNewsletter, subscribeNewsletter } from '../../../lib/api/newsletter';
import { getCustomerRegistrationOptions } from '../../../lib/api/customer-registration';
import { NewsletterConsent } from '../../../components/newsletter/NewsletterConsent';
import { newsletterConsentCodes } from '../../../components/newsletter/consent-codes';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { REGISTER_CUSTOMER_ERRORS } from '../../../lib/auth/auth-errors';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { tForLocale } from '../../../lib/i18n/messages';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Feature 040, US1 — standalone (org-less) customer registration. On success
 * the backend logs the new account straight in, so the server action persists
 * the session cookie and redirects to the account area.
 *
 * Issue #756 — when `customers.allow_registration_without_organization` is
 * off, the page says so before anything is typed: the notice and the link to
 * the organization registration, and no form. The backend's
 * REGISTRATION_REQUIRES_ORGANIZATION refusal stays the fallback, for a setting
 * switched off between render and submit (`?orgRequired=1`), and it is also
 * what answers when the setting could not be read and the form was shown.
 */
export default async function RegisterCustomerPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; orgRequired?: string }>;
}): Promise<ReactNode> {
  const params = await searchParams;
  const orgRequired = params.orgRequired === '1';
  const { ctx, anonymousAccess, locale } = await getServerContext();
  const t = tForLocale(locale);
  // `specs/154-sales-channel-access/` — individual self-registration signs the
  // new account in at once, which would be a way into a store that serves
  // signed-in business customers only. The backend refuses it there; this
  // page does not offer it. The middleware already sends anonymous visitors to
  // the sign-in page; this catches a signed-in visitor arriving by link.
  if (!anonymousAccess) return await localeRedirect('/login');
  const channelCode = ctx.salesChannelCode ?? 'default';
  // Unreadable counts as offered: the form is what this page rendered before
  // the read existed, and the backend still refuses on submit.
  const offered =
    (await getCustomerRegistrationOptions(ctx))?.allowRegistrationWithoutOrganization !== false;

  const orgRequiredMessage = (
    <>
      {t('auth.registerCustomer.orgRequiredBefore')}{' '}
      <LocalizedLink href="/register">{t('auth.registerCustomer.orgRequiredLink')}</LocalizedLink>
      {t('auth.registerCustomer.orgRequiredAfter')}
    </>
  );
  const signInHint = (
    <p className="b2b-auth__hint">
      {t('auth.common.haveAccountPrompt')}{' '}
      <LocalizedLink href="/login">{t('nav.login')}</LocalizedLink>.
    </p>
  );

  if (!offered || orgRequired) {
    return (
      <div className="b2b-auth">
        <h1>{t('auth.registerCustomer.heading')}</h1>
        {orgRequired ? (
          <div className="b2b-auth__error">{orgRequiredMessage}</div>
        ) : (
          <p className="b2b-auth__notice" role="status">
            {orgRequiredMessage}
          </p>
        )}
        {signInHint}
      </div>
    );
  }

  return (
    <div className="b2b-auth">
      <h1>{t('auth.registerCustomer.heading')}</h1>
      <p>{t('auth.registerCustomer.intro')}</p>
      {/* Issue #745 — `?error=` is a code; one this page does not know reads as its own failure. */}
      {params.error ? <div className="b2b-auth__error">{t(REGISTER_CUSTOMER_ERRORS.errorKey(params.error)!)}</div> : null}
      <form action={registerCustomerAction} className="b2b-auth__form">
        <div className="b2b-auth__row">
          <div className="b2b-auth__field">
            <label htmlFor="first">{t('auth.field.firstName')}</label>
            <input id="first" name="firstName" required maxLength={120} placeholder=" " />
          </div>
          <div className="b2b-auth__field">
            <label htmlFor="last">{t('auth.field.lastName')}</label>
            <input id="last" name="lastName" required maxLength={120} placeholder=" " />
          </div>
        </div>
        <div className="b2b-auth__field">
          <label htmlFor="email">{t('auth.field.email')}</label>
          <input id="email" name="email" type="email" required placeholder=" " />
        </div>
        <div className="b2b-auth__field">
          <label htmlFor="password">{t('auth.field.newPasswordMin')}</label>
          <input
            id="password"
            name="password"
            type="password"
            required
            minLength={12}
            maxLength={256}
            placeholder=" "
          />
        </div>
        <input type="hidden" name="acceptedTermsVersion" value="2025-01" />
        <div className="b2b-auth__field">
          <NewsletterConsent channelCode={channelCode} ctx={ctx} />
        </div>
        <div className="b2b-auth__actions">
          <button type="submit">{t('auth.common.createAccount')}</button>
        </div>
      </form>
      {signInHint}
    </div>
  );
}

async function registerCustomerAction(formData: FormData): Promise<void> {
  'use server';
  // Issue #1323 — the context carries the page language, from which the backend records the
  // new account's e-mail language.
  const { ctx } = await getServerContext();
  let result;
  try {
    result = await registerStandaloneCustomer(
      {
        email: (formData.get('email') as string) ?? '',
        password: (formData.get('password') as string) ?? '',
        firstName: (formData.get('firstName') as string) ?? '',
        lastName: (formData.get('lastName') as string) ?? '',
        acceptedTermsVersion: (formData.get('acceptedTermsVersion') as string) ?? '2025-01',
      },
      ctx,
    );
  } catch (err) {
    if (err instanceof StorefrontApiError && err.code === 'REGISTRATION_REQUIRES_ORGANIZATION') {
      return await localeRedirect('/register-customer?orgRequired=1');
    }
    return await localeRedirect(`/register-customer?error=${REGISTER_CUSTOMER_ERRORS.failureCode(err, 'REGISTER_FAILED')}`);
  }
  // Newsletter consents (feature 048; `specs/196-newsletter-consents/` US6, FR-019): subscribe the new
  // account's e-mail only when at least one newsletter consent was ticked, with those codes and the
  // page language. Never block registration on the newsletter: a refusal for missing required
  // consents is told on the account page; any other failure is ignored, as before.
  const consents = newsletterConsentCodes(formData.getAll('newsletterConsents'));
  let notSubscribed = false;
  if (consents.length > 0 && result.customerAccount?.email) {
    try {
      const signup = { source: 'registration' as const, consents, ...(ctx.locale ? { language: ctx.locale } : {}) };
      if (result.sessionCookieValue) {
        // With the new account's session, so the subscriber belongs to the account.
        await selfSubscribeNewsletter(result.sessionCookieValue, signup, ctx);
      } else {
        await subscribeNewsletter({
          email: result.customerAccount.email,
          channelCode: ctx.salesChannelCode ?? 'default',
          ...signup,
        });
      }
    } catch (err) {
      notSubscribed = err instanceof NewsletterConsentRequiredError;
    }
  }
  if (result.sessionCookieValue) {
    await setSessionCookie(result.sessionCookieValue);
    // Feature 037 — the new account took the signed-out basket over: say so, as after a sign-in.
    if (result.basketMerge?.outcome === 'adopted' || result.basketMerge?.outcome === 'merged') {
      await clearAnonCartCookie();
      await setCartMergeFlash(result.basketMerge.outcome);
    }
  }
  return await localeRedirect(notSubscribed ? '/account?newsletter=not-subscribed' : '/account');
}
