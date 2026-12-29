import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount, Order, OrderItem, Organization } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';
const ITEMS = [{ productId: SEED_PRODUCT_101_ID, quantity: 2 }];

/**
 * `specs/199-quote-request-parties/` T022 (FR-001, FR-004, FR-012, FR-020; US1-9, US1-13,
 * US1-14, US1-18, US1-25, US2-6) — the parties every create path stores.
 *
 * - The operator's create applies the preset, validates a named payer, refuses a branch with
 *   several payer links and no payer named (`RFQ_PAYER_REQUIRED`), accepts a head-office
 *   contact, refuses an account of an intermediate Organization or another branch (404) and
 *   stores the document currency.
 * - The customer's submit, resubmit and *Clone to quote* store the submitter (or the order's
 *   owner) as the contact and the preset as the payer, or no payer with several links.
 * - A tree move after the create changes nothing stored.
 *
 * Each case that turns `related_payers` links on uses a branch of its own, so the link cache of
 * one case never answers another.
 */
describe('Quote request parties at create', () => {
  let h: BackendServerHandle;
  const cookies: string[] = [];
  const ids = { head: '', region: '', branch: '', sibling: '' };
  const accounts = { branch: '', headRollup: '', headPlain: '', region: '', sibling: '' };

  const inject = (method: 'GET' | 'POST' | 'PUT', url: string, as: Record<string, string>, payload?: unknown) =>
    h.app.inject({ method, url, cookies: as, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
  const stored = async (id: string) =>
    (
      await h
        .em()
        .fork()
        .execute<
          Array<{ organization_id: string; customer_account_id: string; payer_organization_id: string | null; payer_fixed_at: Date | null; currency: string; channel_currency: string | null }>
        >(
          `select q."organization_id", q."customer_account_id", q."payer_organization_id", q."payer_fixed_at", q."currency",
                  c."default_currency" as "channel_currency"
             from "quote_requests" q left join "sales_channels" c on c."id" = q."sales_channel_id" where q."id" = ?`,
          [id],
        )
    )[0]!;
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;

  async function account(organizationId: string, label: string, subtreeRollupEnabled = false): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-create-${label}-${randomUUID().slice(0, 8)}@parties-create.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: label,
      subtreeRollupEnabled,
    });
    await em.persist(created).flush();
    return created.id;
  }

  function cookieFor(customerAccountId: string, organizationId: string): Record<string, string> {
    const cookie = `stub-199-create-${customerAccountId.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId, organizationId };
    cookies.push(cookie);
    return { b2b_session: cookie };
  }

  /** A branch below `head`, bound to the fixture channels, with one member account. */
  async function branchOf(label: string): Promise<{ id: string; accountId: string }> {
    const id = await makeOrganization(h.em(), `199 create ${label}`);
    await withSystemScope('199 parties create: a branch', async () => {
      await h
        .em()
        .getConnection()
        .execute(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${id}/`, id]);
    });
    return { id, accountId: await account(id, label) };
  }

  /** Two usable payer links for `buyerId`, through the operator's route. */
  async function twoLinks(buyerId: string): Promise<string[]> {
    const linkIds: string[] = [];
    for (const label of ['payer one', 'payer two']) {
      const payer = await makeOrganization(h.em(), `199 create ${label}`);
      await makeAddress(h.em(), payer, 'billing');
      const link = await inject('POST', `/api/v1/admin/organizations/${buyerId}/related-payers`, ADMIN, { payerOrganizationId: payer });
      expect(link.statusCode, link.body).toBe(201);
      linkIds.push((link.json() as { data: { id: string } }).data.id);
    }
    return linkIds;
  }

  async function adminCreate(payload: Record<string, unknown>) {
    return inject('POST', QR, ADMIN, { items: ITEMS, ...payload });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('199 parties create: a tree', async () => {
      const em = h.em().fork();
      const org = (name: string) =>
        em.create(Organization, {
          name: `${name} ${randomUUID().slice(0, 6)}`,
          taxId: `PL199C${randomUUID().replace(/\D/g, '').slice(0, 8)}`,
          status: 'active',
          vatStatus: 'vat_payer',
          registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
        });
      const head = org('199 create head');
      const region = org('199 create region');
      const branch = org('199 create branch');
      const sibling = org('199 create sibling');
      await em.persist([head, region, branch, sibling]).flush();
      region.parentId = head.id;
      region.path = `/${head.id}/${region.id}/`;
      branch.parentId = region.id;
      branch.path = `/${head.id}/${region.id}/${branch.id}/`;
      sibling.parentId = head.id;
      sibling.path = `/${head.id}/${sibling.id}/`;
      await em.flush();
      await bindOrganizationsToFixtureChannelsSql(em, [head.id, region.id, branch.id, sibling.id]);
      Object.assign(ids, { head: head.id, region: region.id, branch: branch.id, sibling: sibling.id });
    });
    accounts.branch = await account(ids.branch, 'branch');
    accounts.headRollup = await account(ids.head, 'head-rollup', true);
    accounts.headPlain = await account(ids.head, 'head-plain');
    accounts.region = await account(ids.region, 'region', true);
    accounts.sibling = await account(ids.sibling, 'sibling');
    const setting = await inject('PUT', '/api/v1/admin/settings/related_payers.enabled/value', ADMIN, { scope: 'all', value: true });
    expect(setting.statusCode, setting.body).toBe(200);
  }, 180_000);

  afterAll(async () => {
    await inject('PUT', '/api/v1/admin/settings/related_payers.enabled/value', ADMIN, { scope: 'all', value: false });
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  describe('the operator’s create', () => {
    it('applies the preset (the branch itself, without a payer link — issue #3309) and stores the channel’s currency', async () => {
      const res = await adminCreate({ organizationId: ids.branch, customerAccountId: accounts.branch });
      expect(res.statusCode, res.body).toBe(201);
      const row = await stored((res.json() as { data: { id: string } }).data.id);
      expect(row.payer_organization_id).toBe(ids.branch);
      expect(row.payer_fixed_at).toBeNull();
      expect(row.currency).toBe(row.channel_currency);
    });

    it('stores a named candidate, and refuses one that is not a candidate', async () => {
      const own = await adminCreate({ organizationId: ids.branch, customerAccountId: accounts.branch, payerOrganizationId: ids.branch });
      expect(own.statusCode, own.body).toBe(201);
      expect((await stored((own.json() as { data: { id: string } }).data.id)).payer_organization_id).toBe(ids.branch);

      const refused = await adminCreate({ organizationId: ids.branch, customerAccountId: accounts.branch, payerOrganizationId: ids.region });
      expect(refused.statusCode, refused.body).toBe(422);
      expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'not_candidate' } });
      // Issue #3309 — nor is the head office, without a payer link.
      const head = await adminCreate({ organizationId: ids.branch, customerAccountId: accounts.branch, payerOrganizationId: ids.head });
      expect(errorOf(head)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'not_candidate' } });
    });

    it('refuses a branch with several payer links and no payer named (RFQ_PAYER_REQUIRED)', async () => {
      const linked = await branchOf('several links');
      await twoLinks(linked.id);
      const res = await adminCreate({ organizationId: linked.id, customerAccountId: linked.accountId });
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res).code).toBe('RFQ_PAYER_REQUIRED');
    });

    it('accepts a head-office contact, with or without roll-up, on the draft (FR-004, FR-004b)', async () => {
      for (const contact of [accounts.headRollup, accounts.headPlain]) {
        const res = await adminCreate({ organizationId: ids.branch, customerAccountId: contact });
        expect(res.statusCode, res.body).toBe(201);
        expect((await stored((res.json() as { data: { id: string } }).data.id)).customer_account_id).toBe(contact);
      }
    });

    it('refuses an account of an intermediate Organization or of another branch as an unknown one (PQ-1)', async () => {
      for (const contact of [accounts.region, accounts.sibling, randomUUID()]) {
        const res = await adminCreate({ organizationId: ids.branch, customerAccountId: contact });
        expect(res.statusCode, res.body).toBe(404);
        expect(errorOf(res).code).toBe('NOT_FOUND');
      }
    });

    it('refuses a sales channel the branch is not assigned to (US2-6)', async () => {
      const res = await adminCreate({ organizationId: ids.branch, customerAccountId: accounts.branch, salesChannelId: randomUUID() });
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res).code).toBe('RFQ_SALES_CHANNEL_NOT_ALLOWED');
    });
  });

  describe('the customer’s create paths', () => {
    it('submit and resubmit: the submitter is the contact, the preset the payer — chosen anew (US1-25)', async () => {
      const as = cookieFor(accounts.branch, ids.branch);
      const submitted = await inject('POST', '/api/v1/quote-requests', as, { items: ITEMS });
      expect(submitted.statusCode, submitted.body).toBe(201);
      const first = (submitted.json() as { data: { id: string } }).data.id;
      expect(await stored(first)).toMatchObject({ customer_account_id: accounts.branch, payer_organization_id: ids.branch });

      // The stored payer of the source does not carry over: the resubmit takes the preset now.
      // SQL on purpose: `change_parties` refuses this change (`stored_payer_valid`, FR-009 a) while
      // the preset is still a candidate, so no route can store a different payer on this draft.
      await h.em().getConnection().execute(`update "quote_requests" set "payer_organization_id" = ? where "id" = ?`, [ids.head, first]);
      const again = await inject('POST', `/api/v1/quote-requests/${first}/resubmit`, as, {});
      expect(again.statusCode, again.body).toBe(201);
      const second = (again.json() as { data: { id: string } }).data.id;
      expect(await stored(second)).toMatchObject({ customer_account_id: accounts.branch, payer_organization_id: ids.branch });
    });

    it('submit on a branch with several payer links stores no payer (US1-13, US1-14)', async () => {
      const linked = await branchOf('submit several');
      await twoLinks(linked.id);
      const res = await inject('POST', '/api/v1/quote-requests', cookieFor(linked.accountId, linked.id), { items: ITEMS });
      expect(res.statusCode, res.body).toBe(201);
      expect(await stored((res.json() as { data: { id: string } }).data.id)).toMatchObject({
        customer_account_id: linked.accountId,
        payer_organization_id: null,
      });
    });

    it('Clone to quote (both routes): the order’s owner is the contact, the preset the payer (US1-18)', async () => {
      const em = h.em();
      const order = em.create(Order, {
        organizationId: ids.branch,
        placedByCustomerAccountId: accounts.branch,
        salesChannelId: await systemDefaultSalesChannelId(em),
        status: 'completed',
        deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
        billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
        deliveryMethodId: randomUUID(),
        deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
        paymentMethodId: randomUUID(),
        paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'bank_transfer' },
        subtotal: '20.00',
        taxTotal: '0.00',
        deliveryTotal: '0.00',
        total: '20.00',
        currency: 'PLN',
        placedAt: new Date(),
      });
      await em.persist(order).flush();
      await em
        .persist(
          em.create(OrderItem, {
            orderId: order.id,
            productId: SEED_PRODUCT_101_ID,
            productSnapshot: { sku: 'SKU-199', name: 'Cloned line', primaryAssetUrl: null },
            quantity: 2,
            unitPrice: '10.00',
            taxRate: '0.0000',
            lineTotal: '20.00',
          }),
        )
        .flush();
      for (const [url, as] of [
        [`/api/v1/admin/orders/${order.id}/clone-to-quote`, ADMIN],
        [`/api/v1/orders/${order.id}/clone-to-quote`, cookieFor(accounts.branch, ids.branch)],
      ] as const) {
        const cloned = await inject('POST', url, as);
        expect(cloned.statusCode, `${url}: ${cloned.body}`).toBe(200);
        const id = (cloned.json() as { data: { quoteRequestId: string } }).data.quoteRequestId;
        expect(await stored(id)).toMatchObject({ customer_account_id: accounts.branch, payer_organization_id: ids.branch });
      }
    });
  });

  it('a tree move after the create changes nothing stored (US1-9)', async () => {
    const moved = await branchOf('moved');
    const res = await adminCreate({ organizationId: moved.id, customerAccountId: moved.accountId });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    const before = await stored(id);
    expect(before.payer_organization_id).toBe(moved.id);
    await withSystemScope('199 parties create: the branch leaves the tree', () =>
      h.em().getConnection().execute(`update "organizations" set "parent_id" = null, "path" = ? where "id" = ?`, [`/${moved.id}/`, moved.id]),
    );
    expect(await stored(id)).toEqual(before);
    const detail = await inject('GET', `${QR}/${id}`, ADMIN);
    expect(detail.statusCode, detail.body).toBe(200);
  });
});
