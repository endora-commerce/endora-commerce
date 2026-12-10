import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  assignCrmSalesRep,
  linkCrmOrder,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrder,
  setCrmSetting,
  transitionCrmOpportunity,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

/**
 * `specs/203-quote-led-crm/` T075 (US5 3–5, FR-005, FR-013, A-10) — switching the mode changes no
 * record. On, quotes are paired; off, every pair stays linked and its opportunity is an ordinary
 * one — listed, its owner changed by hand, a document linked to it, closed by hand — and the
 * quote's triggers move nothing; on again, the old pairs are quotes' opportunities again (a
 * trigger moves them, the owner is refused again), a new quote is paired, and a quote created
 * while the mode was off never is.
 *
 * Deleting a pair while off and the manual value kept across the switch are
 * `quote-led-refusals.contract.test.ts`'s cases; they are not repeated here.
 */
describe('crm quote-led mode — switching it off and on again (US5 3–5, FR-005)', () => {
  let h: BackendServerHandle;
  let rep: { adminUserId: string; undo: () => void };
  /** Paired while on: one worked by hand while off, one closed by hand while off. */
  let worked: { quoteRequestId: string; opportunityId: string };
  let closed: { quoteRequestId: string; opportunityId: string };
  /** Created while off. */
  let createdOff: string;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const settle = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 10_000, interval: 50 });
  const setMode = (on: boolean) => setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, on);

  const pairingOf = (quoteRequestId: string) =>
    sql<{ state: string; opportunity_id: string | null }>(
      `select "state", "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`,
      [quoteRequestId],
    );
  async function row(opportunityId: string) {
    const [found] = await sql<{ status_code: string; assigned_admin_user_id: string | null }>(
      `select "status_code", "assigned_admin_user_id" from "crm_opportunities" where "id" = ?`,
      [opportunityId],
    );
    return found!;
  }
  const outcomes = (opportunityId: string) =>
    sql<{ trigger_code: string; outcome: string }>(
      `select "trigger_code", "outcome" from "crm_quote_trigger_outcomes" where "opportunity_id" = ? order by "occurred_at"`,
      [opportunityId],
    );
  async function adminVersion(id: string): Promise<number> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${id}`, cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { version: number } }).data.version;
  }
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
  async function pairedQuote(): Promise<{ quoteRequestId: string; opportunityId: string }> {
    const quoteRequestId = await adminDraft();
    const [pair] = await pairingOf(quoteRequestId);
    expect(pair, 'the quote was paired').toMatchObject({ state: 'created' });
    return { quoteRequestId, opportunityId: pair!.opportunity_id! };
  }
  async function share(id: string): Promise<void> {
    await whenCrmEventSettled(h, 'rfq.shared.v1', (payload) => payload['rfqId'] === id, async () => {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${id}/share`, cookies: CRM_ADMIN });
      expect(res.statusCode, res.body).toBe(200);
    });
  }
  async function cancel(id: string): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${id}/cancel`,
      cookies: CRM_ADMIN,
      headers: { 'if-match': `"${await adminVersion(id)}"` },
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
  }
  const assignOpportunity = (opportunityId: string, adminUserId: string) =>
    h.app.inject({ method: 'POST', url: `${CRM_API}/opportunities/${opportunityId}/assign`, cookies: CRM_ADMIN, payload: { adminUserId } });
  const pairingRoute = async (quoteRequestId: string) => {
    const res = await h.app.inject({ method: 'GET', url: `${CRM_API}/quote-requests/${quoteRequestId}/pairing`, cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Record<string, unknown> }).data;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    rep = await seedCrmAdmin(h.em(), 'quote-led-switch-rep', ['crm:read', 'crm:write', 'rfqs:handle']);
    await assignCrmSalesRep(h.em(), TEST_ORGANIZATION_ID, rep.adminUserId);
    await setMode(true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    worked = await pairedQuote();
    closed = await pairedQuote();
  });

  afterAll(async () => {
    rep.undo();
    await setMode(false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  describe('switched off', () => {
    beforeAll(async () => {
      await setMode(false);
    });

    it('keeps every pair linked: nothing is deleted, closed, reassigned or unlinked', async () => {
      for (const pair of [worked, closed]) {
        expect(await pairingOf(pair.quoteRequestId)).toEqual([{ state: 'created', opportunity_id: pair.opportunityId }]);
        expect(
          await sql(`select "document_kind" from "crm_opportunity_links" where "opportunity_id" = ? and "document_id" = ?`, [
            pair.opportunityId,
            pair.quoteRequestId,
          ]),
        ).toEqual([{ document_kind: 'quote_request' }]);
        expect((await row(pair.opportunityId)).status_code).toBe('new');
      }
      // The quote page asks the pairing route, which answers as for a quote without the mode.
      expect(await pairingRoute(worked.quoteRequestId)).toEqual({ state: 'off' });
    });

    it('the opportunity is an ordinary one: listed, its owner changed by hand, a document linked to it', async () => {
      const list = await h.app.inject({ method: 'GET', url: `${CRM_API}/opportunities?limit=100`, cookies: CRM_ADMIN });
      expect(list.statusCode, list.body).toBe(200);
      expect((list.json() as { data: Array<{ id: string }> }).data.map((item) => item.id)).toContain(worked.opportunityId);

      const owner = (await row(worked.opportunityId)).assigned_admin_user_id;
      const next = owner === rep.adminUserId ? TEST_ADMIN_ID : rep.adminUserId;
      const assigned = await assignOpportunity(worked.opportunityId, next);
      expect(assigned.statusCode, assigned.body).toBe(200);
      expect((await row(worked.opportunityId)).assigned_admin_user_id).toBe(next);

      const order = await seedCrmOrder(h.em());
      const linked = await linkCrmOrder(h, worked.opportunityId, order.id);
      expect(linked.statusCode, linked.body).toBe(201);
    });

    it('it is moved and closed by hand', async () => {
      const moved = await transitionCrmOpportunity(h, closed.opportunityId, 'qualified');
      expect(moved.statusCode, moved.body).toBe(200);
      const lost = await transitionCrmOpportunity(h, closed.opportunityId, 'lost');
      expect(lost.statusCode, lost.body).toBe(200);
      expect((await row(closed.opportunityId)).status_code).toBe('lost');
    });

    it('the quote’s triggers no longer move it, and nothing is recorded', async () => {
      await share(worked.quoteRequestId);
      // Give the subscribers their turn, then look.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await row(worked.opportunityId)).status_code).toBe('new');
      expect(await outcomes(worked.opportunityId)).toEqual([]);
    });

    it('a quote created while off gets no opportunity', async () => {
      createdOff = await adminDraft();
      expect(await pairingOf(createdOff)).toEqual([]);
      expect(
        await sql(`select 1 from "crm_opportunity_links" where "document_kind" = 'quote_request' and "document_id" = ?`, [createdOff]),
      ).toEqual([]);
    });
  });

  describe('switched on again', () => {
    beforeAll(async () => {
      await setMode(true);
    });

    it('the old pairs are quotes’ opportunities again; what was done while off is kept (A-10)', async () => {
      expect(await pairingRoute(worked.quoteRequestId)).toEqual({ state: 'created', opportunityId: worked.opportunityId });
      // The document linked while off and the hand close stay.
      expect(
        await sql<{ n: number }>(`select count(*)::int as n from "crm_opportunity_links" where "opportunity_id" = ? and "document_kind" = 'order'`, [
          worked.opportunityId,
        ]),
      ).toEqual([{ n: 1 }]);
      expect((await row(closed.opportunityId)).status_code).toBe('lost');
      // The quote-led limits apply again: the owner follows the quote, not a hand.
      const refused = await assignOpportunity(worked.opportunityId, TEST_ADMIN_ID);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_MANAGED', details: { code: 'owner' } } });
    });

    it('a trigger moves an old pair again', async () => {
      await cancel(worked.quoteRequestId);
      await settle(async () => expect((await row(worked.opportunityId)).status_code).toBe('lost'));
      expect(await outcomes(worked.opportunityId)).toEqual([expect.objectContaining({ trigger_code: 'canceled', outcome: 'applied' })]);
    });

    it('a new quote is paired; the quote created while off never is, not even by the sweep (FR-013)', async () => {
      const fresh = await pairedQuote();
      expect(fresh.opportunityId).toBeTruthy();
      await (h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>)();
      expect(await pairingOf(createdOff)).toEqual([]);
      expect(await pairingRoute(createdOff)).toEqual({ state: 'none' });
    });
  });
});
