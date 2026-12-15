import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QuoteLedPairingResponseSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { runQuoteLedSweepJob } from '../../../../packages/modules/crm/src/backend/workers/quote-led-sweep-worker.js';
import {
  CRM_ADMIN,
  CRM_API,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrganization,
  seedCrmSalesRep,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

type Caller = { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };

/**
 * `specs/209-quote-led-crm/` T043 (FR-026, A-11, research R-09) — the Organization (plus
 * `rfqs:handle`) is a quote's only read boundary, and its Opportunity shares it. The pairing route
 * answers only a caller who sees the quote; an operator in scope reads and writes the quote's
 * CRM tabs (`crm:write`) and is refused the R-10 acts; out of scope both are 404; `crm:read`
 * without `rfqs:handle` keeps today's answers on CRM's own routes; after a branch change both
 * follow the quote.
 */
describe('crm quote-led mode — who reaches a quote’s opportunity (FR-026)', () => {
  let h: BackendServerHandle;
  let otherOrganizationId: string;
  let inScope: Caller;
  let outOfScope: Caller;
  let crmOnly: Caller;
  let quoteRequestId: string;
  let opportunityId: string;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const get = (url: string, caller: Caller) => h.app.inject({ method: 'GET', url, cookies: caller.cookies });
  const pairing = (id: string, caller: Caller) => get(`${CRM_API}/quote-requests/${id}/pairing`, caller);
  const quote = (caller: Caller) => get(`/api/v1/admin/quote-requests/${quoteRequestId}`, caller);
  const opportunity = (caller: Caller) => get(`${CRM_API}/opportunities/${opportunityId}`, caller);
  const tick = () =>
    runQuoteLedSweepJob({
      tick: h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>,
      isPresent: () => true,
      hasWork: async () => true,
    });

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    otherOrganizationId = await seedCrmOrganization(h.em(), 'Quote-led reach elsewhere');
    const permissions = ['crm:read', 'crm:write', 'rfqs:handle'];
    inScope = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], permissions);
    outOfScope = await seedCrmSalesRep(h.em(), [otherOrganizationId], permissions);
    // A role of its own: the shared Sales Representative role gathers every rep's codes.
    crmOnly = await seedCrmAdmin(h.em(), 'quote-led-reach-crm-only', ['crm:read', 'crm:write']);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    quoteRequestId = await whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
    const [pair] = await sql<{ opportunity_id: string }>(
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`,
      [quoteRequestId],
    );
    opportunityId = pair!.opportunity_id;
  });

  afterAll(async () => {
    for (const caller of [inScope, outOfScope, crmOnly]) caller?.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('an operator in scope reads the pairing, then the quote’s opportunity, and writes its tabs', async () => {
    const res = await pairing(quoteRequestId, inScope);
    expect(res.statusCode, res.body).toBe(200);
    expect(QuoteLedPairingResponseSchema.parse(res.json()).data).toEqual({ state: 'created', opportunityId });
    expect((await quote(inScope)).statusCode).toBe(200);
    expect((await opportunity(inScope)).statusCode).toBe(200);

    const note = await h.app.inject({
      method: 'POST',
      url: `${CRM_API}/opportunities/${opportunityId}/comments`,
      cookies: inScope.cookies,
      payload: { kind: 'note', body: 'Called the buyer' },
    });
    expect(note.statusCode, note.body).toBe(201);
    const tags = await h.app.inject({
      method: 'PUT',
      url: `${CRM_API}/opportunities/${opportunityId}/tags`,
      cookies: inScope.cookies,
      payload: { tagIds: [] },
    });
    expect(tags.statusCode, tags.body).toBe(200);
    // An R-10 act stays refused, whoever is in scope.
    const renamed = await h.app.inject({
      method: 'PATCH',
      url: `${CRM_API}/opportunities/${opportunityId}`,
      cookies: inScope.cookies,
      payload: { title: 'Mine now' },
    });
    expect(renamed.statusCode, renamed.body).toBe(409);
    expect(renamed.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_MANAGED', details: { code: 'managed_field' } } });
  });

  it('a quote nobody sees and a caller out of scope get 404 from the pairing, the quote and the opportunity', async () => {
    expect((await pairing(randomUUID(), inScope)).statusCode).toBe(404);
    expect((await pairing('not-a-uuid', inScope)).statusCode).toBe(404);
    expect((await pairing(quoteRequestId, outOfScope)).statusCode).toBe(404);
    expect((await quote(outOfScope)).statusCode).toBe(404);
    expect((await opportunity(outOfScope)).statusCode).toBe(404);
  });

  it('crm:read without rfqs:handle: the pairing is 404 (no tab drawn), CRM’s own routes answer as today (A-11)', async () => {
    const res = await pairing(quoteRequestId, crmOnly);
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: 'CRM_DOCUMENT_NOT_FOUND' } });
    expect((await opportunity(crmOnly)).statusCode).toBe(200);
  });

  it('after a branch change the quote and its opportunity are both reached from the new branch only', async () => {
    const em = h.em().fork();
    const contact = em.create(CustomerAccount, {
      organizationId: otherOrganizationId,
      email: `209-reach-${randomUUID().slice(0, 8)}@reach.example`,
      passwordHash: 'x',
      firstName: '209',
      lastName: 'Reach',
    });
    await em.persist(contact).flush();
    await sql(
      `update "quote_requests" set "organization_id" = ?, "customer_account_id" = ?, "payer_organization_id" = ? where "id" = ?`,
      [otherOrganizationId, contact.id, otherOrganizationId, quoteRequestId],
    );
    await sql(`update "crm_quote_opportunities" set "reconciled_at" = null where "quote_request_id" = ?`, [quoteRequestId]);
    await tick();
    expect((await pairing(quoteRequestId, outOfScope)).statusCode).toBe(200);
    expect((await quote(outOfScope)).statusCode).toBe(200);
    expect((await opportunity(outOfScope)).statusCode).toBe(200);
    expect((await pairing(quoteRequestId, inScope)).statusCode).toBe(404);
    expect((await quote(inScope)).statusCode).toBe(404);
    expect((await opportunity(inScope)).statusCode).toBe(404);
  });

  it('with the mode off the pairing answers off', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      const res = await pairing(quoteRequestId, CRM_ADMIN_CALLER);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ data: { state: 'off' } });
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
  });
});

const CRM_ADMIN_CALLER: Caller = { cookies: CRM_ADMIN as { b2b_session: string }, adminUserId: '', undo: () => undefined };
