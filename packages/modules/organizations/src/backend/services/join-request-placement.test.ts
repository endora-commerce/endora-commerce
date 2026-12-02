import { describe, expect, it } from 'vitest';
import { JoinRequestPlacementService, type JoinRequestDecider } from './join-request-placement.js';

/**
 * `specs/191-membership-join-requests/` T056a (research R-27, R-30) — one case
 * per decider kind over an in-memory tree: root R → target T → branches B1
 * (active), B2 (blocked) and B1's child C; P is T's parent's other child, X
 * another tree. `list` and `assertEligible` agree on every fixture.
 */
const id = (n: number) => `00000000-0000-4000-8000-0000001915${String(n).padStart(2, '0')}`;
const [R, T, B1, B2, C, P, X, BAD] = [1, 2, 3, 4, 5, 6, 7, 8].map(id) as [string, string, string, string, string, string, string, string];
const ORGS = [
  { id: R, name: 'Root', path: `/${R}/`, parentId: null, status: 'active' },
  { id: T, name: 'Target', path: `/${R}/${T}/`, parentId: R, status: 'active' },
  { id: B1, name: 'Branch one', path: `/${R}/${T}/${B1}/`, parentId: T, status: 'active' },
  { id: B2, name: 'Branch two', path: `/${R}/${T}/${B2}/`, parentId: T, status: 'blocked' },
  { id: C, name: 'Child', path: `/${R}/${T}/${B1}/${C}/`, parentId: B1, status: 'active' },
  { id: P, name: 'Sibling', path: `/${R}/${P}/`, parentId: R, status: 'active' },
  { id: X, name: 'Other tree', path: `/${X}/`, parentId: null, status: 'active' },
  { id: BAD, name: 'Unreadable', path: 'garbage', parentId: T, status: 'active' },
].map((row) => ({ ...row, deletedAt: null, mergedIntoOrganizationId: null }));

const em = {
  findOne: async (_entity: unknown, where: { id: string }) => ORGS.find((row) => row.id === where.id) ?? null,
  find: async (entity: { name: string }, where: { path?: { $like: string } }) => {
    if (entity.name === 'OrganizationRole') {
      return ORGS.flatMap((row) => [
        { id: `${row.id.slice(0, -2)}a${row.id.slice(-1)}`, organizationId: row.id, kind: 'administrator', name: null },
        { id: `${row.id.slice(0, -2)}b${row.id.slice(-1)}`, organizationId: row.id, kind: 'member', name: null },
      ]);
    }
    const prefix = where.path!.$like.slice(0, -1);
    return ORGS.filter((row) => row.path.startsWith(prefix)).sort((a, b) => a.path.localeCompare(b.path));
  },
} as never;

function service(options: { reach?: string[]; platformWide?: boolean; operatorSees?: string[] } = {}) {
  return new JoinRequestPlacementService({
    canSeeOrganization: async (_admin, organizationId) => (options.operatorSees ?? []).includes(organizationId),
    roleName: (kind) => kind,
    inTenantReach: async (organizationId) => (options.reach ?? [T]).includes(organizationId),
    platformWide: () => options.platformWide === true,
  });
}

const request = { organizationId: T };
const ADMIN: JoinRequestDecider = { kind: 'organization_administrator' };
const OPERATOR: JoinRequestDecider = { kind: 'operator', adminUserId: id(99) };
const SERVER: JoinRequestDecider = { kind: 'server' };

async function agree(svc: JoinRequestPlacementService, decider: JoinRequestDecider): Promise<string[]> {
  const listed = (await svc.list(em, request, decider)).items.map((item) => item.organizationId);
  for (const candidate of [T, B1, B2, C, R, P, X, BAD, 'not-a-uuid']) {
    const accepted = await svc.assertEligible(em, request, decider, candidate).then(
      () => true,
      (error: { statusCode?: number }) => {
        expect(error.statusCode).toBe(404);
        return false;
      },
    );
    // Listed ⇒ accepted; a blocked branch is accepted here and refused by the approval's status check.
    if (listed.includes(candidate)) expect(accepted, candidate).toBe(true);
    if (candidate === B2) continue;
    expect(accepted, candidate).toBe(listed.includes(candidate));
  }
  return listed;
}

describe('JoinRequestPlacementService', () => {
  it('a company administrator without roll-up: the target only', async () => {
    expect(await agree(service({ reach: [T] }), ADMIN)).toEqual([T]);
  });

  it('a company administrator with roll-up: the target and every active descendant, in path order', async () => {
    const svc = service({ reach: [T, B1, B2, C] });
    expect(await agree(svc, ADMIN)).toEqual([T, B1, C]);
    const list = await svc.list(em, request, ADMIN);
    expect(list.items.map((item) => [item.isTarget, item.depth, item.parentOrganizationId])).toEqual([
      [true, 0, R],
      [false, 1, T],
      [false, 2, B1],
    ]);
    expect(list.items[0]?.roles.map((role) => role.kind)).toEqual(['administrator', 'member']);
    expect(list.items[0]?.defaultOrganizationRoleId).toBe(list.items[0]?.roles[1]?.id);
  });

  it('an operator: the descendants they can see; every one under a platform-wide scope', async () => {
    expect(await agree(service({ operatorSees: [C] }), OPERATOR)).toEqual([T, C]);
    expect(await agree(service({ platformWide: true }), OPERATOR)).toEqual([T, B1, C]);
  });

  it('a server-side caller: every active descendant; q filters by name, limit bounds the page', async () => {
    const svc = service();
    expect(await agree(svc, SERVER)).toEqual([T, B1, C]);
    expect((await svc.list(em, request, SERVER, { q: 'child' })).items.map((item) => item.organizationId)).toEqual([T, C]);
    expect(await svc.list(em, request, SERVER, { limit: 1 })).toMatchObject({ total: 3, items: [{ organizationId: T }] });
  });
});
