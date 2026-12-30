import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ERROR_CODES, PWA_PERMISSIONS } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { organizationTreePath } from '../../helpers/organization-tree.js';
import {
  AdminRole,
  AdminUser,
  Organization,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import {
  ADMIN_COOKIES,
  TEST_CUSTOMER_EMPTY_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { assignOrganizationRole, predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * Issue #698 — the admin Organization `/:id` routes answer only for an
 * Organization the acting administrator may see.
 *
 * `Organization` is a global entity, so no tenant filter narrows its reads: the
 * `/:id` routes checked only that the Organization existed, and a sales
 * representative could open and — holding `customers:manage` — edit, block and
 * delete an Organization **assigned to another representative**. Every `/:id`
 * route now answers such an Organization exactly as one that does not exist,
 * `404 NOT_FOUND`.
 *
 * The rule is the sales-representative visibility rule
 * (`SalesRepAssignmentPort.canSeeOrganization`), per the architect's ruling on
 * PR #847: an Organization assigned to the representative — under
 * `organizations:rollup`, one whose nearest assigned ancestor is theirs — **or
 * one nobody is assigned to** (owner ruling D-3W). A pending registration is
 * unassigned by construction, so a representative still moderates it (D-87).
 * Since issue #305 (owner ruling 2026-11-07) the list narrows to the same rule,
 * so no row of it opens a 404. A platform administrator reaches every
 * Organization, and gets the same 404 for an unknown id on every route.
 */
describe('admin Organization routes — the administrator’s reach (#698)', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-9);
  const REP = `stub-org-698-rep-${stamp}`;
  const OTHER_REP_ID = { value: '' };
  const PLATFORM = 'stub-admin-session';
  const UNKNOWN = '00000000-0000-4000-8000-00000000dead';
  let ownOrgId: string;
  let childOrgId: string;
  /** Assigned to another representative. */
  let foreignOrgId: string;
  /** Nobody is assigned to it. */
  let unassignedOrgId: string;
  /** A registration awaiting approval, nobody assigned to it. */
  let pendingOrgId: string;
  let repId: string;
  let roleId: string;
  let rolePermissionsBefore: string[] | null = null;
  let foreignMemberRoleId: string;

  const base = (id: string): string => `/api/v1/admin/organizations/${id}`;
  const get = (url: string, session: string) =>
    h.app.inject({ method: 'GET', url, cookies: { b2b_session: session } });
  const send = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    h.app.inject({
      method,
      url,
      cookies: { b2b_session: REP },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  const listIds = async (query: string, session: string): Promise<string[]> => {
    const res = await get(`/api/v1/admin/organizations?${query}`, session);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Array<{ id: string }> }).data.map((o) => o.id);
  };
  const expectNotFound = (res: { statusCode: number; body: string; json: () => unknown }): void => {
    expect(res.statusCode, res.body).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.NOT_FOUND);
  };
  const organizationRow = async (id: string) =>
    (
      await h.em().getConnection().execute<
        Array<{ name: string; status: string; deleted_at: Date | null; version: number }>
      >('select name, status, deleted_at, version from organizations where id = ?', [id])
    )[0]!;

  beforeAll(async () => {
    h = await setupBackendServer();
    foreignMemberRoleId = await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member');
    await withSystemScope('#698: a roll-up sales representative of one organisation tree', async () => {
      const fork = h.orm.em.fork();
      let role = await fork.findOne(AdminRole, { code: 'sales_representative' });
      const grants = ['customers:read', 'customers:manage', 'organizations:rollup', 'promotions:read', PWA_PERMISSIONS.READ];
      if (!role) {
        role = fork.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
      } else {
        rolePermissionsBefore = [...role.permissions];
        role.permissions = Array.from(new Set([...role.permissions, ...grants]));
      }
      await fork.persist(role).flush();
      roleId = role.id;
      const org = (label: string, parent?: Organization, status = 'active'): Organization => {
        const id = randomUUID();
        return fork.create(Organization, {
          id,
          name: `Reach ${stamp} ${label}`,
          taxId: `PL698${label.slice(0, 1).toUpperCase()}${stamp}`,
          status: status as 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-698', country: 'PL' },
          // Issue #956 — a child's real path goes in with the insert; a root's
          // comes from the entity's create hook.
          ...(parent ? { parentId: parent.id, path: organizationTreePath(id, parent) } : {}),
        });
      };
      const own = org('own');
      await fork.persist(own).flush();
      const child = org('child', own);
      await fork.persist(child).flush();
      const foreign = org('foreign');
      await fork.persist(foreign).flush();
      const unassigned = org('unassigned');
      await fork.persist(unassigned).flush();
      const pending = org('pending', undefined, 'pending_verification');
      await fork.persist(pending).flush();
      const otherRep = fork.create(AdminUser, {
        email: `org-698-other-rep-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '698',
        lastName: 'Other',
      });
      await fork.persist(otherRep).flush();
      OTHER_REP_ID.value = otherRep.id;
      // The seeded Organization is the member routes' foreign one: another
      // representative's, so its real member is refused for the Organization.
      await fork.persist([
        fork.create(OrganizationSalesRepAssignment, { organizationId: foreign.id, adminUserId: otherRep.id }),
        fork.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: otherRep.id }),
      ]).flush();
      const rep = fork.create(AdminUser, {
        email: `org-698-rep-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '698',
        lastName: 'Rep',
      });
      await fork.persist(rep).flush();
      await fork.persist(
        fork.create(OrganizationSalesRepAssignment, { organizationId: own.id, adminUserId: rep.id }),
      ).flush();
      repId = rep.id;
      ownOrgId = own.id;
      childOrgId = child.id;
      foreignOrgId = foreign.id;
      unassignedOrgId = unassigned.id;
      pendingOrgId = pending.id;
      ADMIN_COOKIES[REP] = { adminUserId: rep.id };
    });
  }, 60_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP];
    await h
      .em()
      .getConnection()
      .execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [OTHER_REP_ID.value]);
    if (rolePermissionsBefore !== null) {
      const before = rolePermissionsBefore;
      await withSystemScope('#698: restore the sales representative role', async () => {
        const fork = h.orm.em.fork();
        const role = await fork.findOneOrFail(AdminRole, { id: roleId });
        role.permissions = before;
        await fork.flush();
      });
    }
    // A refused write changes nothing; restored in case one was not refused.
    await assignOrganizationRole(h.em(), TEST_CUSTOMER_EMPTY_ID, foreignMemberRoleId);
    await teardownBackendServer(h);
  });

  // Issue #305, owner ruling 2026-11-07 — the list narrows to the reach rule
  // the `/:id` routes answer by. It used to hold every Organization (spec 150
  // owner Q2, superseded), and the foreign row opened a 404.
  describe('the list narrows to the same rule (#305)', () => {
    it('holds exactly the Organizations a sales representative reaches', async () => {
      expect((await listIds(`q=${stamp}`, REP)).sort()).toEqual(
        [ownOrgId, childOrgId, unassignedOrgId, pendingOrgId].sort(),
      );
    });

    it('holds every Organization for a platform administrator', async () => {
      expect((await listIds(`q=${stamp}`, PLATFORM)).sort()).toEqual(
        [ownOrgId, childOrgId, foreignOrgId, unassignedOrgId, pendingOrgId].sort(),
      );
    });
  });

  // The organization tree and the Rule Builders' pickers hold the Organizations
  // the administrator reaches, by the same rule.
  describe('the subtree and the rule pickers narrow to the same rule', () => {
    const mark = `000 tree ${randomUUID().slice(0, 8)}`;
    /** own head → another representative's branch → own shop; and head → own office. */
    const tree = { head: '', branch: '', shop: '', office: '' };
    /** another representative's top → own part → own room; and top → another representative's sister. */
    const line = { top: '', part: '', room: '', sister: '' };
    // Its own mark, so that a search for the first tree does not find it.
    const lineMark = mark.replace('tree', 'line');
    const named = (label: string): string => `${label in line ? lineMark : mark} ${label}`;

    beforeAll(async () => {
      await withSystemScope('a tree two representatives share', async () => {
        const fork = h.orm.em.fork();
        const add = async (label: string, parent: Organization | undefined, adminUserId?: string): Promise<Organization> => {
          const id = randomUUID();
          const organization = fork.create(Organization, {
            id,
            name: named(label),
            taxId: `PL${id.slice(0, 8).toUpperCase()}`,
            status: 'active',
            vatStatus: 'vat_payer',
            registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-698', country: 'PL' },
            ...(parent ? { parentId: parent.id, path: organizationTreePath(id, parent) } : {}),
          });
          await fork.persist(organization).flush();
          if (adminUserId) {
            await fork.persist(fork.create(OrganizationSalesRepAssignment, { organizationId: id, adminUserId })).flush();
          }
          return organization;
        };
        const head = await add('head', undefined, repId);
        const branch = await add('branch', head, OTHER_REP_ID.value);
        const shop = await add('shop', branch, repId);
        const office = await add('office', head);
        Object.assign(tree, { head: head.id, branch: branch.id, shop: shop.id, office: office.id });
        const top = await add('top', undefined, OTHER_REP_ID.value);
        const part = await add('part', top, repId);
        const room = await add('room', part, repId);
        const sister = await add('sister', top, OTHER_REP_ID.value);
        Object.assign(line, { top: top.id, part: part.id, room: room.id, sister: sister.id });
      });
    });

    const subtree = async (session: string) => {
      const res = await get(`${base(tree.head)}/subtree`, session);
      expect(res.statusCode, res.body).toBe(200);
      const { items } = res.json() as { items: Array<{ id: string; parentId: string | null; depth: number }> };
      return Object.fromEntries(items.map(({ id, parentId, depth }) => [id, { parentId, depth }]));
    };

    it('GET /:id/subtree holds the reached Organizations, each below its nearest listed ancestor', async () => {
      expect(await subtree(REP)).toEqual({
        [tree.head]: { parentId: null, depth: 0 },
        [tree.shop]: { parentId: tree.head, depth: 1 },
        [tree.office]: { parentId: tree.head, depth: 1 },
      });
    });

    it('GET /:id/subtree holds the whole tree for a platform administrator', async () => {
      expect(await subtree(PLATFORM)).toEqual({
        [tree.head]: { parentId: null, depth: 0 },
        [tree.branch]: { parentId: tree.head, depth: 1 },
        [tree.shop]: { parentId: tree.branch, depth: 2 },
        [tree.office]: { parentId: tree.head, depth: 1 },
      });
    });

    const items = async (id: string, suffix: 'ancestors' | 'subtree', session: string): Promise<unknown[]> => {
      const res = await get(`${base(id)}/${suffix}`, session);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { items: unknown[] }).items;
    };
    const node = (label: string, id: string, parentId: string | null, depth: number) => ({
      id,
      name: named(label),
      parentId,
      depth,
      status: 'active',
    });
    const nameOnly = (label: string) => ({ name: named(label), outOfReach: true });

    it('GET /:id/ancestors gives an Organization above that is out of reach by its name alone', async () => {
      expect(await items(line.part, 'ancestors', REP)).toEqual([nameOnly('top')]);
      expect(await items(line.room, 'ancestors', REP)).toEqual([
        { ...node('part', line.part, null, 1), parentOutOfReach: true },
        nameOnly('top'),
      ]);
      // Between two in reach it keeps its place in the chain.
      expect(await items(tree.shop, 'ancestors', REP)).toEqual([nameOnly('branch'), node('head', tree.head, null, 0)]);
    });

    it('GET /:id/ancestors gives every node to a representative of the whole tree and to a platform administrator', async () => {
      expect(await items(tree.office, 'ancestors', REP)).toEqual([node('head', tree.head, null, 0)]);
      expect(await items(line.room, 'ancestors', PLATFORM)).toEqual([
        node('part', line.part, line.top, 1),
        node('top', line.top, null, 0),
      ]);
    });

    it('GET /:id/subtree marks a parent out of reach and does not give its id', async () => {
      expect(await items(line.part, 'subtree', REP)).toEqual([
        { ...node('part', line.part, null, 1), parentOutOfReach: true },
        node('room', line.room, line.part, 2),
      ]);
      expect(await items(line.room, 'subtree', REP)).toEqual([node('room', line.room, line.part, 2)]);
      expect(await items(line.part, 'subtree', PLATFORM)).toEqual([
        node('part', line.part, line.top, 1),
        node('room', line.room, line.part, 2),
      ]);
    });

    /** What an answer about one Organization says of the ones above it. */
    const above = ({ parentId, parentOutOfReach, path }: { parentId: string | null; parentOutOfReach?: true; path: string }) => ({
      parentId,
      ...(parentOutOfReach === undefined ? {} : { parentOutOfReach }),
      path,
    });
    const detail = async (id: string, session: string) => {
      const res = await get(base(id), session);
      expect(res.statusCode, res.body).toBe(200);
      return above((res.json() as { data: Parameters<typeof above>[0] }).data);
    };
    const listed = async (session: string) => {
      const found = await Promise.all(
        [mark, lineMark].map(async (q) => {
          const res = await get(`/api/v1/admin/organizations?q=${encodeURIComponent(q)}&pageSize=50`, session);
          expect(res.statusCode, res.body).toBe(200);
          return (res.json() as { data: Array<{ id: string } & Parameters<typeof above>[0]> }).data;
        }),
      );
      return Object.fromEntries(found.flat().map((organization) => [organization.id, above(organization)]));
    };

    it('the list, the detail and a write give the id of the Organizations above that are in reach alone', async () => {
      const part = { parentId: null, parentOutOfReach: true, path: `/${line.part}/` };
      const expected = {
        [tree.head]: { parentId: null, path: `/${tree.head}/` },
        [tree.office]: { parentId: tree.head, path: `/${tree.head}/${tree.office}/` },
        // Its parent is out of reach and the head office is not.
        [tree.shop]: { parentId: null, parentOutOfReach: true, path: `/${tree.head}/${tree.shop}/` },
        [line.part]: part,
        [line.room]: { parentId: line.part, path: `/${line.part}/${line.room}/` },
      };
      expect(await listed(REP)).toEqual(expected);
      for (const [id, answer] of Object.entries(expected)) expect(await detail(id, REP)).toEqual(answer);

      const patched = await send('PATCH', base(line.part), { orderConfirmationEmails: [] });
      expect(patched.statusCode, patched.body).toBe(200);
      expect(above((patched.json() as { data: Parameters<typeof above>[0] }).data)).toEqual(part);
      expect(patched.body).not.toContain(line.top);
    });

    it('the list and the detail give a platform administrator the whole path', async () => {
      const room = { parentId: line.part, path: `/${line.top}/${line.part}/${line.room}/` };
      const shop = { parentId: tree.branch, path: `/${tree.head}/${tree.branch}/${tree.shop}/` };
      expect(await listed(PLATFORM)).toMatchObject({ [line.room]: room, [tree.shop]: shop });
      expect(await detail(line.room, PLATFORM)).toEqual(room);
      expect(await detail(tree.shop, PLATFORM)).toEqual(shop);
    });

    it('neither names an Organization out of reach that is not above the one asked about', async () => {
      for (const id of [line.part, line.room]) {
        for (const suffix of ['ancestors', 'subtree'] as const) {
          const body = JSON.stringify(await items(id, suffix, REP));
          expect(body).not.toContain(named('sister'));
          expect(body).not.toContain(line.sister);
          expect(body).not.toContain(line.top);
        }
      }
    });

    it.each([
      ['promotions', '/api/v1/admin/promotions/rule-targets/organizations'],
      ['pwa', `/api/v1/admin/pwa/rule-targets/organizations?search=${encodeURIComponent(mark)}`],
    ])('the %s picker holds the Organizations the administrator reaches', async (_module, url) => {
      const inTree = async (session: string): Promise<string[]> => {
        const res = await get(url, session);
        expect(res.statusCode, res.body).toBe(200);
        const { items } = (res.json() as { data: { items: Array<{ id: string }> } }).data;
        return items.map((item) => item.id).filter((id) => Object.values(tree).includes(id));
      };
      expect(await inTree(REP)).toEqual([tree.head, tree.office, tree.shop]);
      expect(await inTree(PLATFORM)).toEqual([tree.branch, tree.head, tree.office, tree.shop]);
    });

    it.each(['promotions', 'pwa'])('the %s picker finds and names only the Organizations the administrator reaches', async (module) => {
      const asked = async (session: string, query: string): Promise<string[]> => {
        const res = await get(`/api/v1/admin/${module}/rule-targets/organizations?${query}`, session);
        expect(res.statusCode, res.body).toBe(200);
        const { items } = (res.json() as { data: { items: Array<{ id: string }> } }).data;
        return items.map((item) => item.id).sort();
      };
      const everyId = `ids=${Object.values(tree).join(',')},${randomUUID()},typed-by-hand`;
      const search = `search=${encodeURIComponent(mark)}`;
      const reached = [tree.head, tree.office, tree.shop].sort();
      for (const query of [everyId, search]) {
        expect(await asked(REP, query)).toEqual(reached);
        expect(await asked(PLATFORM, query)).toEqual(Object.values(tree).sort());
      }
      expect((await get(`/api/v1/admin/${module}/rule-targets/organizations?${everyId}&${search}`, PLATFORM)).statusCode).toBe(400);
    });
  });

  const reads = [
    '',
    '/addresses',
    '/restrictions',
    '/applicable-price-lists',
    '/vat-validations',
    '/subtree',
    '/ancestors',
    '/sales-channels',
  ];

  describe.each(reads)('GET /:id%s', (suffix) => {
    it('answers for an Organization assigned to the representative', async () => {
      const res = await get(`${base(ownOrgId)}${suffix}`, REP);
      expect(res.statusCode, res.body).toBe(200);
    });

    it('answers for a roll-up descendant of it', async () => {
      const res = await get(`${base(childOrgId)}${suffix}`, REP);
      expect(res.statusCode, res.body).toBe(200);
    });

    // D-3W, issue #305 — the unassigned fallback.
    it('answers for an Organization nobody is assigned to', async () => {
      const res = await get(`${base(unassignedOrgId)}${suffix}`, REP);
      expect(res.statusCode, res.body).toBe(200);
    });

    it('answers 404 NOT_FOUND for an Organization assigned to another representative', async () => {
      const res = await get(`${base(foreignOrgId)}${suffix}`, REP);
      expectNotFound(res);
      expect(res.body).not.toContain(`Reach ${stamp} foreign`);
    });

    it('answers the same 404 for an Organization that does not exist', async () => {
      expectNotFound(await get(`${base(UNKNOWN)}${suffix}`, REP));
    });

    it('still answers a platform administrator for that Organization', async () => {
      const res = await get(`${base(foreignOrgId)}${suffix}`, PLATFORM);
      expect(res.statusCode, res.body).toBe(200);
    });

    it('answers a platform administrator 404 NOT_FOUND for an Organization that does not exist', async () => {
      expectNotFound(await get(`${base(UNKNOWN)}${suffix}`, PLATFORM));
    });
  });

  describe('writes on an Organization assigned to another representative answer 404 NOT_FOUND and change nothing', () => {
    it('PATCH /:id', async () => {
      expectNotFound(await send('PATCH', base(foreignOrgId), { name: 'Hijacked' }));
      expect((await organizationRow(foreignOrgId)).name).toBe(`Reach ${stamp} foreign`);
    });

    it.each([
      ['/approve', {}],
      ['/reject', { reason: 'no' }],
      ['/block', { reason: 'no' }],
      ['/unblock', {}],
    ] as const)('POST /:id%s', async (suffix, extra) => {
      const { version } = await organizationRow(foreignOrgId);
      expectNotFound(await send('POST', `${base(foreignOrgId)}${suffix}`, { expectedVersion: version, ...extra }));
      expect((await organizationRow(foreignOrgId)).status).toBe('active');
    });

    it('PUT /:id/restrictions', async () => {
      const { version } = await organizationRow(foreignOrgId);
      expectNotFound(
        await send('PUT', `${base(foreignOrgId)}/restrictions`, {
          expectedVersion: version,
          paymentMethodIds: [],
          deliveryMethodIds: [],
          warehouseIds: [],
        }),
      );
    });

    it.each(['payment-methods', 'delivery-methods', 'warehouses'])(
      'PATCH /:id/restrictions/%s',
      async (kind) => {
        const { version } = await organizationRow(foreignOrgId);
        expectNotFound(
          await send('PATCH', `${base(foreignOrgId)}/restrictions/${kind}`, { expectedVersion: version, add: [] }),
        );
      },
    );

    it('POST /:id/vat-validations', async () => {
      expectNotFound(await send('POST', `${base(foreignOrgId)}/vat-validations`, {}));
    });

    it('POST /:id/members/invite', async () => {
      expectNotFound(
        await send('POST', `${base(foreignOrgId)}/members/invite`, { email: `invite-698-${stamp}@scope.local` }),
      );
    });

    it('POST /:id/members', async () => {
      expectNotFound(
        await send('POST', `${base(foreignOrgId)}/members`, {
          email: `member-698-${stamp}@scope.local`,
          firstName: 'Foreign',
          lastName: 'Member',
          password: 'correct-horse-battery',
        }),
      );
    });

    it('PUT /:id/sales-channels', async () => {
      expectNotFound(await send('PUT', `${base(foreignOrgId)}/sales-channels`, { salesChannelIds: [UNKNOWN] }));
    });

    // The seeded Organization is assigned to another representative, and its
    // member is a real one: these routes are refused for the Organization, not
    // because the member is missing.
    it('PATCH /:id/members/:customerAccountId/role', async () => {
      expectNotFound(
        await send('PATCH', `${base(TEST_ORGANIZATION_ID)}/members/${TEST_CUSTOMER_EMPTY_ID}/role`, {
          roleId: foreignMemberRoleId,
        }),
      );
    });

    it('PATCH /:id/members/:customerAccountId/rollup', async () => {
      expectNotFound(
        await send('PATCH', `${base(TEST_ORGANIZATION_ID)}/members/${TEST_CUSTOMER_EMPTY_ID}/rollup`, {
          subtreeRollupEnabled: false,
        }),
      );
    });

    it('PATCH /:id/members/:customerAccountId', async () => {
      expectNotFound(
        await send('PATCH', `${base(TEST_ORGANIZATION_ID)}/members/${TEST_CUSTOMER_EMPTY_ID}`, {
          firstName: 'Hijacked',
        }),
      );
    });

    it('POST /:id/recover-admin-access', async () => {
      expectNotFound(
        await send('POST', `${base(TEST_ORGANIZATION_ID)}/recover-admin-access`, {
          promoteCustomerAccountId: TEST_CUSTOMER_EMPTY_ID,
        }),
      );
    });

    // Last: were it not refused, every write above would answer 404 for a
    // deleted Organization and prove nothing.
    it('DELETE /:id', async () => {
      expectNotFound(await send('DELETE', base(foreignOrgId)));
      expect((await organizationRow(foreignOrgId)).deleted_at).toBeNull();
    });
  });

  // D-3W, issue #305 — the unassigned fallback reaches writes as well as reads.
  it('an Organization nobody is assigned to is writable by the representative', async () => {
    const res = await send('PATCH', base(unassignedOrgId), { name: `Reach ${stamp} unassigned renamed` });
    expect(res.statusCode, res.body).toBe(200);
  });

  // D-87 — a registration awaiting approval is assigned to nobody.
  it('a pending registration nobody is assigned to can be approved by the representative', async () => {
    const { version } = await organizationRow(pendingOrgId);
    const res = await send('POST', `${base(pendingOrgId)}/approve`, { expectedVersion: version });
    expect(res.statusCode, res.body).toBe(200);
    expect((await organizationRow(pendingOrgId)).status).toBe('active');
  });

  it('an Organization in reach is still writable by the representative', async () => {
    const res = await send('PATCH', base(childOrgId), { name: `Reach ${stamp} child renamed` });
    expect(res.statusCode, res.body).toBe(200);
  });
});
