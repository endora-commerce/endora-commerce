import type { ReactNode } from 'react';
import { sanitiseNext } from '../../../../lib/auth/next-path';
import { completeMfaSetupTicket } from '../../../../lib/api/mfa';
import { isTwoStepNotSetUp } from '../../../../lib/auth/mfa-errors';
import { MFA_SETUP_ERRORS } from '../../../../lib/auth/sign-in-errors';
import {
  clearAnonCartCookie,
  clearMfaSetupTicketCookie,
  getMfaSetupTicketCookie,
  setCartMergeFlash,
  setMfaRecoveryFlash,
  setSessionCookie,
} from '../../../../lib/session';
import { Hook } from '../../../../components/Hook';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { getServerContext } from '../../../../lib/server-context';
import { tForLocale } from '../../../../lib/i18n/messages';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('auth.mfaSetup.heading'), robots: { index: false, follow: false } };
}

/**
 * Storefront forced-enrolment screen (feature 042, US3). Reached when login
 * returned `mfaSetupRequired` (2FA enforced for the account's scope). The
 * customer scans the secret and confirms a code; on success a session is
 * issued and recovery codes are shown on the account security page.
 */
export default async function ForcedSetupPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}): Promise<ReactNode> {
  const params = await searchParams;
  const nextPath = sanitiseNext(params.next);
  const ticket = await getMfaSetupTicketCookie();
  if (!ticket) {
    return await localeRedirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }
  const { locale } = await getServerContext();
  const t = tForLocale(locale);

  return (
    <>
      <Hook code="login.top" />
      <div className="b2b-auth">
        <h1>{t('auth.mfaSetup.heading')}</h1>
        <p>{t('auth.mfaSetup.intro')}</p>
        {/* Issue #745 — `?error=` is a code; one this page does not know reads as its own failure. */}
        {params.error ? <div className="b2b-auth__error">{t(MFA_SETUP_ERRORS.errorKey(params.error)!)}</div> : null}
        <p>
          <code>{ticket.otpauthUri}</code>
        </p>
        <p>
          {t('auth.mfa.manualKey')} <code>{ticket.secret}</code>
        </p>
        <form action={completeAction} className="b2b-auth__form">
          <input type="hidden" name="next" value={nextPath} />
          <div className="b2b-auth__field">
            <label htmlFor="setup-code">{t('auth.mfa.sixDigitCode')}</label>
            <input
              id="setup-code"
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              required
              placeholder="123456"
            />
          </div>
          <div className="b2b-auth__actions">
            <button type="submit">{t('auth.mfaSetup.submit')}</button>
          </div>
        </form>
      </div>
      <Hook code="login.bottom" />
    </>
  );
}

async function completeAction(formData: FormData): Promise<void> {
  'use server';
  const code = ((formData.get('code') as string) ?? '').trim();
  const next = sanitiseNext((formData.get('next') as string) ?? '/account');
  const ticket = await getMfaSetupTicketCookie();
  if (!ticket) {
    return await localeRedirect(`/login?next=${encodeURIComponent(next)}`);
  }

  let result;
  try {
    result = await completeMfaSetupTicket(ticket.setupTicket, code);
  } catch (err) {
    if (isTwoStepNotSetUp(err)) {
      // Issue #3221 — nothing can be set up here; the password alone signs in.
      await clearMfaSetupTicketCookie();
      return await localeRedirect(`/login?error=MFA_NOT_SET_UP&next=${encodeURIComponent(next)}`);
    }
    return await localeRedirect(
      `/login/setup?error=${MFA_SETUP_ERRORS.failureCode(err, 'MFA_SETUP_FAILED')}&next=${encodeURIComponent(next)}`,
    );
  }
  if (!result.sessionCookieValue) {
    return await localeRedirect(`/login/setup?error=MFA_SETUP_FAILED&next=${encodeURIComponent(next)}`);
  }
  await setSessionCookie(result.sessionCookieValue);
  await clearMfaSetupTicketCookie();
  // Issue #368 — the backend merged the signed-out basket on this call; as on
  // the password step, drop the drained anonymous cookie and flash the notice.
  if (result.basketMerge?.outcome === 'adopted' || result.basketMerge?.outcome === 'merged') {
    await clearAnonCartCookie();
    await setCartMergeFlash(result.basketMerge.outcome);
  }
  // Surface the recovery codes once on the security page.
  await setMfaRecoveryFlash(result.recoveryCodes);
  return await localeRedirect('/account/security');
}

