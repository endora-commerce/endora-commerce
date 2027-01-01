import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpportunityDetailResponseSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIES, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { AdminRole, AdminUser, CrmOpportunity } from '../../helpers/package-entities.js';
import {
  CRM_ADMIN,
  CRM_API,
  assignToCrmBook,
  createCrmOpportunity,
  linkCrmOrder,
  linkCrmQuoteRequest,
  restoreDefaultCrmWorkflow,
  seedCrmOrder,
  seedCrmOrganization,
  seedCrmSalesRep,
  setCrmCountingStatuses,
  setCrmSetting,
  submitCrmQuoteRequest,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * `specs/222-quote-request-visibility/` FR-008 — the stored computed value of an Opportunity is
 * everybody's figure. An administrator the setting `quote_requests.visibility` hides a linked
 * quote from must not lower it by causing a recalculation, nor learn the quote from it.
 */
describe('crm computed value with a quote hidden from the caller', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const SELLER = { b2b_session: `stub-222-crm-seller-${stamp}` };

  const detail = async (id: string, cookies: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${id}`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return OpportunityDetailResponseSchema.parse(res.json()).data;
  };
  const stored = (id: string) =>
    withSystemScope('222: the stored value', async () => (await h.em().fork().findOneOrFail(CrmOpportunity, { id })).computedValue);

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    const configured = await setCrmCountingStatuses(h, { order: ['paid'], quoteRequest: ['Pending'] });
    expect(configured.statusCode, configured.body).toBe(202);
    await withSystemScope('222: seed a seller with CRM rights', async () => {
      const em = h.em().fork();
      const role = em.create(AdminRole, {
        code: `crm_seller_220_${stamp}`,
        name: 'CRM seller (222)',
        permissions: ['rfqs:handle', 'crm:read', 'crm:write', 'orders:read', 'customers:read'],
      });
      await em.persist(role).flush();
      const admin = em.create(AdminUser, {
        email: `222-crm-seller-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '222',
        lastName: 'Seller',
      });
      await em.persist(admin).flush();
      ADMIN_COOKIES[SELLER.b2b_session] = { adminUserId: admin.id };
    });
  });

  afterAll(async () => {
    if (h) {
      await setCrmSetting(h, 'quote_requests.visibility', 'everyone');
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    }
    delete ADMIN_COOKIES[SELLER.b2b_session];
    await teardownBackendServer(h);
  });

  it('keeps the quote in the figure, shown and stored, and names it only as unavailable', async () => {
    const rfq = await submitCrmQuoteRequest(h);
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${rfq.id}`,
      cookies: CRM_ADMIN,
      headers: { 'if-match': `"${rfq.version}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 50 }] },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    const opportunity = await createCrmOpportunity(h, { valueMode: 'computed', organizationId: TEST_ORGANIZATION_ID });
    const linked = await linkCrmQuoteRequest(h, opportunity.id, rfq.id);
    expect(linked.statusCode, linked.body).toBe(201);
    expect(await stored(opportunity.id)).toBe('100.00');

    await setCrmSetting(h, 'quote_requests.visibility', 'own');
    // The quote really is hidden from this administrator, else the rest proves nothing.
    const hidden = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${rfq.id}`, cookies: SELLER });
    expect(hidden.statusCode).toBe(404);

    const seen = await detail(opportunity.id, SELLER);
    expect(seen.computedValue).toBe('100.00');
    const link = seen.links.find((entry) => entry.documentId === rfq.id);
    expect(link).toMatchObject({ documentKind: 'quote_request', available: false });
    // Neither its number nor its status or amount.
    expect(Object.keys(link!).filter((key) => ['number', 'businessId', 'status', 'amount', 'currency'].includes(key))).toEqual([]);

    // A link the seller makes recalculates the value in the seller's own request.
    const order = await seedCrmOrder(h.em(), { organizationId: TEST_ORGANIZATION_ID, status: 'paid' });
    const added = await linkCrmOrder(h, opportunity.id, order.id, { cookies: SELLER });
    expect(added.statusCode, added.body).toBe(201);
    // The quote (2 × 50.00) and the order (123.00).
    expect(await stored(opportunity.id)).toBe('223.00');

    // Nor is the hidden quote's link the seller's to change; for one who sees the quote it is.
    const url = `${CRM_API}/opportunities/${opportunity.id}/links/${link!.id}`;
    const change = (method: 'PATCH' | 'DELETE', cookies: Record<string, string>) =>
      h.app.inject({ method, url, cookies, ...(method === 'PATCH' ? { payload: { syncStatus: false } } : {}) });
    expect((await change('PATCH', SELLER)).statusCode).toBe(404);
    expect((await change('DELETE', SELLER)).statusCode).toBe(404);
    expect(await stored(opportunity.id)).toBe('223.00');
    expect((await change('DELETE', CRM_ADMIN)).statusCode).toBe(204);
  });

  it('does not name a hidden quote among the documents the figure leaves out', async () => {
    await setCrmSetting(h, 'quote_requests.visibility', 'own');
    const rfq = await submitCrmQuoteRequest(h);
    // Another currency than the quote's, so the figure leaves the quote out.
    const opportunity = await createCrmOpportunity(h, { valueMode: 'computed', organizationId: TEST_ORGANIZATION_ID, currency: 'EUR' });
    const linked = await linkCrmQuoteRequest(h, opportunity.id, rfq.id);
    expect(linked.statusCode, linked.body).toBe(201);
    const excluded = async (cookies: Record<string, string>) => (await detail(opportunity.id, cookies)).excludedDocuments.map((entry) => entry.id);
    expect(await excluded(CRM_ADMIN)).toEqual([rfq.id]);
    expect(await excluded(SELLER)).toEqual([]);
  });

  it('refuses a link to a quote beyond the caller’s reach only while the setting is on', async () => {
    const em = h.em().fork();
    const elsewhere = await seedCrmOrganization(em, '222 elsewhere');
    const leaveBook = await assignToCrmBook(em, [TEST_ORGANIZATION_ID]);
    const rep = await seedCrmSalesRep(em, [TEST_ORGANIZATION_ID], ['rfqs:handle', 'crm:read', 'crm:write']);
    try {
      const rfq = await submitCrmQuoteRequest(h);
      const opportunity = await createCrmOpportunity(h, { valueMode: 'computed', organizationId: TEST_ORGANIZATION_ID });
      const linked = await linkCrmQuoteRequest(h, opportunity.id, rfq.id);
      expect(linked.statusCode, linked.body).toBe(201);
      const linkId = (linked.json() as { data: { id: string } }).data.id;
      await em.getConnection().execute(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [elsewhere, rfq.id]);
      const remove = async () =>
        (await h.app.inject({ method: 'DELETE', url: `${CRM_API}/opportunities/${opportunity.id}/links/${linkId}`, cookies: rep.cookies })).statusCode;
      // The figure is the caller's for a moved quote, whatever the setting: it is not of this Organization.
      await setCrmSetting(h, 'quote_requests.visibility', 'own');
      expect((await detail(opportunity.id, rep.cookies)).computedValue).toBe('0.00');
      expect(await remove()).toBe(404);
      await setCrmSetting(h, 'quote_requests.visibility', 'everyone');
      expect(await remove()).toBe(204);
    } finally {
      rep.undo();
      await leaveBook();
    }
  });

  it('names a quote-led opportunity’s quote to nobody it is hidden from', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    const rfq = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    const [pair] = (await h
      .em()
      .fork()
      .getConnection()
      .execute(`select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [rfq.id])) as Array<{
      opportunity_id: string;
    }>;
    const id = pair!.opportunity_id;
    const places = async (cookies: Record<string, string>) => {
      const list = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities?pageSize=100`, cookies });
      expect(list.statusCode, list.body).toBe(200);
      const row = (list.json() as { data: Array<{ id: string; quoteRequest?: { id?: string } }> }).data.find((entry) => entry.id === id);
      expect(row).toBeDefined();
      return { detail: (await detail(id, cookies)).quoteRequest?.id, list: row!.quoteRequest?.id };
    };

    await setCrmSetting(h, 'quote_requests.visibility', 'everyone');
    expect(await places(SELLER)).toEqual({ detail: rfq.id, list: rfq.id });
    await setCrmSetting(h, 'quote_requests.visibility', 'own');
    expect(await places(SELLER)).toEqual({ detail: undefined, list: undefined });
    expect(await places(CRM_ADMIN)).toEqual({ detail: rfq.id, list: rfq.id });
  });
});
