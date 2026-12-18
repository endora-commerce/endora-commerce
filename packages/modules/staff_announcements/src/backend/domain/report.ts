import type {
  StaffAnnouncementRecipientState,
  StaffAnnouncementReportFilter,
  StaffAnnouncementReportRow,
  StaffAnnouncementReportTotals,
} from '@endora-commerce/contracts';

/**
 * The read report (`specs/212-staff-announcements/` data-model §3, research
 * R-9, FR-013–FR-015b) — a pure classification of the recipient rows, so the
 * route reads twice (the rows, then the live accounts in one `findByIds`) and
 * this decides.
 *
 * Per row, `done` is the first read when the announcement does not ask for an
 * acknowledgement and the acknowledgement when it does. A row that is not done
 * counts as **outstanding** while its person is active and as **no longer
 * active** otherwise; an erased row is always no longer active. So
 * `done + outstanding + noLongerActive = recipients`, whatever the mix.
 *
 * Activity is live for a published announcement and frozen for a withdrawn one
 * (`inactive_at_withdrawal`), so a withdrawn report stays as it was.
 */

/** A recipient row as stored (`staff_announcement_recipients`). */
export interface ReportRecipientRow {
  id: string;
  adminUserId: string | null;
  roleIdAtPublication: string | null;
  roleNameAtPublication: string | null;
  firstReadAt: Date | null;
  acknowledgedAt: Date | null;
  inactiveAtWithdrawal: boolean | null;
  erasedAt: Date | null;
}

/** A recipient's account as it is now: its display name, and whether it is active. */
export interface ReportAccount {
  name: string | null;
  active: boolean;
}

export interface ReportAnnouncement {
  status: 'published' | 'withdrawn';
  requiresAcknowledgement: boolean;
}

export interface Report {
  totals: StaffAnnouncementReportTotals;
  rows: StaffAnnouncementReportRow[];
}

interface Classified {
  row: StaffAnnouncementReportRow;
  outstanding: boolean;
}

function stateOf(r: ReportRecipientRow, requiresAcknowledgement: boolean): StaffAnnouncementRecipientState {
  if (r.erasedAt !== null) return 'former';
  if (!requiresAcknowledgement) return r.firstReadAt ? 'read' : 'not_read';
  if (r.acknowledgedAt) return 'acknowledged';
  return r.firstReadAt ? 'read_not_acknowledged' : 'not_read';
}

function classify(
  announcement: ReportAnnouncement,
  r: ReportRecipientRow,
  accounts: ReadonlyMap<string, ReportAccount>,
): Classified {
  const state = stateOf(r, announcement.requiresAcknowledgement);
  if (r.erasedAt !== null || r.adminUserId === null) {
    return {
      outstanding: false,
      row: {
        recipientId: r.id,
        person: null,
        roleAtPublication: null,
        state: 'former',
        noLongerActive: true,
        firstReadAt: null,
        acknowledgedAt: null,
      },
    };
  }
  const account = accounts.get(r.adminUserId);
  const done = announcement.requiresAcknowledgement ? r.acknowledgedAt !== null : r.firstReadAt !== null;
  const active =
    announcement.status === 'withdrawn' ? r.inactiveAtWithdrawal === false : account?.active === true;
  return {
    outstanding: !done && active,
    row: {
      recipientId: r.id,
      person: { id: r.adminUserId, name: account?.name ?? null },
      roleAtPublication: { id: r.roleIdAtPublication, name: r.roleNameAtPublication },
      state,
      noLongerActive: !done && !active,
      firstReadAt: r.firstReadAt?.toISOString() ?? null,
      acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
    },
  };
}

function byOutstandingThenName(a: Classified, b: Classified): number {
  if (a.outstanding !== b.outstanding) return a.outstanding ? -1 : 1;
  const an = a.row.person?.name ?? null;
  const bn = b.row.person?.name ?? null;
  if (an !== bn) {
    if (an === null) return 1;
    if (bn === null) return -1;
    const byName = an.localeCompare(bn);
    if (byName !== 0) return byName;
  }
  return a.row.recipientId.localeCompare(b.row.recipientId);
}

export function buildReport(
  announcement: ReportAnnouncement,
  recipients: readonly ReportRecipientRow[],
  accounts: ReadonlyMap<string, ReportAccount>,
  filter: StaffAnnouncementReportFilter = 'all',
): Report {
  const classified = recipients.map((r) => classify(announcement, r, accounts));
  const live = recipients.filter((r) => r.erasedAt === null);
  const totals: StaffAnnouncementReportTotals = {
    recipients: recipients.length,
    read: live.filter((r) => r.firstReadAt !== null).length,
    acknowledged: announcement.requiresAcknowledgement
      ? live.filter((r) => r.acknowledgedAt !== null).length
      : null,
    outstanding: classified.filter((c) => c.outstanding).length,
    noLongerActive: classified.filter((c) => c.row.noLongerActive).length,
  };
  const rows = classified
    .filter((c) => filter === 'all' || c.outstanding)
    .sort(byOutstandingThenName)
    .map((c) => c.row);
  return { totals, rows };
}
