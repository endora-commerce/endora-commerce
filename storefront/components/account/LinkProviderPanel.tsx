import type { ReactNode } from 'react';
import { tForLocale } from '../../lib/i18n/messages';
import type { MfaSocialLink } from '../../lib/api/mfa';

/**
 * Link a sign-in provider to the signed-in account, on the account settings
 * page.
 *
 * A provider identity signs into the account it is linked to and no other; an
 * identity whose e-mail address merely matches an account is refused at
 * sign-in. So this is how an existing account gets a provider: the holder
 * confirms they are present — the current password, or a code from their
 * authenticator app when they use one — and the page sends the browser to the
 * provider, which comes back here.
 *
 * One form per provider the store offers that the account has not linked yet.
 * Nothing to link ⇒ no panel.
 */
export function LinkProviderPanel({
  available,
  linked,
  totpActive,
  locale,
  linkAction,
}: {
  /** The providers the store offers for sign-in on this channel. */
  available: readonly MfaSocialLink['provider'][];
  linked: readonly MfaSocialLink[];
  /** Whether the account can confirm with an authenticator code. */
  totpActive: boolean;
  locale: string;
  /** Server action: reads `provider`, `password` and `code` off the submitted form. */
  linkAction: (formData: FormData) => Promise<void>;
}): ReactNode {
  const linkable = available.filter((provider) => !linked.some((link) => link.provider === provider));
  if (linkable.length === 0) return null;
  const t = tForLocale(locale);

  return (
    <section>
      <h2>{t('account.socialLinks.link.heading')}</h2>
      <p>{t('account.socialLinks.link.intro')}</p>
      {linkable.map((provider) => (
        <form key={provider} action={linkAction} className="b2b-auth__form" data-provider={provider}>
          <input type="hidden" name="provider" value={provider} />
          <div className="b2b-auth__field">
            <label htmlFor={`link-${provider}-password`}>{t('account.socialLinks.link.password')}</label>
            <input
              id={`link-${provider}-password`}
              name="password"
              type="password"
              autoComplete="current-password"
              required={!totpActive}
            />
          </div>
          {totpActive ? (
            <div className="b2b-auth__field">
              <label htmlFor={`link-${provider}-code`}>{t('account.socialLinks.link.code')}</label>
              <input id={`link-${provider}-code`} name="code" inputMode="numeric" autoComplete="one-time-code" />
            </div>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="submit" className="btn btn--outline min-h-touch justify-center whitespace-normal text-center">
              {t('account.socialLinks.link.submit')} {providerLabel(provider)}
            </button>
          </div>
        </form>
      ))}
    </section>
  );
}

/** The provider's own brand name: a proper noun, not a translated string. */
export function providerLabel(provider: MfaSocialLink['provider']): string {
  return provider === 'google' ? 'Google' : 'Microsoft';
}
