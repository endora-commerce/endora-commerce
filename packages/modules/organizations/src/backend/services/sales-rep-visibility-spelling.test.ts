import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { SalesRepAssignmentService, type SalesRepSubtreeDeps } from './sales-rep-assignment-service.js';

/**
 * `canSeeOrganization` compares an organization id in one spelling: hyphenated, lower case. An id
 * in another form is visible to nobody, so "nobody is assigned" is never the answer to it.
 */
const REP = '00000000-0000-4000-8000-0000000000e1';
const OTHER_REP = '00000000-0000-4000-8000-0000000000e2';
const OWN = 'abcdef00-0000-4000-8000-00000000000a';
const OTHERS = 'fedcba00-0000-4000-8000-00000000000f';
const NOBODYS = 'cafe0000-0000-4000-8000-00000000000c';

const ROWS = [
  { organizationId: OWN, adminUserId: REP },
  { organizationId: OTHERS, adminUserId: OTHER_REP },
];

const bare = (id: string) => id.replaceAll('-', '').toLowerCase();

function service(rollup: boolean): { canSee: (id: string) => Promise<boolean>; reads: () => number } {
  // Reads a uuid as the database does, in any spelling, and answers with the stored one.
  const find = vi.fn(async (_entity: unknown, where: { organizationId: { $in: string[] } }) =>
    ROWS.filter((row) => where.organizationId.$in.some((id) => bare(id) === bare(row.organizationId))),
  );
  const count = vi.fn(async (_entity: unknown, where: { organizationId: string }) =>
    ROWS.filter((row) => row.organizationId === where.organizationId).length,
  );
  const findOne = vi.fn(async (_entity: unknown, where: { organizationId: string; adminUserId: string }) =>
    ROWS.find((row) => row.organizationId === where.organizationId && row.adminUserId === where.adminUserId) ?? null,
  );
  const em = { find, findOne, count } as unknown as EntityManager;
  const subtree = {
    hasRollupCapability: async () => rollup,
    treeService: { ancestorIds: async () => [] },
  } as unknown as SalesRepSubtreeDeps;
  const assignments = new SalesRepAssignmentService(() => em, undefined, subtree);
  return {
    canSee: (id) => assignments.canSeeOrganization(REP, id),
    reads: () => find.mock.calls.length + findOne.mock.calls.length + count.mock.calls.length,
  };
}

describe.each([
  ['with roll-up', true],
  ['without roll-up', false],
])('canSeeOrganization, %s', (_name, rollup) => {
  it('answers the same in either letter case', async () => {
    const { canSee } = service(rollup);
    for (const [id, visible] of [[OWN, true], [OTHERS, false], [NOBODYS, true]] as const) {
      expect(await canSee(id), id).toBe(visible);
      expect(await canSee(id.toUpperCase()), `${id}, upper case`).toBe(visible);
    }
  });

  it.each([
    ['no hyphens', OTHERS.replaceAll('-', '')],
    ['braces', `{${OTHERS}}`],
    ['another string', 'not-an-id'],
    ['nothing', ''],
  ])('sees nothing under an id in another form, and asks nothing: %s', async (_form, id) => {
    const { canSee, reads } = service(rollup);
    expect(await canSee(id)).toBe(false);
    expect(reads()).toBe(0);
  });
});
