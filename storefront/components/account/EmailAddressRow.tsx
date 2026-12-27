import type { ReactElement } from 'react';
import { CartSubmitButton } from '../CartSubmitButton';
import { tForLocale } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';

/**
 * The account page's "Email" row: the address, whether it is verified, and —
 * while it is not — *Send again* for the verification e-mail (issue #3174).
 *
 * An unverified customer can do everything they could before; the row says how
 * to verify and blocks nothing. The outcome is one sentence whatever the server
 * did with the request, so it promises no message that the hourly limit held
 * back. Works without JavaScript, like the e-mail-language row below it: a
 * server action that redirects back with `?verification=sent` or `=error`. Not
 * offered in a session an administrator opened on the customer's behalf, which
 * the server refuses.
 */
export interface EmailAddressRowProps {
  locale: string;
  email: string;
  verified: boolean;
  /** An administrator's session on the customer's behalf. */
  onBehalf: boolean;
  resendAction: () => Promise<void>;
  sent: boolean;
  failed: boolean;
}

export function EmailAddressRow(props: EmailAddressRowProps): ReactElement {
  const t = tForLocale(props.locale);
  return (
    <tr>
      <th scope="row">{t('account.common.email')}</th>
      {/* A long address wraps: it stands twice here, and would widen the table past a phone. */}
      <td className="[overflow-wrap:anywhere]">
        {props.email}{' '}
        <span className="muted">{t(props.verified ? 'account.profile.verified' : 'account.profile.unverified')}</span>
        {props.verified || props.onBehalf ? null : (
          <>
            <p className="b2b-auth__hint">{t('account.profile.verification.hint')}</p>
            <ResendVerification {...props} />
          </>
        )}
      </td>
    </tr>
  );
}

/** *Send again* for the verification e-mail and its outcome; also on the account's newsletter page. */
export function ResendVerification({
  locale,
  email,
  resendAction,
  sent,
  failed,
}: Pick<EmailAddressRowProps, 'locale' | 'email' | 'resendAction' | 'sent' | 'failed'>): ReactElement {
  const t = tForLocale(locale);
  return (
    <>
      <form action={resendAction}>
        <CartSubmitButton className="btn" label={t('account.profile.verification.resend')} />
      </form>
      {sent ? (
        <p className="b2b-auth__success" role="status">
          {format(t('account.profile.verification.sent'), { email })}
        </p>
      ) : null}
      {failed ? (
        <p className="b2b-auth__error" role="alert">
          {t('account.profile.verification.error')}
        </p>
      ) : null}
    </>
  );
}
