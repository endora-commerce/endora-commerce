import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CRM_EVENTS,
  CRM_WEBHOOK_EVENT_SCHEMAS,
  OpportunityClosedEventV2Schema,
  OpportunityStatusChangedEventV2Schema,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_CUSTOMER,
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  setCrmSetting,
  submitCrmQuoteRequest,
  transitionCrmOpportunity,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

type Emitted = { name: string; payload: Record<string, unknown> };

/**
 * `specs/203-quote-led-crm/` T046 (AQ-1 = A, SEC-1 = A, FR-044, FR-053) — every transition sends
 * `status_changed.v2` beside v1, and a closing one `closed.v2` beside v1: v1 keeps the legacy
 * projection (`closed` as `lost`, `quote_trigger` as `system`), v2 the true kind, cause and
 * trigger. A customer's rejection text leaves CRM in no event at all — v1, v2, the templated
 * after-events or any other — while an operator's typed reason is still sent.
 */
describe('crm quote-led mode — the status events v1 and v2', () => {
  let h: BackendServerHandle;
  const emitted: Emitted[] = [];

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const settle = (check: () => Promise<void>) => vi.waitFor(check, { timeout: 10_000, interval: 50 });
  const of = (opportunityId: string, name: string) =>
    emitted.filter((event) => event.name === name && event.payload['opportunityId'] === opportunityId);

  async function opportunityOf(quoteRequestId: string): Promise<string> {
    const [row] = await sql<{ opportunity_id: string }>(
      `select "opportunity_id" from "crm_quote_opportunities" where "quote_request_id" = ? and "state" = 'created'`,
      [quoteRequestId],
    );
    return row!.opportunity_id;
  }
  async function stageOf(opportunityId: string): Promise<string> {
    const [row] = await sql<{ status_code: string }>(`select "status_code" from "crm_opportunities" where "id" = ?`, [
      opportunityId,
    ]);
    return row!.status_code;
  }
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
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
  }
  async function modify(id: string): Promise<void> {
    const res = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${id}`,
      cookies: CRM_ADMIN,
      headers: { 'if-match': `"${await adminVersion(id)}"` },
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 11 }] },
    });
    expect(res.statusCode, res.body).toBe(200);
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
  async function rejectRevision(id: string, reason: string): Promise<void> {
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: CRM_CUSTOMER });
    const revision = (detail.json() as { data: { currentRevisionNumber: number } }).data.currentRevisionNumber;
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${id}/reject-revision`,
      cookies: CRM_CUSTOMER,
      payload: { expectedRevisionNumber: revision, reason },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    await (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
    // Every event the bus dispatches, whatever its name: SEC-1 holds for all of them. `dispatch`
    // is where both an unscoped emit and a committed scope's buffered events go.
    const bus = h.eventBus as unknown as { dispatch(name: string, payload: unknown): Promise<void> };
    const dispatch = bus.dispatch.bind(bus);
    vi.spyOn(bus, 'dispatch').mockImplementation((name: string, payload: unknown) => {
      emitted.push({ name, payload: (payload ?? {}) as Record<string, unknown> });
      return dispatch(name, payload);
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('a move into a closed stage: v1 reads lost, v2 reads closed (draft discarded)', async () => {
    const id = await adminDraft();
    const opportunityId = await opportunityOf(id);
    await cancel(id);
    await settle(async () => expect(await stageOf(opportunityId)).toBe('discarded'));
    await settle(async () => expect(of(opportunityId, CRM_EVENTS.CLOSED_V2)).toHaveLength(1));

    const [v1] = of(opportunityId, CRM_EVENTS.STATUS_CHANGED);
    expect(v1?.payload).toMatchObject({ to: 'discarded', toKind: 'lost', cause: 'system' });
    expect('causeTrigger' in (v1?.payload ?? {})).toBe(false);
    const [v2] = of(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2);
    expect(OpportunityStatusChangedEventV2Schema.parse(v2?.payload)).toMatchObject({
      to: 'discarded',
      toKind: 'closed',
      cause: 'quote_trigger',
      causeQuoteRequestId: id,
      causeTrigger: 'draft_discarded',
      reasonKind: 'trigger',
    });
    expect(of(opportunityId, CRM_EVENTS.CLOSED)[0]?.payload).toMatchObject({ outcome: 'lost' });
    expect(OpportunityClosedEventV2Schema.parse(of(opportunityId, CRM_EVENTS.CLOSED_V2)[0]?.payload)).toMatchObject({
      outcome: 'closed',
    });
  });

  it('a customer’s rejection text is in no event at all; the move is still announced (SEC-1)', async () => {
    const words = 'Our own private words about the price';
    const quote = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    const opportunityId = await opportunityOf(quote.id);
    await modify(quote.id);
    await settle(async () => expect(await stageOf(opportunityId)).toBe('shared'));
    await rejectRevision(quote.id, words);
    await settle(async () => expect(await stageOf(opportunityId)).toBe('lost'));
    await settle(async () => expect(of(opportunityId, CRM_EVENTS.CLOSED_V2)).toHaveLength(1));

    const [stored] = await sql<{ reason: string | null }>(
      `select "reason" from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause_trigger" = 'rejected'`,
      [opportunityId],
    );
    expect(stored?.reason).toBe(words);

    const v1 = of(opportunityId, CRM_EVENTS.STATUS_CHANGED).at(-1);
    expect(v1?.payload).toMatchObject({ to: 'lost', reason: null, cause: 'system' });
    const v2 = of(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2).at(-1);
    expect(v2?.payload).toMatchObject({
      to: 'lost',
      reason: null,
      cause: 'quote_trigger',
      causeTrigger: 'rejected',
      reasonKind: 'customer_rejection',
    });
    // The templated after-events of the move were emitted too — and they carry no text either.
    expect(emitted.some((event) => event.name === 'crm.opportunity.status.to_lost.after' && event.payload['opportunityId'] === opportunityId)).toBe(true);
    const crmEvents = emitted.filter((event) => event.name.startsWith('crm.'));
    expect(JSON.stringify(crmEvents)).not.toContain(words);
    expect(JSON.stringify(emitted.filter((event) => event.payload['opportunityId'] === opportunityId))).not.toContain(words);
  });

  it('an operator’s typed reason is still sent, on v1 and v2', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    let opportunityId: string;
    try {
      opportunityId = (await createCrmOpportunity(h)).id;
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    }
    const moved = await transitionCrmOpportunity(h, opportunityId, 'qualified', CRM_ADMIN, 'Budget confirmed by phone');
    expect(moved.statusCode, moved.body).toBe(200);
    await settle(async () => expect(of(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2)).toHaveLength(1));
    expect(of(opportunityId, CRM_EVENTS.STATUS_CHANGED)[0]?.payload).toMatchObject({
      reason: 'Budget confirmed by phone',
      cause: 'manual',
    });
    const v2 = of(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2)[0]?.payload;
    expect(v2).toMatchObject({ reason: 'Budget confirmed by phone', cause: 'manual', fromKind: 'open', toKind: 'open' });
    expect('reasonKind' in (v2 ?? {})).toBe(false);
  });

  it('every offered CRM event emitted here parses under its strict schema', () => {
    const offered = emitted.filter((event) => event.name in CRM_WEBHOOK_EVENT_SCHEMAS);
    expect(offered.some((event) => event.name === CRM_EVENTS.STATUS_CHANGED_V2)).toBe(true);
    for (const { name, payload } of offered) {
      const parsed = CRM_WEBHOOK_EVENT_SCHEMAS[name as keyof typeof CRM_WEBHOOK_EVENT_SCHEMAS].safeParse(payload);
      expect(parsed.success, `${name}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
    }
  });
});
