import type { ReactNode } from 'react';
import {
  listOrganizationCarts,
  type OrgCartSummary,
} from '../../../../lib/api/cart';
import { getCartApprovalLimit } from '../../../../lib/api/cart-approval-limit';
import { CartApprovalLimitForm } from '../../../../components/account/CartApprovalLimitForm';
import { setCartApprovalLimitAction } from './actions';
import { getSessionCookie, getAnonCartCookie } from '../../../../lib/session';
import { getMe } from '../../../../lib/api/account';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { getServerContext } from '../../../../lib/server-context';
import { tForLocale } from '../../../../lib/i18n/messages';
import { codeLabel } from '../../../../lib/account/labels';
import { format } from '../../../../lib/i18n/format';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { organizationAreaAccess } from '../../../../lib/account/organization-area';
import { can } from '../../../../lib/organization-permissions';
import { formatMoney } from '../../../../lib/i18n/money';
import { NetMoney, OrgCartOwner } from '../../../../components/account/OrgCartParts';
import { orgCartOrderHref } from '../../../../lib/account/org-cart-order';
import { TableScroll } from '../../../../components/TableScroll';
import { formatDayAndTime } from '../../../../lib/i18n/moment';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.orgCarts.heading'), robots: { index: false, follow: false } };
}

/**
 * The Organization's carts, for the members who may approve them (feature 027
 * US4; feature 170, FR-033).
 *
 * Lists every cart owned by a member of the caller's Organization, each
 * linked to its detail (`[id]/page.tsx`, where a pending one is approved or
 * rejected — issue #650). The backend gates the list on `carts.approve`
 * (`403` otherwise); the page asks the same of the session to say so rather
 * than render an empty screen, and sends a personal Organization's member to
 * the account page (FR-070a).
 *
 * Browser-verification note: layout + status-badge styling needs eyes.
 * The data flow is a plain server-side fetch.
 */
export default async function OrganizationCartsPage({
  searchParams,
}: {
  /** Issue #650 — `?approval=pending` narrows the list to the carts awaiting an answer. */
  searchParams: Promise<{ approval?: string; limit?: string }>;
}): Promise<ReactNode> {
  const params = await searchParams;
  const onlyPending = params.approval === 'pending';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const me = await getMe(session);
  const access = organizationAreaAccess(me, 'carts');
  if (access === 'absent' || !me.organization) return await localeRedirect('/account');
  const { locale, timeZone, config, defaultCurrency, ctx } = await getServerContext();
  const t = tForLocale(locale);
  if (access === 'refused') {
    return (
      <>
        <h1>{t('account.orgCarts.heading')}</h1>
        <p className="b2b-auth__error">{t('account.orgCarts.approverOnly')}</p>
      </>
    );
  }

  const anon = await getAnonCartCookie();
  let carts: OrgCartSummary[];
  try {
    const res = await listOrganizationCarts(
      {
        ...(session ? { session } : {}),
        ...(anon ? { anon } : {}),
      },
      onlyPending ? { approvalStatus: ['pending'] } : undefined,
    );
    carts = res.data;
  } catch {
    // Issue #658 — the page's own sentence, never the error's message: the
    // client's is a developer diagnostic in English ("organization/carts list
    // failed with HTTP <status>"). Nothing else is rendered, so a failed read
    // does not read as an empty list. The same answer as `/organization/roles`.
    const retryHref = onlyPending ? '/organization/carts?approval=pending' : '/organization/carts';
    return (
      <>
        <h1>{t('account.orgCarts.heading')}</h1>
        <p className="b2b-auth__error" role="alert">
          {t('account.orgCarts.loadFailed')}{' '}
          <LocalizedLink href={retryHref} className="b2b-account__link">{t('account.orgCarts.retry')}</LocalizedLink>
        </p>
      </>
    );
  }

  // `undefined`: the limit could not be read. The carts are shown without its form.
  const limit = await getCartApprovalLimit(session, ctx).catch(() => undefined);

  return (
    <>
      <h1>{t('account.orgCarts.heading')}</h1>
      <p className="b2b-auth__hint">
        {format(t('account.orgCarts.intro'), { organization: me.organization.name })}
      </p>

      {/* `specs/225-cart-approval-limit/` — up to what amount nobody has to approve. */}
      <section aria-labelledby="cart-approval-limit" className="mb-6">
        <h2 id="cart-approval-limit">{t('account.orgCarts.limit.heading')}</h2>
        {params.limit === 'saved' ? (
          <p className="b2b-auth__success" role="status">
            {t('account.orgCarts.limit.saved')}
          </p>
        ) : null}
        {limit === undefined ? (
          <p className="b2b-auth__error" role="alert">
            {t('account.orgCarts.limit.loadFailed')}
          </p>
        ) : !can(me.customerAccount, 'carts.order_without_approval') ? (
          // FR-002 — nobody frees their own carts.
          <>
            <p className="m-0">
              {limit
                ? format(t('account.orgCarts.limit.current'), { amount: formatMoney(limit.amount, limit.currency, locale) })
                : t('account.orgCarts.limit.none')}
            </p>
            <p className="b2b-auth__hint m-0">{t('account.orgCarts.limit.whoSets')}</p>
          </>
        ) : (
          <CartApprovalLimitForm
            action={setCartApprovalLimitAction}
            limit={limit}
            currencies={config.currencies.map((c) => c.code)}
            defaultCurrency={defaultCurrency}
            locale={locale}
          />
        )}
      </section>

      <nav aria-label={t('account.orgCarts.filter.label')} className="my-3 flex gap-2 text-[13px]">
        <LocalizedLink
          href="/organization/carts"
          aria-current={onlyPending ? undefined : 'page'}
          className={`btn btn--sm min-h-touch ${onlyPending ? 'btn--ghost' : 'btn--outline'}`}
        >
          {t('account.orgCarts.filter.all')}
        </LocalizedLink>
        <LocalizedLink
          href="/organization/carts?approval=pending"
          aria-current={onlyPending ? 'page' : undefined}
          className={`btn btn--sm min-h-touch ${onlyPending ? 'btn--outline' : 'btn--ghost'}`}
        >
          {t('account.orgCarts.filter.pending')}
        </LocalizedLink>
      </nav>

      {carts.length === 0 ? (
        <p>{t(onlyPending ? 'account.orgCarts.emptyPending' : 'account.orgCarts.empty')}</p>
      ) : (
        <TableScroll label={t('account.orgCarts.heading')}>
          <table className="b2b-account__table">
            <thead>
              <tr>
                <th>{t('account.orgCarts.col.owner')}</th>
                <th>{t('account.common.status')}</th>
                <th>{t('account.orgCarts.col.approval')}</th>
                <th>{t('account.common.items')}</th>
                <th>{t('account.common.total')}</th>
                <th>{t('account.orgCarts.col.lastActivity')}</th>
                <th>{t('account.orgCarts.col.submitted')}</th>
                <th>{t('account.orgCarts.col.cart')}</th>
              </tr>
            </thead>
            <tbody>
              {carts.map((cart) => {
                const orderHref = orgCartOrderHref(cart, me.customerAccount);
                return (
                  <tr key={cart.id}>
                    <td>
                      <OrgCartOwner name={cart.ownerDisplayName} email={cart.ownerEmail} />
                    </td>
                    <td>
                      <span className={`b2b-cart-status b2b-cart-status--${cart.status}`}>
                        {codeLabel(t, 'account.cartStatus', cart.status)}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`b2b-cart-approval b2b-cart-approval--${cart.approvalStatus}`}
                      >
                        {codeLabel(t, 'account.cartApprovalStatus', cart.approvalStatus)}
                      </span>
                    </td>
                    {/* Issue #751 — an order empties the cart it was placed from, so a
                        completed cart's count and total are not zero: they are the
                        order's, linked for a viewer the order page answers, and
                        otherwise not here. */}
                    {orderHref ? (
                      <td colSpan={2}>
                        <LocalizedLink href={orderHref} className="b2b-account__link">{t('account.orgCart.viewOrder')}</LocalizedLink>
                      </td>
                    ) : (
                      <>
                        <td>{cart.status === 'completed' ? '—' : cart.itemCount}</td>
                        <td>
                          {cart.status === 'completed' ? (
                            '—'
                          ) : (
                            <NetMoney locale={locale} money={cart.total} netLabel={t('commerce.common.net')} />
                          )}
                        </td>
                      </>
                    )}
                    <td>{formatDayAndTime(cart.lastActivityAt, locale, timeZone)}</td>
                    <td>
                      {cart.submittedForApprovalAt
                        ? formatDayAndTime(cart.submittedForApprovalAt, locale, timeZone)
                        : '—'}
                    </td>
                    <td>
                      <LocalizedLink href={`/organization/carts/${encodeURIComponent(cart.id)}`} className="b2b-account__link">
                        {cart.approvalStatus === 'pending'
                          ? t('account.orgCarts.review')
                          : t('account.common.open')}
                      </LocalizedLink>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
      )}
    </>
  );
}
