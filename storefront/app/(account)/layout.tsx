import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { getSessionCookie, clearSessionCookie } from '../../lib/session';
import { getGuestAvailability } from '../../lib/api/returns-guest';
import { isReturnsEntryPath, signedOutReturnsTarget } from '../../lib/returns/guest';
import { withdrawalEntry } from '../../lib/returns/withdrawal';
import { getMe } from '../../lib/api/account';
import { listOrganizationCarts } from '../../lib/api/cart';
import { getUnreadNotificationCount } from '../../lib/api/customer-notifications';
import { offersConsentsPage } from '../../lib/consent/own-consents';
import { CONSENTS_PATH, CONSENTS_SIGN_IN_PATH } from '../../lib/consent/withdraw-landing';
import { getRelatedPayersAvailability } from '../../lib/api/related-payers';
import { logoutCustomer } from '../../lib/api/auth';
import { StorefrontApiError } from '../../lib/api/client';
import { ImpersonationBanner } from '../../components/ImpersonationBanner';
import { AccountMenu, type AccountMenuEntry } from '../../components/account/AccountMenu';
import { SignOutButton } from '../../components/account/SignOutButton';
import { showsPaidOrders } from '../../components/account/PaidOrders';
import { showsPayers } from '../../components/account/Payers';
import { localeRedirect } from '../../lib/i18n/navigation';
import { getServerContext } from '../../lib/server-context';
import { tForLocale, type MessageKey } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';
import {
  isCompanyOrganization,
  isPersonalOrganization,
  organizationAreaAccess,
} from '../../lib/account/organization-area';

/** The customer's newsletter page: where signing in from it leads back to (issue #3177). */
const NEWSLETTER_PATH = '/newsletter';

/**
 * Authenticated route-group layout (T154 + T155). Loads `/me` once for the
 * sidebar so individual pages don't have to re-fetch the customer just to
 * render the navigation. If the session is missing or expired, the layout
 * redirects to `/login?next=...` instead of leaking a half-rendered page.
 *
 * Feature 170 (FR-057, FR-070a): *Members* and *Roles* are offered to the
 * Organization's administrators and *Carts to approve* to the members holding
 * `carts.approve`, with the count of carts waiting — none of the three in a
 * personal Organization, whose member is its Administrator
 * (`lib/account/organization-area.ts`). Nor, since issue #757, the
 * *Organization* and *Org addresses* links or the Organization's name under the
 * customer's: a personal Organization is not a company.
 *
 * `specs/173-b2c-address-book-merge/` (OD-11) — every customer has one address
 * book, their Organization's, and one entry for it: *My addresses*
 * (`/addresses`) for a B2C customer, *Organization addresses* for a company
 * member, none for a customer with no Organization. Neither page depends on
 * `customers`, which can be switched off.
 */
export default async function AccountLayout({
  children,
}: {
  children: ReactNode;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(await signedOutTarget());

  let me;
  try {
    me = await getMe(session);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 401) {
      return await localeRedirect(
        `/session-expired?next=${withdrawalEntry(await requestPath()) ?? ((await fromNewsletter()) ? NEWSLETTER_PATH : '/account')}`,
      );
    }
    throw err;
  }

  const { locale, ctx, modules } = await getServerContext();
  const t = tForLocale(locale);
  // `specs/179-rfq-and-customer-notifications/` FR-051c — read only while the
  // centre is present; the root layout reads the same count (one call, `cache`).
  const notifications = modules.isPresent('customer_notifications');
  // Spec 215 — *E-mail consents* belongs to no module that can be switched off. Asked beside the rest.
  const consentsOffered = offersConsentsPage(session, ctx.salesChannelCode, ctx.locale);
  const unread = notifications ? await getUnreadNotificationCount(session, ctx.salesChannelCode, ctx.locale) : 0;
  const company = organizationAreaAccess(me, 'summary') === 'allowed';
  const manages = organizationAreaAccess(me, 'members') === 'allowed';
  const approves = organizationAreaAccess(me, 'carts') === 'allowed';
  const waiting = approves ? await pendingCartCount(session) : null;
  // `specs/182-related-payers/` FR-002 — off on this channel, the module present, both entries are
  // as absent as the routes behind them. Read only when one of them would otherwise be offered.
  const offersPaidOrders = showsPaidOrders(me, modules);
  const offersPayers = showsPayers(me, modules);
  const payersOnChannel = offersPaidOrders || offersPayers ? await getRelatedPayersAvailability(session, ctx) : false;
  const offersConsents = await consentsOffered;

  // Constitution XVII item 5 (issue #666) — a link to a module's pages is offered only while that
  // module is present. `orders`, `organizations` and `addresses` declare
  // `activation.nonDeactivatable`, so their links stay unconditional.
  const entries: AccountMenuEntry[] = [];
  const offer = (when: boolean, href: string, label: string): void => {
    if (when) entries.push({ href, label });
  };
  const counted = (count: number | null, plain: MessageKey, withCount: MessageKey): string =>
    count ? format(t(withCount), { count: count.toLocaleString(locale) }) : t(plain);

  offer(true, '/account', t('account.nav.profile'));
  // Second, after the profile (Serial Position), with the unread count in text.
  offer(notifications, '/account/notifications', counted(unread, 'account.nav.notifications', 'account.nav.notificationsCount'));
  offer(isPersonalOrganization(me.organization), '/addresses', t('account.nav.addresses'));
  offer(true, '/account/password', t('account.nav.password'));
  offer(modules.isPresent('newsletter'), NEWSLETTER_PATH, t('account.nav.newsletter'));
  offer(offersConsents, CONSENTS_PATH, t('account.nav.communicationConsents'));
  // Order placement, RFQ submission, shopping lists, and quick order all require an Organization
  // (the backend 422s for org-less callers), so these features — and the Organization pages — are
  // shown only to org-bound customers (feature 040, FR-003).
  if (me.organization) {
    offer(true, '/orders', t('account.nav.orders'));
    // `specs/182-related-payers/` FR-070 — beside the orders this Organization places.
    offer(offersPaidOrders && payersOnChannel, '/paid-orders', t('account.nav.paidOrders'));
    // `specs/182-related-payers/` FR-047 — payers, requests and the buyers we pay for.
    offer(offersPayers && payersOnChannel, '/payers', t('account.nav.payers'));
    offer(modules.isPresent('returns'), '/returns', t('account.nav.returns'));
    offer(modules.isPresent('product_reviews'), '/account/reviews', t('reviews.account.nav'));
    offer(modules.isPresent('quote_requests'), '/quote-requests', t('account.nav.quoteRequests'));
    offer(modules.isPresent('shopping_lists'), '/shopping-lists', t('account.nav.shoppingLists'));
    // Issue #359 — the ordering preferences are `quick_order`'s defaults
    // (`/api/v1/quick-order/preferences`), so the link follows that module, beside the quick order.
    offer(modules.isPresent('quick_order'), '/quick-order', t('account.nav.quickOrder'));
    offer(modules.isPresent('quick_order'), '/preferences', t('account.nav.preferences'));
    offer(company, '/organization', t('account.nav.organization'));
    offer(company, '/organization/addresses', t('account.nav.organizationAddresses'));
    offer(manages, '/organization/members', t('account.nav.members'));
    offer(manages, '/organization/roles', t('account.nav.roles'));
    offer(
      approves,
      '/organization/carts?approval=pending',
      counted(waiting, 'account.nav.cartsToApprove', 'account.nav.cartsToApproveCount'),
    );
  }

  return (
    <section className="b2b-account">
      {me.impersonation ? (
        <div style={{ gridColumn: '1 / -1' }}>
          <ImpersonationBanner locale={locale}
            impersonatorAdminUserId={me.impersonation.impersonatorAdminUserId}
          />
        </div>
      ) : null}
      <aside className="b2b-account__nav" aria-label={t('nav.account')}>
        <strong>{me.customerAccount.firstName} {me.customerAccount.lastName}</strong>
        {me.organization && isCompanyOrganization(me.organization) ? (
          <span className="muted">{me.organization.name}</span>
        ) : null}
        <AccountMenu entries={entries} label={t('account.nav.menu')}>
          <SignOutButton signOut={logoutAction} locale={locale} />
        </AccountMenu>
      </aside>
      <div className="b2b-account__panel">{children}</div>
    </section>
  );
}

async function requestPath(): Promise<string | null> {
  return (await headers()).get('x-pathname');
}

/** Whether the visitor asked for the newsletter page. Not while its module is off: there is no page to come back to. */
async function fromNewsletter(): Promise<boolean> {
  return (await requestPath()) === NEWSLETTER_PATH && (await getServerContext()).modules.isPresent('newsletter');
}

/**
 * Where a signed-out visitor is sent. `/login?next=/account`, except for *E-mail consents*, which an
 * e-mail may lead to (spec 215), for the newsletter page (issue #3177), and for the two returns
 * entry pages (`specs/181-guest-complaints/` design review F-1): there it is the pages' own
 * answer — the guest entry while guest complaints are in effect, otherwise sign-in with the
 * page and its query kept (180 D-14). The layout renders beside the page and may answer
 * first, so it must not answer differently. The middleware hands the path and the query to
 * the render (`x-pathname`, `x-search`).
 */
async function signedOutTarget(): Promise<string> {
  const pathname = await requestPath();
  if (pathname === CONSENTS_PATH) return CONSENTS_SIGN_IN_PATH;
  if (await fromNewsletter()) return `/login?next=${NEWSLETTER_PATH}`;
  // Issue #905 — the link of an order's confirmation e-mail leads through signing in to its form.
  const withdrawal = withdrawalEntry(pathname);
  if (withdrawal) return `/login?next=${encodeURIComponent(withdrawal)}`;
  if (!isReturnsEntryPath(pathname)) return '/login?next=/account';
  const { ctx } = await getServerContext();
  return signedOutReturnsTarget(`${pathname}${(await headers()).get('x-search') ?? ''}`, await getGuestAvailability({ ctx }));
}

/**
 * How many of the Organization's carts await an answer, or `null` when the
 * count cannot be read — the link is offered either way, only its count is not.
 */
async function pendingCartCount(session: string): Promise<number | null> {
  try {
    const res = await listOrganizationCarts({ session }, { approvalStatus: ['pending'] });
    return res.meta.totalCount;
  } catch {
    return null;
  }
}

async function logoutAction(): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  await logoutCustomer(session);
  await clearSessionCookie();
  return await localeRedirect('/login');
}
