import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { Hook } from '../../../components/Hook';
import { RegisterForm } from '../../../components/auth/RegisterForm';
import { getCustomerRegistrationOptions } from '../../../lib/api/customer-registration';
import { getRegistrationCustomFields } from '../../../lib/api/custom-field-input';
import { getRegistrationOptions } from '../../../lib/api/registry-lookup';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import { lookupCompanyAction, registerFormAction } from './actions';
import { lookupPayerInvitation } from '../../../lib/api/related-payers';
import { INITIAL_REGISTER_FORM_STATE } from '../../../lib/auth/register-form-state';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('auth.register.heading'), robots: { index: false, follow: false } };
}

/**
 * Storefront register page (T150 / FR-039). A Server Component shell around
 * the client {@link RegisterForm}: it reads the server context and whether the
 * company registry lookup is on (feature 173 — the options read fails closed,
 * so any error renders the manual form) and the custom fields open on
 * registration (feature 175 — that read fails closed too: any error renders the
 * form without them). Success redirects to a "check your inbox" acknowledgement. A refused registration comes back as the form's
 * state, not in the URL; an old `?error=` link is ignored.
 */

export default async function RegisterPage({
  searchParams,
}: {
  /** Issue #745 — no `email`: the acknowledgement names no address, so none travels in the URL. */
  /**
   * `specs/182-related-payers/` FR-044 — `payerInvitation`: the token of an invitation to register;
   * a live one pre-fills the tax ID it names, anything else is ignored.
   */
  searchParams: Promise<{ status?: string; error?: string; payerInvitation?: string }>;
}): Promise<ReactNode> {
  const params = await searchParams;
  const { locale, ctx, anonymousAccess } = await getServerContext();
  const t = tForLocale(locale);

  // One acknowledgement after every registration: the backend answers every
  // tax ID the same way and tells the registrant by e-mail whether a company
  // was registered, a request to join one was sent, or the tax ID already has
  // an account. The page names no company, tax ID or address. `pending` and
  // `join-requested` are the earlier acknowledgement links, kept working.
  if (params.status === 'submitted' || params.status === 'pending' || params.status === 'join-requested') {
    return (
      <>
        <Hook code="register.top" />
        <div className="b2b-auth">
          <h1>{t('auth.register.submitted.heading')}</h1>
          <p className="b2b-auth__success" role="status">
            {t('auth.register.submitted.body')}
          </p>
          <p className="b2b-auth__hint">{t('auth.register.submitted.spamHint')}</p>
          <p className="b2b-auth__hint">
            {t('auth.common.haveAccountPrompt')}{' '}
            <LocalizedLink href="/login">{t('nav.login')}</LocalizedLink>.
          </p>
        </div>
        <Hook code="register.bottom" />
      </>
    );
  }

  const [options, customFields, invitation, individual] = await Promise.all([
    getRegistrationOptions(),
    getRegistrationCustomFields({ locale }),
    params.payerInvitation ? lookupPayerInvitation(params.payerInvitation, { locale }) : null,
    // A store closed to visitors does not offer it at all.
    anonymousAccess ? getCustomerRegistrationOptions(ctx) : null,
  ]);
  const initialState = invitation
    ? { ...INITIAL_REGISTER_FORM_STATE, values: { ...INITIAL_REGISTER_FORM_STATE.values, taxId: invitation.taxId } }
    : undefined;

  return (
    <>
      <Hook code="register.top" />
      <div className="b2b-auth">
        <h1>{t('auth.register.heading')}</h1>
        <p>{t('auth.register.intro')}</p>
        <RegisterForm
          locale={locale}
          lookupEnabled={options.enabled}
          joinRequestsOffered={options.joinRequestsOffered}
          customFields={customFields}
          {...(initialState ? { initialState } : {})}
          action={registerFormAction}
          lookupAction={lookupCompanyAction}
        />
        <p className="b2b-auth__hint">
          {t('auth.common.haveAccountPrompt')}{' '}
          <LocalizedLink href="/login">{t('nav.login')}</LocalizedLink>.
        </p>
        {individual?.allowRegistrationWithoutOrganization ? (
          <p className="b2b-auth__hint">
            {t('auth.registerCustomer.linkPrompt')}{' '}
            <LocalizedLink href="/register-customer">{t('auth.registerCustomer.link')}</LocalizedLink>.
          </p>
        ) : null}
      </div>
      <Hook code="register.bottom" />
    </>
  );
}
