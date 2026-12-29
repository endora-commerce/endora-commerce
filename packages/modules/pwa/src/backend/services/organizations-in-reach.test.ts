import { describe, expect, it } from 'vitest';
import type { OrgConstraint } from '@endora-commerce/platform/tenancy';
import { organizationsInReach } from './organizations-in-reach.js';

describe('organizationsInReach', () => {
  const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ id }));
  const asked: number[] = [];
  const search = async (limit: number) => {
    asked.push(limit);
    return rows.slice(0, limit);
  };
  const everyoneBut = (...ids: string[]): OrgConstraint => ({
    kind: 'excluded',
    excludedOrganizationsQuery: { sql: 'select 1', params: [] },
    loadReach: async () => ({ excludedOrganizationIds: ids, assignedOrganizationIds: [] }),
  });
  const list = async (limit: number, constraint: OrgConstraint) => {
    asked.length = 0;
    return (await organizationsInReach(search, limit, constraint)).map((row) => row.id);
  };

  it('asks once, for the limit, when the caller reaches every Organization', async () => {
    expect(await list(2, { kind: 'all' })).toEqual(['a', 'b']);
    expect(asked).toEqual([2]);
  });

  it('widens the page until it holds the limit, in the same order', async () => {
    expect(await list(2, everyoneBut('a', 'b', 'c', 'd'))).toEqual(['e', 'f']);
    expect(asked).toEqual([4, 8]);
  });

  it('answers fewer when the matches run out', async () => {
    expect(await list(3, everyoneBut('a', 'b', 'c', 'd', 'e', 'f'))).toEqual(['g']);
  });

  it('asks nothing for a caller who reaches no Organization', async () => {
    expect(await list(2, { kind: 'allowed', organizationIds: [] })).toEqual([]);
    expect(asked).toEqual([]);
  });
});
