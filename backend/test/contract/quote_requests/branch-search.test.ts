import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminQuoteRequestBranchSearchResponseSchema } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminRole, AdminUser, Organization, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { withModuleOff } from '../../helpers/off-state.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/quote-requests/branch-search';
const stamp = Date.now().toString().slice(-7);
/** `BRANCH_SEARCH_MAX_NODES` of `branch-search.ts`, which the package does not export. */
const BRANCH_SEARCH_MAX_NODES = 500;

/**
 * `specs/199-quote-request-parties/` T021 (contracts/admin-api.md §2a, FR-003, PQ-3 = A) — the
 * create screen's branch search: a match by name or tax ID expands its whole tree from the root,
 * and only the Organizations the operator reaches are listed, each with its root's name and tax
 * ID, or the name alone when the operator does not reach the root. A search by an out-of-scope head office's tax ID finds the in-scope branches below it.
 */
describe('GET /api/v1/admin/quote-requests/branch-search', () => {
  let h: BackendServerHandle;
  const ids = { head: '', branchA: '', branchB: '', bigHead: '', big25: '', capHead: '', capTarget: '' };
  const CAP_TARGET_TAX_ID = `PL199BSCAP${stamp}`;
  const CAP_TARGET_NAME = `199 BS Cap Target ${stamp}`;
  const HEAD_TAX_ID = `PL199BSH${stamp}`;
  const REP_SESSION = `stub-199-bs-rep-${stamp}`;
  const BIG_REP_SESSION = `stub-199-bs-big-rep-${stamp}`;
  const NONE_SESSION = `stub-199-bs-none-${stamp}`;
  const NONE_ID = randomUUID();
  const BIG_25 = `199 BS Big Branch 25 ${stamp}`;
  const bigIds: string[] = [];

  const search = (query: string, cookies: Record<string, string> = ADMIN) =>
    h.app.inject({ method: 'GET', url: `${URL}?${query}`, cookies });

  beforeAll(async () => {
    h = await setupBackendServer();
    await ensureAdminWithRole(h, NONE_ID, 'quote_branch_search_none', ['orders:read']);
    ADMIN_COOKIES[NONE_SESSION] = { adminUserId: NONE_ID };
    await withSystemScope('199 branch search: a tree and a scoped representative', async () => {
      const em = h.orm.em.fork();
      const org = (name: string, taxId: string) =>
        em.create(Organization, {
          name,
          taxId,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
        });
      const head = org(`199 BS Head ${stamp}`, HEAD_TAX_ID);
      const branchA = org(`199 BS Branch A ${stamp}`, `PL199BSA${stamp}`);
      const branchB = org(`199 BS Branch B ${stamp}`, `PL199BSB${stamp}`);
      await em.persist([head, branchA, branchB]).flush();
      for (const branch of [branchA, branchB]) {
        branch.parentId = head.id;
        branch.path = `/${head.id}/${branch.id}/`;
      }
      await em.flush();
      Object.assign(ids, { head: head.id, branchA: branchA.id, branchB: branchB.id });

      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['rfqs:handle'] });
      else role.permissions = Array.from(new Set([...role.permissions, 'rfqs:handle']));
      await em.persist(role).flush();
      const rep = em.create(AdminUser, {
        email: `199-bs-rep-${stamp}@branch-search.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '199',
        lastName: 'rep',
      });
      await em.persist(rep).flush();
      await em
        .persist([
          em.create(OrganizationSalesRepAssignment, { organizationId: branchA.id, adminUserId: rep.id }),
          em.create(OrganizationSalesRepAssignment, { organizationId: head.id, adminUserId: TEST_ADMIN_ID }),
          em.create(OrganizationSalesRepAssignment, { organizationId: branchB.id, adminUserId: TEST_ADMIN_ID }),
        ])
        .flush();
      ADMIN_COOKIES[REP_SESSION] = { adminUserId: rep.id };

      // Fix round item 2: a head office with 25 branches, more than the default limit of 20.
      const bigHead = org(`199 BS Big Head ${stamp}`, `PL199BSBIG${stamp}`);
      const big = Array.from({ length: 25 }, (_, i) => org(`199 BS Big Branch ${String(i + 1).padStart(2, '0')} ${stamp}`, `PL199BS${i}X${stamp}`));
      await em.persist([bigHead, ...big]).flush();
      for (const branch of big) {
        branch.parentId = bigHead.id;
        branch.path = `/${bigHead.id}/${branch.id}/`;
      }
      await em.flush();
      Object.assign(ids, { bigHead: bigHead.id, big25: big[24]!.id });
      bigIds.push(bigHead.id, ...big.map((b) => b.id));
      const bigRep = em.create(AdminUser, {
        email: `199-bs-big-rep-${stamp}@branch-search.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '199',
        lastName: 'big rep',
      });
      await em.persist(bigRep).flush();
      await em
        .persist([
          em.create(OrganizationSalesRepAssignment, { organizationId: big[24]!.id, adminUserId: bigRep.id }),
          // The rest of the tree is governed by somebody else (an unassigned Organization is open to every representative).
          ...[bigHead, ...big.slice(0, 24)].map((o) => em.create(OrganizationSalesRepAssignment, { organizationId: o.id, adminUserId: TEST_ADMIN_ID })),
        ])
        .flush();
      ADMIN_COOKIES[BIG_REP_SESSION] = { adminUserId: bigRep.id };

      // PR B item 1: a head office whose tree is larger than the 500-node cap, the matched branch
      // last in the listing's path order, so a capped tree read never reaches it.
      const capHead = org(`199 BS Cap Head ${stamp}`, `PL199BSCAPH${stamp}`);
      const cap = Array.from({ length: BRANCH_SEARCH_MAX_NODES + 10 }, (_, i) => org(`199 BS Cap ${i} ${stamp}`, `PL199BSC${i}X${stamp}`));
      await em.persist([capHead, ...cap]).flush();
      for (const branch of cap) {
        branch.parentId = capHead.id;
        branch.path = `/${capHead.id}/${branch.id}/`;
      }
      const target = [...cap].sort((a, b) => (a.path < b.path ? -1 : 1)).at(-1)!;
      target.name = CAP_TARGET_NAME;
      target.taxId = CAP_TARGET_TAX_ID;
      await em.flush();
      Object.assign(ids, { capHead: capHead.id, capTarget: target.id });
    });
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    delete ADMIN_COOKIES[BIG_REP_SESSION];
    delete ADMIN_COOKIES[NONE_SESSION];
    const orgIds = [ids.head, ids.branchA, ids.branchB, ...bigIds];
    await h
      .em()
      .getConnection()
      .execute(`delete from "organization_sales_rep_assignments" where "organization_id" in (${orgIds.map(() => '?').join(', ')})`, orgIds);
    await teardownBackendServer(h);
  });

  it('200: a tax ID match expands the tree from its root, strictly as published', async () => {
    const res = await search(`q=${HEAD_TAX_ID}`);
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: unknown }).data;
    expect(disagreements(deepStrict(adminQuoteRequestBranchSearchResponseSchema), data)).toEqual([]);
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse(data);
    expect(items.map((i) => i.organizationId).sort()).toEqual([ids.head, ids.branchA, ids.branchB].sort());
    expect(items[0]).toMatchObject({ organizationId: ids.head, isRoot: true, depth: 0 });
    for (const item of items) expect(item.root).toEqual({ organizationId: ids.head, name: `199 BS Head ${stamp}`, taxId: HEAD_TAX_ID });
  });

  it('a name match on a branch expands the whole tree too', async () => {
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse(
      ((await search(`q=${encodeURIComponent(`199 BS Branch B ${stamp}`)}`)).json() as { data: unknown }).data,
    );
    expect(items.map((i) => i.organizationId)).toEqual(expect.arrayContaining([ids.head, ids.branchA, ids.branchB]));
  });

  it('a representative finds by the out-of-scope head office’s tax ID only the branch they reach (FR-003)', async () => {
    const res = await search(`q=${HEAD_TAX_ID}`, { b2b_session: REP_SESSION });
    expect(res.statusCode, res.body).toBe(200);
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse((res.json() as { data: unknown }).data);
    expect(items).toEqual([
      {
        organizationId: ids.branchA,
        name: `199 BS Branch A ${stamp}`,
        taxId: `PL199BSA${stamp}`,
        depth: 1,
        isRoot: false,
        root: { name: `199 BS Head ${stamp}`, outOfReach: true },
      },
    ]);
  });

  it('a representative who searches for a branch they do not reach finds nothing, its own tree included', async () => {
    for (const q of [`199 BS Branch B ${stamp}`, `PL199BSB${stamp}`]) {
      const res = await search(`q=${encodeURIComponent(q)}`, { b2b_session: REP_SESSION });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: { items: unknown[] } }).data.items).toEqual([]);
    }
  });

  it('honours limit', async () => {
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse(
      ((await search(`q=${HEAD_TAX_ID}&limit=1`)).json() as { data: unknown }).data,
    );
    expect(items).toHaveLength(1);
  });

  it('a name match on the 25th branch of a head office lists that branch, first, with its root (fix round item 2)', async () => {
    const res = await search(`q=${encodeURIComponent(BIG_25)}`);
    expect(res.statusCode, res.body).toBe(200);
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse((res.json() as { data: unknown }).data);
    expect(items.map((i) => i.organizationId)).toContain(ids.big25);
    expect(items[0]).toEqual({
      organizationId: ids.big25,
      name: BIG_25,
      taxId: `PL199BS24X${stamp}`,
      depth: 1,
      isRoot: false,
      root: { organizationId: ids.bigHead, name: `199 BS Big Head ${stamp}`, taxId: `PL199BSBIG${stamp}` },
    });
    expect(items).toHaveLength(20);
    expect(items.every((i) => bigIds.includes(i.organizationId))).toBe(true);
  });

  it('a representative of that branch alone finds it by its name, and nothing else of the tree', async () => {
    const res = await search(`q=${encodeURIComponent(BIG_25)}`, { b2b_session: BIG_REP_SESSION });
    expect(res.statusCode, res.body).toBe(200);
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse((res.json() as { data: unknown }).data);
    expect(items.map((i) => [i.organizationId, i.isRoot, i.root])).toEqual([
      [ids.big25, false, { name: `199 BS Big Head ${stamp}`, outOfReach: true }],
    ]);
  });

  it('a tax ID or name match past the 500-node cap is listed first, with its root (PR B item 1)', async () => {
    for (const q of [CAP_TARGET_TAX_ID, CAP_TARGET_NAME]) {
      const res = await search(`q=${encodeURIComponent(q)}`);
      expect(res.statusCode, res.body).toBe(200);
      const { items } = adminQuoteRequestBranchSearchResponseSchema.parse((res.json() as { data: unknown }).data);
      expect(items[0]).toEqual({
        organizationId: ids.capTarget,
        name: CAP_TARGET_NAME,
        taxId: CAP_TARGET_TAX_ID,
        depth: 1,
        isRoot: false,
        root: { organizationId: ids.capHead, name: `199 BS Cap Head ${stamp}`, taxId: `PL199BSCAPH${stamp}` },
      });
      expect(items).toHaveLength(20);
    }
  });

  it('400 on a query under two characters; 401 without a session; 403 without rfqs:handle', async () => {
    expect((await search('q=a')).statusCode).toBe(400);
    expect((await search(`q=${HEAD_TAX_ID}`, {})).statusCode).toBe(401);
    expect((await search(`q=${HEAD_TAX_ID}`, { b2b_session: NONE_SESSION })).statusCode).toBe(403);
    expect((await search(`q=${randomUUID()}`)).statusCode).toBe(200);
  });

  it('answers 503 MODULE_DISABLED while quote_requests is off', async () => {
    await withModuleOff('quote_requests', 'deactivated', async () => {
      const res = await search(`q=${HEAD_TAX_ID}`);
      expect(res.statusCode, res.body).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
    });
  });
});
