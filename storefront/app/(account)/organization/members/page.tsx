import type { ReactNode } from 'react';
import { getSessionCookie } from '../../../../lib/session';
import { getMe } from '../../../../lib/api/account';
import { listPendingInvitations, listRoles } from '../../../../lib/api/organization';
import {
  listCompanyJoinRequests,
  listMembersWithJoinRequestCount,
  type CompanyJoinRequestView,
} from '../../../../lib/api/join-requests';
import { JOIN_REQUEST_ERRORS, JoinRequestsTab, showsJoinRequestsTab } from '../../../../components/account/JoinRequestsTab';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { getServerContext } from '../../../../lib/server-context';
import { tForLocale } from '../../../../lib/i18n/messages';
import { format } from '../../../../lib/i18n/format';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { organizationAreaAccess } from '../../../../lib/account/organization-area';
import { memberErrorKey, memberStatusKey } from '../../../../lib/account/organization-members';
import { RemoveMemberButton } from '../../../../components/account/RemoveMemberButton';
import { RevokeInvitationButton } from '../../../../components/account/RevokeInvitationButton';
import { changeRoleAction, inviteAction, removeAction, revokeAction } from './actions';
import { approveJoinRequestAction, loadJoinRequestPlacementsAction, rejectJoinRequestAction } from './join-request-actions';
import { TableScroll } from '../../../../components/TableScroll';
import { formatDay } from '../../../../lib/i18n/moment';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.members.heading'), robots: { index: false, follow: false } };
}

/**
 * Members list + invite form (T155 / FR-043). Backend enforces the
 * *Administrator* role via `requireCustomer` + a server-side role check; the
 * page asks the same of the session to say so rather than render an empty
 * screen.
 *
 * Feature 170 (FR-008, US 1.2, US 5): each member's role is a select of the
 * Organization's roles, named by the API in the page's language; an
 * invitation names its role, *Member* preselected. A personal Organization's
 * member — its Administrator — is sent to the account page (PR-3, FR-070a).
 *
 * Issue #740: an action's answer arrives as `?status=` or `?error=<code>`, and
 * the page shows only a sentence of its own for it — never text from the URL.
 */

/**
 * Issue #663 — the row controls in the storefront's own classes, the ones the
 * roles screen and the shopping lists already use: `industria-select` (the
 * catalogue toolbar's select) and `btn btn--outline btn--sm`, each grown to a
 * 44px target with `h-touch` / `min-h-touch` (Fitts's Law, WCAG 2.5.8). Save and
 * Remove look alike in size but not in tone: the destructive one takes the
 * role-deletion button's `border-bad text-bad`, its label still naming it, and
 * sits in its own column, away from Save.
 *
 * Issue #1178 — Remove ends a colleague's access at once, so it opens a
 * confirmation (`RemoveMemberButton`, the shopping lists' `ModalDialog`
 * alertdialog) naming the member rather than posting the removal from the row.
 * Issue #1214 — revoking a pending invitation is the same kind of step and
 * takes the same confirmation (`RevokeInvitationButton`), naming the address.
 */
const ROW_SELECT_CLASS = 'industria-select h-touch text-[13px]';
const ROW_ACTION_CLASS = 'btn btn--outline btn--sm min-h-touch';
const ROW_DESTRUCTIVE_CLASS = `${ROW_ACTION_CLASS} border-bad text-bad`;
const TAB_CLASS = 'btn btn--ghost btn--sm min-h-touch';

export default async function MembersPage({
  searchParams,
}: {
  /** `tab=join-requests` — `specs/191-membership-join-requests/` §4, the *Join requests* tab. */
  searchParams: Promise<{ status?: string; error?: string; tab?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const me = await getMe(session);
  const access = organizationAreaAccess(me, 'members');
  if (access === 'absent') return await localeRedirect('/account');
  const { locale, ctx, timeZone } = await getServerContext();
  const t = tForLocale(locale);
  if (access === 'refused') {
    return (
      <>
        <h1>{t('account.members.heading')}</h1>
        <p className="b2b-auth__error">{t('account.members.adminRequired')}</p>
      </>
    );
  }
  const [{ members, pendingJoinRequestCount }, pendingInvitations, roles] = await Promise.all([
    listMembersWithJoinRequestCount(session, ctx),
    listPendingInvitations(session, ctx),
    listRoles(session, ctx),
  ]);
  const params = await searchParams;
  // `specs/191-membership-join-requests/` §4 — the tab is shown while a request
  // waits (the members read counts them) or one was decided in 90 days, which
  // is asked only when nothing waits. A failed read hides nothing that waits.
  const decidedCount =
    pendingJoinRequestCount > 0
      ? 0
      : await listCompanyJoinRequests(session, { state: 'decided', pageSize: 1 }, ctx).then(
          (page) => page.meta.total,
          () => 0,
        );
  const joinRequestsShown = showsJoinRequestsTab({ pendingCount: pendingJoinRequestCount, decidedCount });
  const onJoinRequests = joinRequestsShown && params.tab === 'join-requests';
  const tabs = joinRequestsShown ? (
    // Issue #3386 — `.b2b-account__tabs` paints the link marked current as the open tab.
    <nav aria-label={t('account.members.heading')} className="b2b-account__tabs">
      <LocalizedLink
        href="/organization/members"
        className={TAB_CLASS}
        aria-current={onJoinRequests ? undefined : 'page'}
      >
        {t('account.members.tab.members')}
      </LocalizedLink>
      <LocalizedLink
        href="/organization/members?tab=join-requests"
        className={TAB_CLASS}
        aria-current={onJoinRequests ? 'page' : undefined}
      >
        {pendingJoinRequestCount > 0
          ? format(t('account.members.tab.joinRequestsCount'), { count: pendingJoinRequestCount.toLocaleString(locale) })
          : t('account.members.tab.joinRequests')}
      </LocalizedLink>
    </nav>
  ) : null;

  if (onJoinRequests) {
    const lists = await Promise.all([
      listCompanyJoinRequests(session, { state: 'pending', pageSize: 100 }, ctx),
      listCompanyJoinRequests(session, { state: 'decided', pageSize: 100 }, ctx),
    ]).catch((): null => null);
    const joinErrorKey = JOIN_REQUEST_ERRORS.errorKey(params.error);
    const joinStatusKey =
      params.status === 'approved' || params.status === 'rejected' ? (`account.joinRequests.status.${params.status}` as const) : null;
    return (
      <>
        <h1>{t('account.members.heading')}</h1>
        {tabs}
        {joinStatusKey ? (
          <p className="b2b-auth__success" role="status">
            {t(joinStatusKey)}
          </p>
        ) : null}
        {joinErrorKey ? (
          <p className="b2b-auth__error" role="alert">
            {t(joinErrorKey)}
          </p>
        ) : null}
        {lists ? (
          <JoinRequestsTab
            pending={lists[0].data as CompanyJoinRequestView[]}
            decided={lists[1].data as CompanyJoinRequestView[]}
            locale={locale}
            timeZone={timeZone}
            loadPlacements={loadJoinRequestPlacementsAction}
            approveAction={approveJoinRequestAction}
            rejectAction={rejectJoinRequestAction}
          />
        ) : (
          <p className="b2b-auth__error" role="alert">
            {t('account.joinRequests.unavailable')}{' '}
            <LocalizedLink href="/organization/members?tab=join-requests" className="b2b-account__link">
              {t('account.joinRequests.retry')}
            </LocalizedLink>
          </p>
        )}
      </>
    );
  }
  const memberRoleId = roles.find((r) => r.kind === 'member')?.id;
  const roleOptions = roles.map((r) => (
    <option key={r.id} value={r.id}>
      {r.name}
    </option>
  ));
  const statusKey = memberStatusKey(params.status);
  const errorKey = memberErrorKey(params.error);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1>{t('account.members.heading')}</h1>
        <LocalizedLink href="/organization/roles" className="btn btn--outline btn--sm min-h-touch">
          {t('account.members.manageRoles')}
        </LocalizedLink>
      </div>
      {tabs}
      {statusKey ? (
        <p className="b2b-auth__success" role="status">
          {t(statusKey)}
        </p>
      ) : null}
      {errorKey ? (
        <p className="b2b-auth__error" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      {/* Issue #3386 — the person in one column, the e-mail under the name, as the join requests
          tab shows a person: on a phone the role and the actions are then a shorter scroll away. */}
      <TableScroll label={t('account.members.heading')}>
        <table className="b2b-account__table">
          <thead>
            <tr>
              <th>{t('account.members.col.person')}</th>
              <th>{t('account.common.role')}</th>
              <th>{t('account.members.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.id}>
                <td>
                  {m.firstName} {m.lastName}
                  <small className="block text-muted [overflow-wrap:anywhere]">{m.email}</small>
                </td>
                <td>
                  <form action={changeRoleAction} className="flex flex-wrap items-center gap-2">
                    <input type="hidden" name="memberId" value={m.id} />
                    <select
                      name="roleId"
                      className={ROW_SELECT_CLASS}
                      defaultValue={m.organizationRole.id}
                      aria-label={format(t('account.members.roleOf'), { name: `${m.firstName} ${m.lastName}` })}
                    >
                      {roleOptions}
                    </select>
                    <button type="submit" className={ROW_ACTION_CLASS}>
                      {t('account.common.save')}
                    </button>
                  </form>
                </td>
                <td>
                  {m.id === me.customerAccount.id ? null : (
                    <RemoveMemberButton
                      memberId={m.id}
                      memberName={`${m.firstName} ${m.lastName}`.trim() || m.email}
                      memberEmail={m.email}
                      locale={locale}
                      triggerClassName={ROW_DESTRUCTIVE_CLASS}
                      removeAction={removeAction}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>

      {pendingInvitations.length > 0 ? (
        <>
          <h2>{t('account.members.pending.heading')}</h2>
          <TableScroll label={t('account.members.pending.heading')}>
            <table className="b2b-account__table">
              <thead>
                <tr>
                  <th>{t('account.common.email')}</th>
                  <th>{t('account.common.role')}</th>
                  <th>{t('account.members.pending.sent')}</th>
                  <th>{t('account.members.pending.expires')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {pendingInvitations.map((inv) => (
                  <tr key={inv.id}>
                    <td>{inv.email}</td>
                    <td>{inv.organizationRole.name}</td>
                    <td>{formatDay(inv.createdAt, locale, timeZone)}</td>
                    <td>{formatDay(inv.expiresAt, locale, timeZone)}</td>
                    <td>
                      <RevokeInvitationButton
                        invitationId={inv.id}
                        email={inv.email}
                        locale={locale}
                        triggerClassName={ROW_DESTRUCTIVE_CLASS}
                        revokeAction={revokeAction}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </>
      ) : null}

      <h2>{t('account.members.invite.heading')}</h2>
      <form action={inviteAction} className="b2b-auth__form">
        <div className="b2b-auth__row">
          <div className="b2b-auth__field">
            <label htmlFor="invite-email">{t('account.common.email')}</label>
            <input id="invite-email" name="email" type="email" required placeholder=" " />
          </div>
          <div className="b2b-auth__field">
            <label htmlFor="invite-role">{t('account.common.role')}</label>
            <select id="invite-role" name="roleId" defaultValue={memberRoleId}>
              {roleOptions}
            </select>
          </div>
        </div>
        <div className="b2b-auth__actions">
          <button type="submit">{t('account.members.invite.submit')}</button>
        </div>
      </form>
    </>
  );
}
