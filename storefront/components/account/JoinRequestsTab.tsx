import type { ReactNode } from 'react';
import type { CompanyJoinRequestView } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { tForLocale } from '../../lib/i18n/messages';
import { defineUrlErrors } from '../../lib/url-errors';
import {
  DecideJoinRequestDialog,
  type ApproveJoinRequestInput,
  type ApproveJoinRequestRefusal,
  type PlacementsAnswer,
} from './DecideJoinRequestDialog';
import { RejectJoinRequestButton } from './RejectJoinRequestButton';
import { TableScroll } from '../TableScroll';
import { formatDay } from '../../lib/i18n/moment';

/**
 * `specs/191-membership-join-requests/` (`contracts/storefront-api.md` §3 – §4;
 * FR-060 – FR-063, FR-107) — the members screen's *Join requests* tab, for the
 * company's administrators: the requests waiting for a decision, oldest first,
 * each with **Approve** (`DecideJoinRequestDialog`) and **Reject**
 * (`RejectJoinRequestButton`); then the ones decided in the last 90 days, an
 * approved row saying where the person was placed — *Approved — {name}*, or
 * *Approved into a branch* when the branch is outside this administrator's
 * reach. A Server Component; the dialogs are its client islands.
 */

const ROW_ACTION_CLASS = 'btn btn--outline btn--sm min-h-touch';

/** `/organization/members?tab=join-requests&error=<code>` — a code travels, never a sentence (issue #740). */
export const JOIN_REQUEST_ERRORS = defineUrlErrors({
  api: {
    ORGANIZATION_JOIN_REQUEST_DECIDED: 'account.joinRequests.error.decided',
  },
  own: { FAILED: 'account.joinRequests.error.failed' },
  generic: 'FAILED',
});

/** The tab is shown while a request waits or one was decided in the last 90 days (§4). */
export function showsJoinRequestsTab(counts: { pendingCount: number; decidedCount: number }): boolean {
  return counts.pendingCount > 0 || counts.decidedCount > 0;
}

function personOf(request: CompanyJoinRequestView): string {
  return `${request.registrant.firstName} ${request.registrant.lastName}`.trim() || request.registrant.email;
}

function outcomeOf(request: CompanyJoinRequestView, t: ReturnType<typeof tForLocale>): string {
  if (request.state === 'approved') {
    const name = request.placement?.organization?.name;
    return name
      ? format(t('account.joinRequests.approve.decided.approvedInto'), { name })
      : t('account.joinRequests.approve.decided.approvedIntoBranch');
  }
  if (request.state === 'rejected' || request.state === 'withdrawn' || request.state === 'expired') {
    return t(`account.joinRequests.state.${request.state}`);
  }
  return '—';
}

export function JoinRequestsTab({
  pending,
  decided,
  locale,
  timeZone,
  loadPlacements,
  approveAction,
  rejectAction,
}: {
  pending: readonly CompanyJoinRequestView[];
  decided: readonly CompanyJoinRequestView[];
  locale: string;
  timeZone: string;
  loadPlacements: (requestId: string, q?: string) => Promise<PlacementsAnswer>;
  approveAction: (input: ApproveJoinRequestInput) => Promise<{ refusal: ApproveJoinRequestRefusal } | void>;
  rejectAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  const t = tForLocale(locale);
  const date = (value: string | null): string => (value ? formatDay(value, locale, timeZone) : '—');
  return (
    <section aria-labelledby="join-requests-heading">
      <h2 id="join-requests-heading">{t('account.joinRequests.heading')}</h2>
      <p className="text-muted">{t('account.joinRequests.intro')}</p>

      <h3>{t('account.joinRequests.pending.heading')}</h3>
      {pending.length === 0 ? (
        <p>{t('account.joinRequests.pending.empty')}</p>
      ) : (
        <TableScroll label={t('account.joinRequests.pending.heading')}>
          <table className="b2b-account__table">
            <thead>
              <tr>
                <th>{t('account.joinRequests.col.person')}</th>
                <th>{t('account.joinRequests.col.note')}</th>
                <th>{t('account.joinRequests.col.sent')}</th>
                <th>{t('account.joinRequests.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {pending.map((request) => (
                <tr key={request.id}>
                  <td>
                    {personOf(request)}
                    {/* Issue #3386 — an address breaks anywhere rather than widen the column, so
                        on a phone the actions are a shorter scroll away. */}
                    <span className="block text-muted [overflow-wrap:anywhere]">{request.registrant.email}</span>
                  </td>
                  <td>{request.note ?? t('account.joinRequests.noNote')}</td>
                  <td>{date(request.submittedAt ?? request.createdAt)}</td>
                  <td>
                    <div className="flex flex-wrap gap-2">
                      <DecideJoinRequestDialog
                        request={{ id: request.id, version: request.version, registrantName: personOf(request) }}
                        locale={locale}
                        triggerClassName={ROW_ACTION_CLASS}
                        loadPlacements={loadPlacements}
                        approveAction={approveAction}
                      />
                      <RejectJoinRequestButton
                        requestId={request.id}
                        version={request.version}
                        registrantName={personOf(request)}
                        locale={locale}
                        triggerClassName={`${ROW_ACTION_CLASS} border-bad text-bad`}
                        rejectAction={rejectAction}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}

      {decided.length > 0 ? (
        <>
          <h3>{t('account.joinRequests.decided.heading')}</h3>
          <TableScroll label={t('account.joinRequests.decided.heading')}>
            <table className="b2b-account__table">
              <thead>
                <tr>
                  <th>{t('account.joinRequests.col.person')}</th>
                  <th>{t('account.joinRequests.col.outcome')}</th>
                  <th>{t('account.joinRequests.col.sent')}</th>
                </tr>
              </thead>
              <tbody>
                {decided.map((request) => (
                  <tr key={request.id}>
                    <td>{personOf(request)}</td>
                    <td>
                      {outcomeOf(request, t)}
                      {request.state === 'approved' && request.grantedRole ? <span className="text-muted"> · {request.grantedRole.name}</span> : null}
                    </td>
                    <td>{date(request.decidedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </>
      ) : null}
    </section>
  );
}
