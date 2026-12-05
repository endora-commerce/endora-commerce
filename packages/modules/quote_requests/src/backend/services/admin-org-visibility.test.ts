import { describe, expect, it } from 'vitest';
import type { OrgConstraint } from '@endora-commerce/platform/tenancy';
import { adminOrganizationReach } from './admin-org-visibility.js';

/**
 * Follow-up to #2291 (PR B item 2) — the branch search judges up to 500 Organizations per
 * keystroke. `adminOrganizationReach` resolves the operator's reach once and answers each of them
 * synchronously, so the number of reach queries is constant in the number of Organizations.
 */
const ADMIN = '00000000-0000-4000-8000-000000000001';
const ids = Array.from({ length: 600 }, (_, i) => `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`);

function excluded(excludedIds: readonly string[]) {
  const loads = { count: 0 };
  const constraint: OrgConstraint = {
    kind: 'excluded',
    excludedOrganizationsQuery: { sql: 'select 1 where false', params: [] },
    loadReach: async () => {
      loads.count += 1;
      return { excludedOrganizationIds: excludedIds, assignedOrganizationIds: [] };
    },
  };
  return { constraint, loads };
}

describe('adminOrganizationReach', () => {
  it('loads a representative’s reach once, however many Organizations it then judges', async () => {
    for (const n of [5, 600]) {
      const { constraint, loads } = excluded([ids[1]!]);
      const reaches = await adminOrganizationReach(ADMIN, { scope: constraint, isPlatformWide: () => false });
      const answers = ids.slice(0, n).map((id) => reaches(id));
      expect(loads.count).toBe(1);
      expect(answers.filter((a) => !a)).toHaveLength(1);
      expect(reaches(ids[1]!)).toBe(false);
      expect(reaches(ids[0]!)).toBe(true);
    }
  });

  it('a platform-wide scope reaches every Organization without loading anything', async () => {
    const { constraint, loads } = excluded(ids);
    const reaches = await adminOrganizationReach(ADMIN, { scope: constraint, isPlatformWide: () => true });
    expect(ids.every((id) => reaches(id))).toBe(true);
    expect(loads.count).toBe(0);
  });

  it('no administrator outside a platform-wide scope reaches nothing, as adminCanSeeOrganization answers', async () => {
    const { constraint, loads } = excluded([]);
    for (const adminUserId of [null, undefined, '']) {
      const reaches = await adminOrganizationReach(adminUserId, { scope: constraint, isPlatformWide: () => false });
      expect(ids.some((id) => reaches(id))).toBe(false);
    }
    expect(loads.count).toBe(0);
  });

  it('an allowed set reaches exactly its members', async () => {
    const reaches = await adminOrganizationReach(ADMIN, {
      scope: { kind: 'allowed', organizationIds: [ids[3]!] },
      isPlatformWide: () => false,
    });
    expect(ids.filter((id) => reaches(id))).toEqual([ids[3]]);
  });

  it('a failed reach load refuses rather than widens', async () => {
    const constraint: OrgConstraint = {
      kind: 'excluded',
      excludedOrganizationsQuery: { sql: 'select 1 where false', params: [] },
      loadReach: () => Promise.reject(new Error('reach unavailable')),
    };
    await expect(adminOrganizationReach(ADMIN, { scope: constraint, isPlatformWide: () => false })).rejects.toThrow('reach unavailable');
  });
});
