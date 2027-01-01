import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QuoteRequestCommandPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { Order, StockLevel } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  CRM_CUSTOMER,
  assignCrmSalesRep,
  crmPlacedDocumentsHandled,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  setCrmCountingStatuses,
  setCrmSetting,
  submitCrmQuoteRequest,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';
import { acceptedQuoteRequest, checkOutBasket, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import { topUpStock } from '../../helpers/seed-commerce.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { callProjects, createProject, deleteProjects } from '../projects/helpers.js';

/**
 * `specs/209-quote-led-crm/` T024, T024a, T025, T027 (US1) — in quote-led mode every new quote
 * gets exactly one Opportunity, paired with it: whoever creates the quote (a customer's
 * submission, an operator's save, *Create and share*, *Submit again*), inheriting the quote's
 * Organization, contact, payer, currency and owner. A quote that existed before the mode gets
 * none; with the mode off nothing changes.
 */
describe('crm quote-led mode — one opportunity per quote (US1)', () => {
  let h: BackendServerHandle;
  let rep: { adminUserId: string; undo: () => void };
  const projects: string[] = [];

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;

  async function pairing(quoteRequestId: string) {
    return (
      await sql<{ state: string; skip_reason: string | null; opportunity_id: string | null; organization_id: string }>(
        `select "state", "skip_reason", "opportunity_id", "organization_id" from "crm_quote_opportunities" where "quote_request_id" = ?`,
        [quoteRequestId],
      )
    )[0];
  }

  async function opportunity(id: string) {
    return (
      await sql<{
        organization_id: string;
        customer_account_id: string | null;
        payer_organization_id: string | null;
        currency: string;
        assigned_admin_user_id: string | null;
        source: string;
      }>(
        `select "organization_id", "customer_account_id", "payer_organization_id", "currency", "assigned_admin_user_id", "source"
           from "crm_opportunities" where "id" = ?`,
        [id],
      )
    )[0];
  }

  const submit = () =>
    whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));

  async function adminDraft(): Promise<string> {
    return whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
  }

  const autoCreate = () =>
    h.container.resolve('crmOpportunityAutoCreateService') as {
      onQuoteRequestCreated(id: string): Promise<string>;
    };

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    const em = h.em();
    em.create(StockLevel, {
      productId: SEED_PRODUCT_102_ID,
      warehouseId: '00000000-0000-4000-8000-00000000d017',
      onHand: 100,
      reserved: 0,
    });
    await em.flush();
    await topUpStock(em, [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID]);
    rep = await seedCrmAdmin(h.em(), 'quote-led-rep', ['crm:read', 'crm:write']);
    await assignCrmSalesRep(h.em(), TEST_ORGANIZATION_ID, rep.adminUserId);
  });

  afterAll(async () => {
    rep.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
    await deleteProjects(h, projects);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('with the mode off nothing is paired, as before', async () => {
    const quote = await submit();
    expect(await pairing(quote.id)).toBeUndefined();
  });

  describe('with the mode on', () => {
    let preMode: string;
    let placedFromQuote: { orderId: string; opportunityId: string } | undefined;

    beforeAll(async () => {
      preMode = (await submit()).id;
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    });

    it('a customer’s submitted quote gets one opportunity: its organization, contact, currency, the default owner', async () => {
      const quote = await submit();
      const pair = await pairing(quote.id);
      expect(pair).toMatchObject({ state: 'created', organization_id: TEST_ORGANIZATION_ID });
      const [{ payer_organization_id: payer } = { payer_organization_id: 'missing' }] = await sql<{ payer_organization_id: string | null }>(
        `select "payer_organization_id" from "quote_requests" where "id" = ?`,
        [quote.id],
      );
      expect(await opportunity(pair!.opportunity_id!)).toMatchObject({
        organization_id: TEST_ORGANIZATION_ID,
        customer_account_id: TEST_CUSTOMER_ID,
        // The quote's payer, as it stands (here the preset), empty or not.
        payer_organization_id: payer,
        currency: 'PLN',
        assigned_admin_user_id: rep.adminUserId,
        source: 'quote_request',
      });
      // The quote is linked to it, as an automatic link.
      const detail = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${pair!.opportunity_id}`, cookies: CRM_ADMIN });
      expect(detail.statusCode, detail.body).toBe(200);
      expect((detail.json() as { data: { links: Array<{ documentKind: string; documentId: string }> } }).data.links).toEqual(
        expect.arrayContaining([expect.objectContaining({ documentKind: 'quote_request', documentId: quote.id })]),
      );
    });

    it('an operator’s saved draft gets one, owned by the creating operator when they may hold it, else by the default rule', async () => {
      const id = await adminDraft();
      const pair = await pairing(id);
      expect(pair?.state).toBe('created');
      const owner = (await opportunity(pair!.opportunity_id!))!.assigned_admin_user_id;
      // The stub administrator is platform-wide and active: they hold it.
      expect([TEST_ADMIN_ID, rep.adminUserId]).toContain(owner);
    });

    it('create and share makes still exactly one', async () => {
      const id = await adminDraft();
      const shared = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${id}/share`, cookies: CRM_ADMIN });
      expect(shared.statusCode, shared.body).toBe(200);
      await crmPlacedDocumentsHandled(h);
      expect(await sql(`select count(*)::int as n from "crm_quote_opportunities" where "quote_request_id" = ?`, [id])).toEqual([
        { n: 1 },
      ]);
    });

    it('the same event delivered again pairs nothing more (FR-012)', async () => {
      const quote = await submit();
      const first = await pairing(quote.id);
      expect(await autoCreate().onQuoteRequestCreated(quote.id)).toBe('already-linked');
      expect(await pairing(quote.id)).toEqual(first);
      expect(await sql(`select count(*)::int as n from "crm_opportunity_links" where "document_id" = ?`, [quote.id])).toEqual([
        { n: 1 },
      ]);
    });

    it('a quote that existed before the mode gets none (US1 9)', async () => {
      expect(await pairing(preMode)).toBeUndefined();
    });

    it('*Submit again* makes a new quote, which is paired too (T024a)', async () => {
      const quote = await submit();
      // The customer rejects it, then submits it again.
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${quote.id}`, cookies: CRM_CUSTOMER });
      const priced = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/quote-requests/${quote.id}`,
        cookies: CRM_ADMIN,
        headers: { 'if-match': `"${(detail.json() as { data: { version: number } }).data.version}"` },
        payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 7, agreedUnitPrice: 11 }] },
      });
      expect(priced.statusCode, priced.body).toBe(200);
      const current = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${quote.id}`, cookies: CRM_CUSTOMER });
      const rejected = await h.app.inject({
        method: 'POST',
        url: `/api/v1/quote-requests/${quote.id}/reject-revision`,
        cookies: CRM_CUSTOMER,
        payload: { expectedRevisionNumber: (current.json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber },
      });
      expect(rejected.statusCode, rejected.body).toBe(200);
      // The representative who handled it stays the customer's (the Organization's own may not handle quotes).
      const assigned = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/quote-requests/${quote.id}/assign`,
        cookies: CRM_ADMIN,
        payload: { adminUserId: TEST_ADMIN_ID },
      });
      expect(assigned.statusCode, assigned.body).toBe(200);
      const again = await whenCrmEventSettled(h, 'rfq.resubmitted.v1', () => true, async () => {
        const res = await h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${quote.id}/resubmit`, cookies: CRM_CUSTOMER, payload: {} });
        expect(res.statusCode, res.body).toBe(201);
        return (res.json() as { data: { id: string } }).data.id;
      });
      const pair = await pairing(again);
      expect(pair?.state).toBe('created');
      expect(pair?.opportunity_id).not.toBe((await pairing(quote.id))?.opportunity_id);
      expect(await opportunity(pair!.opportunity_id!)).toMatchObject({
        organization_id: TEST_ORGANIZATION_ID,
        customer_account_id: TEST_CUSTOMER_ID,
        assigned_admin_user_id: TEST_ADMIN_ID,
      });
      expect(await sql(`select "assigned_admin_user_id" as "assignee" from "quote_requests" where "id" = ?`, [again])).toEqual([
        { assignee: TEST_ADMIN_ID },
      ]);
    });

    it('a quote already in a Project brings its opportunity into it; with Projects off, no link (T025)', async () => {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
      const inProject = await submit();
      const offProject = await submit();
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      for (const quoteId of [inProject.id, offProject.id]) {
        const project = await createProject(h, { title: `Quote-led ${quoteId}`, organizationIds: [TEST_ORGANIZATION_ID], visibility: 'everyone' });
        projects.push(project.id);
        const linked = await callProjects(h, 'POST', `/${project.id}/links`, { payload: { kind: 'quote_request', recordId: quoteId } });
        expect(linked.statusCode, linked.body).toBe(201);
      }
      expect(await autoCreate().onQuoteRequestCreated(inProject.id)).toBe('created');
      const opportunityId = (await pairing(inProject.id))!.opportunity_id!;
      expect(
        await sql(`select count(*)::int as n from "project_links" where "record_kind" = 'opportunity' and "record_id" = ?`, [opportunityId]),
      ).toEqual([{ n: 1 }]);

      await withModuleOff('projects', 'deactivated', async () => {
        expect(await autoCreate().onQuoteRequestCreated(offProject.id)).toBe('created');
      });
      const offOpportunity = (await pairing(offProject.id))!.opportunity_id!;
      expect(
        await sql(`select count(*)::int as n from "project_links" where "record_kind" = 'opportunity' and "record_id" = ?`, [offOpportunity]),
      ).toEqual([{ n: 0 }]);
    });

    it('the classic auto-create setting is not read in the mode', async () => {
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, true);
      const quote = await submit();
      expect(await sql(`select count(*)::int as n from "crm_opportunity_links" where "document_id" = ?`, [quote.id])).toEqual([
        { n: 1 },
      ]);
      expect((await pairing(quote.id))?.state).toBe('created');
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
    });

    it('the order placed from the quote joins its opportunity, and the value counts it once (T027, US1 8)', async () => {
      const counting = await setCrmCountingStatuses(h, { order: ['new', 'paid'], quoteRequest: ['Approved', 'Completed'] });
      expect(counting.statusCode, counting.body).toBe(202);
      const rfq = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () =>
        acceptedQuoteRequest(h, { quantity: 7, agreedUnitPrice: 11.25 }),
      );
      const opportunityId = (await pairing(rfq.id))!.opportunity_id!;
      await convertQuoteRequestToCart(h, rfq.id);
      const placed = await whenCrmEventSettled(h, 'order.created.v1', () => true, () => checkOutBasket(h));
      const order = await h.em().findOneOrFail(Order, { id: placed.id }, { filters: false });
      expect(order.sourceQuoteRequestId).toBe(rfq.id);
      placedFromQuote = { orderId: placed.id, opportunityId };
      const detail = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities/${opportunityId}`, cookies: CRM_ADMIN });
      const read = (detail.json() as { data: { value: string; links: Array<{ documentKind: string }> } }).data;
      expect(read.links.filter((link) => link.documentKind === 'order')).toHaveLength(1);
      expect(Number(read.value)).toBe(Number(order.total));
      // No second opportunity for the order.
      expect(
        await sql(`select count(*)::int as n from "crm_opportunity_links" where "document_kind" = 'order' and "document_id" = ?`, [placed.id]),
      ).toEqual([{ n: 1 }]);
    });

    it('*Clone to quote* of an order already in an opportunity: the new quote gets its own, the order stays (US1 3)', async () => {
      expect(placedFromQuote, 'the T027 case placed an order from a quote').toBeDefined();
      const { orderId, opportunityId: holder } = placedFromQuote!;
      const linksOf = (id: string) =>
        sql<{ document_kind: string; document_id: string }>(
          `select "document_kind", "document_id" from "crm_opportunity_links" where "opportunity_id" = ? order by "document_kind", "document_id"`,
          [id],
        );
      const before = await linksOf(holder);

      const quoteRequestId = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, async () => {
        const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/clone-to-quote`, cookies: CRM_ADMIN });
        expect(res.statusCode, res.body).toBe(200);
        return (res.json() as { data: { quoteRequestId: string } }).data.quoteRequestId;
      });
      const pair = await pairing(quoteRequestId);
      expect(pair).toMatchObject({ state: 'created', organization_id: TEST_ORGANIZATION_ID });
      expect(pair!.opportunity_id).not.toBe(holder);
      expect(await opportunity(pair!.opportunity_id!)).toMatchObject({
        organization_id: TEST_ORGANIZATION_ID,
        customer_account_id: TEST_CUSTOMER_ID,
        currency: 'PLN',
        // No operator on a cloned quote: the default assignment rule.
        assigned_admin_user_id: rep.adminUserId,
        source: 'quote_request',
      });
      // The order stays where it was, and its opportunity is not changed.
      expect(await linksOf(holder)).toEqual(before);
      expect(
        await sql(`select "opportunity_id" from "crm_opportunity_links" where "document_kind" = 'order' and "document_id" = ?`, [orderId]),
      ).toEqual([{ opportunity_id: holder }]);
    });

    it('a quote another module creates through the command port gets one, with the default owner (US1 4)', async () => {
      const probe = await submit();
      const [{ sales_channel_id: salesChannelId }] = (await sql<{ sales_channel_id: string }>(
        `select "sales_channel_id" from "quote_requests" where "id" = ?`,
        [probe.id],
      )) as [{ sales_channel_id: string }];
      const port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
      const created = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, () =>
        withSystemScope('test: an integration creates a quote', () =>
          port.create(
            {
              organizationId: TEST_ORGANIZATION_ID,
              customerAccountId: TEST_CUSTOMER_ID,
              salesChannelId,
              items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 10 }],
            },
            { source: 'erp' },
          ),
        ),
      );
      const pair = await pairing(created.id);
      expect(pair).toMatchObject({ state: 'created', organization_id: TEST_ORGANIZATION_ID });
      expect(await opportunity(pair!.opportunity_id!)).toMatchObject({
        organization_id: TEST_ORGANIZATION_ID,
        customer_account_id: TEST_CUSTOMER_ID,
        currency: 'PLN',
        // `adminUserId` is null on a worker's create: no operator to inherit.
        assigned_admin_user_id: rep.adminUserId,
        source: 'quote_request',
      });
    });

    it('a quote with nothing to give a currency is settled skipped (no_currency), and no opportunity is made', async () => {
      // No route makes a quote without lines; this one loses them before CRM reads it — the
      // event redelivered for a quote whose lines are gone, as the sweep's retry would see it.
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
      let quoteRequestId: string;
      try {
        quoteRequestId = (await submit()).id;
      } finally {
        await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      }
      await sql(`delete from "quote_request_items" where "quote_request_id" = ?`, [quoteRequestId]);
      const opportunitiesBefore = await sql<{ n: number }>(`select count(*)::int as n from "crm_opportunities"`);

      expect(await autoCreate().onQuoteRequestCreated(quoteRequestId)).toBe('skipped');
      expect(await pairing(quoteRequestId)).toMatchObject({ state: 'skipped', skip_reason: 'no_currency', opportunity_id: null });
      expect(await sql(`select count(*)::int as n from "crm_opportunities"`)).toEqual(opportunitiesBefore);
    });
  });
});
