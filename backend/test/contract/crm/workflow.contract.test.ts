import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpportunityWorkflowResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  CRM_ADMIN,
  CRM_API,
  createCrmOpportunity,
  linkCrmOrder,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrder,
  setCrmCountingStatuses,
  setCrmSetting,
  transitionCrmOpportunity,
} from '../../helpers/seed-crm.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';

/**
 * The workflow configuration endpoints
 * (`specs/143-crm-sales-opportunities/contracts/admin-api.md` §4): statuses,
 * transitions and the Order-status mappings in both directions, each against its schema,
 * each gated `crm:configure`, each refusal with its code.
 */
describe('crm workflow configuration (contract)', () => {
  let h: BackendServerHandle;
  let viewer: { cookies: { b2b_session: string }; undo: () => void };

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    payload?: unknown,
    cookies: Record<string, string> = CRM_ADMIN,
  ) =>
    h.app.inject({
      method,
      url: `${CRM_API}${path}`,
      cookies,
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  const workflow = async () =>
    OpportunityWorkflowResponseSchema.parse((await call('GET', '/workflow')).json()).data;

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    viewer = await seedCrmAdmin(h.em(), 'viewer', ['crm:read']);
  });

  afterAll(async () => {
    viewer.undo();
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  describe('crm:configure is enforced', () => {
    it.each([
      ['POST', '/statuses', { code: 'gated', defaultName: 'Gated', kind: 'open' }],
      ['PATCH', '/statuses/qualified', { defaultName: 'Renamed' }],
      ['PATCH', '/statuses/qualified', { stallThresholdDays: 7 }],
      ['DELETE', '/statuses/qualified', undefined],
      ['PUT', '/transitions', { add: [{ fromStatusCode: 'new', toStatusCode: 'proposal' }] }],
      ['PUT', '/order-status-mappings', { mappings: [] }],
      ['PUT', '/value-counting-statuses', { order: ['paid'], quoteRequest: ['Approved'] }],
      ['PUT', '/statuses/order', { orderedCodes: ['qualified', 'new', 'proposal', 'negotiation', 'won', 'lost'] }],
    ] as const)('%s %s answers 403 to a holder of crm:read only', async (method, path, payload) => {
      const response = await call(method, path, payload, viewer.cookies);
      expect(response.statusCode, response.body).toBe(403);
    });

    it('leaves the workflow readable to that holder', async () => {
      const response = await call('GET', '/workflow', undefined, viewer.cookies);
      expect(response.statusCode, response.body).toBe(200);
    });

    it('wrote nothing through any of the refused calls', async () => {
      const current = await workflow();
      expect(current.statuses.map((status) => status.code)).not.toContain('gated');
      expect(current.statuses.find((status) => status.code === 'qualified')?.defaultName).toBe('Qualified');
      expect(current.statuses.find((status) => status.code === 'qualified')?.stallThresholdDays).toBeNull();
      expect(current.transitions).not.toContainEqual({ fromStatusCode: 'new', toStatusCode: 'proposal' });
      expect(current.valueCountingStatuses).toEqual({ order: [], quoteRequest: [] });
      expect(current.statuses.map((status) => status.code).slice(0, 2)).toEqual(['new', 'qualified']);
    });
  });

  // Issue #1560 — the whole list in its new order, one Command.
  describe('PUT /statuses/order', () => {
    const DEFAULT_ORDER = ['new', 'qualified', 'proposal', 'negotiation', 'won', 'lost'];
    const codes = async () => (await workflow()).statuses.map((status) => status.code);

    it('re-orders every status in one Command and answers 200 with the workflow', async () => {
      const reordered = ['new', 'negotiation', 'qualified', 'proposal', 'lost', 'won'];
      const response = await call('PUT', '/statuses/order', { orderedCodes: reordered });
      expect(response.statusCode, response.body).toBe(200);
      const body = OpportunityWorkflowResponseSchema.parse(response.json()).data;
      expect(body.statuses.map((status) => status.code)).toEqual(reordered);
      expect(await codes()).toEqual(reordered);

      const entries = await h.auditLogService.query({ action: 'crm.status.reorder' });
      const latest = entries.find(
        (entry) => JSON.stringify(entry.stateAfter) === JSON.stringify({ order: reordered }),
      );
      expect(latest, JSON.stringify(entries.map((entry) => entry.stateAfter))).toBeDefined();
      expect(latest?.objectType).toBe('crm_opportunity_status');
      expect(latest?.stateBefore).toEqual({ order: DEFAULT_ORDER });

      const restored = await call('PUT', '/statuses/order', { orderedCodes: DEFAULT_ORDER });
      expect(restored.statusCode, restored.body).toBe(200);
      expect(await codes()).toEqual(DEFAULT_ORDER);
    });

    it.each([
      ['a status left out', ['new', 'qualified', 'proposal', 'negotiation', 'won']],
      ['a status named twice', ['new', 'qualified', 'proposal', 'negotiation', 'won', 'lost', 'new']],
      ['a code that is not configured', ['nowhere', 'new', 'qualified', 'proposal', 'negotiation', 'won', 'lost']],
      ['a code in place of a configured one', ['nowhere', 'qualified', 'proposal', 'negotiation', 'won', 'lost']],
    ])('refuses %s — 409 ORDER_STALE, and moves nothing', async (_case, orderedCodes) => {
      const response = await call('PUT', '/statuses/order', { orderedCodes });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('ORDER_STALE');
      expect(await codes()).toEqual(DEFAULT_ORDER);
    });


    it('refuses a body the schema does not accept', async () => {
      const response = await call('PUT', '/statuses/order', { orderedCodes: [] });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('PUT /value-counting-statuses', () => {
    it('replaces the set and answers 202 with the workflow', async () => {
      const saved = await setCrmCountingStatuses(h, {
        order: ['paid', 'completed', 'paid'],
        quoteRequest: ['Approved', 'Completed'],
      });
      expect(saved.statusCode, saved.body).toBe(202);
      const body = OpportunityWorkflowResponseSchema.parse(saved.json()).data;
      // Sorted, and a status named twice is held once.
      expect(body.valueCountingStatuses).toEqual({
        order: ['completed', 'paid'],
        quoteRequest: ['Approved', 'Completed'],
      });
      expect((await workflow()).valueCountingStatuses).toEqual(body.valueCountingStatuses);

      const replaced = await setCrmCountingStatuses(h, { order: ['processing'], quoteRequest: [] });
      expect(replaced.statusCode, replaced.body).toBe(202);
      expect((await workflow()).valueCountingStatuses).toEqual({ order: ['processing'], quoteRequest: [] });
    });

    it('accepts an empty configuration — nothing counts', async () => {
      const saved = await setCrmCountingStatuses(h, { order: [], quoteRequest: [] });
      expect(saved.statusCode, saved.body).toBe(202);
      expect((await workflow()).valueCountingStatuses).toEqual({ order: [], quoteRequest: [] });
    });

    it('refuses a Quote Request status that is not one of the six, and a body missing a half — the schema', async () => {
      const unknown = await call('PUT', '/value-counting-statuses', { order: [], quoteRequest: ['Shipped'] });
      expect(unknown.statusCode, unknown.body).toBe(400);
      const partial = await call('PUT', '/value-counting-statuses', { order: ['paid'] });
      expect(partial.statusCode, partial.body).toBe(400);
      expect((await workflow()).valueCountingStatuses).toEqual({ order: [], quoteRequest: [] });
    });

    it('is audited as crm.value_counting.set with the set before and after', async () => {
      await setCrmCountingStatuses(h, { order: ['paid'], quoteRequest: [] });
      await setCrmCountingStatuses(h, { order: [], quoteRequest: ['Pending'] });
      const entries = await h.auditLogService.query({ action: 'crm.value_counting.set' });
      const latest = entries.find(
        (entry) => JSON.stringify(entry.stateAfter) === JSON.stringify({ order: [], quoteRequest: ['Pending'] }),
      );
      expect(latest, JSON.stringify(entries.map((entry) => entry.stateAfter))).toBeDefined();
      expect(latest?.objectType).toBe('crm_value_counting');
      expect(latest?.stateBefore).toEqual({ order: ['paid'], quoteRequest: [] });
      await setCrmCountingStatuses(h, { order: [], quoteRequest: [] });
    });
  });

  describe('POST /statuses', () => {
    it('creates a status and answers 201 with the workflow', async () => {
      const response = await call('POST', '/statuses', {
        code: 'in_delivery',
        defaultName: 'In delivery',
        name: { en: 'In delivery', pl: 'W dostawie' },
        kind: 'open',
        weight: 50,
        color: '#0ea5e9',
      });
      expect(response.statusCode, response.body).toBe(201);
      const body = OpportunityWorkflowResponseSchema.parse(response.json());
      expect(body.data.statuses.find((status) => status.code === 'in_delivery')).toEqual({
        code: 'in_delivery',
        name: { en: 'In delivery', pl: 'W dostawie' },
        defaultName: 'In delivery',
        kind: 'open',
        isInitial: false,
        weight: 50,
        color: '#0ea5e9',
        // `specs/224-crm-stalled-opportunities/` §1 — none set.
        stallThresholdDays: null,
        stallThresholdSetAt: null,
        winProbability: null,
        inUseCount: 0,
      });
    });

    it('refuses a code that is taken — 409 CRM_STATUS_CODE_TAKEN', async () => {
      const response = await call('POST', '/statuses', { code: 'won', defaultName: 'Won again', kind: 'won' });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('CRM_STATUS_CODE_TAKEN');
    });

    it('refuses a body the schema does not accept', async () => {
      const response = await call('POST', '/statuses', { code: 'Not Snake', defaultName: 'x', kind: 'open' });
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_FAILED');
    });

    it('refuses an initial status that is not open — 422 CRM_WORKFLOW_INVALID naming the rule', async () => {
      const response = await call('POST', '/statuses', {
        code: 'closed_start',
        defaultName: 'Closed start',
        kind: 'won',
        isInitial: true,
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'initial_must_be_open' },
      });
      expect((await workflow()).statuses.map((status) => status.code)).not.toContain('closed_start');
    });

    // `specs/209-quote-led-crm/` FR-056 — the `closed` kind is offered only in quote-led mode,
    // which is off here, so creating such a stage writes nothing.
    it('refuses a stage of kind closed while quote-led mode is off — 422 closed_kind_not_offered', async () => {
      const response = await call('POST', '/statuses', { code: 'parked', defaultName: 'Parked', kind: 'closed' });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'closed_kind_not_offered', code: 'closed_kind_not_offered' },
      });
      expect((await workflow()).statuses.map((status) => status.code)).not.toContain('parked');
    });
  });

  describe('PATCH /statuses/:code', () => {
    it('updates the label, weight and colour', async () => {
      const response = await call('PATCH', '/statuses/in_delivery', {
        defaultName: 'Delivering',
        weight: 55,
        color: '#22c55e',
      });
      expect(response.statusCode, response.body).toBe(200);
      const body = OpportunityWorkflowResponseSchema.parse(response.json());
      expect(body.data.statuses.find((status) => status.code === 'in_delivery')).toMatchObject({
        defaultName: 'Delivering',
        weight: 55,
        color: '#22c55e',
      });
    });

    it('refuses to rename the code — the schema is strict', async () => {
      const response = await call('PATCH', '/statuses/in_delivery', { code: 'renamed' });
      expect(response.statusCode, response.body).toBe(400);
    });

    it('answers 404 for a status that does not exist', async () => {
      const response = await call('PATCH', '/statuses/no_such_status', { defaultName: 'x' });
      expect(response.statusCode, response.body).toBe(404);
    });

    it('moves the initial flag, leaving exactly one initial status', async () => {
      const response = await call('PATCH', '/statuses/qualified', { isInitial: true });
      expect(response.statusCode, response.body).toBe(200);
      const initial = (await workflow()).statuses.filter((status) => status.isInitial);
      expect(initial.map((status) => status.code)).toEqual(['qualified']);

      const back = await call('PATCH', '/statuses/new', { isInitial: true });
      expect(back.statusCode, back.body).toBe(200);
    });

    it('refuses to clear the flag on the initial status — 409 CRM_STATUS_INITIAL_REQUIRED', async () => {
      const response = await call('PATCH', '/statuses/new', { isInitial: false });
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('CRM_STATUS_INITIAL_REQUIRED');
    });

    it('refuses to close the only won status — 422 CRM_WORKFLOW_INVALID', async () => {
      const response = await call('PATCH', '/statuses/won', { kind: 'open' });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'won_status_required' },
      });
      expect((await workflow()).statuses.find((status) => status.code === 'won')?.kind).toBe('won');
    });

    it('refuses to change a kind to closed while quote-led mode is off — 422 closed_kind_not_offered', async () => {
      const response = await call('PATCH', '/statuses/in_delivery', { kind: 'closed' });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'closed_kind_not_offered' },
      });
      expect((await workflow()).statuses.find((status) => status.code === 'in_delivery')?.kind).toBe('open');
    });
  });

  // `specs/224-crm-stalled-opportunities/` §1 — the idle threshold and the win probability.
  describe('the idle threshold and the win probability of a status (feature 224)', () => {
    afterAll(async () => {
      await call('PATCH', '/statuses/proposal', { stallThresholdDays: null, winProbability: null });
    });

    it('sets a threshold alone as crm.status.set_stall_threshold, audited with the old and the new value', async () => {
      const response = await call('PATCH', '/statuses/proposal', { stallThresholdDays: 7 });
      expect(response.statusCode, response.body).toBe(200);
      const status = OpportunityWorkflowResponseSchema.parse(response.json()).data.statuses.find(
        (entry) => entry.code === 'proposal',
      );
      expect(status).toMatchObject({ stallThresholdDays: 7, winProbability: null });
      expect(Date.parse(status!.stallThresholdSetAt ?? '')).not.toBeNaN();

      const entries = await h.auditLogService.query({ action: 'crm.status.set_stall_threshold', objectId: 'proposal' });
      expect(entries).toHaveLength(1);
      expect(entries[0]!.objectType).toBe('crm_opportunity_status');
      expect(entries[0]!.stateBefore).toMatchObject({ code: 'proposal', stallThresholdDays: null });
      expect(entries[0]!.stateAfter).toMatchObject({ code: 'proposal', stallThresholdDays: 7 });
      // The state holds the snapshot's keys and nothing else — the moment is not one of them.
      expect(Object.keys(entries[0]!.stateAfter ?? {}).sort()).toEqual(
        ['code', 'color', 'defaultName', 'isInitial', 'kind', 'name', 'stallThresholdDays', 'weight', 'winProbability'],
      );
    });

    it('sets the probability with crm.status.update, and clears both with null', async () => {
      const set = await call('PATCH', '/statuses/proposal', { winProbability: 40, stallThresholdDays: 10 });
      expect(set.statusCode, set.body).toBe(200);
      expect((await workflow()).statuses.find((entry) => entry.code === 'proposal')).toMatchObject({
        stallThresholdDays: 10,
        winProbability: 40,
      });
      const cleared = await call('PATCH', '/statuses/proposal', { winProbability: null, stallThresholdDays: null });
      expect(cleared.statusCode, cleared.body).toBe(200);
      expect((await workflow()).statuses.find((entry) => entry.code === 'proposal')).toMatchObject({
        stallThresholdDays: null,
        stallThresholdSetAt: null,
        winProbability: null,
      });
    });

    it('creates an open status with both', async () => {
      const response = await call('POST', '/statuses', {
        code: 'stall_demo',
        defaultName: 'Stall demo',
        kind: 'open',
        stallThresholdDays: 365,
        winProbability: 0,
      });
      expect(response.statusCode, response.body).toBe(201);
      expect((await workflow()).statuses.find((entry) => entry.code === 'stall_demo')).toMatchObject({
        stallThresholdDays: 365,
        winProbability: 0,
      });
      expect((await call('DELETE', '/statuses/stall_demo')).statusCode).toBe(204);
    });

    it.each([
      ['POST', '/statuses', { code: 'done_too', defaultName: 'Done', kind: 'won', stallThresholdDays: 3 }],
      ['PATCH', '/statuses/won', { stallThresholdDays: 3 }],
      ['PATCH', '/statuses/lost', { winProbability: 0 }],
    ] as const)('%s %s refuses a threshold or a probability on a status that is not open — 422', async (method, path, payload) => {
      const response = await call(method, path, payload);
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'stall_threshold_not_open', code: 'stall_threshold_not_open' },
      });
      const current = await workflow();
      expect(current.statuses.map((entry) => entry.code)).not.toContain('done_too');
      expect(current.statuses.find((entry) => entry.code === 'won')?.stallThresholdDays).toBeNull();
    });

    it.each([0, 366, 1.5])('refuses a threshold of %s — the schema', async (days) => {
      const response = await call('PATCH', '/statuses/proposal', { stallThresholdDays: days });
      expect(response.statusCode, response.body).toBe(400);
    });
  });

  // Issue #2583 (owner ruling of 2026-12-15) — a status is named in any translation language, and
  // a reader of the platform in that language reads the status by that name (#2590's read side).
  describe('the names of a status in every language (issue #2583)', () => {
    let german: { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };

    const columnName = async (code: string): Promise<string | undefined> => {
      const response = await call('GET', '/board', undefined, german.cookies);
      expect(response.statusCode, response.body).toBe(200);
      const columns = (response.json() as { data: { columns: Array<{ status: { code: string; name: string } }> } })
        .data.columns;
      return columns.find((entry) => entry.status.code === code)?.status.name;
    };

    beforeAll(async () => {
      german = await seedCrmAdmin(h.em(), 'german-reader', ['crm:read', 'crm:configure']);
      await h
        .em()
        .getConnection()
        .execute(`update "admin_users" set "preferred_language" = 'de' where "id" = ?`, [german.adminUserId]);
    });

    afterAll(async () => {
      await call('DELETE', '/statuses/in_lieferung');
      german.undo();
    });

    it('stores a German name on create and names the status in German to a German reader', async () => {
      const response = await call(
        'POST',
        '/statuses',
        {
          code: 'in_lieferung',
          defaultName: 'In delivery',
          name: { en: 'In delivery', de: 'In Lieferung' },
          kind: 'open',
        },
        german.cookies,
      );
      expect(response.statusCode, response.body).toBe(201);
      expect((await workflow()).statuses.find((entry) => entry.code === 'in_lieferung')?.name).toEqual({
        en: 'In delivery',
        de: 'In Lieferung',
      });
      expect(await columnName('in_lieferung')).toBe('In Lieferung');
    });

    it('stores every language an update sends, a regional one and one not enabled included', async () => {
      const name = { en: 'In delivery', de: 'Wird geliefert', 'pt-BR': 'Em entrega', fr: 'En livraison' };
      const response = await call('PATCH', '/statuses/in_lieferung', { name }, german.cookies);
      expect(response.statusCode, response.body).toBe(200);
      expect((await workflow()).statuses.find((entry) => entry.code === 'in_lieferung')?.name).toEqual(name);
      expect(await columnName('in_lieferung')).toBe('Wird geliefert');
    });

    it('refuses an empty name in a language — the schema — and writes nothing', async () => {
      const response = await call('PATCH', '/statuses/in_lieferung', { name: { de: '' } }, german.cookies);
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().error.code).toBe('VALIDATION_FAILED');
      expect(await columnName('in_lieferung')).toBe('Wird geliefert');
    });
  });

  describe('PUT /transitions', () => {
    it('adds and removes edges and answers the workflow', async () => {
      const response = await call('PUT', '/transitions', {
        add: [
          { fromStatusCode: 'negotiation', toStatusCode: 'in_delivery' },
          { fromStatusCode: 'in_delivery', toStatusCode: 'won' },
        ],
        remove: [{ fromStatusCode: 'proposal', toStatusCode: 'won' }],
      });
      expect(response.statusCode, response.body).toBe(200);
      const body = OpportunityWorkflowResponseSchema.parse(response.json());
      expect(body.data.transitions).toContainEqual({ fromStatusCode: 'negotiation', toStatusCode: 'in_delivery' });
      expect(body.data.transitions).toContainEqual({ fromStatusCode: 'in_delivery', toStatusCode: 'won' });
      expect(body.data.transitions).not.toContainEqual({ fromStatusCode: 'proposal', toStatusCode: 'won' });
    });

    it('is idempotent — adding an edge that exists changes nothing', async () => {
      const before = (await workflow()).transitions.length;
      const response = await call('PUT', '/transitions', {
        add: [{ fromStatusCode: 'negotiation', toStatusCode: 'in_delivery' }],
      });
      expect(response.statusCode, response.body).toBe(200);
      expect((await workflow()).transitions).toHaveLength(before);
    });

    it('allows an edge out of a closing status — reopening is a transition like any other', async () => {
      const response = await call('PUT', '/transitions', {
        add: [{ fromStatusCode: 'won', toStatusCode: 'negotiation' }],
      });
      expect(response.statusCode, response.body).toBe(200);
    });

    it('refuses an edge naming an unknown status — 422 CRM_WORKFLOW_INVALID', async () => {
      const response = await call('PUT', '/transitions', {
        add: [{ fromStatusCode: 'new', toStatusCode: 'no_such_status' }],
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'transition_unknown_status' },
      });
    });

    it('refuses an edge from a status to itself — the schema', async () => {
      const response = await call('PUT', '/transitions', {
        add: [{ fromStatusCode: 'new', toStatusCode: 'new' }],
      });
      expect(response.statusCode, response.body).toBe(400);
    });
  });

  describe('PUT /order-status-mappings (forward)', () => {
    it('replaces the set and answers the workflow', async () => {
      const first = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'qualified', orderStatusCode: 'paid' },
          { direction: 'opportunity_to_order', opportunityStatusCode: 'in_delivery', orderStatusCode: 'processing' },
        ],
      });
      expect(first.statusCode, first.body).toBe(200);
      expect(OpportunityWorkflowResponseSchema.parse(first.json()).data.orderStatusMappings).toEqual([
        {
          direction: 'opportunity_to_order',
          opportunityStatusCode: 'in_delivery',
          orderStatusCode: 'processing',
          requireAllOrders: false,
          orderStatusKnown: true,
        },
        {
          direction: 'opportunity_to_order',
          opportunityStatusCode: 'qualified',
          orderStatusCode: 'paid',
          requireAllOrders: false,
          orderStatusKnown: true,
        },
      ]);

      const second = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'won', orderStatusCode: 'completed' },
        ],
      });
      expect(second.statusCode, second.body).toBe(200);
      expect(
        OpportunityWorkflowResponseSchema.parse(second.json()).data.orderStatusMappings.map(
          (mapping) => mapping.opportunityStatusCode,
        ),
      ).toEqual(['won']);
    });

    it('refuses a mapping for an Opportunity status that does not exist', async () => {
      const response = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'no_such_status', orderStatusCode: 'paid' },
        ],
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'mapping_unknown_status' },
      });
    });

    it('refuses two Order statuses for one Opportunity status', async () => {
      const response = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'qualified', orderStatusCode: 'paid' },
          { direction: 'opportunity_to_order', opportunityStatusCode: 'qualified', orderStatusCode: 'processing' },
        ],
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'mapping_duplicate' },
      });
      // The refused write replaced nothing.
      expect((await workflow()).orderStatusMappings.map((m) => m.opportunityStatusCode)).toEqual(['won']);
    });
  });

  describe('PUT /order-status-mappings (reverse)', () => {
    afterAll(async () => {
      await call('PUT', '/order-status-mappings', { mappings: [] });
    });

    it('accepts mappings from an Order status, with the "every Order" rule, beside forward ones', async () => {
      const response = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'won', orderStatusCode: 'completed' },
          { direction: 'order_to_opportunity', orderStatusCode: 'paid', opportunityStatusCode: 'qualified' },
          {
            direction: 'order_to_opportunity',
            orderStatusCode: 'completed',
            opportunityStatusCode: 'won',
            requireAllOrders: true,
          },
          // Two Order statuses may lead to one Opportunity status.
          {
            direction: 'order_to_opportunity',
            orderStatusCode: 'shipment_sent',
            opportunityStatusCode: 'won',
            requireAllOrders: true,
          },
        ],
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(
        OpportunityWorkflowResponseSchema.parse(response.json()).data.orderStatusMappings.map((mapping) => [
          mapping.direction,
          mapping.orderStatusCode,
          mapping.opportunityStatusCode,
          mapping.requireAllOrders,
        ]),
      ).toEqual([
        ['opportunity_to_order', 'completed', 'won', false],
        ['order_to_opportunity', 'paid', 'qualified', false],
        ['order_to_opportunity', 'completed', 'won', true],
        ['order_to_opportunity', 'shipment_sent', 'won', true],
      ]);
    });

    it('refuses two Opportunity statuses for one Order status', async () => {
      const before = (await workflow()).orderStatusMappings;
      const response = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'order_to_opportunity', orderStatusCode: 'paid', opportunityStatusCode: 'qualified' },
          { direction: 'order_to_opportunity', orderStatusCode: 'paid', opportunityStatusCode: 'proposal' },
        ],
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'mapping_duplicate_order_status' },
      });
      expect((await workflow()).orderStatusMappings).toEqual(before);
    });

    it('refuses a reverse mapping onto an Opportunity status that does not exist', async () => {
      const response = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'order_to_opportunity', orderStatusCode: 'paid', opportunityStatusCode: 'no_such_status' },
        ],
      });
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'mapping_unknown_status' },
      });
    });
  });

  describe('GET /workflow reports orderStatusKnown', () => {
    afterAll(async () => {
      await call('PUT', '/order-status-mappings', { mappings: [] });
    });

    it('is true until the Orders module has refused the status as unknown, and false after', async () => {
      const mapped = await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'qualified', orderStatusCode: 'never_an_order_status' },
          { direction: 'opportunity_to_order', opportunityStatusCode: 'proposal', orderStatusCode: 'paid' },
        ],
      });
      expect(mapped.statusCode, mapped.body).toBe(200);
      const known = async () =>
        Object.fromEntries(
          (await workflow()).orderStatusMappings.map((mapping) => [mapping.orderStatusCode, mapping.orderStatusKnown]),
        );
      // Nothing has asked the Orders module yet: a status is taken as known.
      expect(await known()).toEqual({ never_an_order_status: true, paid: true });

      const opportunity = await createCrmOpportunity(h);
      const order = await seedCrmOrder(h.em());
      expect((await linkCrmOrder(h, opportunity.id, order.id)).statusCode).toBe(201);
      // `qualified` asks the Order for a status the Order workflow does not have…
      expect((await transitionCrmOpportunity(h, opportunity.id, 'qualified')).statusCode).toBe(200);
      expect(await known()).toEqual({ never_an_order_status: false, paid: true });
      // …and `proposal` for one it has.
      expect((await transitionCrmOpportunity(h, opportunity.id, 'proposal')).statusCode).toBe(200);
      expect(await known()).toEqual({ never_an_order_status: false, paid: true });
      // Not left behind: later cases count the Opportunities in a status.
      expect((await call('DELETE', `/opportunities/${opportunity.id}`)).statusCode).toBe(204);
    });
  });

  describe('DELETE /statuses/:code', () => {
    it('refuses a status an Opportunity is in — 409 CRM_STATUS_IN_USE', async () => {
      const opportunity = await createCrmOpportunity(h);
      const moved = await call('POST', `/opportunities/${opportunity.id}/transition`, { to: 'qualified' });
      expect(moved.statusCode, moved.body).toBe(200);
      const response = await call('DELETE', '/statuses/qualified');
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('CRM_STATUS_IN_USE');
      expect((await workflow()).statuses.find((s) => s.code === 'qualified')?.inUseCount).toBe(1);
    });

    it('refuses the initial status — 409 CRM_STATUS_INITIAL_REQUIRED', async () => {
      // No Opportunity is in `new` once the flag sits on an unused status.
      await call('POST', '/statuses', { code: 'fresh_start', defaultName: 'Fresh start', kind: 'open', isInitial: true });
      const response = await call('DELETE', '/statuses/fresh_start');
      expect(response.statusCode, response.body).toBe(409);
      expect(response.json().error.code).toBe('CRM_STATUS_INITIAL_REQUIRED');
      const back = await call('PATCH', '/statuses/new', { isInitial: true });
      expect(back.statusCode, back.body).toBe(200);
      expect((await call('DELETE', '/statuses/fresh_start')).statusCode).toBe(204);
    });

    it('refuses to delete the only lost status — 422 CRM_WORKFLOW_INVALID', async () => {
      const response = await call('DELETE', '/statuses/lost');
      expect(response.statusCode, response.body).toBe(422);
      expect(response.json().error).toMatchObject({
        code: 'CRM_WORKFLOW_INVALID',
        details: { rule: 'lost_status_required' },
      });
    });

    it('deletes an unused status together with its transitions and mappings — 204', async () => {
      await call('PUT', '/order-status-mappings', {
        mappings: [
          { direction: 'opportunity_to_order', opportunityStatusCode: 'in_delivery', orderStatusCode: 'processing' },
        ],
      });
      const response = await call('DELETE', '/statuses/in_delivery');
      expect(response.statusCode, response.body).toBe(204);
      const current = await workflow();
      expect(current.statuses.map((status) => status.code)).not.toContain('in_delivery');
      expect(
        current.transitions.some(
          (edge) => edge.fromStatusCode === 'in_delivery' || edge.toStatusCode === 'in_delivery',
        ),
      ).toBe(false);
      expect(current.orderStatusMappings).toEqual([]);
    });

    it('answers 404 for a status that does not exist', async () => {
      const response = await call('DELETE', '/statuses/no_such_status');
      expect(response.statusCode, response.body).toBe(404);
    });
  });
  // `specs/209-quote-led-crm/` T045, FR-056 — in quote-led mode a stage may close an Opportunity
  // neither won nor lost; moving into it stamps `closedKind: 'closed'`. With the mode off again the
  // existing stage keeps working, while a new one is refused. Last in the file: switching the mode on
  // seeds the quote-led stages and trigger mappings, which `afterAll` clears.
  describe('the closed kind in quote-led mode', () => {
    it('is offered in the mode, closes as closed, and keeps working once the mode is off', async () => {
      const opportunity = await createCrmOpportunity(h);
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
      try {
        const created = await call('POST', '/statuses', { code: 'parked', defaultName: 'Parked', kind: 'closed' });
        expect(created.statusCode, created.body).toBe(201);
        const changed = await call('POST', '/statuses', { code: 'shelved', defaultName: 'Shelved', kind: 'open' });
        expect(changed.statusCode, changed.body).toBe(201);
        const patched = await call('PATCH', '/statuses/shelved', { kind: 'closed' });
        expect(patched.statusCode, patched.body).toBe(200);
        const edge = await call('PUT', '/transitions', { add: [{ fromStatusCode: 'new', toStatusCode: 'parked' }] });
        expect(edge.statusCode, edge.body).toBe(200);
      } finally {
        await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
      }

      const moved = await transitionCrmOpportunity(h, opportunity.id, 'parked');
      expect(moved.statusCode, moved.body).toBe(200);
      const [row] = (await h
        .em()
        .fork()
        .getConnection()
        .execute(`select "closed_kind", "closed_at" from "crm_opportunities" where "id" = ?`, [opportunity.id])) as Array<{
        closed_kind: string | null;
        closed_at: Date | null;
      }>;
      expect(row?.closed_kind).toBe('closed');
      expect(row?.closed_at).not.toBeNull();

      const renamed = await call('PATCH', '/statuses/parked', { defaultName: 'Parked for later', kind: 'closed' });
      expect(renamed.statusCode, renamed.body).toBe(200);
      const refused = await call('POST', '/statuses', { code: 'set_aside', defaultName: 'Set aside', kind: 'closed' });
      expect(refused.statusCode, refused.body).toBe(422);
      expect(refused.json().error).toMatchObject({ details: { rule: 'closed_kind_not_offered' } });
    });
  });
});
