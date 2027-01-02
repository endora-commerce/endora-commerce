import { describe, expect, it } from 'vitest';
import { refundAnomaliesOf } from '@endora-commerce/contracts';
import { checkRefundAnomaly, reasonForRecords, reportRefundAnomaly, withRefundAnomalies } from './refund-anomalies.js';

/** Issue #4036 — what an attempt keeps of the refunds that were reported and could not simply be booked. */
const FAILED = { reason: 'refund_failed_after_issue', externalRefundId: 're_1' };
type Details = Record<string, unknown>;
const write = (previous: Details | null, patch: Details): Details => ({ ...(previous ?? {}), ...withRefundAnomalies(previous, patch).details });

describe('refund anomalies of a payment', () => {
  it('keeps every one, oldest first, with the latest under the published key', () => {
    const first = write({ source: 'acme' }, { refundAnomaly: FAILED });
    const both = write(first, { refundAnomaly: { reason: 'refund_amount_missing', reportedAt: '2026-12-08T10:00:00.000Z' } });
    expect(refundAnomaliesOf(both).map((entry) => entry.reason)).toEqual(['refund_failed_after_issue', 'refund_amount_missing']);
    expect(both['refundAnomaly']).toEqual(refundAnomaliesOf(both)[1]);
    expect(both['source']).toBe('acme');
    for (const entry of refundAnomaliesOf(both)) {
      expect(entry.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(entry.reportedAt).not.toBeNull();
      expect(entry.checkedAt).toBeNull();
    }
  });

  it('loses none to a write that says nothing of them, or empties them', () => {
    const kept = write(null, { refundAnomaly: FAILED });
    for (const patch of [{ alias: 'A1' }, { refundAnomaly: null }, { refundAnomalies: [] }]) {
      expect(refundAnomaliesOf(write(kept, patch))).toEqual(refundAnomaliesOf(kept));
    }
  });

  it('takes a repeat for the one it keeps, so a checked one stays checked', () => {
    const kept = write(null, { refundAnomaly: FAILED });
    const id = refundAnomaliesOf(kept)[0]!.id;
    const checked = checkRefundAnomaly(kept, id, new Date('2026-12-09T10:00:00.000Z'))!;
    expect(checked.changed).toBe(true);
    const repeated = withRefundAnomalies(checked.details, { refundAnomaly: FAILED });
    expect(repeated.added).toEqual([]);
    expect(refundAnomaliesOf(repeated.details)).toMatchObject([{ id, checkedAt: '2026-12-09T10:00:00.000Z' }]);
    expect(checkRefundAnomaly(checked.details, id, new Date())!.changed).toBe(false);
    expect(checkRefundAnomaly(checked.details, 'another', new Date())).toBeNull();
    // Another refund is another report.
    expect(withRefundAnomalies(checked.details, { refundAnomaly: { ...FAILED, externalRefundId: 're_2' } }).added).toHaveLength(1);
  });

  it('counts a repeat that nothing tells apart while the first is open, and starts anew once it was checked', () => {
    const report = { refundAnomaly: { reason: 'refund_amount_missing', reportedCount: 9 } };
    const other = { refundAnomaly: FAILED };
    let details = write(write(null, other), report);
    expect(refundAnomaliesOf(details)[1]).not.toHaveProperty('reportedCount');
    for (let n = 2; n <= 300; n += 1) {
      const written = withRefundAnomalies(details, report);
      expect(written).toMatchObject({ added: [], changed: true });
      details = { ...details, ...written.details };
    }
    const [first, counted] = refundAnomaliesOf(details);
    expect(refundAnomaliesOf(details)).toHaveLength(2);
    expect([first!.externalRefundId, counted!.reportedCount]).toEqual(['re_1', 300]);
    expect(details['refundAnomaly']).toEqual(counted);

    const checked = checkRefundAnomaly(details, counted!.id, new Date())!.details;
    const next = withRefundAnomalies(checked, report);
    expect(next.added).toHaveLength(1);
    expect(next.added[0]).not.toHaveProperty('reportedCount');
    expect(refundAnomaliesOf(next.details)[1]).toMatchObject({ reportedCount: 300, checkedAt: expect.any(String) });
  });

  it('does not let a writer say it was checked', () => {
    const kept = write(null, { refundAnomaly: { ...FAILED, checkedAt: '2026-12-09T10:00:00.000Z' } });
    expect(refundAnomaliesOf(kept)[0]!.checkedAt).toBeNull();
  });

  it('adds what a list written by a module has more, and keeps its own', () => {
    const at = (day: number): string => `2026-12-0${day}T10:00:00.000Z`;
    // Written by a module straight into the details, before this release.
    const legacy = {
      refundAnomaly: { reason: 'b', reportedAt: at(2) },
      refundAnomalies: [{ reason: 'a', reportedAt: at(1) }, { reason: 'b', reportedAt: at(2) }],
    };
    expect(refundAnomaliesOf(legacy).map((entry) => entry.id)).toEqual([at(1), at(2)]);
    const checked = checkRefundAnomaly(legacy, at(1), new Date(at(5)))!.details;
    const core = write(checked, { refundAnomaly: { reason: 'c', reportedAt: at(3) } });
    // The module appends to the list as it knows it, without the one of the platform.
    const list = [...legacy.refundAnomalies, { reason: 'd', reportedAt: at(4) }];
    const both = withRefundAnomalies(core, { refundAnomaly: list.at(-1), refundAnomalies: list });
    expect(both.added.map((entry) => entry.reason)).toEqual(['d']);
    expect(refundAnomaliesOf(both.details).map((entry) => [entry.reason, entry.checkedAt])).toEqual([
      ['a', at(5)], ['b', null], ['c', null], ['d', null],
    ]);
  });

  it('keeps the last twenty', () => {
    let details: Details = {};
    for (let n = 1; n <= 25; n += 1) details = write(details, { refundAnomaly: { ...FAILED, externalRefundId: `re_${n}` } });
    const kept = refundAnomaliesOf(details);
    expect(kept).toHaveLength(20);
    expect([kept[0]!.externalRefundId, kept[19]!.externalRefundId]).toEqual(['re_6', 're_25']);
  });

  it('does not bring back what the limit dropped, from a list a module keeps or from a repeat', () => {
    let details: Details = {};
    const all: Details[] = [];
    for (let n = 1; n <= 23; n += 1) {
      const report = { reason: 'acme', reportedAt: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString() };
      details = write(details, { refundAnomaly: report });
      all.push({ ...refundAnomaliesOf(details).at(-1)! });
    }
    // With the ids as it read them, with the time alone, and the oldest one on its own.
    expect(withRefundAnomalies(details, { refundAnomalies: all.map(({ id }) => ({ id, reason: 'acme' })) }).added).toEqual([]);
    expect(withRefundAnomalies(details, { refundAnomalies: all.map(({ reportedAt }) => ({ reason: 'acme', reportedAt })) }).added).toEqual([]);
    expect(withRefundAnomalies(details, { refundAnomaly: { reason: 'acme', reportedAt: all[0]!['reportedAt'] } }).added).toEqual([]);
    // Neither a later write nor a module's own value for it makes it forget.
    const later = write(write(details, { refundAnomaliesForgotten: [] }), { alias: 'A1' });
    expect(withRefundAnomalies(later, { refundAnomalies: all }).added).toEqual([]);
    // Hashes only: neither a module's text nor an id.
    for (const mark of later['refundAnomaliesForgotten'] as string[]) expect(mark).toMatch(/^(id|at|of):[0-9a-f]{16}(\*\d+)?$/);
  });

  it('adds no list entry that nothing tells apart from a known one, and adds a first one once', () => {
    const list = [{ reason: 'acme' }];
    const first = withRefundAnomalies(null, { refundAnomaly: list[0], refundAnomalies: list });
    expect(first.added).toHaveLength(1);
    for (let n = 0; n < 3; n += 1) {
      expect(withRefundAnomalies(first.details, { refundAnomaly: list[0], refundAnomalies: list }).added).toEqual([]);
    }
    expect(withRefundAnomalies(first.details, { refundAnomalies: [...list, { reason: 'acme', externalRefundId: 're_7' }] }).added).toHaveLength(1);
  });

  it('counts two refunds of one amount, and takes a list with both for the same two', () => {
    const report = { reason: 'acme', reportedRefundedAmount: '10.00', currency: 'PLN' };
    const count = (details: Details): unknown[] => refundAnomaliesOf(details).map((entry) => entry.reportedCount);
    const two = write(write(null, { refundAnomaly: report }), { refundAnomaly: report });
    expect(count(two)).toEqual([2]);
    expect(withRefundAnomalies(two, { refundAnomaly: report, refundAnomalies: [report, report] })).toMatchObject({ added: [], changed: false });
    const three = write(two, { refundAnomalies: [report, report, report] });
    expect(count(three)).toEqual([3]);
    // The list as it was read, and with one more.
    const read = refundAnomaliesOf(three);
    expect(withRefundAnomalies(three, { refundAnomalies: read }).changed).toBe(false);
    const four = write(three, { refundAnomalies: [...read, report] });
    expect(count(four)).toEqual([4]);
    expect(withRefundAnomalies(four, { refundAnomalies: [...read, report] }).changed).toBe(false);
    // Checked ones are still known to the list; only one more is a new report.
    const checked = checkRefundAnomaly(two, refundAnomaliesOf(two)[0]!.id, new Date())!.details;
    expect(withRefundAnomalies(checked, { refundAnomalies: [report, report] }).changed).toBe(false);
    expect(withRefundAnomalies(checked, { refundAnomalies: [report, report, report] }).added).toHaveLength(1);
    // Another time is another report.
    const timed = { ...report, reportedAt: '2026-12-08T10:00:00.000Z' };
    const known = write(null, { refundAnomalies: [timed] });
    expect(withRefundAnomalies(known, { refundAnomaly: { ...timed, reportedAt: '2026-12-08T11:00:00.000Z' } }).added).toHaveLength(1);
    expect(count(write(known, { refundAnomalies: [report, timed] }))).toEqual([2]);
  });

  it('still knows how many entries without a name the limit dropped', () => {
    const list = Array.from({ length: 5 }, () => ({ reason: 'acme' }));
    let details = write(null, { refundAnomalies: list });
    for (let n = 1; n <= 20; n += 1) details = write(details, { refundAnomaly: { ...FAILED, externalRefundId: `re_${n}` } });
    expect(refundAnomaliesOf(details).every((entry) => entry.reason === FAILED.reason)).toBe(true);
    expect(withRefundAnomalies(details, { refundAnomalies: list }).changed).toBe(false);
    expect(withRefundAnomalies(details, { refundAnomalies: [...list, list[0]] }).added).toHaveLength(1);
  });

  it('takes the same total told again for a repeat in a report of its own', () => {
    const report = { reason: 'refunded_more_than_paid', reportedRefundedAmount: '15.00', currency: 'PLN', externalRefundId: null };
    const first = reportRefundAnomaly(null, report);
    expect(first.added).toHaveLength(1);
    expect(reportRefundAnomaly(first.details, report).added).toEqual([]);
    expect(reportRefundAnomaly(first.details, { ...report, reportedRefundedAmount: '16.00' }).added).toHaveLength(1);
  });

  it('tells two reports of the same moment apart by their reason', () => {
    const at = '2026-12-08T10:00:00.000Z';
    const legacy = { refundAnomaly: { reason: 'a', reportedAt: at } };
    expect(withRefundAnomalies(legacy, { refundAnomaly: { reason: 'b', reportedAt: at } }).added).toHaveLength(1);
  });

  it('records a known reason, and never the text of a module', () => {
    expect([reasonForRecords('refund_amount_missing'), reasonForRecords('Jan Kowalski asked twice')]).toEqual(['refund_amount_missing', 'other']);
  });

  it('shows a value of another shape as a report without a known reason', () => {
    expect(refundAnomaliesOf({ refundAnomaly: 'chargeback' })).toMatchObject([{ id: 'unnamed', reason: 'unspecified', checkedAt: null }]);
    expect(refundAnomaliesOf({ refundAnomaly: null })).toEqual([]);
    expect(refundAnomaliesOf(null)).toEqual([]);
  });
});
