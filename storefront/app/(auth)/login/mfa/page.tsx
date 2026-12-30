import type { ReactNode } from 'react';
import { sanitiseNext } from '../../../../lib/auth/next-path';
import { verifyCustomerMfa } from '../../../../lib/api/auth';
import {
  clearAnonCartCookie,
  clearMfaChallengeCookie,
  getMfaChallengeCookie,
  setCartMergeFlash,
  setSessionCookie,
} from '../../../../lib/session';
import { Hook } from '../../../../components/Hook';
import { MfaCodeForm } from '../../../../components/MfaCodeForm';
import { getServerContext } from '../../../../lib/server-context';
import {
  CHANNEL_NOT_PERMITTED_ERROR,
  MFA_STEP_ERRORS,
  signInErrorParam,
} from '../../../../lib/auth/sign-in-errors';
import { isTwoStepNotSetUp } from '../../../../lib/auth/mfa-errors';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { tForLocale } from '../../../../lib/i18n/messages';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('auth.mfa.heading'), robots: { index: false, follow: false } };
}

/**
 * Storefront second-step screen (feature 042, US1). Reached only after the
 * password step returned `mfaRequired`; the opaque challenge id is read from
 * the httpOnly `b2b_mfa_challenge` cookie. On success the session cookie is
 * persisted and the user is sent to `next`.
 */
export default async function MfaPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}): Promise<ReactNode> {
  const params = await searchParams;
  const nextPath = sanitiseNext(params.next);
  const challengeId = await getMfaChallengeCookie();
  if (!challengeId) {
    return await localeRedirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }

  const { locale } = await getServerContext();
  // Issue #745 — `?error=` is a code; one this step does not know reads as its own failure.
  const error = params.error ? tForLocale(locale)(MFA_STEP_ERRORS.errorKey(params.error)!) : undefined;

  return (
    <>
      <Hook code="login.top" />
      <MfaCodeForm action={verifyAction} next={nextPath} error={error} locale={locale} />
      <Hook code="login.bottom" />
    </>
  );
}

async function verifyAction(formData: FormData): Promise<void> {
  'use server';
  const code = ((formData.get('code') as string) ?? '').trim();
  const next = sanitiseNext((formData.get('next') as string) ?? '/account');
  const challengeId = await getMfaChallengeCookie();
  if (!challengeId) {
    return await localeRedirect(`/login?next=${encodeURIComponent(next)}`);
  }

  let result;
  try {
    result = await verifyCustomerMfa({ challengeId, code });
  } catch (err) {
    if (isTwoStepNotSetUp(err)) {
      // Issue #3221 — no code can be checked here; the password alone signs in.
      await clearMfaChallengeCookie();
      return await localeRedirect(`/login?error=MFA_NOT_SET_UP&next=${encodeURIComponent(next)}`);
    }
    const errorCode = signInErrorParam(err, 'MFA_VERIFY_FAILED');
    if (errorCode === CHANNEL_NOT_PERMITTED_ERROR) {
      // `specs/154-sales-channel-access/` — the account may not use this store.
      // Another code would not change that, so the challenge is dropped and the
      // buyer is shown the refusal on the sign-in page, as the password step does.
      await clearMfaChallengeCookie();
      return await localeRedirect(`/login?error=${errorCode}&next=${encodeURIComponent(next)}`);
    }
    return await localeRedirect(`/login/mfa?error=${errorCode}&next=${encodeURIComponent(next)}`);
  }
  if (!result.sessionCookieValue) {
    return await localeRedirect(
      `/login/mfa?error=MFA_VERIFY_FAILED&next=${encodeURIComponent(next)}`,
    );
  }
  await setSessionCookie(result.sessionCookieValue);
  await clearMfaChallengeCookie();
  // Issue #368 — the backend merged the signed-out basket on this call; as on
  // the password step, drop the drained anonymous cookie and flash the notice.
  if (result.basketMerge?.outcome === 'adopted' || result.basketMerge?.outcome === 'merged') {
    await clearAnonCartCookie();
    await setCartMergeFlash(result.basketMerge.outcome);
  }
  return await localeRedirect(next);
}

