import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpportunityCommandPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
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
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrder,
  setCrmSetting,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

const OPPORTUNITIES = `${CRM_API}/opportunities`;

/**
 * `specs/203-quote-led-crm/` T037, T038 (research R-10, FR-031 – FR-036, A-5) — in quote-led mode
 * an operator cannot create or link an Opportunity, nor set what the quote sets on a quote's
 * Opportunity; each refusal is 409 `CRM_QUOTE_LED_MANAGED` naming the act, sent directly and
 * through `opportunityCommandPort` (also under `withSystemScope`), and writes nothing. A classic
 * Opportunity stays workable; with the mode off a quote's Opportunity may be deleted, its pairing
 * left `detached`.
 */
describe('crm quote-led mode — what an operator may not do (US4)', () => {
  let h: BackendServerHandle;
  let configurer: { cookies: Record<string, string>; undo: () => void };
  let quoteRequestId: string;
  let paired: string;
  let classic: string;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const port = () => h.container.resolve<OpportunityCommandPort>('opportunityCommandPort');
  const asSystem = <T>(fn: () => Promise<T>) => withSystemScope('test: quote-led refusal', fn);
  const audits = async (opportunityId: string) =>
    Number(
      (
        await sql<{ n: number }>(`select count(*)::int as n from "audit_log_entries" where "object_id" = ?`, [opportunityId])
      )[0]?.n,
    );
  const snapshot = (id: string) =>
    sql(
      `select "title", "description", "assigned_admin_user_id", "status_code", "value_mode", "manual_value", "version"
         from "crm_opportunities" where "id" = ?`,
      [id],
    );
  function expectManaged(res: { statusCode: number; body: string; json: () => unknown }, token: string) {
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_MANAGED', details: { code: token } } });
  }
  const managed = (token: string) => expect.objectContaining({ code: 'CRM_QUOTE_LED_MANAGED', details: expect.objectContaining({ code: token }) });

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    configurer = await seedCrmAdmin(h.em(), 'quote-led-configurer', ['crm:read', 'crm:write', 'crm:configure']);
    classic = (await createCrmOpportunity(h, { assignedAdminUserId: null })).id;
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
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
      [quoteRequestId],
    );
    paired = pair!.opportunity_id;
  });

  afterAll(async () => {
    configurer.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('create is refused, by the route and by the port under a system scope; nothing is written', async () => {
    const count = async () => Number((await sql<{ n: number }>(`select count(*)::int as n from "crm_opportunities"`))[0]?.n);
    const before = await count();
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: OPPORTUNITIES,
        cookies: CRM_ADMIN,
        payload: { title: 'By hand', organizationId: TEST_ORGANIZATION_ID, currency: 'PLN' },
      }),
      'create',
    );
    await expect(
      asSystem(() => port().create({ title: 'By port', organizationId: TEST_ORGANIZATION_ID, currency: 'PLN' } as never)),
    ).rejects.toEqual(managed('create'));
    expect(await count()).toBe(before);
  });

  it('link is refused on any opportunity, a classic one included', async () => {
    const order = await seedCrmOrder(h.em());
    for (const id of [paired, classic]) {
      const before = await audits(id);
      expectManaged(
        await h.app.inject({
          method: 'POST',
          url: `${OPPORTUNITIES}/${id}/links`,
          cookies: CRM_ADMIN,
          payload: { documentKind: 'order', documentId: order.id },
        }),
        'link',
      );
      await expect(
        asSystem(() => port().link(id, { documentKind: 'order', documentId: order.id })),
      ).rejects.toEqual(managed('link'));
      expect(await audits(id)).toBe(before);
    }
    // The quote's own automatic link cannot be removed either.
    const [link] = await sql<{ id: string }>(`select "id" from "crm_opportunity_links" where "opportunity_id" = ?`, [paired]);
    expectManaged(
      await h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}/links/${link!.id}`, cookies: CRM_ADMIN }),
      'link',
    );
  });

  it('a quote’s opportunity refuses owner, value and managed fields; tags and custom fields stay', async () => {
    const before = await snapshot(paired);
    const audited = await audits(paired);
    for (const [payload, token] of [
      [{ assignedAdminUserId: TEST_ADMIN_ID }, 'owner'],
      [{ valueMode: 'manual', manualValue: '10.00' }, 'value'],
      [{ title: 'Renamed' }, 'managed_field'],
      [{ expectedCloseDate: '2027-01-31' }, 'managed_field'],
    ] as const) {
      expectManaged(
        await h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${paired}`, cookies: CRM_ADMIN, payload }),
        token,
      );
    }
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: `${OPPORTUNITIES}/${paired}/assign`,
        cookies: CRM_ADMIN,
        payload: { adminUserId: TEST_ADMIN_ID },
      }),
      'owner',
    );
    await expect(asSystem(() => port().update(paired, { title: 'By port' }))).rejects.toEqual(managed('managed_field'));
    await expect(asSystem(() => port().assign(paired, { adminUserId: TEST_ADMIN_ID }))).rejects.toEqual(managed('owner'));
    expect(await snapshot(paired)).toEqual(before);
    expect(await audits(paired)).toBe(audited);

    const tags = await h.app.inject({ method: 'PUT', url: `${OPPORTUNITIES}/${paired}/tags`, cookies: CRM_ADMIN, payload: { tagIds: [] } });
    expect(tags.statusCode, tags.body).toBe(200);
  });

  it('a move into a closing stage is the quote’s to make (board, route, port); an open move is not refused', async () => {
    const before = await snapshot(paired);
    expectManaged(
      await h.app.inject({
        method: 'POST',
        url: `${OPPORTUNITIES}/${paired}/transition`,
        cookies: CRM_ADMIN,
        payload: { to: 'lost' },
      }),
      'closing_stage',
    );
    await expect(asSystem(() => port().transition(paired, { to: 'lost' }))).rejects.toEqual(managed('closing_stage'));
    expect(await snapshot(paired)).toEqual(before);
    const open = await h.app.inject({
      method: 'POST',
      url: `${OPPORTUNITIES}/${paired}/transition`,
      cookies: CRM_ADMIN,
      payload: { to: 'qualified' },
    });
    expect(open.statusCode, open.body).toBe(200);
  });

  it('a classic opportunity stays workable in the mode: edit, owner, close', async () => {
    const edit = await h.app.inject({ method: 'PATCH', url: `${OPPORTUNITIES}/${classic}`, cookies: CRM_ADMIN, payload: { title: 'Still mine' } });
    expect(edit.statusCode, edit.body).toBe(200);
    const close = await h.app.inject({ method: 'POST', url: `${OPPORTUNITIES}/${classic}/transition`, cookies: CRM_ADMIN, payload: { to: 'lost' } });
    expect(close.statusCode, close.body).toBe(200);
  });

  it('delete of a quote’s opportunity is refused for every role in the mode (A-5); with the mode off it detaches the pairing', async () => {
    expectManaged(
      await h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}`, cookies: configurer.cookies }),
      'delete',
    );
    await expect(asSystem(() => port().delete(paired))).rejects.toEqual(managed('delete'));
    expect(await snapshot(paired)).toHaveLength(1);

    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    try {
      const removed = await h.app.inject({ method: 'DELETE', url: `${OPPORTUNITIES}/${paired}`, cookies: configurer.cookies });
      expect(removed.statusCode, removed.body).toBe(204);
      expect(
        await sql(`select "state", "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ?`, [quoteRequestId]),
      ).toEqual([{ state: 'detached', opportunity_id: null }]);
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
    // The quote is never paired again.
    const autoCreate = h.container.resolve('crmOpportunityAutoCreateService') as {
      onQuoteRequestCreated(id: string): Promise<string>;
    };
    await autoCreate.onQuoteRequestCreated(quoteRequestId);
    expect(
      await sql(`select "state" from "crm_quote_opportunities" where "quote_request_id" = ?`, [quoteRequestId]),
    ).toEqual([{ state: 'detached' }]);
  });
});
