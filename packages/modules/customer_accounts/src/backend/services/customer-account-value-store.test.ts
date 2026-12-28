import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import {
  accountValues,
  deleteAccountValueChanges,
  markAccountValuesBeforeMove,
  recordAccountValueChange,
} from './customer-account-value-store.js';

/** Issue #3627 — the values a customer account's own history shows (`specs/conventions/audit-state.md` §3). */
const ACCOUNT = '00000000-0000-4000-8000-000000362701';

function recording(rows: Array<{ id: string }> = []) {
  const ran: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    execute: async (sql: string, params: unknown[]) => {
      ran.push({ sql, params });
      return rows;
    },
  } as unknown as EntityManager;
  return { em, ran };
}

const values = (over: object = {}) =>
  accountValues({ firstName: 'Jan', lastName: 'Kowalski', customFieldValues: { tier: 'gold' }, ...over } as never);

describe('the customer account value store', () => {
  it('writes one row with the changed values only, and answers its id', async () => {
    const { em, ran } = recording();
    const kept = await recordAccountValueChange(em, ACCOUNT, values(), values({ lastName: 'Nowak', customFieldValues: { tier: 'silver' } }));
    expect(ran).toHaveLength(1);
    const [id, accountId, before, after] = ran[0]!.params as string[];
    expect(kept).toEqual({ valueChangeId: id });
    expect(accountId).toBe(ACCOUNT);
    expect(JSON.parse(before!)).toEqual({ lastName: 'Kowalski', customFieldValues: { tier: 'gold' } });
    expect(JSON.parse(after!)).toEqual({ lastName: 'Nowak', customFieldValues: { tier: 'silver' } });
  });

  it('leaves out the custom fields when none changed', async () => {
    const { em, ran } = recording();
    await recordAccountValueChange(em, ACCOUNT, values(), values({ firstName: 'Janina' }));
    expect(JSON.parse(ran[0]!.params[3] as string)).toEqual({ firstName: 'Janina' });
  });

  it('writes nothing where no kept value changed', async () => {
    const { em, ran } = recording();
    expect(await recordAccountValueChange(em, ACCOUNT, values(), values())).toEqual({});
    expect(ran).toEqual([]);
  });

  it('takes the values as a copy the Command’s own write does not reach', () => {
    const bag = { tier: 'gold', tags: ['a'] };
    const taken = accountValues({ firstName: 'Jan', lastName: 'K', customFieldValues: bag } as never);
    bag.tags.push('b');
    expect(taken.customFieldValues).toEqual({ tier: 'gold', tags: ['a'] });
  });

  it('marks the account’s rows at a move, and says how many it deleted', async () => {
    const { em, ran } = recording([{ id: '1' }, { id: '2' }]);
    await markAccountValuesBeforeMove(em, ACCOUNT);
    expect(await deleteAccountValueChanges(em, ACCOUNT)).toBe(2);
    expect(ran.map(({ params }) => params)).toEqual([[ACCOUNT], [ACCOUNT]]);
  });
});
