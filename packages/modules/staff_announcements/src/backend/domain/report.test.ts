import { describe, expect, it } from 'vitest';
import { buildReport, type ReportAccount, type ReportRecipientRow } from './report.js';

const T1 = new Date('2026-12-10T09:00:00.000Z');
const T2 = new Date('2026-12-10T10:00:00.000Z');
const ROLE = '11111111-1111-4111-8111-111111111111';

let seq = 0;
function uuid(): string {
  seq += 1;
  return `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
}

function row(overrides: Partial<ReportRecipientRow> = {}): ReportRecipientRow {
  return {
    id: uuid(),
    adminUserId: uuid(),
    roleIdAtPublication: ROLE,
    roleNameAtPublication: 'Sales',
    firstReadAt: null,
    acknowledgedAt: null,
    inactiveAtWithdrawal: null,
    erasedAt: null,
    ...overrides,
  };
}

function erased(): ReportRecipientRow {
  return row({ adminUserId: null, roleIdAtPublication: null, roleNameAtPublication: null, erasedAt: T2 });
}

const active = (name = 'Ann Active'): ReportAccount => ({ name, active: true });
const inactive = (name = 'Ian Inactive'): ReportAccount => ({ name, active: false });

function accountsFor(rows: ReportRecipientRow[], pick: (r: ReportRecipientRow) => ReportAccount | undefined) {
  const map = new Map<string, ReportAccount>();
  for (const r of rows) {
    const account = pick(r);
    if (r.adminUserId && account) map.set(r.adminUserId, account);
  }
  return map;
}

describe('buildReport — without acknowledgement (data-model §3)', () => {
  const announcement = { status: 'published' as const, requiresAcknowledgement: false };

  it('classifies read, not read, not read and no longer active, and erased', () => {
    const read = row({ firstReadAt: T1 });
    const unread = row();
    const gone = row();
    const formerly = erased();
    const rows = [read, unread, gone, formerly];
    const accounts = accountsFor(rows, (r) => (r === gone ? inactive() : active()));

    const report = buildReport(announcement, rows, accounts);
    const byId = new Map(report.rows.map((r) => [r.recipientId, r]));

    expect(byId.get(read.id)).toMatchObject({ state: 'read', noLongerActive: false, firstReadAt: T1.toISOString() });
    expect(byId.get(unread.id)).toMatchObject({ state: 'not_read', noLongerActive: false });
    expect(byId.get(gone.id)).toMatchObject({ state: 'not_read', noLongerActive: true });
    expect(byId.get(formerly.id)).toMatchObject({
      state: 'former',
      noLongerActive: true,
      person: null,
      roleAtPublication: null,
    });
    expect(report.totals).toEqual({ recipients: 4, read: 1, acknowledged: null, outstanding: 1, noLongerActive: 2 });
  });

  it('counts a person deactivated after reading as read', () => {
    const r = row({ firstReadAt: T1 });
    const report = buildReport(announcement, [r], accountsFor([r], () => inactive()));
    expect(report.rows[0]).toMatchObject({ state: 'read', noLongerActive: false });
    expect(report.totals).toMatchObject({ read: 1, outstanding: 0, noLongerActive: 0 });
  });

  it('treats an account that no longer resolves as no longer active, with no name', () => {
    const r = row();
    const report = buildReport(announcement, [r], new Map());
    expect(report.rows[0]).toMatchObject({ state: 'not_read', noLongerActive: true, person: { id: r.adminUserId, name: null } });
    expect(report.totals).toMatchObject({ outstanding: 0, noLongerActive: 1 });
  });
});

describe('buildReport — with acknowledgement', () => {
  const announcement = { status: 'published' as const, requiresAcknowledgement: true };

  it('classifies acknowledged, read not acknowledged and not read; read counts every first read', () => {
    const acked = row({ firstReadAt: T1, acknowledgedAt: T2 });
    const readOnly = row({ firstReadAt: T1 });
    const unread = row();
    const readOnlyInactive = row({ firstReadAt: T1 });
    const ackedInactive = row({ firstReadAt: T1, acknowledgedAt: T2 });
    const rows = [acked, readOnly, unread, readOnlyInactive, ackedInactive, erased()];
    const accounts = accountsFor(rows, (r) => (r === readOnlyInactive || r === ackedInactive ? inactive() : active()));

    const report = buildReport(announcement, rows, accounts);
    const byId = new Map(report.rows.map((r) => [r.recipientId, r]));

    expect(byId.get(acked.id)?.state).toBe('acknowledged');
    expect(byId.get(readOnly.id)).toMatchObject({ state: 'read_not_acknowledged', noLongerActive: false });
    expect(byId.get(unread.id)).toMatchObject({ state: 'not_read', noLongerActive: false });
    expect(byId.get(readOnlyInactive.id)).toMatchObject({ state: 'read_not_acknowledged', noLongerActive: true });
    expect(byId.get(ackedInactive.id)).toMatchObject({ state: 'acknowledged', noLongerActive: false });
    expect(report.totals).toEqual({ recipients: 6, read: 4, acknowledged: 2, outstanding: 2, noLongerActive: 2 });
  });
});

describe('buildReport — withdrawn announcements are frozen (R-9)', () => {
  it('classifies activity by inactive_at_withdrawal, not by the live account', () => {
    const announcement = { status: 'withdrawn' as const, requiresAcknowledgement: false };
    const wasActive = row({ inactiveAtWithdrawal: false });
    const wasInactive = row({ inactiveAtWithdrawal: true });
    const rows = [wasActive, wasInactive];
    // Live state says the opposite of the frozen one.
    const accounts = accountsFor(rows, (r) => (r === wasActive ? inactive() : active()));

    const report = buildReport(announcement, rows, accounts);
    const byId = new Map(report.rows.map((r) => [r.recipientId, r]));
    expect(byId.get(wasActive.id)?.noLongerActive).toBe(false);
    expect(byId.get(wasInactive.id)?.noLongerActive).toBe(true);
    expect(report.totals).toMatchObject({ outstanding: 1, noLongerActive: 1 });
  });
});

describe('buildReport — ordering and the outstanding filter (US3 AS-2/AS-3)', () => {
  it('lists outstanding rows first, then by name; the filter keeps only outstanding rows and every total', () => {
    const announcement = { status: 'published' as const, requiresAcknowledgement: false };
    const zed = row({ firstReadAt: T1 });
    const amy = row();
    const bob = row();
    const rows = [zed, amy, bob];
    const names = new Map([
      [zed.adminUserId!, active('Zed')],
      [amy.adminUserId!, active('Amy')],
      [bob.adminUserId!, active('Bob')],
    ]);
    const all = buildReport(announcement, rows, names);
    expect(all.rows.map((r) => r.person?.name)).toEqual(['Amy', 'Bob', 'Zed']);

    const outstanding = buildReport(announcement, rows, names, 'outstanding');
    expect(outstanding.rows.map((r) => r.person?.name)).toEqual(['Amy', 'Bob']);
    expect(outstanding.totals).toEqual(all.totals);
  });
});

describe('buildReport — invariant done + outstanding + noLongerActive = recipients', () => {
  it('holds over every combination of read, acknowledged, active and erased, in both modes', () => {
    const variants: Array<{ r: ReportRecipientRow; account?: ReportAccount | undefined }> = [];
    for (const firstRead of [null, T1]) {
      for (const ack of firstRead ? [null, T2] : [null]) {
        for (const liveActive of [true, false, undefined]) {
          variants.push({
            r: row({ firstReadAt: firstRead, acknowledgedAt: ack }),
            account: liveActive === undefined ? undefined : liveActive ? active() : inactive(),
          });
        }
      }
    }
    variants.push({ r: erased() });
    const rows = variants.map((v) => v.r);
    const accounts = new Map<string, ReportAccount>();
    for (const v of variants) if (v.r.adminUserId && v.account) accounts.set(v.r.adminUserId, v.account);

    for (const requiresAcknowledgement of [false, true]) {
      for (const status of ['published', 'withdrawn'] as const) {
        const frozenRows = status === 'withdrawn'
          ? rows.map((r, i) => (r.erasedAt ? r : { ...r, inactiveAtWithdrawal: i % 2 === 0 }))
          : rows;
        const { totals } = buildReport({ status, requiresAcknowledgement }, frozenRows, accounts);
        const done = requiresAcknowledgement ? (totals.acknowledged ?? -1) : totals.read;
        expect(done + totals.outstanding + totals.noLongerActive, `${status} ack=${requiresAcknowledgement}`).toBe(
          totals.recipients,
        );
        expect(totals.recipients).toBe(rows.length);
      }
    }
  });
});
