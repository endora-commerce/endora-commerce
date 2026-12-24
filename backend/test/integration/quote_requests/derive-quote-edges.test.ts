import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { bindOrganizationToDefaultChannel } from '../../helpers/sales-channel-access.js';
import { AdminRole, AdminUser, Organization, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';

const PLATFORM = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/219-quote-base-document/` — edge cases of creating a quote based on another one that the
 * main files leave open: a chain of three, a deleted base, every status as a base, the same
 * product on two lines, and an administrator whose reach excludes the base.
 */
describe('quote based on another one — edge cases', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const create = (payload: Record<string, unknown>, cookies: Record<string, string> = PLATFORM) =>
    h.app.inject({ method: 'POST', url: QR, cookies, payload });
  const idOf = (res: { json(): unknown }) => (res.json() as { data: { id: string } }).data.id;
  const quote = async (items: unknown[], extra: Record<string, unknown> = {}) => {
    const res = await create({ organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items, ...extra });
    expect(res.statusCode, res.body).toBe(201);
    return idOf(res);
  };
  const linesOf = (id: string) =>
    sql<Array<{ id: string }>>(`select "id" from "quote_request_items" where "quote_request_id" = ? order by "position"`, [id]);
  const detail = async (id: string) => {
    const res = await h.app.inject({ method: 'GET', url: `${QR}/${id}`, cookies: PLATFORM });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Record<string, any> }).data;
  };
  const derive = async (base: string, extra: Record<string, unknown> = {}) => {
    const [line] = await linesOf(base);
    return create({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      baseQuoteRequestId: base,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5, baseLineId: line!.id }],
      ...extra,
    });
  };

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);
  afterAll(async () => teardownBackendServer(h));

  it('a chain of three: each screen shows its direct base and direct derived quotes only', async () => {
    const a = await quote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }]);
    const bRes = await derive(a);
    expect(bRes.statusCode, bRes.body).toBe(201);
    const b = idOf(bRes);
    const cRes = await derive(b);
    expect(cRes.statusCode, cRes.body).toBe(201);
    const c = idOf(cRes);
    const [da, db, dc] = [await detail(a), await detail(b), await detail(c)];
    expect(da.baseQuote ?? null).toBeNull();
    expect(da.derivedQuotes.map((q: { id: string }) => q.id)).toEqual([b]);
    expect(db.baseQuote.id).toBe(a);
    expect(db.derivedQuotes.map((q: { id: string }) => q.id)).toEqual([c]);
    expect(dc.baseQuote.id).toBe(b);
    expect(dc.derivedQuotes ?? []).toEqual([]);
  });

  it('many derived quotes: all listed, newest first', async () => {
    const a = await quote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }]);
    const made: string[] = [];
    for (let i = 0; i < 4; i += 1) made.push(idOf(await derive(a)));
    const got = (await detail(a)).derivedQuotes.map((q: { id: string }) => q.id);
    expect(got).toEqual([...made].reverse());
  });

  it('a deleted base leaves the derived quote readable, without a link', async () => {
    const a = await quote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }]);
    const b = idOf(await derive(a));
    await sql(`delete from "quote_requests" where "id" = ?`, [a]);
    expect(await sql(`select "base_quote_request_id" from "quote_requests" where "id" = ?`, [b])).toEqual([{ base_quote_request_id: null }]);
    const d = await detail(b);
    expect(d.baseQuote ?? null).toBeNull();
    expect(d.baseQuoteOutOfReach ?? false).toBe(false);
  });

  it('every status as a base: the choice is stored for an open base and null for a closed one', async () => {
    const open = ['Created from admin', 'Pending', 'Approved'];
    const closed = ['Completed', 'Canceled', 'Expired', 'Superseded'];
    for (const status of [...open, ...closed]) {
      const a = await quote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }]);
      await sql(`update "quote_requests" set "status" = ? where "id" = ?`, [status, a]);
      const res = await derive(a);
      expect(res.statusCode, `${status}: ${res.body}`).toBe(201);
      const [row] = await sql<Array<{ base_quote_on_share: string | null }>>(`select "base_quote_on_share" from "quote_requests" where "id" = ?`, [idOf(res)]);
      expect(row!.base_quote_on_share, status).toBe(open.includes(status) ? 'close' : null);
      const [base] = await sql<Array<{ status: string }>>(`select "status" from "quote_requests" where "id" = ?`, [a]);
      expect(base!.status, `${status} stays`).toBe(status);
    }
  });

  it('the same product on two lines: each carries its own base line’s packaging; a line named twice is refused', async () => {
    const a = await quote([
      { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 },
      { productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 6 },
    ]);
    const [l1, l2] = await linesOf(a);
    await sql(`update "quote_request_items" set "packaging_unit_name" = 'Box', "packaging_unit_base_quantity" = 10 where "id" = ?`, [l1!.id]);
    await sql(`update "quote_request_items" set "packaging_unit_name" = 'Pallet', "packaging_unit_base_quantity" = 100 where "id" = ?`, [l2!.id]);
    const res = await create({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      baseQuoteRequestId: a,
      items: [
        { productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 6, baseLineId: l2!.id },
        { productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5, baseLineId: l1!.id },
      ],
    });
    expect(res.statusCode, res.body).toBe(201);
    const rows = await sql<Array<{ packaging_unit_name: string }>>(
      `select "packaging_unit_name" from "quote_request_items" where "quote_request_id" = ? order by "position"`,
      [idOf(res)],
    );
    expect(rows.map((r) => r.packaging_unit_name)).toEqual(['Pallet', 'Box']);
    const twice = await create({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      baseQuoteRequestId: a,
      items: [
        { productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: l1!.id },
        { productId: SEED_PRODUCT_101_ID, quantity: 1, baseLineId: l1!.id },
      ],
    });
    expect(twice.statusCode).toBe(400);
  });

  it('a representative out of reach of the base gets the 404 of an unknown id, never the Organization mismatch', async () => {
    const em = h.orm.em.fork();
    const grants = ['rfqs:handle', 'customers:read'];
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
    else role.permissions = Array.from(new Set([...role.permissions, ...grants]));
    await em.persist(role).flush();
    const foreignOrg = em.create(Organization, {
      name: `219 edge foreign ${stamp}`,
      taxId: `PL219E${String(stamp).slice(-8)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
    });
    await em.persist(foreignOrg).flush();
    const mk = (tag: string) =>
      em.create(AdminUser, { email: `219-edge-${tag}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId: role.id, firstName: '219', lastName: tag });
    const rep = mk('rep');
    const other = mk('other');
    await em.persist([rep, other]).flush();
    await em
      .persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id }),
        em.create(OrganizationSalesRepAssignment, { organizationId: foreignOrg.id, adminUserId: other.id }),
      ])
      .flush();
    const session = `stub-219-edge-${stamp}`;
    ADMIN_COOKIES[session] = { adminUserId: rep.id };
    await bindOrganizationToDefaultChannel(h, TEST_ORGANIZATION_ID);

    const a = await quote([{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }]);
    const body = (base: string) => ({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      baseQuoteRequestId: base,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }],
    });
    const unknown = await create(body(randomUUID()), { b2b_session: session });
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [foreignOrg.id, a]);
    const before = ((await sql(`select count(*)::int as n from "quote_requests"`)) as Array<{ n: number }>)[0]!.n;
    const hidden = await create(body(a), { b2b_session: session });
    expect(hidden.statusCode, hidden.body).toBe(unknown.statusCode);
    expect((hidden.json() as { error: { code: string } }).error.code).toBe((unknown.json() as { error: { code: string } }).error.code);
    expect(hidden.body).not.toContain(a);
    expect(((await sql(`select count(*)::int as n from "quote_requests"`)) as Array<{ n: number }>)[0]!.n).toBe(before);
  });
});
