import { describe, expect, it } from 'vitest';
import { refundAnomaliesOf } from '@endora-commerce/contracts';
import { checkRefundAnomaly, reasonForRecords, withRefundAnomalies } from './refund-anomalies.js';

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

  it('takes two reports that say nothing telling them apart for two', () => {
    const report = { refundAnomaly: { reason: 'refund_amount_missing' } };
    expect(refundAnomaliesOf(write(write(null, report), report))).toHaveLength(2);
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
    expect(JSON.stringify(later['refundAnomaliesForgotten'])).not.toContain('acme');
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
