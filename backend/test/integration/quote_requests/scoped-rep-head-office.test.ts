import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { AdminRole, AdminUser, CustomerAccount, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';

const QR = '/api/v1/admin/quote-requests';
const stamp = Date.now().toString().slice(-7);

/**
 * `specs/199-quote-request-parties/` fix round after block 2, blocker 1 (security and QA review).
 * A sales representative assigned to the branch only does not reach its head office, so a contact
 * lookup under their scope read a head-office account as missing. Every contact check now reads
 * the account under the system scope (`PartyCandidatesService.contactFacts`). With such a
 * representative and a head-office account holding roll-up:
 *
 * - the create with that contact answers 201, a draft contact change 200, the share 200;
 * - preparing the basket of the accepted quote answers 409 `head_office_contact_basket` and writes
 *   no basket (fail closed);
 * - the P7 = A hand-over to a branch member works, and then the basket is prepared.
 */
describe('A representative scoped to the branch, and a head-office contact (199 fix round)', () => {
  let h: BackendServerHandle;
  const ids = { head: '', branch: '', other: '', hq: '', member: '', rep: '', otherRep: '' };
  const REP = { b2b_session: `stub-199-scoped-rep-${stamp}` };
  const cookies: string[] = [];

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
  /**
   * The representative's role holds `rfqs:handle` and no product visibility mapping, so with
   * `product_visibility_rules` on — the test server switches every composed module on, though the
   * module ships off — it is fail-closed (`specs/202-product-visibility-rules/` FR-023) and its
   * create answers 422 `PRODUCT_NOT_IN_VISIBILITY_CATEGORY`. This file is about parties, not
   * visibility: the representative acts with the module off, as on an installation that never
   * switched it on (FR-073, FR-076).
   */
  const asRep = (method: 'POST' | 'PATCH', url: string, payload: Record<string, unknown> = {}) =>
    withModulesDeactivated(['product_visibility_rules'], () => h.app.inject({ method, url, cookies: REP, payload }));

  async function account(organizationId: string, label: string, extra: Record<string, unknown> = {}): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-scoped-${label}-${randomUUID().slice(0, 8)}@scoped-rep.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: label,
      ...extra,
    });
    await em.persist(created).flush();
    const cookie = `stub-199-scoped-${label}-${created.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId };
    cookies.push(cookie);
    return created.id;
  }
  const cookieOf = (accountId: string) => ({ b2b_session: cookies.find((c) => CUSTOMER_COOKIES[c]!.customerAccountId === accountId)! });
  const carts = async (accountId: string) =>
    (await sql<{ n: number }>(`select count(*)::int as "n" from "carts" where "customer_account_id" = ?`, [accountId]))[0]!.n;

  /** The representative's quote for the head-office contact, created, shared and accepted by them. */
  async function acceptedHeadOfficeQuote(): Promise<string> {
    const created = await asRep('POST', QR, {
      organizationId: ids.branch,
      customerAccountId: ids.hq,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    const shared = await asRep('POST', `${QR}/${id}/share`);
    expect(shared.statusCode, shared.body).toBe(200);
    const [row] = await sql<{ current_revision_number: number }>(`select "current_revision_number" from "quote_requests" where "id" = ?`, [id]);
    const accepted = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${id}/accept-revision`,
      cookies: cookieOf(ids.hq),
      payload: { expectedRevisionNumber: Number(row!.current_revision_number) },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    return id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    ids.head = await makeOrganization(h.em(), '199 scoped head');
    ids.branch = await makeOrganization(h.em(), '199 scoped branch');
    await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${ids.branch}/`, ids.branch]);
    ids.other = await makeOrganization(h.em(), '199 scoped other branch');
    await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${ids.other}/`, ids.other]);
    ids.hq = await account(ids.head, 'hq', { subtreeRollupEnabled: true });
    ids.member = await account(ids.branch, 'member');
    await withSystemScope('199 scoped rep: a representative of the branch only', async () => {
      const em = h.orm.em.fork();
      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['rfqs:handle'] });
      else role.permissions = Array.from(new Set([...role.permissions, 'rfqs:handle']));
      await em.persist(role).flush();
      const rep = em.create(AdminUser, {
        email: `199-scoped-rep-${stamp}@scoped-rep.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '199',
        lastName: 'rep',
      });
      await em.persist(rep).flush();
      await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: ids.branch, adminUserId: rep.id })).flush();
      ids.rep = rep.id;
      // The other branch has its own representative: an Organization with none is open to every
      // representative (the unassigned-Organization fallback), so this one is out of `rep`'s reach.
      const otherRep = em.create(AdminUser, {
        email: `199-scoped-other-rep-${stamp}@scoped-rep.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '199',
        lastName: 'other rep',
      });
      await em.persist(otherRep).flush();
      await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: ids.other, adminUserId: otherRep.id })).flush();
      ids.otherRep = otherRep.id;
    });
    ADMIN_COOKIES[REP.b2b_session] = { adminUserId: ids.rep };
  }, 180_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP.b2b_session];
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await sql(`delete from "organization_sales_rep_assignments" where "admin_user_id" in (?, ?)`, [ids.rep, ids.otherRep]);
    await teardownBackendServer(h);
  });

  it('creates with the head-office contact, changes a draft’s contact to them, and shares', async () => {
    const created = await asRep('POST', QR, {
      organizationId: ids.branch,
      customerAccountId: ids.member,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    const changed = await asRep('PATCH', `${QR}/${id}/parties`, { customerAccountId: ids.hq });
    expect(changed.statusCode, changed.body).toBe(200);
    const shared = await asRep('POST', `${QR}/${id}/share`);
    expect(shared.statusCode, shared.body).toBe(200);
  });

  it('refuses the basket for the head-office contact and writes none; the hand-over then lets it through', async () => {
    const id = await acceptedHeadOfficeQuote();
    const refused = await asRep('POST', `${QR}/${id}/prepare-customer-basket`);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'head_office_contact_basket' } });
    expect(await carts(ids.hq)).toBe(0);

    const handOver = await asRep('PATCH', `${QR}/${id}/parties`, { customerAccountId: ids.member });
    expect(handOver.statusCode, handOver.body).toBe(200);
    expect((handOver.json() as { data: { status: string } }).data.status).toBe('Approved');
    const basket = await asRep('POST', `${QR}/${id}/prepare-customer-basket`);
    expect(basket.statusCode, basket.body).toBe(200);
    expect(await carts(ids.member)).toBe(1);
  });

  /**
   * Checkpoint A, security warn 1 — the History names a branch only to an operator who reaches
   * it. A quote moved from a branch this representative does not govern to theirs shows the
   * previous branch by id, with no name; the current branch and the payer stay named.
   */
  it('the History hides the name of a previous branch the representative does not reach', async () => {
    const ADMIN = { b2b_session: 'stub-admin-session' };
    // One payer for both branches: a quote moves only to a branch its payer pays for (#3309).
    await makeAddress(h.em(), ids.head, 'billing');
    const enabled = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    for (const branch of [ids.other, ids.branch]) {
      const linked = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${branch}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: ids.head },
      });
      expect(linked.statusCode, linked.body).toBe(201);
    }
    const created = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId: ids.other, customerAccountId: await account(ids.other, 'other'), items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    const moved = await h.app.inject({ method: 'PATCH', url: `${QR}/${id}/parties`, cookies: ADMIN, payload: { organizationId: ids.branch, customerAccountId: ids.member } });
    expect(moved.statusCode, moved.body).toBe(200);
    const history = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `${QR}/${id}/history`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      const entries = (res.json() as { data: { entries: Array<{ kind: string; parties?: Array<{ party: string; before: { id: string; name: string | null } | null; after: { id: string; name: string | null } | null }> }> } }).data.entries;
      return entries.find((e) => e.kind === 'parties_changed')!.parties!;
    };
    const asRep = await history(REP);
    expect(asRep.find((p) => p.party === 'branch')).toEqual({
      party: 'branch',
      before: { id: ids.other, name: null },
      after: { id: ids.branch, name: expect.stringContaining('199 scoped branch') },
    });
    // The platform administrator reaches both.
    const asAdmin = await history(ADMIN);
    expect(asAdmin.find((p) => p.party === 'branch')!.before).toEqual({ id: ids.other, name: expect.stringContaining('199 scoped other branch') });
  });
});

