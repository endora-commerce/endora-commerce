import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminQuoteRequestBranchSearchResponseSchema } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminRole, AdminUser, Organization, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { withModuleOff } from '../../helpers/off-state.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/quote-requests/branch-search';
const stamp = Date.now().toString().slice(-7);

/**
 * `specs/194-quote-request-parties/` T021 (contracts/admin-api.md §2a, FR-003, PQ-3 = A) — the
 * create screen's branch search: a match by name or tax ID expands its whole tree from the root,
 * and only the Organizations the operator reaches are listed, each with its root's name and tax
 * ID. A search by an out-of-scope head office's tax ID finds the in-scope branches below it.
 */
describe('GET /api/v1/admin/quote-requests/branch-search', () => {
  let h: BackendServerHandle;
  const ids = { head: '', branchA: '', branchB: '' };
  const HEAD_TAX_ID = `PL194BSH${stamp}`;
  const REP_SESSION = `stub-194-bs-rep-${stamp}`;

  const search = (query: string, cookies: Record<string, string> = ADMIN) =>
    h.app.inject({ method: 'GET', url: `${URL}?${query}`, cookies });

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('194 branch search: a tree and a scoped representative', async () => {
      const em = h.orm.em.fork();
      const org = (name: string, taxId: string) =>
        em.create(Organization, {
          name,
          taxId,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
        });
      const head = org(`194 BS Head ${stamp}`, HEAD_TAX_ID);
      const branchA = org(`194 BS Branch A ${stamp}`, `PL194BSA${stamp}`);
      const branchB = org(`194 BS Branch B ${stamp}`, `PL194BSB${stamp}`);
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
        email: `194-bs-rep-${stamp}@branch-search.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '194',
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
    });
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    await h
      .em()
      .getConnection()
      .execute(`delete from "organization_sales_rep_assignments" where "organization_id" in (?, ?, ?)`, [
        ids.head,
        ids.branchA,
        ids.branchB,
      ]);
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
    for (const item of items) expect(item.root).toEqual({ organizationId: ids.head, name: `194 BS Head ${stamp}`, taxId: HEAD_TAX_ID });
  });

  it('a name match on a branch expands the whole tree too', async () => {
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse(
      ((await search(`q=${encodeURIComponent(`194 BS Branch B ${stamp}`)}`)).json() as { data: unknown }).data,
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
        name: `194 BS Branch A ${stamp}`,
        taxId: `PL194BSA${stamp}`,
        depth: 1,
        isRoot: false,
        root: { organizationId: ids.head, name: `194 BS Head ${stamp}`, taxId: HEAD_TAX_ID },
      },
    ]);
  });

  it('honours limit', async () => {
    const { items } = adminQuoteRequestBranchSearchResponseSchema.parse(
      ((await search(`q=${HEAD_TAX_ID}&limit=1`)).json() as { data: unknown }).data,
    );
    expect(items).toHaveLength(1);
  });

  it('400 on a query under two characters; 401 without a session', async () => {
    expect((await search('q=a')).statusCode).toBe(400);
    expect((await search(`q=${HEAD_TAX_ID}`, {})).statusCode).toBe(401);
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
