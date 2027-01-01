import type { ReactNode } from 'react';
import { getSessionCookie } from '../../../lib/session';
import { getMe } from '../../../lib/api/account';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import { codeLabel } from '../../../lib/account/labels';
import { organizationAreaAccess } from '../../../lib/account/organization-area';
import { getOrganizationCustomFields } from '../../../lib/api/organization-custom-fields';
import { customFieldDisplayValue } from '../../../lib/account/organization-custom-fields';
import { OrganizationCustomFieldsForm } from '../../../components/account/OrganizationCustomFieldsForm';
import { updateOrganizationCustomFieldsAction } from './actions';
import { TableScroll } from '../../../components/TableScroll';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.nav.organization'), robots: { index: false, follow: false } };
}

/**
 * Organization summary (T155). Read-only view of the registered org —
 * admin tools (members + addresses) live in nested routes. A personal
 * Organization is not a company, so its member is sent to the account page, as
 * an org-less customer is (issue #757; the FR-070a gate).
 *
 * Issue #2067 — below the summary, the Organization's custom fields the store
 * shows customers (`organization.account`): read-only for every member, and a
 * form for the fields this member may edit. No field, no section.
 */
export default async function OrganizationPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string }>;
} = {}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const me = await getMe(session);
  const o = me.organization;
  if (!o || organizationAreaAccess(me, 'summary') === 'absent') return await localeRedirect('/account');
  const { locale, ctx } = await getServerContext();
  const t = tForLocale(locale);
  const saved = (await searchParams)?.status === 'saved';
  const customFields = await getOrganizationCustomFields(session, ctx);
  const readOnly = customFields.filter((field) => !field.editable);
  const editable = customFields.filter((field) => field.editable);
  return (
    <>
      <h1>{o.name}</h1>
      <TableScroll label={o.name}>
        <table className="b2b-account__table">
          <tbody>
            {o.taxId ? (
              <tr>
                <th scope="row">{t('account.organization.taxId')}</th>
                <td>{o.taxId}</td>
              </tr>
            ) : null}
            <tr>
              <th scope="row">{t('account.common.status')}</th>
              <td>{codeLabel(t, 'account.organizationStatus', o.status)}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.organization.vatStatus')}</th>
              <td>{codeLabel(t, 'account.vatStatus', o.vatStatus)}</td>
            </tr>
            <tr>
              <th scope="row">{t('account.organization.registeredAddress')}</th>
              <td>
                {o.registeredAddress.street}
                <br />
                {o.registeredAddress.postalCode} {o.registeredAddress.city}
                <br />
                {o.registeredAddress.country}
              </td>
            </tr>
          </tbody>
        </table>
      </TableScroll>
      {customFields.length > 0 ? (
        <section aria-labelledby="organization-custom-fields">
          <h2 id="organization-custom-fields">{t('account.organization.customFields.heading')}</h2>
          {saved ? (
            <p className="b2b-auth__success" role="status">
              {t('account.organization.customFields.saved')}
            </p>
          ) : null}
          {readOnly.length > 0 ? (
            <TableScroll label={t('account.organization.customFields.heading')}>
              <table className="b2b-account__table">
                <tbody>
                  {readOnly.map((field) => (
                    <tr key={field.key}>
                      <th scope="row">{field.label}</th>
                      <td>{customFieldDisplayValue(field, t)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          ) : null}
          {editable.length > 0 ? (
            <OrganizationCustomFieldsForm action={updateOrganizationCustomFieldsAction} fields={editable} locale={locale} />
          ) : null}
        </section>
      ) : null}
    </>
  );
}
