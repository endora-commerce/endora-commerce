import type { ReactNode } from 'react';
import { loginCustomer } from '../../../../../lib/api/auth';
import { headers } from 'next/headers';
import { acceptInvitation, inspectInvitation } from '../../../../../lib/api/organization';
import { INVITATION_ACCEPT_ERRORS, type InvitationAcceptCode } from '../../../../../lib/auth/auth-errors';
import { signInErrorParam } from '../../../../../lib/auth/sign-in-errors';
import { clearAnonCartCookie, setCartMergeFlash, setSessionCookie } from '../../../../../lib/session';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../../../lib/i18n/localized-link';
import { getServerContext } from '../../../../../lib/server-context';
import { tForLocale } from '../../../../../lib/i18n/messages';
import { pageTitle } from '../../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('auth.invitation.heading'), robots: { index: false, follow: false } };
}

/**
 * Invitation redemption (email link → `/invitations/:token/accept`).
 * Matches `buildInvitationEmail` in the backend; submits to
 * `POST /api/v1/organizations/invitations/accept` with the token in the body,
 * then signs in.
 *
 * **A code travels, never a sentence** (issue #808, `lib/url-errors.ts`): the
 * action carries a code of {@link INVITATION_ACCEPT_ERRORS} in `?error=`, and
 * the page words it, reading any other value as its generic failure. An empty
 * token, and any failure once the account exists, goes to `/login` with a
 * sign-in code.
 */

export default async function AcceptInvitationPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}): Promise<ReactNode> {
  const { token } = await params;
  const { error } = await searchParams;
  const { locale } = await getServerContext();
  const t = tForLocale(locale);
  const errorKey = INVITATION_ACCEPT_ERRORS.errorKey(error);

  // Issue #3384 — an invitation that was used, revoked or has expired offers no form to fill in
  // again: the page says so and points to sign-in. Issue #3411 — on first opening (no `?error=`)
  // the page asks first; only a clear "no" shows this view, and anything else shows the form, so
  // accept decides. After a submit the page does not ask again: accept's own answer is in `?error=`.
  const noLongerValid =
    error === 'TOKEN_INVALID_OR_EXPIRED' || (error === undefined && (await linkUsable(token)) === false);
  if (noLongerValid) {
    return (
      <div className="b2b-auth">
        <h1>{t('auth.invitation.heading')}</h1>
        <div className="b2b-auth__error" role="alert">
          {t('auth.invitation.noLongerValid')}{' '}
          <LocalizedLink href="/login">{t('auth.invitation.noLongerValidSignIn')}</LocalizedLink>
        </div>
      </div>
    );
  }

  return (
    <div className="b2b-auth">
      <h1>{t('auth.invitation.heading')}</h1>
      <p>{t('auth.invitation.intro')}</p>
      {errorKey ? <div className="b2b-auth__error">{t(errorKey)}</div> : null}
      <form action={acceptInvitationAction} className="b2b-auth__form">
        <input type="hidden" name="token" value={token} />
        <div className="b2b-auth__field">
          <label htmlFor="invite-fn">{t('auth.field.firstName')}</label>
          <input id="invite-fn" name="firstName" required autoComplete="given-name" maxLength={120} placeholder=" " />
        </div>
        <div className="b2b-auth__field">
          <label htmlFor="invite-ln">{t('auth.field.lastName')}</label>
          <input id="invite-ln" name="lastName" required autoComplete="family-name" maxLength={120} placeholder=" " />
        </div>
        <div className="b2b-auth__field">
          <label htmlFor="invite-pw">{t('auth.field.newPasswordMin')}</label>
          <input
            id="invite-pw"
            name="password"
            type="password"
            required
            minLength={12}
            maxLength={256}
            autoComplete="new-password"
            placeholder=" "
          />
        </div>
        <div className="b2b-auth__actions">
          <button type="submit">{t('auth.common.createAccount')}</button>
        </div>
      </form>
      <p className="b2b-auth__hint">
        {t('auth.invitation.wrongLinkBefore')}{' '}
        <LocalizedLink href="/login">{t('auth.invitation.wrongLinkLink')}</LocalizedLink>
        {t('auth.invitation.wrongLinkAfter')}
      </p>
    </div>
  );
}

/** Issue #3411 — `null` when the answer is unknown, the page then showing the form as before. */
async function linkUsable(token: string): Promise<boolean | null> {
  try {
    const { ctx } = await getServerContext();
    const forwardedFor = (await headers()).get('x-forwarded-for');
    return await inspectInvitation(token, { forwardedFor, ctx });
  } catch {
    return null;
  }
}

async function acceptInvitationAction(formData: FormData): Promise<void> {
  'use server';

  const token = (formData.get('token') as string) ?? '';
  const firstName = ((formData.get('firstName') as string) ?? '').trim();
  const lastName = ((formData.get('lastName') as string) ?? '').trim();
  const password = (formData.get('password') as string) ?? '';

  if (!token.trim()) {
    return await localeRedirect(`/login?error=${signInErrorParam(null, 'INVITATION_INVALID')}`);
  }
  const redirectWithError = async (code: InvitationAcceptCode): Promise<never> =>
    await localeRedirect(`/invitations/${encodeURIComponent(token)}/accept?error=${code}`);

  // Issue #1323 — the page language travels as `Accept-Language`: the backend records the new
  // account's e-mail language from it.
  const { ctx } = await getServerContext();
  let email: string;
  try {
    const { customerAccount } = await acceptInvitation(token, { password, firstName, lastName }, ctx);
    email = customerAccount.email;
  } catch (err) {
    return await redirectWithError(INVITATION_ACCEPT_ERRORS.failureCode(err, 'INVITATION_FAILED'));
  }

  // The account exists from here on: a failure is the sign-in's, and `/login` words it
  // (architect ruling on #822). Each redirect sits outside a `try`, since a redirect is thrown.
  let login: Awaited<ReturnType<typeof loginCustomer>>;
  try {
    login = await loginCustomer({ email, password }, ctx);
  } catch (err) {
    return await localeRedirect(`/login?error=${signInErrorParam(err, 'SIGN_IN_TO_CONTINUE')}`);
  }
  // Feature 042 — a 2FA-protected/enforced account must finish the second
  // step via the normal login flow.
  if (login.status !== 'authenticated' || !login.sessionCookieValue) {
    return await localeRedirect(`/login?error=${signInErrorParam(null, 'SIGN_IN_TO_CONTINUE')}`);
  }
  await setSessionCookie(login.sessionCookieValue);
  // Issue #358 — the sign-in forwards the signed-out basket, so the backend may
  // have attached it to the new account: handled as `/login` handles it — the
  // drained anonymous cookie is dropped and the account page shows the notice.
  if (login.basketMerge?.outcome === 'adopted' || login.basketMerge?.outcome === 'merged') {
    await clearAnonCartCookie();
    await setCartMergeFlash(login.basketMerge.outcome);
  }

  return await localeRedirect('/account');
}
