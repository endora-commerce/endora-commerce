import { describe, expect, it } from 'vitest';
import type { MergeStepInput } from '@endora-commerce/contracts';
import { makePriceListMergeReassignCommand } from '../commands/price-list-merge-reassign.command.js';
import { PRICE_LISTS_AUDIT_KEYS, bookAuditSnapshot, rowCountsAuditState } from './price-book-audit-state.js';
import type { PriceBookView } from './price-book-service.js';

/**
 * `PRICE_LISTS_AUDIT_KEYS` is the allowlist of `specs/conventions/audit-state.md`
 * §6 for this module (issue #470, D-288, owner ruling O-3): a price book is
 * `@RuleScoped`, so a `price_list.*` audit entry carries names and structure
 * — ids, codes, dates, booleans, counts and the names of what changed — never
 * the book's name, its priority, its audience members, a duplicate's
 * multiplier or a row's price and quantity window. Those live in the book's
 * own price-change history (`price_list_value_changes` and its lines).
 *
 * The sentinel walk over every Command is the integration suite's
 * (`backend/test/integration/price_lists/price-book-audit-sentinels.test.ts`);
 * this file holds the snapshot helpers to the list.
 */

const ORG_A = '00000000-0000-4000-8000-0000000470a1';
const ORG_B = '00000000-0000-4000-8000-0000000470b1';

const view = (over: Partial<PriceBookView> = {}): PriceBookView => ({
  id: '00000000-0000-4000-8000-0000000470f1',
  name: 'S470-NAME',
  type: 'regular',
  status: 'draft',
  currencyCode: 'PLN',
  audience: { kind: 'organizations', memberIds: [ORG_A, ORG_B] },
  priority: 470471,
  startsAt: '2026-01-01T00:00:00.000Z',
  endsAt: null,
  isSystem: false,
  ...over,
});

/** The fields a price-book audit state must never name (list 2 of the convention). */
const VALUE_KEYS = [
  'name',
  'priority',
  'audience',
  'memberIds',
  'amountMultiplier',
  'rows',
  'deleted',
  'amount',
  'percent',
  'minQuantity',
  'maxQuantity',
  'attributeValue',
  'organizationId',
  'customerGroupId',
];

describe('PRICE_LISTS_AUDIT_KEYS', () => {
  it("holds every key of a book's audit snapshot", () => {
    expect(Object.keys(bookAuditSnapshot(view())).filter((key) => !PRICE_LISTS_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('holds every key of a row write’s counts', () => {
    const counts = rowCountsAuditState({ added: [{}, {}], changed: [{}], removed: [] });
    expect(Object.keys(counts).filter((key) => !PRICE_LISTS_AUDIT_KEYS.has(key))).toEqual([]);
    expect(counts).toEqual({ addedCount: 2, changedCount: 1, removedCount: 0 });
  });

  it('names none of the fields whose values live in the price-change history', () => {
    for (const key of VALUE_KEYS) expect(PRICE_LISTS_AUDIT_KEYS.has(key), key).toBe(false);
    // The two pointers into that history are the ones it does name.
    expect(PRICE_LISTS_AUDIT_KEYS.has('valueChangeId')).toBe(true);
    expect(PRICE_LISTS_AUDIT_KEYS.has('valueChangeIds')).toBe(true);
    expect(PRICE_LISTS_AUDIT_KEYS.has('changedFields')).toBe(true);
  });
});

describe('the audit snapshot of a price book', () => {
  it('carries the audience kind and the member count, never the name, the priority or a member id', () => {
    const snapshot = bookAuditSnapshot(view());
    expect(snapshot).toEqual({
      id: view().id,
      type: 'regular',
      status: 'draft',
      currencyCode: 'PLN',
      audienceKind: 'organizations',
      memberCount: 2,
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: null,
      isSystem: false,
    });
    const text = JSON.stringify(snapshot);
    for (const value of ['S470-NAME', '470471', ORG_A, ORG_B]) expect(text, value).not.toContain(value);
  });
});

describe('the organization merge batch of price_lists', () => {
  it('records ids and a count only, all of them in the allowlist', async () => {
    const input: MergeStepInput = {
      mergeId: '00000000-0000-4000-8000-0000000470c1',
      hostType: 'organization',
      survivorId: ORG_A,
      loserId: ORG_B,
      hostContext: {},
      batchSize: 10,
    };
    const em = {
      execute: async (sql: string) =>
        sql.includes('price_list_audience_members')
          ? [{ id: '00000000-0000-4000-8000-0000000470d1', price_list_id: '00000000-0000-4000-8000-0000000470f1' }]
          : [],
    };
    const outcome = (await makePriceListMergeReassignCommand(input).run({ em } as never)) as {
      before: Record<string, unknown> | null;
      after: Record<string, unknown> | null;
    };
    const keys = [...Object.keys(outcome.before ?? {}), ...Object.keys(outcome.after ?? {})];
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => !PRICE_LISTS_AUDIT_KEYS.has(key))).toEqual([]);
  });
});
