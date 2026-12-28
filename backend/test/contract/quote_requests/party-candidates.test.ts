import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminQuoteRequestPartyCandidatesResponseSchema } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Organization,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/quote-requests/party-candidates';
const stamp = Date.now().toString().slice(-7);

/**
 * `specs/199-quote-request-parties/` T021 (contracts/admin-api.md §2, PQ-3 = A, US1-30) — the
 * payer candidates and contacts of a branch. With `related_payers` off (its shipped state) the
 * candidates are the root and the branch (FR-014). A sales representative who reaches only the
 * branch still gets the root's name, tax ID and accounts here, while the root's own card stays
 * closed to them.
 */
describe('GET /api/v1/admin/quote-requests/party-candidates', () => {
  let h: BackendServerHandle;
  const ids = { head: '', region: '', branch: '', elsewhere: '' };
  const accounts = { branch: '', blocked: '', headRollup: '', headPlain: '', region: '' };
  const REP_SESSION = `stub-199-pc-rep-${stamp}`;
  const NONE_SESSION = `stub-199-pc-none-${stamp}`;
  const NONE_ID = randomUUID();

  const get = (query: string, cookies: Record<string, string> = ADMIN) =>
    h.app.inject({ method: 'GET', url: `${URL}?${query}`, cookies });

  beforeAll(async () => {
    h = await setupBackendServer();
    await ensureAdminWithRole(h, NONE_ID, 'quote_party_none', ['orders:read']);
    ADMIN_COOKIES[NONE_SESSION] = { adminUserId: NONE_ID };
    await withSystemScope('199 party candidates: a tree and a scoped representative', async () => {
      const em = h.orm.em.fork();
      const org = (name: string, taxId: string | null) =>
        em.create(Organization, {
          name,
          taxId,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
        });
      const head = org(`199 PC Head ${stamp}`, `PL199PCH${stamp}`);
      const region = org(`199 PC Region ${stamp}`, `PL199PCR${stamp}`);
      const branch = org(`199 PC Branch ${stamp}`, `PL199PCB${stamp}`);
      const elsewhere = org(`199 PC Elsewhere ${stamp}`, `PL199PCE${stamp}`);
      await em.persist([head, region, branch, elsewhere]).flush();
      region.parentId = head.id;
      region.path = `/${head.id}/${region.id}/`;
      branch.parentId = region.id;
      branch.path = `/${head.id}/${region.id}/${branch.id}/`;
      await em.flush();
      await bindOrganizationsToFixtureChannelsSql(em, [head.id, region.id, branch.id, elsewhere.id]);
      Object.assign(ids, { head: head.id, region: region.id, branch: branch.id, elsewhere: elsewhere.id });

      const account = (organizationId: string, label: string, subtreeRollupEnabled = false, extra: Record<string, unknown> = {}) =>
        em.create(CustomerAccount, {
          organizationId,
          email: `199-pc-${label}-${stamp}@party-candidates.example`,
          passwordHash: 'x',
          firstName: '199',
          lastName: label,
          subtreeRollupEnabled,
          ...extra,
        });
      const created = {
        branch: account(branch.id, 'branch'),
        blocked: account(branch.id, 'blocked', false, { blockedAt: new Date() }),
        headRollup: account(head.id, 'head-rollup', true),
        headPlain: account(head.id, 'head-plain'),
        region: account(region.id, 'region', true),
      };
      await em.persist(Object.values(created)).flush();
      Object.assign(accounts, Object.fromEntries(Object.entries(created).map(([k, v]) => [k, v.id])));

      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['rfqs:handle'] });
      else role.permissions = Array.from(new Set([...role.permissions, 'rfqs:handle']));
      await em.persist(role).flush();
      const rep = em.create(AdminUser, {
        email: `199-pc-rep-${stamp}@party-candidates.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '199',
        lastName: 'rep',
      });
      await em.persist(rep).flush();
      await em
        .persist([
          em.create(OrganizationSalesRepAssignment, { organizationId: branch.id, adminUserId: rep.id }),
          // The head office and the other Organization are governed by somebody else.
          em.create(OrganizationSalesRepAssignment, { organizationId: head.id, adminUserId: TEST_ADMIN_ID }),
          em.create(OrganizationSalesRepAssignment, { organizationId: elsewhere.id, adminUserId: TEST_ADMIN_ID }),
        ])
        .flush();
      ADMIN_COOKIES[REP_SESSION] = { adminUserId: rep.id };
    });
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    delete ADMIN_COOKIES[NONE_SESSION];
    await h
      .em()
      .getConnection()
      .execute(`delete from "organization_sales_rep_assignments" where "organization_id" in (?, ?, ?)`, [
        ids.branch,
        ids.head,
        ids.elsewhere,
      ]);
    await teardownBackendServer(h);
  });

  it('200: the branch, its root, itself as the only candidate without a payer link (issue #3309), strictly as published', async () => {
    const res = await get(`organizationId=${ids.branch}`);
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: unknown }).data;
    expect(disagreements(deepStrict(adminQuoteRequestPartyCandidatesResponseSchema), data)).toEqual([]);
    const body = adminQuoteRequestPartyCandidatesResponseSchema.parse(data);
    expect(body.branch).toMatchObject({ organizationId: ids.branch, isRoot: false, taxId: `PL199PCB${stamp}` });
    expect(body.root).toMatchObject({ organizationId: ids.head, taxId: `PL199PCH${stamp}` });
    expect(body.candidates.map((c) => [c.organizationId, c.kind])).toEqual([[ids.branch, 'self']]);
    expect(body.preset).toBe(ids.branch);
    expect(body).not.toHaveProperty('storedPayerIsCandidate');
  });

  it('contacts: every branch account with eligibility, only eligible root accounts; never the region between them (PQ-1)', async () => {
    const body = adminQuoteRequestPartyCandidatesResponseSchema.parse(
      (((await get(`organizationId=${ids.branch}`)).json()) as { data: unknown }).data,
    );
    const byId = new Map(body.contacts.map((c) => [c.customerAccountId, c]));
    expect(byId.get(accounts.branch)).toMatchObject({ role: 'branch', eligibility: 'eligible', organizationId: ids.branch });
    expect(byId.get(accounts.blocked)).toMatchObject({ role: 'branch', eligibility: 'blocked' });
    expect(byId.get(accounts.headRollup)).toMatchObject({ role: 'head_office', eligibility: 'eligible' });
    // Fix round item 7: a head-office account without roll-up is not offered…
    expect(byId.has(accounts.headPlain)).toBe(false);
    expect(byId.has(accounts.region)).toBe(false);
    expect(body).not.toHaveProperty('currentContact');
  });

  it('…unless it is the quote’s current contact, which is always named with its status (FR-010)', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: ADMIN,
      payload: { organizationId: ids.branch, customerAccountId: accounts.headPlain, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const quoteId = (created.json() as { data: { id: string } }).data.id;
    const res = await get(`organizationId=${ids.branch}&quoteRequestId=${quoteId}`);
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: unknown }).data;
    expect(disagreements(deepStrict(adminQuoteRequestPartyCandidatesResponseSchema), data)).toEqual([]);
    const body = adminQuoteRequestPartyCandidatesResponseSchema.parse(data);
    expect(body.contacts.filter((c) => c.customerAccountId === accounts.headPlain)).toEqual([
      expect.objectContaining({ role: 'head_office', eligibility: 'no_rollup' }),
    ]);
    expect(body.currentContact).toMatchObject({ customerAccountId: accounts.headPlain, role: 'head_office', status: 'active' });
  });

  it('a representative of the branch sees the out-of-scope root here, and still not its card (US1-30)', async () => {
    const res = await get(`organizationId=${ids.branch}`, { b2b_session: REP_SESSION });
    expect(res.statusCode, res.body).toBe(200);
    const body = adminQuoteRequestPartyCandidatesResponseSchema.parse((res.json() as { data: unknown }).data);
    expect(body.root?.organizationId).toBe(ids.head);
    expect(body.contacts.some((c) => c.organizationId === ids.head)).toBe(true);
    const card = await h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${ids.head}`, cookies: { b2b_session: REP_SESSION } });
    expect([403, 404]).toContain(card.statusCode);
  });

  it('a branch the representative does not reach answers 404, as an unknown one', async () => {
    expect((await get(`organizationId=${ids.elsewhere}`, { b2b_session: REP_SESSION })).statusCode).toBe(404);
    expect((await get(`organizationId=${randomUUID()}`)).statusCode).toBe(404);
  });

  it('reports whether a quote’s stored payer is still a candidate', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: ADMIN,
      payload: { organizationId: ids.branch, customerAccountId: accounts.branch, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const quoteId = (created.json() as { data: { id: string } }).data.id;
    const ask = async () =>
      adminQuoteRequestPartyCandidatesResponseSchema.parse(
        ((await get(`organizationId=${ids.branch}&quoteRequestId=${quoteId}`)).json() as { data: unknown }).data,
      ).storedPayerIsCandidate;
    const setPayer = (payer: string) =>
      h.em().getConnection().execute(`update "quote_requests" set "payer_organization_id" = ? where "id" = ?`, [payer, quoteId]);
    await setPayer(ids.branch);
    expect(await ask()).toBe(true);
    await setPayer(ids.head);
    expect(await ask()).toBe(false);
    await setPayer(ids.elsewhere);
    expect(await ask()).toBe(false);
  });

  it('400 on a malformed query; 401 without a session; 403 without rfqs:handle', async () => {
    expect((await get('organizationId=not-a-uuid')).statusCode).toBe(400);
    expect((await get(`organizationId=${ids.branch}`, {})).statusCode).toBe(401);
    expect((await get(`organizationId=${ids.branch}`, { b2b_session: NONE_SESSION })).statusCode).toBe(403);
  });

  it('answers 503 MODULE_DISABLED while quote_requests is off', async () => {
    await withModuleOff('quote_requests', 'deactivated', async () => {
      const res = await get(`organizationId=${ids.branch}`);
      expect(res.statusCode, res.body).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
    });
  });
});
