import { notFound, redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import {
  activateMfa,
  disableMfa,
  getMfaStatus,
  regenerateMfaRecoveryCodes,
  requestMfaSocialLinkTicket,
  startMfaSetup,
  unlinkMfaSocialIdentity,
  type MfaStatus,
} from '../../../lib/api/mfa';
import { getFederatedSignInProviders } from '../../../lib/api/federated-sign-in';
import { FEDERATED_SIGN_IN_START_PATH } from '../../../lib/auth/federated-sign-in-start-path';
import { SocialLinksPanel } from '../../../components/account/SocialLinksPanel';
import { ForgetFlash } from '../../../components/ForgetFlash';
import { LinkProviderPanel, providerLabel } from '../../../components/account/LinkProviderPanel';
import { getServerContext } from '../../../lib/server-context';
import {
  clearMfaSetupCookie,
  getMfaSetupCookie,
  getSessionCookie,
  readMfaRecoveryFlash,
  setMfaRecoveryFlash,
  setMfaSetupCookie,
} from '../../../lib/session';
import type { Metadata } from 'next';
import { localeRedirect, localizedPath } from '../../../lib/i18n/navigation';
import { SECURITY_ERRORS, isTwoStepNotSetUp } from '../../../lib/auth/mfa-errors';
import { assertCookieSecretUsable, reportedCookieSecretRefusal } from '../../../lib/cookie-secret';
import { tForLocale } from '../../../lib/i18n/messages';
import { format } from '../../../lib/i18n/format';
import { formatCount } from '../../../lib/orderMinimum';
import { pageTitle } from '../../../lib/seo/page-title';

type Translate = ReturnType<typeof tForLocale>;

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('auth.security.heading'), robots: { index: false, follow: false } };
}

/**
 * Storefront account security page (feature 042, US1). Lets a customer enable
 * TOTP 2FA (scan → confirm → save recovery codes), disable it, and regenerate
 * recovery codes. Multi-step state is carried in short-lived httpOnly cookies
 * so the flow survives the server-action round-trips.
 */
export default async function SecurityPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string; error?: string; linked?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');

  // Constitution XVII item 5 — this whole page is `mfa`'s contribution to the
  // storefront, so it goes when the module does. Without this it kept offering
  // "Turn on two-step verification" for a capability that was switched off, and every server
  // action below answered 503 on the click. Absence is projected rather than
  // inferred from that 503: the page is not rendered at all.
  const { modules, locale, ctx, timeZone } = await getServerContext();
  if (!modules.isPresent('mfa')) notFound();
  const t = tForLocale(locale);

  const params = await searchParams;

  let status: MfaStatus;
  try {
    status = await getMfaStatus(session);
  } catch (err) {
    if (!isTwoStepNotSetUp(err)) throw err;
    // Issue #3221 — present, but without its encryption key: nothing on this page can work.
    return (
      <div className="b2b-auth">
        <h1>{t('auth.security.heading')}</h1>
        <p className="b2b-auth__notice">{t('auth.security.notSetUp')}</p>
      </div>
    );
  }
  const recoveryFlash = await readMfaRecoveryFlash();
  const availableProviders = await getFederatedSignInProviders(ctx);
  // `?linked=` is a provider name the page knows, or nothing.
  const linked = params.linked === 'google' || params.linked === 'microsoft' ? params.linked : null;

  return (
    <div className="b2b-auth">
      <h1>{t('auth.security.heading')}</h1>
      {/* Issue #745 — `?error=` is a code; one this page does not know reads as its generic failure. */}
      {params.error ? <div className="b2b-auth__error">{t(SECURITY_ERRORS.errorKey(params.error)!)}</div> : null}
      {linked ? (
        <p className="b2b-auth__notice" role="status">
          {format(t('account.socialLinks.linked'), { provider: providerLabel(linked) })}
        </p>
      ) : null}

      {recoveryFlash ? <RecoveryCodes codes={recoveryFlash} t={t} /> : null}

      {status.totpActive ? (
        <ActivePanel
          remaining={formatCount(status.recoveryCodesRemaining, locale)}
          canDisable={status.canDisable}
          t={t}
        />
      ) : params.step === 'confirm' ? (
        await ConfirmPanel({ t })
      ) : (
        <StartPanel t={t} />
      )}

      {/* Issue #194 — the identities that can sign into this account. The
          server sends them; the panel renders nothing when there are none. */}
      <SocialLinksPanel
        links={status.socialLinks}
        locale={locale}
        timeZone={timeZone}
        unlinkAction={unlinkSocialAction}
      />

      <LinkProviderPanel
        available={availableProviders}
        linked={status.socialLinks}
        totpActive={status.totpActive}
        locale={locale}
        linkAction={linkProviderAction}
      />
    </div>
  );
}

function StartPanel({ t }: { t: Translate }): ReactNode {
  return (
    <section>
      <h2>{t('auth.security.start.heading')}</h2>
      <p>{t('auth.security.start.intro')}</p>
      <form action={startAction}>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="submit" className="btn btn--primary min-h-touch justify-center whitespace-normal text-center">{t('auth.security.start.submit')}</button>
        </div>
      </form>
    </section>
  );
}

async function ConfirmPanel({ t }: { t: Translate }): Promise<ReactNode> {
  const setup = await getMfaSetupCookie();
  if (!setup) {
    return await localeRedirect('/account/security');
  }
  return (
    <section>
      <h2>{t('auth.security.confirm.heading')}</h2>
      <p>{t('auth.security.confirm.intro')}</p>
      <p>
        <code>{setup.otpauthUri}</code>
      </p>
      <p>
        {t('auth.mfa.manualKey')} <code>{setup.secret}</code>
      </p>
      <form action={confirmAction} className="b2b-auth__form">
        <div className="b2b-auth__field">
          <label htmlFor="confirm-code">{t('auth.mfa.sixDigitCode')}</label>
          <input
            id="confirm-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            placeholder="123456"
          />
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="submit" className="btn btn--primary min-h-touch justify-center whitespace-normal text-center">{t('auth.security.confirm.submit')}</button>
        </div>
      </form>
    </section>
  );
}

/**
 * `canDisable` is the server's verdict (issue #935): while the factor is the
 * account's last one and the store or the organization requires it, the form
 * is replaced by the reason, so the refusal is not discovered on the click.
 */
function ActivePanel({
  remaining,
  canDisable,
  t,
}: {
  remaining: string;
  canDisable: boolean;
  t: Translate;
}): ReactNode {
  return (
    <section>
      <h2>{t('auth.security.active.heading')}</h2>
      <p>{format(t('auth.security.active.remaining'), { count: remaining })}</p>
      {canDisable ? (
        <form action={disableAction} className="b2b-auth__form">
          <div className="b2b-auth__field">
            <label htmlFor="disable-code">{t('auth.security.active.disableLabel')}</label>
            <input id="disable-code" name="code" autoComplete="one-time-code" required placeholder="123456" />
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="submit" className="btn btn--outline min-h-touch justify-center whitespace-normal text-center">{t('auth.security.active.disable')}</button>
          </div>
        </form>
      ) : (
        <p className="b2b-auth__notice">{t('auth.security.active.disableBlocked')}</p>
      )}
      <form action={regenerateAction} className="b2b-auth__form mt-6">
        <div className="b2b-auth__field">
          <label htmlFor="regen-code">{t('auth.security.active.regenerateLabel')}</label>
          <input id="regen-code" name="code" inputMode="numeric" required placeholder="123456" />
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="submit" className="btn btn--outline min-h-touch justify-center whitespace-normal text-center">{t('auth.security.active.regenerate')}</button>
        </div>
      </form>
    </section>
  );
}

function RecoveryCodes({ codes, t }: { codes: string[]; t: Translate }): ReactNode {
  return (
    <section className="b2b-auth__recovery">
      <h2>{t('auth.security.recovery.heading')}</h2>
      <p>{t('auth.security.recovery.intro')}</p>
      <ul>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <ForgetFlash name="recovery-codes" />
    </section>
  );
}

async function startAction(): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');
  try {
    // Issue #3248 — before the backend is asked: what it answers has to be sealed into a cookie.
    assertCookieSecretUsable();
    const { secret, otpauthUri } = await startMfaSetup(session);
    await setMfaSetupCookie({ secret, otpauthUri });
  } catch (err) {
    if (reportedCookieSecretRefusal(err)) return await localeRedirect('/account/security?error=MFA_UNAVAILABLE');
    return await localeRedirect(`/account/security?error=${SECURITY_ERRORS.failureCode(err, 'FAILED')}`);
  }
  return await localeRedirect('/account/security?step=confirm');
}

async function confirmAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');
  const code = ((formData.get('code') as string) ?? '').trim();
  try {
    // Issue #3248 — not switched on when its recovery codes could not be shown.
    assertCookieSecretUsable();
    const { recoveryCodes } = await activateMfa(session, code);
    await clearMfaSetupCookie();
    await setMfaRecoveryFlash(recoveryCodes);
  } catch (err) {
    if (reportedCookieSecretRefusal(err)) {
      return await localeRedirect('/account/security?step=confirm&error=MFA_UNAVAILABLE');
    }
    return await localeRedirect(`/account/security?step=confirm&error=${SECURITY_ERRORS.failureCode(err, 'FAILED')}`);
  }
  return await localeRedirect('/account/security');
}

async function disableAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');
  const code = ((formData.get('code') as string) ?? '').trim();
  try {
    await disableMfa(session, code);
  } catch (err) {
    return await localeRedirect(`/account/security?error=${SECURITY_ERRORS.failureCode(err, 'FAILED')}`);
  }
  return await localeRedirect('/account/security');
}

async function regenerateAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');
  const code = ((formData.get('code') as string) ?? '').trim();
  try {
    // Issue #3248 — new codes replace the old ones, so none are issued that could not be shown.
    assertCookieSecretUsable();
    const { recoveryCodes } = await regenerateMfaRecoveryCodes(session, code);
    await setMfaRecoveryFlash(recoveryCodes);
  } catch (err) {
    if (reportedCookieSecretRefusal(err)) return await localeRedirect('/account/security?error=MFA_UNAVAILABLE');
    return await localeRedirect(`/account/security?error=${SECURITY_ERRORS.failureCode(err, 'FAILED')}`);
  }
  return await localeRedirect('/account/security');
}

async function unlinkSocialAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');
  const provider = (formData.get('provider') as string) ?? '';
  if (provider !== 'google' && provider !== 'microsoft') return await localeRedirect('/account/security');
  try {
    await unlinkMfaSocialIdentity(session, provider);
  } catch (err) {
    // The refusal lands here too — the backend has the last word on whether an
    // account may lose a link; its code travels and this page words it (issue #745).
    return await localeRedirect(`/account/security?error=${SECURITY_ERRORS.failureCode(err, 'FAILED')}`);
  }
  return await localeRedirect('/account/security');
}

/**
 * Link a sign-in provider: the backend checks the current password (or the
 * authenticator code) and answers a single-use ticket, and the browser goes to
 * the federated start with it. The provider brings it back to this page, with
 * `?linked=` or a refusal code.
 */
async function linkProviderAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/security');
  const provider = (formData.get('provider') as string) ?? '';
  if (provider !== 'google' && provider !== 'microsoft') return await localeRedirect('/account/security');
  const code = ((formData.get('code') as string | null) ?? '').trim();
  const password = (formData.get('password') as string | null) ?? '';
  let ticket: string;
  try {
    ticket = await requestMfaSocialLinkTicket(session, provider, code ? { code } : { password });
  } catch (err) {
    return await localeRedirect(`/account/security?error=${SECURITY_ERRORS.failureCode(err, 'FAILED')}`);
  }
  const query = new URLSearchParams({
    provider,
    next: await localizedPath('/account/security'),
    linkTicket: ticket,
  });
  redirect(`${FEDERATED_SIGN_IN_START_PATH}?${query.toString()}`);
}
