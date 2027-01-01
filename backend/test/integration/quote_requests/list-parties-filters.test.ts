import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { AdminRole, AdminUser, CustomerAccount, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';
const stamp = Date.now().toString().slice(-7);

interface Row {
  id: string;
  organizationId: string;
  currency: string;
  payerOrganizationId?: string | null;
  payerName?: string | null;
  contactDisplayName?: string | null;
}

/**
 * `specs/199-quote-request-parties/` T033 (FR-005, FR-022, contracts/admin-api.md §5) — the admin
 * list filters by payer, contact and currency, and each row names its payer and contact:
 *
 * - US1-6: quotes of the head office and both branches, all paid by the head office, are all
 *   listed by the payer filter; the branch filter lists one branch's quote only;
 * - US1-19: an empty payer is "payer not set" and the payer filter never lists it;
 * - US2-3: each row carries its currency, the currency filter narrows, and the envelope adds no
 *   amount across currencies;
 * - the list's visibility is unchanged: a representative of one branch sees no other quote
 *   through these filters (PQ-3).
 */
describe('admin quote list — payer, contact and currency (199 T033)', () => {
  let h: BackendServerHandle;
  let probe: ChannelAssortment;
  const ids = { head: '', b1: '', b2: '', headAcc: '', b1Acc: '', b2Acc: '' };
  const quotes = { head: '', b1: '', b2: '', eur: '', empty: '' };
  const REP = { b2b_session: `stub-199-list-rep-${stamp}` };

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const list = async (query: string, cookies: Record<string, string> = ADMIN) => {
    const res = await h.app.inject({ method: 'GET', url: `${QR}?pageSize=200&${query}`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { data: Row[]; pagination: Record<string, unknown> } & Record<string, unknown>;
  };
  const listedIds = async (query: string, cookies?: Record<string, string>) => (await list(query, cookies)).data.map((r) => r.id);

  async function account(organizationId: string, label: string): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-list-${label}-${randomUUID().slice(0, 8)}@list-parties.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: `list ${label}`,
    });
    await em.persist(created).flush();
    return created.id;
  }

  async function create(organizationId: string, customerAccountId: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: { organizationId, customerAccountId, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }], ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    probe = await seedProbeChannelAssortment(h.em(), 'rfq-199-list', { currency: 'EUR' });
    ids.head = await makeOrganization(h.em(), `199 list head ${stamp}`);
    ids.b1 = await makeOrganization(h.em(), `199 list b1 ${stamp}`);
    ids.b2 = await makeOrganization(h.em(), `199 list b2 ${stamp}`);
    for (const branch of [ids.b1, ids.b2]) {
      await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${branch}/`, branch]);
    }
    await addOrganizationChannels(h, ids.b2, [probe.code]);
    ids.headAcc = await account(ids.head, 'head');
    ids.b1Acc = await account(ids.b1, 'b1');
    ids.b2Acc = await account(ids.b2, 'b2');

    // The head office pays for its branches through payer links, and for itself (US1-6; issue #3309).
    const setting = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(setting.statusCode, setting.body).toBe(200);
    await makeAddress(h.em(), ids.head, 'billing');
    for (const branch of [ids.b1, ids.b2]) {
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${branch}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: ids.head },
      });
      expect(link.statusCode, link.body).toBe(201);
    }
    quotes.head = await create(ids.head, ids.headAcc);
    quotes.b1 = await create(ids.b1, ids.b1Acc);
    quotes.b2 = await create(ids.b2, ids.b2Acc);
    quotes.eur = await create(ids.b2, ids.b2Acc, {
      salesChannelId: probe.id,
      items: [{ productId: probe.soldHereId, quantity: 1, agreedUnitPrice: 10 }],
    });
    // A legacy row whose payer is empty (US1-19): state only an upgrade leaves.
    quotes.empty = await create(ids.b1, ids.b1Acc);
    await sql(`update "quote_requests" set "payer_organization_id" = null where "id" = ?`, [quotes.empty]);

    await withSystemScope('199 list: a representative of branch 2 only', async () => {
      const em = h.orm.em.fork();
      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['rfqs:handle'] });
      else role.permissions = Array.from(new Set([...role.permissions, 'rfqs:handle']));
      await em.persist(role).flush();
      const rep = em.create(AdminUser, {
        email: `199-list-rep-${stamp}@list-parties.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '199',
        lastName: 'list rep',
      });
      await em.persist(rep).flush();
      await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: ids.b2, adminUserId: rep.id })).flush();
      // The head office and branch 1 are governed by somebody else.
      for (const organizationId of [ids.head, ids.b1]) {
        await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId, adminUserId: TEST_ADMIN_ID })).flush();
      }
      ADMIN_COOKIES[REP.b2b_session] = { adminUserId: rep.id };
    });
  }, 180_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[REP.b2b_session];
    await sql(`delete from "organization_sales_rep_assignments" where "organization_id" in (?, ?, ?)`, [ids.head, ids.b1, ids.b2]);
    await sql(`update "quote_requests" set "sales_channel_id" = null where "sales_channel_id" = ?`, [probe.id]);
    await teardownBackendServer(h);
  });

  it('US1-6: the payer filter lists the head office’s and both branches’ quotes; the branch filter one branch', async () => {
    const byPayer = await listedIds(`payerOrganizationId=${ids.head}`);
    expect(byPayer).toEqual(expect.arrayContaining([quotes.head, quotes.b1, quotes.b2, quotes.eur]));
    expect(byPayer).not.toContain(quotes.empty);
    expect((await listedIds(`organizationId=${ids.b1}`)).sort()).toEqual([quotes.b1, quotes.empty].sort());
    expect(await listedIds(`organizationId=${ids.b1}&payerOrganizationId=${ids.head}`)).toEqual([quotes.b1]);
  });

  it('each row names its payer and contact; an empty payer is null (US1-19)', async () => {
    const rows = new Map((await list(`q=${encodeURIComponent(`199 list`)}`)).data.map((r) => [r.id, r]));
    expect(rows.get(quotes.b1)).toMatchObject({ payerOrganizationId: ids.head, payerName: expect.stringContaining(`199 list head ${stamp}`), contactDisplayName: '199 list b1' });
    expect(rows.get(quotes.empty)).toMatchObject({ payerOrganizationId: null, payerName: null });
  });

  it('the contact filter lists the contact’s quotes only', async () => {
    expect((await listedIds(`customerAccountId=${ids.b2Acc}`)).sort()).toEqual([quotes.b2, quotes.eur].sort());
  });

  it('US2-3: each row carries its currency, the filter narrows, and the envelope adds no amount', async () => {
    const all = await list(`organizationId=${ids.b2}`);
    expect(new Map(all.data.map((r) => [r.id, r.currency]))).toEqual(
      new Map([
        [quotes.b2, 'PLN'],
        [quotes.eur, 'EUR'],
      ]),
    );
    expect(await listedIds(`organizationId=${ids.b2}&currency=EUR`)).toEqual([quotes.eur]);
    expect(await listedIds(`organizationId=${ids.b2}&currency=PLN`)).toEqual([quotes.b2]);
    expect(Object.keys(all).sort()).toEqual(['data', 'pagination']);
    expect(all.pagination).not.toHaveProperty('amount');
  });

  it('the order filter lists the quote the order was placed from, and only it', async () => {
    const orderId = randomUUID();
    await sql('update quote_requests set converted_order_id = ? where id = ?', [orderId, quotes.b1]);
    expect(await listedIds(`convertedOrderId=${orderId}`)).toEqual([quotes.b1]);
    expect(await listedIds(`convertedOrderId=${randomUUID()}`)).toEqual([]);
    // A representative of branch 2 does not learn of another branch's quote this way.
    expect(await listedIds(`convertedOrderId=${orderId}`, REP)).toEqual([]);
    await sql('update quote_requests set converted_order_id = null where id = ?', [quotes.b1]);
  });

  it('400 on a malformed currency or payer', async () => {
    for (const query of ['currency=eur', 'currency=EURO', 'payerOrganizationId=nope', 'customerAccountId=nope', 'convertedOrderId=nope']) {
      const res = await h.app.inject({ method: 'GET', url: `${QR}?${query}`, cookies: ADMIN });
      expect(res.statusCode, `${query}: ${res.body}`).toBe(400);
    }
  });

  it('a representative of branch 2 sees no other quote through these filters (PQ-3)', async () => {
    expect((await listedIds(`payerOrganizationId=${ids.head}`, REP)).sort()).toEqual([quotes.b2, quotes.eur].sort());
    expect(await listedIds(`customerAccountId=${ids.b1Acc}`, REP)).toEqual([]);
    expect(await listedIds(`currency=PLN&organizationId=${ids.b1}`, REP)).toEqual([]);
  });
});
