import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CRM_EVENTS,
  CRM_WEBHOOK_EVENT_SCHEMAS,
  CRM_WEBHOOK_EVENT_TYPES,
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
import { Webhook } from '../../helpers/package-entities.js';
import type { WebhookJobData } from '../../../../packages/modules/webhooks/src/backend/services/webhook-queue.js';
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
 * `specs/209-quote-led-crm/` T046 (AQ-1 = A, SEC-1 = A, FR-044, FR-053) — every transition sends
 * `status_changed.v2` beside v1, and a closing one `closed.v2` beside v1: v1 keeps the legacy
 * projection (`closed` as `lost`, `quote_trigger` as `system`), v2 the true kind, cause and
 * trigger. A customer's rejection text leaves CRM in no event at all — v1, v2, the templated
 * after-events or any other — while an operator's typed reason is still sent.
 */
describe('crm quote-led mode — the status events v1 and v2', () => {
  let h: BackendServerHandle;
  const emitted: Emitted[] = [];
  /** What the webhook delivery bridge hands its queue: what a receiver would be posted. */
  const jobs: WebhookJobData[] = [];
  let restoreQueue: (() => void) | undefined;
  const jobsOf = (opportunityId: string, eventType: string) =>
    jobs.filter(
      (job) => job.eventType === eventType && (job.payload as { opportunityId?: string }).opportunityId === opportunityId,
    );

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
  /** The after-state of the history entry of the quote trigger move into `to`. */
  async function triggerMoveAfter(opportunityId: string, to: string): Promise<Record<string, unknown> | undefined> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/crm/opportunities/${opportunityId}/history?limit=200`,
      cookies: CRM_ADMIN,
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { after: Record<string, unknown> | null }[] }).data
      .map((entry) => entry.after ?? {})
      .find((after) => after['cause'] === 'quote_trigger' && after['status'] === to);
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
  async function cancel(id: string, reason?: string): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${id}/cancel`,
      cookies: CRM_ADMIN,
      headers: { 'if-match': `"${await adminVersion(id)}"` },
      payload: reason === undefined ? {} : { reason },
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
    // A receiver subscribed to every CRM event: the queue's `add` is replaced, so the job — what
    // would be posted — is observed and nothing reaches Redis or the network.
    const em = h.em();
    em.create(Webhook, {
      name: `CRM 209 ${randomUUID().slice(0, 8)}`,
      url: `https://example.invalid/${randomUUID()}`,
      secret: 'shhh',
      eventTypes: [...CRM_WEBHOOK_EVENT_TYPES],
      status: 'active',
      organizationId: null,
    });
    await em.flush();
    const queue = (h.container.cradle as unknown as { webhookQueue: { add: (...args: unknown[]) => Promise<unknown> } })
      .webhookQueue;
    const original = queue.add;
    queue.add = async (_name: unknown, data: unknown) => {
      jobs.push(data as WebhookJobData);
      return undefined;
    };
    restoreQueue = () => {
      queue.add = original;
    };
  });

  afterAll(async () => {
    restoreQueue?.();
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
    // Manual test of 2026-12-10, B3 — the stored reason is the trigger's sentence, and the history
    // entry says so, so that the admin words it in its reader's language.
    expect(await triggerMoveAfter(opportunityId, 'discarded')).toMatchObject({
      causeTrigger: 'draft_discarded',
      reasonIsTriggerSentence: true,
      reason: 'An operator discarded the unshared draft.',
    });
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

    // What a webhook receiver is posted: v1 and v2 of the move, neither with the words.
    await settle(async () => expect(jobsOf(opportunityId, CRM_EVENTS.CLOSED_V2)).toHaveLength(1));
    const hookV1 = jobsOf(opportunityId, CRM_EVENTS.STATUS_CHANGED).at(-1)?.payload;
    const hookV2 = jobsOf(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2).at(-1)?.payload;
    expect(hookV1).toMatchObject({ to: 'lost', reason: null });
    expect(hookV2).toMatchObject({ to: 'lost', reason: null, reasonKind: 'customer_rejection' });
    expect(JSON.stringify(jobs)).not.toContain(words);
  });

  it('a cancellation nobody is named for (canceledBy unknown) publishes no text, on v1 and v2 (SEC-1)', async () => {
    const words = 'Words of a canceller the record cannot name';
    const quote = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    const opportunityId = await opportunityOf(quote.id);
    await modify(quote.id);
    await settle(async () => expect(await stageOf(opportunityId)).toBe('shared'));
    // Cancelled with no `canceled` history entry: the record's `canceledBy` reads null.
    await sql(
      `update "quote_requests" set "status" = 'Canceled', "canceled_at" = now(), "cancellation_reason" = ? where "id" = ?`,
      [words, quote.id],
    );
    h.eventBus.emit('rfq.canceled.v1' as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      rfqId: quote.id,
    } as never);
    await settle(async () => expect(jobsOf(opportunityId, CRM_EVENTS.CLOSED_V2)).toHaveLength(1));

    const [stored] = await sql<{ reason: string | null }>(
      `select "reason" from "crm_opportunity_status_history" where "opportunity_id" = ? and "cause_trigger" = 'canceled'`,
      [opportunityId],
    );
    expect(stored?.reason, 'kept in CRM').toBe(words);
    const hookV1 = jobsOf(opportunityId, CRM_EVENTS.STATUS_CHANGED).at(-1)?.payload;
    const hookV2 = jobsOf(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2).at(-1)?.payload;
    expect(hookV1).toMatchObject({ reason: null });
    expect(hookV2).toMatchObject({ reason: null, causeTrigger: 'canceled', reasonKind: 'customer_rejection' });
    expect(JSON.stringify(jobs)).not.toContain(words);
    expect(JSON.stringify(emitted.filter((event) => event.name.startsWith('crm.')))).not.toContain(words);
  });

  it('an operator’s cancellation text is posted to webhooks on v1 and v2 (operator_cancellation)', async () => {
    const words = 'Duplicate of an earlier request';
    const quote = await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
    const opportunityId = await opportunityOf(quote.id);
    await modify(quote.id);
    await settle(async () => expect(await stageOf(opportunityId)).toBe('shared'));
    await cancel(quote.id, words);
    await settle(async () => expect(jobsOf(opportunityId, CRM_EVENTS.CLOSED_V2)).toHaveLength(1));

    const hookV1 = jobsOf(opportunityId, CRM_EVENTS.STATUS_CHANGED).at(-1)?.payload;
    const hookV2 = jobsOf(opportunityId, CRM_EVENTS.STATUS_CHANGED_V2).at(-1)?.payload;
    expect(hookV1).toMatchObject({ reason: words, cause: 'system' });
    expect(hookV2).toMatchObject({
      reason: words,
      cause: 'quote_trigger',
      causeTrigger: 'canceled',
      reasonKind: 'operator_cancellation',
    });
    // The operator's own words are not the trigger's sentence: the history keeps them as typed.
    const after = await triggerMoveAfter(opportunityId, (await stageOf(opportunityId)));
    expect(after).toMatchObject({ causeTrigger: 'canceled', reason: words });
    expect(after).not.toHaveProperty('reasonIsTriggerSentence');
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
