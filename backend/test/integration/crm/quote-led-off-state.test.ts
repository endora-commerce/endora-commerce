import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CRM_EVENTS,
  CRM_WEBHOOK_EVENT_TYPES,
  OpportunityClosedEventV1Schema,
  OpportunityClosedEventV2Schema,
  OpportunityStatusChangedEventV1Schema,
  OpportunityStatusChangedEventV2Schema,
  QUOTE_REQUEST_WEBHOOK_EVENT_TYPES,
  RFQ_ASSIGNED_EVENT,
  RFQ_PARTIES_CHANGED_EVENT,
  RFQ_RESUBMITTED_EVENT,
  RFQ_SHARED_EVENT,
  surfaceConditionHolds,
  type SurfaceFlags,
} from '@endora-commerce/contracts';
import { contributions as crmAdmin } from '@endora-commerce/mod-crm/admin';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setEscapeHatchAuditSink, type EscapeHatchAuditRecord } from '../../../src/tenancy/escape-hatch.js';
import { CustomerAccount, Webhook } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import type { WebhookJobData } from '../../../../packages/modules/webhooks/src/backend/services/webhook-queue.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import {
  CRM_ADMIN,
  CRM_API,
  CRM_CUSTOMER,
  assignCrmSalesRep,
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  setCrmSetting,
  submitCrmQuoteRequest,
  transitionCrmOpportunity,
  whenCrmEventSettled,
} from '../../helpers/seed-crm.js';

type Emitted = { name: string; payload: Record<string, unknown> };

/** The keys this feature adds to an opportunity's reply; none is sent while the mode is off. */
const QUOTE_LED_KEYS = ['quoteLed', 'quoteRequest', 'payerOrganization'] as const;

/** Every object key anywhere in `value`. */
function keysDeep(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysDeep(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      into.add(key);
      keysDeep(inner, into);
    }
  }
  return into;
}

/**
 * `specs/209-quote-led-crm/` T074 (FR-003, US5 1, SC-005, A-1, A-9) — quote-led mode **never
 * switched on**, the state every existing instance upgrades into, is today's state:
 *
 * - every quote creation path does what `auto-create.test.ts` expects of it, and nothing more: no
 *   pairing row, no trigger outcome, no `quote_trigger` move, the classic owner rule;
 * - the four new in-process quote events are emitted (the positive control) and nothing reacts to
 *   them, and none is offered to outbound webhooks;
 * - opportunity replies carry no new key, the workflow is the six stages it was, `closed` is
 *   refused, the trigger mapping answers 409 and the pairing route `off`;
 * - the v1 status events parse under their strict schema and v2, sent beside them, never carries
 *   the `closed` kind or the `quote_trigger` cause;
 * - the palette and the navigation evaluate to the set they had before this feature.
 *
 * The mode is never switched on in this file: a switch-on seeds stages that stay after a
 * switch-off (FR-005), which is `quote-led-switching.test.ts`'s state, not this one.
 */
describe('crm quote-led mode off — today’s behaviour (FR-003, US5 1)', () => {
  let h: BackendServerHandle;
  let rep: { adminUserId: string; undo: () => void };
  const emitted: Emitted[] = [];
  const jobs: WebhookJobData[] = [];
  let restoreQueue: (() => void) | undefined;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const count = async (statement: string, params: unknown[] = []) =>
    Number((await sql<{ n: number }>(statement, params))[0]?.n);
  const pairingRows = () => count(`select count(*)::int as n from "crm_quote_opportunities"`);
  const outcomeRows = () => count(`select count(*)::int as n from "crm_quote_trigger_outcomes"`);
  const triggerMoves = () =>
    count(`select count(*)::int as n from "crm_opportunity_status_history" where "cause" = 'quote_trigger' or "cause_trigger" is not null`);
  const opportunityCount = () => count(`select count(*)::int as n from "crm_opportunities"`);
  const linkOf = async (quoteRequestId: string) =>
    (
      await sql<{ opportunity_id: string }>(
        `select "opportunity_id" from "crm_opportunity_links" where "document_kind" = 'quote_request' and "document_id" = ?`,
        [quoteRequestId],
      )
    )[0]?.opportunity_id;

  async function adminVersion(id: string): Promise<number> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/quote-requests/${id}`, cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { version: number } }).data.version;
  }
  const submit = () => whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));
  async function adminDraft(extra: Record<string, unknown> = {}): Promise<string> {
    return whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/quote-requests',
        cookies: CRM_ADMIN,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }],
          ...extra,
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
  }
  async function share(id: string): Promise<void> {
    await whenCrmEventSettled(h, RFQ_SHARED_EVENT, (payload) => payload['rfqId'] === id, async () => {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/quote-requests/${id}/share`, cookies: CRM_ADMIN });
      expect(res.statusCode, res.body).toBe(200);
    });
  }
  async function assign(id: string, adminUserId: string): Promise<void> {
    await whenCrmEventSettled(h, RFQ_ASSIGNED_EVENT, (payload) => payload['rfqId'] === id, async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/quote-requests/${id}/assign`,
        cookies: CRM_ADMIN,
        payload: { adminUserId },
      });
      expect(res.statusCode, res.body).toBe(200);
    });
  }
  async function changeContact(id: string): Promise<void> {
    const em = h.em();
    const contact = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `209-off-${randomUUID().slice(0, 8)}@off-state.example`,
      passwordHash: 'x',
      firstName: '209',
      lastName: 'Off',
    });
    await em.persist(contact).flush();
    await whenCrmEventSettled(h, RFQ_PARTIES_CHANGED_EVENT, (payload) => payload['rfqId'] === id, async () => {
      const res = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/quote-requests/${id}/parties`,
        cookies: CRM_ADMIN,
        headers: { 'if-match': `"${await adminVersion(id)}"` },
        payload: { customerAccountId: contact.id },
      });
      expect(res.statusCode, res.body).toBe(200);
    });
  }
  /** A customer's request answered, rejected and submitted again: the new quote's id. */
  async function resubmitted(): Promise<string> {
    const quote = await submit();
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${quote.id}`,
      cookies: CRM_ADMIN,
      headers: { 'if-match': `"${await adminVersion(quote.id)}"` },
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
    return whenCrmEventSettled(h, RFQ_RESUBMITTED_EVENT, () => true, async () => {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${quote.id}/resubmit`, cookies: CRM_CUSTOMER, payload: {} });
      expect(res.statusCode, res.body).toBe(201);
      return (res.json() as { data: { id: string } }).data.id;
    });
  }
  async function surfaceFlags(): Promise<SurfaceFlags> {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/module-presence', cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { surfaceFlags?: SurfaceFlags }).surfaceFlags ?? {};
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    rep = await seedCrmAdmin(h.em(), 'quote-led-off-rep', ['crm:read', 'crm:write', 'rfqs:handle']);
    await assignCrmSalesRep(h.em(), TEST_ORGANIZATION_ID, rep.adminUserId);
    // Every event the bus dispatches, whatever its name.
    const bus = h.eventBus as unknown as { dispatch(name: string, payload: unknown): Promise<void> };
    const dispatch = bus.dispatch.bind(bus);
    vi.spyOn(bus, 'dispatch').mockImplementation((name: string, payload: unknown) => {
      emitted.push({ name, payload: (payload ?? {}) as Record<string, unknown> });
      return dispatch(name, payload);
    });
    // A receiver of every offered CRM and quote event: the queue's `add` is replaced, so what
    // would be posted is observed and nothing reaches Redis or the network.
    const em = h.em();
    em.create(Webhook, {
      name: `CRM 209 off ${randomUUID().slice(0, 8)}`,
      url: `https://example.invalid/${randomUUID()}`,
      secret: 'shhh',
      eventTypes: [...CRM_WEBHOOK_EVENT_TYPES, ...QUOTE_REQUEST_WEBHOOK_EVENT_TYPES],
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
    rep.undo();
    await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('the mode is off by default, and published as off', async () => {
    expect(await surfaceFlags()).toMatchObject({ [CRM_SETTING_CODES.QUOTE_LED_MODE]: false });
  });

  it('every creation path, with both auto-create settings off, makes and pairs nothing; the new events go unanswered', async () => {
    const opportunities = await opportunityCount();
    const from = emitted.length;

    const submitted = await submit();
    const draft = await adminDraft();
    await share(draft);
    await assign(draft, rep.adminUserId);
    await changeContact(draft);
    const again = await resubmitted();

    // The positive control: the four new in-process events were really sent.
    const sent = emitted.slice(from).map((event) => event.name);
    for (const name of [RFQ_SHARED_EVENT, RFQ_ASSIGNED_EVENT, RFQ_PARTIES_CHANGED_EVENT, RFQ_RESUBMITTED_EVENT]) {
      expect(sent, `${name} was not emitted`).toContain(name);
    }
    // And nothing answered them, nor any other quote event.
    expect(sent.filter((name) => name.startsWith('crm.'))).toEqual([]);
    expect(await opportunityCount()).toBe(opportunities);
    for (const id of [submitted.id, draft, again]) expect(await linkOf(id)).toBeUndefined();
    expect(await pairingRows()).toBe(0);
    expect(await outcomeRows()).toBe(0);
    expect(await triggerMoves()).toBe(0);
  });

  it('the quote events open no quote-led system scope, so they write no escape-hatch audit record (review 2026-12-12)', async () => {
    const records: EscapeHatchAuditRecord[] = [];
    const previous = setEscapeHatchAuditSink((record) => {
      records.push(record);
      previous(record);
    });
    try {
      const draft = await adminDraft();
      await share(draft);
      await assign(draft, rep.adminUserId);
      await changeContact(draft);
      // A modified (`rfq.modified.v1`), rejected and resubmitted quote: the value events and `rfq.resubmitted.v1`.
      await resubmitted();
    } finally {
      setEscapeHatchAuditSink(previous);
    }
    const quoteLedReasons = records
      .map((record) => record.reason)
      .filter(
        (reason) =>
          reason === 'crm: a quote trigger' ||
          reason.startsWith('crm: an opportunity follows') ||
          reason === 'crm: a quote request was submitted again',
      );
    expect(quoteLedReasons).toEqual([]);
    // The positive control: the classic value subscriber still opens its scope for the same events.
    expect(records.map((record) => record.reason)).toContain('crm: value follows a quote request');
  });

  describe('with crm.auto_create_from_quote_requests on — as auto-create.test.ts expects', () => {
    beforeAll(async () => {
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, true);
    });
    afterAll(async () => {
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
    });

    it('a submitted and an operator’s quote each get one classic opportunity; none is paired or given a payer', async () => {
      const submitted = await submit();
      const draft = await adminDraft();
      for (const id of [submitted.id, draft]) {
        const opportunityId = await linkOf(id);
        expect(opportunityId, `quote ${id} has its classic opportunity`).toBeDefined();
        const [row] = await sql<{ source: string; payer_organization_id: string | null; customer_account_id: string | null }>(
          `select "source", "payer_organization_id", "customer_account_id" from "crm_opportunities" where "id" = ?`,
          [opportunityId],
        );
        // Today's classic creation: no payer, no contact (FR-002 inheritance is quote-led only).
        expect(row).toMatchObject({ source: 'quote_request', payer_organization_id: null, customer_account_id: null });
      }
      expect(await pairingRows()).toBe(0);

      // The classic owner rule: the owner is still handed over by hand (no quote-led 422).
      const opportunityId = (await linkOf(submitted.id))!;
      const ownerOf = async () =>
        (await sql<{ owner: string | null }>(`select "assigned_admin_user_id" as "owner" from "crm_opportunities" where "id" = ?`, [opportunityId]))[0]
          ?.owner;
      const next = (await ownerOf()) === rep.adminUserId ? TEST_ADMIN_ID : rep.adminUserId;
      const assigned = await h.app.inject({
        method: 'POST',
        url: `${CRM_API}/opportunities/${opportunityId}/assign`,
        cookies: CRM_ADMIN,
        payload: { adminUserId: next },
      });
      expect(assigned.statusCode, assigned.body).toBe(200);
      expect(await ownerOf()).toBe(next);
    });

    it('*Submit again* gets none, as before this feature (it never announced rfq.created.v1)', async () => {
      const again = await resubmitted();
      expect(await linkOf(again)).toBeUndefined();
      expect(await pairingRows()).toBe(0);
    });

    it('sharing, reassigning or changing the contact of a classic quote moves nothing and records nothing', async () => {
      const draft = await adminDraft();
      const opportunityId = (await linkOf(draft))!;
      const [before] = await sql(`select "status_code", "assigned_admin_user_id", "customer_account_id" from "crm_opportunities" where "id" = ?`, [
        opportunityId,
      ]);
      await share(draft);
      // The operator's draft is already assigned to its creator (TEST_ADMIN_ID), and a no-op
      // assign sends no rfq.assigned.v1: hand it to the rep, a real change.
      await assign(draft, rep.adminUserId);
      await changeContact(draft);
      expect(
        await sql(`select "status_code", "assigned_admin_user_id", "customer_account_id" from "crm_opportunities" where "id" = ?`, [
          opportunityId,
        ]),
      ).toEqual([before]);
      expect(await outcomeRows()).toBe(0);
      expect(await triggerMoves()).toBe(0);
    });

    // `specs/219-quote-base-document/` T048 (FR-034, DR-7): with the mode off a quote based on
    // another is a new quote like any other, and the share that supersedes its base moves nothing.
    it('a quote based on another gets a classic opportunity of its own; the share that supersedes the base moves neither', async () => {
      const stages = (ids: string[]) =>
        sql(`select "id", "status_code", "closed_kind" from "crm_opportunities" where "id" in (?, ?) order by "id" = ? desc`, [
          ...ids,
          ids[0],
        ]);
      const base = await adminDraft();
      const derived = await adminDraft({ baseQuoteRequestId: base, baseQuoteOnShare: 'close' });
      const opportunities = [(await linkOf(base))!, (await linkOf(derived))!];
      expect(opportunities).toEqual([expect.any(String), expect.any(String)]);
      expect(opportunities[1]).not.toBe(opportunities[0]);
      const before = await stages(opportunities);

      await whenCrmEventSettled(h, 'rfq.superseded.v1', (payload) => payload['rfqId'] === base, () => share(derived));
      expect(await sql(`select "status" from "quote_requests" where "id" = ?`, [base])).toEqual([{ status: 'Superseded' }]);
      expect(await stages(opportunities)).toEqual(before);
      expect(await pairingRows()).toBe(0);
      expect(await outcomeRows()).toBe(0);
    });
  });

  it('opportunity replies — detail, list, board — carry no new key, a classic quote’s opportunity included', async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, true);
    let quoteOpportunity: string;
    try {
      quoteOpportunity = (await linkOf((await submit()).id))!;
    } finally {
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
    }
    const manual = await createCrmOpportunity(h);
    for (const url of [
      `${CRM_API}/opportunities/${quoteOpportunity}`,
      `${CRM_API}/opportunities/${manual.id}`,
      `${CRM_API}/opportunities`,
      `${CRM_API}/board`,
    ]) {
      const res = await h.app.inject({ method: 'GET', url, cookies: CRM_ADMIN });
      expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      const keys = keysDeep(res.json());
      expect(keys.has('status') || keys.has('columns') || keys.has('data'), url).toBe(true);
      for (const key of QUOTE_LED_KEYS) expect(keys.has(key), `${url} carries ${key}`).toBe(false);
    }
  });

  it('the workflow is today’s six stages; a closed stage is refused; the trigger mapping is 409 and the pairing off', async () => {
    const workflow = await h.app.inject({ method: 'GET', url: `${CRM_API}/workflow`, cookies: CRM_ADMIN });
    expect(workflow.statusCode, workflow.body).toBe(200);
    const statuses = (workflow.json() as { data: { statuses: Array<{ code: string; kind: string }> } }).data.statuses;
    expect(statuses.map((status) => status.code).sort()).toEqual(['lost', 'negotiation', 'new', 'proposal', 'qualified', 'won']);
    expect(statuses.map((status) => status.kind)).not.toContain('closed');

    const closed = await h.app.inject({
      method: 'POST',
      url: `${CRM_API}/statuses`,
      cookies: CRM_ADMIN,
      payload: { code: 'parked_off', defaultName: 'Parked', kind: 'closed' },
    });
    expect(closed.statusCode, closed.body).toBe(422);
    expect(closed.json()).toMatchObject({ error: { details: { rule: 'closed_kind_not_offered' } } });

    for (const method of ['GET', 'PUT'] as const) {
      const res = await h.app.inject({
        method,
        url: `${CRM_API}/quote-trigger-mappings`,
        cookies: CRM_ADMIN,
        ...(method === 'PUT' ? { payload: { mappings: [] } } : {}),
      });
      expect(res.statusCode, `${method}: ${res.body}`).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'CRM_QUOTE_LED_OFF', details: { reason: 'mode_off' } } });
    }
    const quote = await adminDraft();
    const pairing = await h.app.inject({ method: 'GET', url: `${CRM_API}/quote-requests/${quote}/pairing`, cookies: CRM_ADMIN });
    expect(pairing.statusCode, pairing.body).toBe(200);
    expect(pairing.json()).toEqual({ data: { state: 'off' } });
  });

  it('status events: v1 parses strictly as before; v2 is sent beside it and never carries closed or quote_trigger (A-9)', async () => {
    const opportunity = await createCrmOpportunity(h);
    const other = await createCrmOpportunity(h);
    const from = emitted.length;
    const jobsFrom = jobs.length;
    for (const [id, path] of [
      [opportunity.id, ['qualified', 'proposal', 'won']],
      [other.id, ['lost']],
    ] as const) {
      for (const to of path) {
        const res = await transitionCrmOpportunity(h, id, to);
        expect(res.statusCode, res.body).toBe(200);
      }
    }
    const sent = emitted.slice(from);
    const named = (name: string) => sent.filter((event) => event.name === name).map((event) => event.payload);
    expect(named(CRM_EVENTS.STATUS_CHANGED)).toHaveLength(4);
    expect(named(CRM_EVENTS.STATUS_CHANGED_V2)).toHaveLength(4);
    expect(named(CRM_EVENTS.CLOSED)).toHaveLength(2);
    expect(named(CRM_EVENTS.CLOSED_V2)).toHaveLength(2);
    for (const payload of named(CRM_EVENTS.STATUS_CHANGED)) OpportunityStatusChangedEventV1Schema.parse(payload);
    for (const payload of named(CRM_EVENTS.CLOSED)) OpportunityClosedEventV1Schema.parse(payload);
    for (const payload of named(CRM_EVENTS.STATUS_CHANGED_V2)) {
      const v2 = OpportunityStatusChangedEventV2Schema.parse(payload);
      expect(['open', 'won', 'lost']).toContain(v2.fromKind);
      expect(['open', 'won', 'lost']).toContain(v2.toKind);
      expect(v2.cause).not.toBe('quote_trigger');
      expect(v2.causeTrigger).toBeUndefined();
      expect(v2.causeQuoteRequestId).toBeUndefined();
    }
    for (const payload of named(CRM_EVENTS.CLOSED_V2)) {
      expect(OpportunityClosedEventV2Schema.parse(payload).outcome).not.toBe('closed');
    }
    // What a receiver is posted: both versions, as offered.
    const posted = jobs.slice(jobsFrom).map((job) => job.eventType);
    expect(posted).toEqual(expect.arrayContaining([CRM_EVENTS.STATUS_CHANGED, CRM_EVENTS.STATUS_CHANGED_V2, CRM_EVENTS.CLOSED, CRM_EVENTS.CLOSED_V2]));
  });

  it('no new quote event is offered to outbound webhooks; the quote events offered are today’s two', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/webhooks/event-types', cookies: CRM_ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const offered = (res.json() as { data: Array<{ eventType: string }> }).data.map((descriptor) => descriptor.eventType);
    for (const name of [RFQ_SHARED_EVENT, RFQ_ASSIGNED_EVENT, RFQ_PARTIES_CHANGED_EVENT, RFQ_RESUBMITTED_EVENT]) {
      expect(offered).not.toContain(name);
    }
    expect(offered.filter((name) => name.startsWith('rfq.')).sort()).toEqual(['rfq.created.v1', 'rfq.expired.v1']);
    expect(jobs.map((job) => job.eventType).filter((name) => name.startsWith('rfq.') && !['rfq.created.v1', 'rfq.expired.v1'].includes(name))).toEqual([]);
  });

  it('the palette and the navigation evaluate to the set they had before the feature', async () => {
    const palette = await h.app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=en', cookies: CRM_ADMIN });
    expect(palette.statusCode, palette.body).toBe(200);
    const actions = (palette.json() as { data: { data: Array<{ actionId: string; moduleId: string }> } }).data.data
      .filter((action) => action.moduleId === 'crm')
      .map((action) => action.actionId)
      .sort();
    expect(actions).toEqual([
      'new-opportunity',
      'open-crm-analytics',
      'open-crm-calendar',
      'open-crm-tags',
      'open-crm-workflow',
      'open-opportunities',
      'open-opportunity-board',
      // `specs/224-crm-stalled-opportunities/` — shown with the mode off, as the list it opens is.
      'open-stalled-opportunities',
    ]);

    const flags = await surfaceFlags();
    const nav = (crmAdmin.nav ?? []).filter((entry) => surfaceConditionHolds(entry.whenSetting, flags));
    const labels = nav.map((entry) => entry.labelKey);
    expect(labels).toContain('nav.opportunities.label');
    expect(labels).not.toContain('nav.quotesBoard.label');
    // Only the entries this feature conditioned are judged; every other one stays as it was.
    expect(nav).toHaveLength((crmAdmin.nav ?? []).filter((entry) => entry.whenSetting?.equals !== true).length);
  });
});
