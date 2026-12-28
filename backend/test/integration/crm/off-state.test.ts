import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  expectModuleAbsent,
  withModuleOff,
  type OffStateAxis,
  type OffStateProbe,
} from '../../helpers/off-state.js';
import {
  AdminNotification,
  CrmOpportunity,
  CrmOpportunityLink,
  CrmStatusPropagation,
} from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { crmEventReminderRow, seedCrmEventRow } from '../../helpers/seed-crm-events.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { acceptedQuoteRequest, checkOutBasket, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import {
  crmPlacedDocumentsHandled,
  changeOrderStatusAsOperator,
  createCrmOpportunity,
  defineCrmCustomField,
  linkCrmOrder,
  removeCrmCustomFields,
  linkCrmQuoteRequest,
  placeCrmOrder,
  restoreDefaultCrmWorkflow,
  seedCrmOrder,
  setCrmCountingStatuses,
  setCrmMappings,
  setCrmSetting,
  submitCrmQuoteRequest,
  transitionCrmOpportunity,
  whenCrmEventSettled,
  writeCrmSetting,
} from '../../helpers/seed-crm.js';

/**
 * `crm` off-state — Constitution XVII item 6
 * (`specs/143-crm-sales-opportunities/contracts/admin-surfaces.md` §6).
 *
 * The module is operator-toggleable: `crm.enabled` is its activation control,
 * and every route it owns is registered through `ctx.routes`, so the gate is
 * applied at the registration seam. This file is what turns that sentence into
 * a measurement, on both axes — deactivated while platform-available, and
 * platform-unavailable — with full restoration after each.
 *
 * **Storefront absence** is answered here rather than probed: the module has no
 * storefront route and contributes no storefront element, by design — a Sales
 * Opportunity is an internal record and nothing customer-facing reads it.
 *
 * The configuration half is driven over `crm.auto_create_from_orders`, an
 * ordinary module setting, because the activation control itself is the one
 * setting that must stay writable while the module is off.
 *
 * Each story that adds a subscriber adds its own case below, positive control
 * first: without one, a subscriber that never worked reads as a successful
 * absence.
 */
describe('crm off-state (Constitution XVII)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const API = '/api/v1/admin/crm';
  const WORKFLOW_URL = `${API}/workflow`;
  const ID = '00000000-0000-4000-8000-00000000c0de';
  const CHILD = '00000000-0000-4000-8000-00000000c0df';

  /**
   * Every route the module owns, as registered. The gate is applied where the
   * routes are registered, so each of them is refused before its handler, its
   * permission check or its body schema is reached — which is why the ids and
   * bodies the probes carry need not name anything that exists.
   */
  const REGISTERED: ReadonlyArray<{ method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; route: string; payload?: unknown }> = [
    { method: 'GET', route: `${API}/workflow` },
    { method: 'GET', route: `${API}/board` },
    { method: 'GET', route: `${API}/board/card-fields` },
    { method: 'PUT', route: `${API}/board/card-fields`, payload: { fields: [] } },
    { method: 'GET', route: `${API}/analytics/handling-time` },
    { method: 'GET', route: `${API}/analytics/time-in-status` },
    { method: 'GET', route: `${API}/analytics/rep-effectiveness` },
    { method: 'GET', route: `${API}/analytics/top-opportunities` },
    { method: 'GET', route: `${API}/analytics/average-value` },
    // `specs/224-crm-stalled-opportunities/` T108 — the three stall figures.
    { method: 'GET', route: `${API}/analytics/stalled-now` },
    { method: 'GET', route: `${API}/analytics/stall-trend` },
    { method: 'GET', route: `${API}/analytics/stall-outcomes` },
    { method: 'GET', route: `${API}/lookups/organizations` },
    { method: 'GET', route: `${API}/lookups/sales-channels` },
    { method: 'GET', route: `${API}/lookups/assignees` },
    { method: 'GET', route: `${API}/lookups/contacts` },
    { method: 'GET', route: `${API}/lookups/mentionable` },
    { method: 'GET', route: `${API}/lookups/quote-requests` },
    // `specs/163-projects-and-tasks/` FR-044 — the `@@` document list.
    { method: 'GET', route: `${API}/lookups/documents` },
    { method: 'POST', route: `${API}/statuses`, payload: { code: 'off_state', defaultName: 'Off', kind: 'open' } },
    { method: 'PATCH', route: `${API}/statuses/:code`, payload: { defaultName: 'Renamed' } },
    { method: 'DELETE', route: `${API}/statuses/:code` },
    { method: 'PUT', route: `${API}/transitions`, payload: { add: [] } },
    { method: 'PUT', route: `${API}/order-status-mappings`, payload: { mappings: [] } },
    { method: 'PUT', route: `${API}/value-counting-statuses`, payload: { order: [], quoteRequest: [] } },
    // `specs/209-quote-led-crm/` T033 — the quote trigger mapping.
    { method: 'GET', route: `${API}/quote-requests/:quoteRequestId/pairing` },
    { method: 'GET', route: `${API}/quote-trigger-mappings` },
    { method: 'PUT', route: `${API}/quote-trigger-mappings`, payload: { mappings: [] } },
    { method: 'PUT', route: `${API}/statuses/order`, payload: { orderedCodes: ['new'] } },
    { method: 'GET', route: `${API}/opportunities` },
    // `specs/157-custom-fields-list-filters/` — the list's offered custom-field filters.
    { method: 'GET', route: `${API}/opportunities/custom-field-filters` },
    // Issue #1734 — the Opportunities page's saved views; the write probes send
    // a body the schema refuses or name a view that does not exist.
    { method: 'GET', route: `${API}/opportunities/list-views` },
    { method: 'POST', route: `${API}/opportunities/list-views`, payload: { name: '' } },
    { method: 'PATCH', route: `${API}/opportunities/list-views/:id`, payload: { shared: true } },
    { method: 'DELETE', route: `${API}/opportunities/list-views/:id` },
    { method: 'POST', route: `${API}/opportunities`, payload: { title: 'Off', organizationId: ID, currency: 'PLN' } },
    { method: 'GET', route: `${API}/opportunities/:id` },
    { method: 'PATCH', route: `${API}/opportunities/:id`, payload: { title: 'Off' } },
    { method: 'DELETE', route: `${API}/opportunities/:id` },
    { method: 'POST', route: `${API}/opportunities/:id/transition`, payload: { to: 'qualified' } },
    { method: 'POST', route: `${API}/opportunities/:id/assign`, payload: { adminUserId: null } },
    { method: 'GET', route: `${API}/opportunities/:id/history` },
    { method: 'GET', route: `${API}/opportunities/:id/attachments` },
    { method: 'POST', route: `${API}/opportunities/:id/attachments`, payload: { assetId: CHILD } },
    { method: 'DELETE', route: `${API}/opportunities/:id/attachments/:attachmentId` },
    { method: 'POST', route: `${API}/opportunities/:id/attachments/upload` },
    { method: 'GET', route: `${API}/opportunities/:id/comments` },
    { method: 'POST', route: `${API}/opportunities/:id/comments`, payload: { kind: 'note', body: 'Off' } },
    { method: 'PATCH', route: `${API}/opportunities/:id/comments/:commentId`, payload: { body: 'Off' } },
    { method: 'DELETE', route: `${API}/opportunities/:id/comments/:commentId` },
    { method: 'POST', route: `${API}/opportunities/:id/messages/read`, payload: { throughMessageId: CHILD } },
    { method: 'PUT', route: `${API}/opportunities/:id/tags`, payload: { tagIds: [] } },
    { method: 'GET', route: `${API}/tags` },
    { method: 'POST', route: `${API}/tags`, payload: { name: 'Off' } },
    { method: 'PATCH', route: `${API}/tags/:id`, payload: { name: 'Off' } },
    { method: 'DELETE', route: `${API}/tags/:id` },
    { method: 'POST', route: `${API}/opportunities/:id/links`, payload: { documentKind: 'order', documentId: CHILD } },
    { method: 'PATCH', route: `${API}/opportunities/:id/links/:linkId`, payload: { syncStatus: false } },
    { method: 'DELETE', route: `${API}/opportunities/:id/links/:linkId` },
    { method: 'POST', route: `${API}/opportunities/:id/propagations/:propagationId/retry` },
    { method: 'POST', route: `${API}/opportunities/:id/propagations/:propagationId/dismiss` },
    { method: 'GET', route: `${API}/documents/:documentKind/:documentId/opportunity` },
    // Events on an Opportunity and the Calendar (User Stories 21 and 22).
    { method: 'GET', route: `${API}/opportunities/:id/events` },
    {
      method: 'POST',
      route: `${API}/opportunities/:id/events`,
      payload: {
        name: 'Off',
        allDay: false,
        startsAt: '2031-06-10T08:00:00.000Z',
        endsAt: '2031-06-10T09:00:00.000Z',
        timeZone: 'UTC',
      },
    },
    { method: 'PATCH', route: `${API}/opportunities/:id/events/:eventId`, payload: { name: 'Off' } },
    { method: 'DELETE', route: `${API}/opportunities/:id/events/:eventId` },
    { method: 'GET', route: `${API}/calendar/events` },
  ];

  const ROUTES: OffStateProbe[] = REGISTERED.map(({ method, route, payload }) => ({
    method,
    url: route
      .replace(':id', ID)
      .replace(':linkId', CHILD)
      .replace(':commentId', CHILD)
      .replace(':attachmentId', CHILD)
      .replace(':eventId', CHILD)
      .replace(':propagationId', CHILD)
      .replace(':code', 'new')
      .replace(':documentKind', 'order')
      .replace(':documentId', CHILD),
    cookies: admin,
    ...(payload === undefined ? {} : { payload }),
  }));

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers while on — the positive control', async () => {
    const response = await h.app.inject({ method: 'GET', url: WORKFLOW_URL, cookies: admin });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as { data: { statuses: Array<{ code: string }> } };
    expect(body.data.statuses.map((status) => status.code)).toContain('new');
  });

  it('is absent from every surface while off, and restored after', async () => {
    await expectModuleAbsent(h, 'crm', {
      routes: ROUTES,
      adminPresence: { cookies: admin },
      settingWrite: {
        code: 'crm.auto_create_from_orders',
        value: true,
        cookies: admin,
      },
    });
  });

  /** The command-palette entries the server advertises for this module, in id order. */
  const paletteActionIds = async (): Promise<string[]> => {
    const response = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/admin-actions?language=en',
      cookies: admin,
    });
    expect(response.statusCode, 'the palette registry must answer').toBe(200);
    const body = response.json() as { data: { data: { actionId: string; moduleId: string }[] } };
    return body.data.data
      .filter((action) => action.moduleId === 'crm')
      .map((action) => action.actionId)
      .sort();
  };

  it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
    'advertises its palette actions while on and none while %s',
    async (axis) => {
      // The palette's Actions group is resolved by the server, from the
      // manifests, against the effective enabled-set — no admin-side test can
      // see it. Positive control first: a registry answering nothing to anybody
      // would otherwise pass.
      // `open-crm-tags` and `open-crm-workflow` arrived with issue #516.
      const declared = [
        'new-opportunity',
        'open-crm-analytics',
        'open-crm-calendar',
        'open-crm-tags',
        'open-crm-workflow',
        'open-opportunities',
        'open-opportunity-board',
        // `specs/224-crm-stalled-opportunities/` T030.
        'open-stalled-opportunities',
      ];
      expect(await paletteActionIds()).toEqual(declared);
      await withModuleOff('crm', axis, async () => {
        expect(await paletteActionIds()).toEqual([]);
      });
      expect(await paletteActionIds()).toEqual(declared);
    },
  );

  it('answers again once restored', async () => {
    const response = await h.app.inject({ method: 'GET', url: WORKFLOW_URL, cookies: admin });
    expect(response.statusCode, response.body).toBe(200);
    const list = await h.app.inject({ method: 'GET', url: `${API}/opportunities`, cookies: admin });
    expect(list.statusCode, list.body).toBe(200);
  });

  describe('the reverse-mapping subscriber (order.status_changed.v1)', () => {
    const statusOf = async (opportunityId: string) =>
      (await h.em().findOneOrFail(CrmOpportunity, { id: opportunityId }, { filters: false })).statusCode;

    const linkedPair = async () => {
      const opportunity = await createCrmOpportunity(h);
      const order = await seedCrmOrder(h.em());
      expect((await linkCrmOrder(h, opportunity.id, order.id)).statusCode).toBe(201);
      return { opportunityId: opportunity.id, orderId: order.id };
    };

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      const mapped = await setCrmMappings(h, [
        { direction: 'order_to_opportunity', orderStatusCode: 'paid', opportunityStatusCode: 'qualified' },
      ]);
      expect(mapped.statusCode, mapped.body).toBe(200);
    });

    afterAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
    });

    it('moves the Opportunity while on — the positive control', async () => {
      const { opportunityId, orderId } = await linkedPair();
      await changeOrderStatusAsOperator(h, orderId, 'paid');
      expect(await statusOf(opportunityId)).toBe('qualified');
    });

    it('moves nothing and records nothing while deactivated, and moves again once reactivated', async () => {
      const whileOff = await linkedPair();
      await withModuleOff('crm', 'deactivated', async () => {
        await changeOrderStatusAsOperator(h, whileOff.orderId, 'paid');
        expect(await statusOf(whileOff.opportunityId)).toBe('new');
        expect(
          await h.em().count(CrmStatusPropagation, { opportunityId: whileOff.opportunityId }, { filters: false }),
        ).toBe(0);
      });
      // Nothing is replayed: the change made while off stays unanswered.
      expect(await statusOf(whileOff.opportunityId)).toBe('new');

      const after = await linkedPair();
      await changeOrderStatusAsOperator(h, after.orderId, 'paid');
      expect(await statusOf(after.opportunityId)).toBe('qualified');
    });

    it('moves nothing while platform-unavailable', async () => {
      const pair = await linkedPair();
      await withModuleOff('crm', 'platform-unavailable', async () => {
        await changeOrderStatusAsOperator(h, pair.orderId, 'paid');
        expect(await statusOf(pair.opportunityId)).toBe('new');
      });
    });
  });

  describe('the reminder sweep’s tick (User Story 21)', () => {
    // The consumer of `crm-event-reminders` is attached through `ctx.worker`,
    // which is what stops it with the module — and which this harness cannot
    // show: it composes with no queue connection, so no consumer is built
    // (`check:subscribe-seam` holds the `Worker` to that seam statically, and
    // `event-reminder-worker.test.ts` holds the function that builds it).
    //
    // What is driven here is the other half of the gate — the work's own: the
    // function the consumer runs on every tick, exactly as the module composed
    // it, which decides the module's presence before it reads a single row. A
    // tick already in hand when the module is switched off reminds nobody.
    const tick = () =>
      enterSystemScope('test: crm event reminder tick', () =>
        (h.container.resolve('crmEventReminderTick') as () => Promise<void>)(),
      );
    const remindersAbout = (opportunityId: string) =>
      h.em().count(
        AdminNotification,
        { subjectId: opportunityId, kind: 'crm.opportunity.event_reminder' },
        { filters: false },
      );
    /** An Opportunity assigned to the administrator, with an Event whose reminder was due a minute ago. */
    const dueReminder = async () => {
      const opportunity = await createCrmOpportunity(h, { assignedAdminUserId: TEST_ADMIN_ID });
      const now = Date.now();
      const eventId = await seedCrmEventRow(h.em(), opportunity.id, {
        startsAt: new Date(now + 3_600_000),
        endsAt: new Date(now + 7_200_000),
        remindAt: new Date(now - 60_000),
        createdByAdminUserId: TEST_ADMIN_ID,
      });
      return { opportunityId: opportunity.id, eventId };
    };

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
    });

    it('delivers a due reminder while on — the positive control', async () => {
      const { opportunityId, eventId } = await dueReminder();
      await tick();
      expect(await remindersAbout(opportunityId)).toBe(1);
      expect((await crmEventReminderRow(h.em(), eventId))?.handledAt).not.toBeNull();
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'delivers nothing and consumes nothing while %s, and delivers once after the module is back',
      async (axis) => {
        const { opportunityId, eventId } = await dueReminder();
        await withModuleOff('crm', axis, async () => {
          await tick();
          await tick();
          expect(await remindersAbout(opportunityId)).toBe(0);
          // Held, not consumed: the row still says there is a reminder to do.
          expect(await crmEventReminderRow(h.em(), eventId)).toMatchObject({ handledAt: null, outcome: null });
        });

        await tick();
        await tick();
        expect(await remindersAbout(opportunityId)).toBe(1);
        expect((await crmEventReminderRow(h.em(), eventId))?.outcome).toMatch(/^bell/);
      },
    );
  });

  describe('the stall job\'s tick (`specs/224-crm-stalled-opportunities/` T030)', () => {
    // As the reminder tick above: the consumer of `crm-opportunity-stalls` is attached through
    // `ctx.worker`, which this harness cannot show; what is driven is the function it runs on
    // every tick, which decides the module's presence before it reads a row.
    const tick = () =>
      enterSystemScope('test: crm stall tick', () =>
        (h.container.resolve('crmOpportunityStallTick') as () => Promise<void>)(),
      );
    const factsOf = (opportunityId: string) =>
      h
        .em()
        .getConnection()
        .execute<Array<{ origin: string; alert_state: string }>>(
          `select "origin", "alert_state" from "crm_opportunity_stalls" where "opportunity_id" = ?`,
          [opportunityId],
        );
    /** An Opportunity assigned to the administrator, in `qualified` (threshold 7) since `daysAgo` days. */
    const stalledFor = async (daysAgo: number) => {
      const opportunity = await createCrmOpportunity(h, { assignedAdminUserId: TEST_ADMIN_ID });
      const moved = await transitionCrmOpportunity(h, opportunity.id, 'qualified');
      expect(moved.statusCode, moved.body).toBe(200);
      const connection = h.em().getConnection();
      await connection.execute(
        `update "crm_opportunity_status_history" set "changed_at" = ? where "opportunity_id" = ? and "to_status_code" = 'qualified'`,
        [new Date(Date.now() - daysAgo * 86_400_000), opportunity.id],
      );
      await connection.execute(
        `update "crm_opportunity_status_history" set "changed_at" = ? where "opportunity_id" = ? and "to_status_code" <> 'qualified'`,
        [new Date(Date.now() - daysAgo * 86_400_000 - 3_600_000), opportunity.id],
      );
      return opportunity.id;
    };

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      await h
        .em()
        .getConnection()
        .execute(
          `update "crm_opportunity_statuses" set "stall_threshold_days" = 7, "stall_threshold_set_at" = '2000-01-01T00:00:00Z' where "code" = 'qualified'`,
        );
    });
    afterAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
    });

    it('records and announces a stall while on — the positive control', async () => {
      const id = await stalledFor(7.05);
      await tick();
      expect(await factsOf(id)).toMatchObject([{ origin: 'crossed', alert_state: 'bell' }]);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'records nothing while %s; back on, a crossing within 24 hours is told and an older one recorded silently',
      async (axis) => {
        const recent = await stalledFor(7.05);
        const old = await stalledFor(9);
        await withModuleOff('crm', axis, async () => {
          await tick();
          expect(await factsOf(recent)).toEqual([]);
          expect(await factsOf(old)).toEqual([]);
        });
        // The threshold survived the switch.
        const [status] = await h
          .em()
          .getConnection()
          .execute<Array<{ stall_threshold_days: number }>>(
            `select "stall_threshold_days" from "crm_opportunity_statuses" where "code" = 'qualified'`,
          );
        expect(status?.stall_threshold_days).toBe(7);
        await tick();
        expect(await factsOf(recent)).toMatchObject([{ origin: 'crossed', alert_state: 'bell' }]);
        expect(await factsOf(old)).toMatchObject([{ origin: 'late', alert_state: 'silent' }]);
      },
    );
  });

  describe('operator-defined fields (User Story 15)', () => {
    const detail = async (id: string) => {
      const response = await h.app.inject({ method: 'GET', url: `${API}/opportunities/${id}`, cookies: admin });
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { data: { customFieldValues: Record<string, unknown> } }).data;
    };
    const definitions = async () => {
      const response = await h.app.inject({
        method: 'GET',
        url: '/api/v1/admin/custom-fields/definitions?entityType=opportunity',
        cookies: admin,
      });
      expect(response.statusCode, response.body).toBe(200);
      return (response.json() as { data: Array<{ id: string; key: string; updatedAt: string }> }).data;
    };

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      await removeCrmCustomFields(h);
    });

    afterAll(async () => {
      await removeCrmCustomFields(h);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'keeps the definitions and the stored values across an off → on cycle (%s)',
      async (axis) => {
        await removeCrmCustomFields(h);
        await defineCrmCustomField(h, { key: 'lead_source', valueType: 'select', options: ['referral'] });
        const opportunity = await createCrmOpportunity(h, { customFieldValues: { lead_source: 'referral' } });
        // Positive control: the value is there to be lost.
        expect((await detail(opportunity.id)).customFieldValues).toEqual({ lead_source: 'referral' });
        const before = await definitions();
        expect(before.map((definition) => definition.key)).toEqual(['lead_source']);

        await withModuleOff('crm', axis, async () => {
          const offered = await h.app.inject({
            method: 'GET',
            url: '/api/v1/admin/custom-fields/entity-types',
            cookies: admin,
          });
          expect(offered.statusCode, offered.body).toBe(200);
          expect(
            (offered.json() as { data: Array<{ entityType: string }> }).data.map((row) => row.entityType),
          ).not.toContain('opportunity');
          const read = await h.app.inject({ method: 'GET', url: `${API}/opportunities/${opportunity.id}`, cookies: admin });
          expect(read.statusCode).toBe(503);
        });

        expect(await definitions()).toEqual(before);
        expect((await detail(opportunity.id)).customFieldValues).toEqual({ lead_source: 'referral' });
      },
    );
  });

  describe('the value subscribers (order.status_changed.v1, rfq.*, order.created.v1)', () => {
    const storedValue = async (opportunityId: string) =>
      (await h.em().findOneOrFail(CrmOpportunity, { id: opportunityId }, { filters: false })).computedValue;

    const linksOf = async (opportunityId: string) =>
      h.em().count(CrmOpportunityLink, { opportunityId }, { filters: false });

    const computedWithOrder = async () => {
      const opportunity = await createCrmOpportunity(h, { valueMode: 'computed' });
      const order = await seedCrmOrder(h.em());
      expect((await linkCrmOrder(h, opportunity.id, order.id)).statusCode).toBe(201);
      return { opportunityId: opportunity.id, orderId: order.id };
    };

    const computedWithQuoteRequest = async () => {
      const opportunity = await createCrmOpportunity(h, { valueMode: 'computed' });
      const rfq = await submitCrmQuoteRequest(h);
      expect((await linkCrmQuoteRequest(h, opportunity.id, rfq.id)).statusCode).toBe(201);
      return { opportunityId: opportunity.id, rfq };
    };

    const cancelQuoteRequest = (rfq: { id: string; version: number }) =>
      whenCrmEventSettled(h, 'rfq.canceled.v1', (payload) => payload['rfqId'] === rfq.id, async () => {
        const response = await h.app.inject({
          method: 'POST',
          url: `/api/v1/admin/quote-requests/${rfq.id}/cancel`,
          cookies: admin,
          headers: { 'if-match': `"${rfq.version}"` },
          payload: { reason: 'Off-state probe' },
        });
        expect(response.statusCode, response.body).toBe(200);
      });

    const announceOrder = (orderId: string) =>
      whenCrmEventSettled(h, 'order.created.v1', (payload) => payload['orderId'] === orderId, async () => {
        h.eventBus.emit('order.created.v1' as never, {
          eventId: randomUUID(),
          occurredAt: new Date().toISOString(),
          orderId,
          organizationId: TEST_ORGANIZATION_ID,
        } as never);
      });

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      const configured = await setCrmCountingStatuses(h, { order: ['paid'], quoteRequest: ['Pending'] });
      expect(configured.statusCode, configured.body).toBe(202);
    });

    afterAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
    });

    it('recalculate while on — the positive controls', async () => {
      const withOrder = await computedWithOrder();
      await changeOrderStatusAsOperator(h, withOrder.orderId, 'paid');
      expect(await storedValue(withOrder.opportunityId)).toBe('123.00');

      const withQuote = await computedWithQuoteRequest();
      expect(await storedValue(withQuote.opportunityId)).toBe('84.00');
      await cancelQuoteRequest(withQuote.rfq);
      expect(await storedValue(withQuote.opportunityId)).toBe('0.00');

      const conversion = await computedWithQuoteRequest();
      const placed = await seedCrmOrder(h.em(), { sourceQuoteRequestId: conversion.rfq.id });
      await announceOrder(placed.id);
      expect(await linksOf(conversion.opportunityId)).toBe(2);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'recalculate nothing and link nothing while %s, and nothing is replayed afterwards',
      async (axis) => {
        const withOrder = await computedWithOrder();
        const withQuote = await computedWithQuoteRequest();
        const conversion = await computedWithQuoteRequest();
        const placed = await seedCrmOrder(h.em(), { sourceQuoteRequestId: conversion.rfq.id });

        await withModuleOff('crm', axis, async () => {
          await changeOrderStatusAsOperator(h, withOrder.orderId, 'paid');
          expect(await storedValue(withOrder.opportunityId)).toBe('0.00');
          await cancelQuoteRequest(withQuote.rfq);
          expect(await storedValue(withQuote.opportunityId)).toBe('84.00');
          await announceOrder(placed.id);
          expect(await linksOf(conversion.opportunityId)).toBe(1);
        });

        expect(await storedValue(withOrder.opportunityId)).toBe('0.00');
        expect(await storedValue(withQuote.opportunityId)).toBe('84.00');
        expect(await linksOf(conversion.opportunityId)).toBe(1);
      },
    );
  });

  describe('automatic creation (order.created.v1, rfq.created.v1) and its two settings', () => {
    const SETTINGS = [
      CRM_SETTING_CODES.AUTO_CREATE_FROM_ORDERS,
      CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS,
    ] as const;

    const opportunityCount = () => h.em().count(CrmOpportunity, {}, { filters: false });

    const placeOrder = () => whenCrmEventSettled(h, 'order.created.v1', () => true, () => placeCrmOrder(h));

    const submitQuoteRequest = () =>
      whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h));

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      await topUpStock(h.em(), [SEED_PRODUCT_101_ID], 10_000);
      for (const code of SETTINGS) await setCrmSetting(h, code, true);
    });

    afterAll(async () => {
      for (const code of SETTINGS) await setCrmSetting(h, code, false);
      await restoreDefaultCrmWorkflow(h.em());
    });

    it('creates an Opportunity per placed document while on — the positive control', async () => {
      const before = await opportunityCount();
      await placeOrder();
      await submitQuoteRequest();
      expect(await opportunityCount()).toBe(before + 2);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'creates nothing while %s with both settings on, and nothing retroactively afterwards',
      async (axis) => {
        const before = await opportunityCount();
        let orderId = '';
        await withModuleOff('crm', axis, async () => {
          orderId = (await placeOrder()).id;
          await submitQuoteRequest();
          expect(await opportunityCount()).toBe(before);
        });
        // Back on: the documents placed meanwhile stay without an Opportunity.
        expect(await opportunityCount()).toBe(before);
        expect(
          await h.em().count(CrmOpportunityLink, { documentKind: 'order', documentId: orderId }, { filters: false }),
        ).toBe(0);
        // And the next one placed gets its own again.
        await placeOrder();
        expect(await opportunityCount()).toBe(before + 1);
      },
    );

    it.each(SETTINGS)('%s is writable while on and refused while off', async (code) => {
      // The positive control, with the body the Settings screen sends: a
      // malformed write is refused in every state and would prove nothing.
      const whileOn = await writeCrmSetting(h, code, true);
      expect(whileOn.statusCode, whileOn.body).toBe(200);
      for (const axis of ['deactivated', 'platform-unavailable'] as const) {
        await withModuleOff('crm', axis, async () => {
          const refused = await writeCrmSetting(h, code, false);
          // By name: a body the schema refuses is a 400 as well.
          expect(refused.statusCode, `${axis}: ${refused.body}`).toBe(400);
          expect(refused.json().error.code, `${axis}: ${refused.body}`).toBe('MODULE_SETTING_READ_ONLY');
        });
      }
      // Nothing was written through the refused calls.
      const after = await writeCrmSetting(h, code, true);
      expect(after.statusCode, after.body).toBe(200);
    });
  });

  describe('documents created from an Opportunity (order.created.v1 and rfq.created_by_admin.v1 with an origin)', () => {
    /** `POST /api/v1/admin/orders`, as the create-order screen sends it. */
    const createOrder = (origin?: { type: string; id: string }) =>
      whenCrmEventSettled(h, 'order.created.v1', () => true, async () => {
        const events: Array<Record<string, unknown>> = [];
        const off = h.eventBus.on('order.created.v1' as never, (payload: unknown) => {
          events.push(payload as Record<string, unknown>);
        });
        try {
          const response = await h.app.inject({
            method: 'POST',
            url: '/api/v1/admin/orders',
            cookies: admin,
            payload: {
              customerAccountId: TEST_CUSTOMER_ID,
              salesChannelId: await systemDefaultSalesChannelId(h.em()),
              items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
              deliveryMethodId: SEED_DELIVERY_METHOD_ID,
              paymentMethodId: SEED_PAYMENT_METHOD_ID,
              deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
              billingAddressId: SEED_ADDRESS_BILLING_ID,
              ...(origin ? { origin } : {}),
            },
          });
          expect(response.statusCode, response.body).toBe(201);
          const data = (response.json() as { data: Record<string, unknown> & { id: string } }).data;
          return { data, events };
        } finally {
          off();
        }
      });

    /** `POST /api/v1/admin/quote-requests`, as the create screen sends it. */
    const createQuoteRequest = (origin?: { type: string; id: string }) =>
      whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
        const events: Array<Record<string, unknown>> = [];
        const off = h.eventBus.on('rfq.created_by_admin.v1' as never, (payload: unknown) => {
          events.push(payload as Record<string, unknown>);
        });
        try {
          const response = await h.app.inject({
            method: 'POST',
            url: '/api/v1/admin/quote-requests',
            cookies: admin,
            payload: {
              organizationId: TEST_ORGANIZATION_ID,
              customerAccountId: TEST_CUSTOMER_ID,
              items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }],
              ...(origin ? { origin } : {}),
            },
          });
          expect(response.statusCode, response.body).toBe(201);
          const data = (response.json() as { data: Record<string, unknown> & { id: string } }).data;
          await new Promise((resolve) => setImmediate(resolve));
          return { data, events };
        } finally {
          off();
        }
      });

    const linksOf = (documentId: string) =>
      h.em().count(CrmOpportunityLink, { documentId }, { filters: false });
    const opportunityCount = () => h.em().count(CrmOpportunity, {}, { filters: false });

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      await topUpStock(h.em(), [SEED_PRODUCT_101_ID], 10_000);
    });

    it('links the Order while on — the positive control', async () => {
      const opportunity = await createCrmOpportunity(h);
      const { data } = await createOrder({ type: 'crm_opportunity', id: opportunity.id });
      expect(
        await h.em().count(
          CrmOpportunityLink,
          { opportunityId: opportunity.id, documentKind: 'order', documentId: data.id },
          { filters: false },
        ),
      ).toBe(1);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'while %s `orders` accepts the origin, answers and announces as it does without CRM, and nothing is linked — then or afterwards',
      async (axis) => {
        const opportunity = await createCrmOpportunity(h);
        const origin = { type: 'crm_opportunity', id: opportunity.id };
        const plain = await createOrder();
        const before = await opportunityCount();
        let orderId = '';
        await withModuleOff('crm', axis, async () => {
          const created = await createOrder(origin);
          orderId = created.data.id;
          // The response is the one an Order without an origin gets.
          expect(Object.keys(created.data).sort()).toEqual(Object.keys(plain.data).sort());
          expect(created.data).not.toHaveProperty('origin');
          // The event is `orders`' own, whoever listens: the origin is echoed.
          expect(created.events).toEqual([
            expect.objectContaining({ orderId, organizationId: TEST_ORGANIZATION_ID, origin }),
          ]);
          expect(await linksOf(orderId)).toBe(0);
          expect(await opportunityCount()).toBe(before);
        });
        // Back on: an Order created meanwhile is not linked retroactively.
        expect(await linksOf(orderId)).toBe(0);
        expect(await opportunityCount()).toBe(before);
      },
    );

    it('links the Quote Request while on — the positive control', async () => {
      const opportunity = await createCrmOpportunity(h);
      const { data } = await createQuoteRequest({ type: 'crm_opportunity', id: opportunity.id });
      expect(
        await h.em().count(
          CrmOpportunityLink,
          { opportunityId: opportunity.id, documentKind: 'quote_request', documentId: data.id },
          { filters: false },
        ),
      ).toBe(1);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'while %s `quote_requests` accepts the origin, answers and announces as it does without CRM, and nothing is linked — then or afterwards',
      async (axis) => {
        const opportunity = await createCrmOpportunity(h);
        const origin = { type: 'crm_opportunity', id: opportunity.id };
        const plain = await createQuoteRequest();
        // With both automatic-creation settings on, to show that nothing creates either.
        await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, true);
        const before = await opportunityCount();
        let quoteRequestId = '';
        try {
          await withModuleOff('crm', axis, async () => {
            const created = await createQuoteRequest(origin);
            quoteRequestId = created.data.id;
            expect(Object.keys(created.data).sort()).toEqual(Object.keys(plain.data).sort());
            expect(created.data).not.toHaveProperty('origin');
            expect(created.events).toEqual([
              expect.objectContaining({ rfqId: quoteRequestId, organizationId: TEST_ORGANIZATION_ID, origin }),
            ]);
            expect(await linksOf(quoteRequestId)).toBe(0);
            expect(await opportunityCount()).toBe(before);
          });
          expect(await linksOf(quoteRequestId)).toBe(0);
          expect(await opportunityCount()).toBe(before);
        } finally {
          await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
        }
      },
    );
  });

  /**
   * Feature 162 (`specs/162-custom-fields-value-carry/` T036; FR-005, FR-014, US2-4) —
   * custom-field carry with `crm` off. A Quote Request's value still follows it
   * into the Order placed from it: that pair is `custom_fields`' and `orders`'
   * own. No Sales Opportunity is created or joined, so nothing carries into one,
   * the Order's values are left as placement wrote them, and switching `crm`
   * back on replays nothing. Meanwhile no type offers `opportunity` as a carry
   * target.
   */
  describe('feature 162 — custom-field carry while crm is off', () => {
    const CUSTOM_FIELDS_API = '/api/v1/admin/custom-fields';
    const RUN = randomUUID().slice(0, 8);
    const KEY = `cfc_${RUN}_crm_off`;
    const SETTINGS = [
      CRM_SETTING_CODES.AUTO_CREATE_FROM_ORDERS,
      CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS,
    ] as const;
    const stored = new Map<string, unknown>();
    const created: string[] = [];

    const define = async (entityType: string, carryTo: string[]) => {
      const response = await h.app.inject({
        method: 'POST',
        url: `${CUSTOM_FIELDS_API}/definitions`,
        cookies: admin,
        payload: {
          entityType,
          key: KEY,
          label: {},
          labelDefault: KEY,
          valueType: 'text',
          required: false,
          sortOrder: 0,
          config: {},
          options: [],
          audience: 'internal',
          carryTo,
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      created.push((response.json() as { data: { id: string } }).data.id);
    };

    const valuesOf = async (table: 'orders' | 'crm_opportunities', id: string): Promise<Record<string, unknown>> => {
      const rows = (await h
        .em()
        .getConnection()
        .execute(`select custom_field_values from "${table}" where id = ?`, [id])) as Array<{
        custom_field_values: Record<string, unknown> | null;
      }>;
      expect(rows).toHaveLength(1);
      return rows[0]!.custom_field_values ?? {};
    };

    const opportunityLinkOf = (orderId: string) =>
      h.em().findOne(CrmOpportunityLink, { documentKind: 'order', documentId: orderId }, { filters: false });

    const carryTargets = async (): Promise<Map<string, string[]>> => {
      const response = await h.app.inject({ method: 'GET', url: `${CUSTOM_FIELDS_API}/entity-types`, cookies: admin });
      expect(response.statusCode, response.body).toBe(200);
      const rows = (response.json() as { data: Array<{ entityType: string; carryTargets: string[] }> }).data;
      return new Map(rows.map((row) => [row.entityType, row.carryTargets]));
    };

    /** An accepted Quote Request holding `value` under the key, converted into the basket and placed. */
    const placeFromQuote = async (value: string) => {
      await h
        .em()
        .getConnection()
        .execute(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [
          TEST_CUSTOMER_ID,
        ]);
      const rfq = await acceptedQuoteRequest(h, { quantity: 2, agreedUnitPrice: 11.25 });
      await h
        .em()
        .getConnection()
        .execute(`update "quote_requests" set custom_field_values = ?::jsonb where id = ?`, [
          JSON.stringify({ [KEY]: value }),
          rfq.id,
        ]);
      await convertQuoteRequestToCart(h, rfq.id);
      return whenCrmEventSettled(h, 'order.created.v1', () => true, () => checkOutBasket(h));
    };

    beforeAll(async () => {
      for (const code of SETTINGS) {
        // The value in force, read and kept to write back (standing rule 7).
        const rows = (await h
          .em()
          .getConnection()
          .execute(`select coalesce(global_value, default_value) as value from "settings" where code = ?`, [
            code,
          ])) as Array<{ value: unknown }>;
        const row = rows[0];
        if (!row) throw new Error(`The setting ${code} is not registered.`);
        stored.set(code, row.value);
      }
      await restoreDefaultCrmWorkflow(h.em());
      await topUpStock(h.em(), [SEED_PRODUCT_101_ID], 10_000);
      // An Opportunity per placed Order; none for the request, which the Order would otherwise join.
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_ORDERS, true);
      await setCrmSetting(h, CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS, false);
      // Targets first: a carry option is refused towards a field that does not exist.
      await define('opportunity', []);
      await define('order', ['opportunity']);
      await define('quote_request', ['order', 'opportunity']);
    });

    afterAll(async () => {
      for (const code of SETTINGS) await setCrmSetting(h, code, stored.get(code));
      for (const id of [...created].reverse()) {
        await h.app.inject({ method: 'DELETE', url: `${CUSTOM_FIELDS_API}/definitions/${id}`, cookies: admin });
      }
    });

    it('carries the value into the Order and on into its Opportunity while on — the positive control', async () => {
      const value = `on_${RUN}`;
      const order = await placeFromQuote(value);
      expect((await valuesOf('orders', order.id))[KEY]).toBe(value);
      const link = await opportunityLinkOf(order.id);
      expect(link).not.toBeNull();
      expect((await valuesOf('crm_opportunities', link!.opportunityId))[KEY]).toBe(value);
      const targets = await carryTargets();
      expect(targets.get('order')).toContain('opportunity');
      expect(targets.get('quote_request')).toContain('opportunity');
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'while %s the request still carries into the Order, no Opportunity is created or joined, and nothing is replayed once back on',
      async (axis) => {
        const value = `off_${axis}_${RUN}`;
        let orderId = '';
        let during: Record<string, unknown> = {};
        await withModuleOff('crm', axis, async () => {
          orderId = (await placeFromQuote(value)).id;
          during = await valuesOf('orders', orderId);
          expect(during[KEY]).toBe(value);
          expect(await opportunityLinkOf(orderId)).toBeNull();
          const targets = await carryTargets();
          expect(targets.has('opportunity')).toBe(false);
          expect([...targets.values()].flat()).not.toContain('opportunity');
        });
        // Back on: the Order placed meanwhile gets no Opportunity, and its values stay as placement wrote them.
        await crmPlacedDocumentsHandled(h);
        expect(await opportunityLinkOf(orderId)).toBeNull();
        expect(await valuesOf('orders', orderId)).toEqual(during);
        expect((await carryTargets()).get('order')).toContain('opportunity');
      },
    );
  });

  // `specs/209-quote-led-crm/` T074 (FR-004, US5 2) — quote-led mode switched on has no effect
  // while CRM is off: no opportunity, no pairing, and nothing made afterwards for the quotes
  // created meanwhile — neither by the events, which are gone, nor by the sweep's next tick.
  describe('quote-led mode on while crm is off (FR-004)', () => {
    const sql = <T>(statement: string, params: unknown[] = []) =>
      h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
    const opportunityCount = () => h.em().count(CrmOpportunity, {}, { filters: false });
    const pairingOf = async (quoteRequestId: string) =>
      (
        await sql<{ state: string }>(`select "state" from "crm_quote_opportunities" where "quote_request_id" = ?`, [
          quoteRequestId,
        ])
      )[0]?.state;
    const submitQuoteRequest = async () =>
      (await whenCrmEventSettled(h, 'rfq.created.v1', () => true, () => submitCrmQuoteRequest(h))).id;
    const adminQuoteRequest = () =>
      whenCrmEventSettled(h, 'rfq.created_by_admin.v1', () => true, async () => {
        const res = await h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/quote-requests',
          cookies: admin,
          payload: {
            organizationId: TEST_ORGANIZATION_ID,
            customerAccountId: TEST_CUSTOMER_ID,
            items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
          },
        });
        expect(res.statusCode, res.body).toBe(201);
        return (res.json() as { data: { id: string } }).data.id;
      });
    const sweepTick = () => (h.container.resolve('crmQuoteLedSweepTick') as () => Promise<void>)();

    beforeAll(async () => {
      await restoreDefaultCrmWorkflow(h.em());
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    });

    afterAll(async () => {
      await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
      await restoreDefaultCrmWorkflow(h.em());
    });

    it('pairs each new quote with an opportunity while crm is on — the positive control', async () => {
      const before = await opportunityCount();
      const submitted = await submitQuoteRequest();
      const drafted = await adminQuoteRequest();
      expect(await pairingOf(submitted)).toBe('created');
      expect(await pairingOf(drafted)).toBe('created');
      expect(await opportunityCount()).toBe(before + 2);
    });

    it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
      'creates and pairs nothing while %s, and nothing retroactively once crm is back',
      async (axis) => {
        const before = await opportunityCount();
        const during: string[] = [];
        await withModuleOff('crm', axis, async () => {
          during.push(await submitQuoteRequest(), await adminQuoteRequest());
          expect(await opportunityCount()).toBe(before);
          // The quote page asks the pairing route first; it is CRM's, so it is gone with CRM.
          const pairing = await h.app.inject({
            method: 'GET',
            url: `${API}/quote-requests/${during[0]}/pairing`,
            cookies: admin,
          });
          expect(pairing.statusCode, pairing.body).not.toBe(200);
        });
        // Back on: the sweep's tick runs, and the quotes created meanwhile stay unpaired.
        await sweepTick();
        await crmPlacedDocumentsHandled(h);
        expect(await opportunityCount()).toBe(before);
        for (const id of during) {
          expect(await pairingOf(id), `quote ${id} was paired afterwards`).toBeUndefined();
          expect(await h.em().count(CrmOpportunityLink, { documentId: id }, { filters: false })).toBe(0);
        }
        // And the next quote is paired again.
        expect(await pairingOf(await submitQuoteRequest())).toBe('created');
      },
    );
  });

  it('probes every route the module registers — one left off the list is one nobody proved absent', () => {
    // The other direction of the control below, read off the composed
    // application rather than off this file: the stories were built on
    // separate branches, each adding routes, and a route that joined the module
    // without joining `REGISTERED` would simply never be asked about.
    const owned: string[] = [];
    const stack: string[] = [];
    for (const line of h.app.printRoutes({ commonPrefix: false }).split('\n')) {
      const match = /^([│ ]*)[├└]── (\S+)(?: \(([A-Z, ]+)\))?$/.exec(line);
      if (!match) continue;
      const depth = (match[1] ?? '').length / 4;
      stack.length = depth;
      stack.push(match[2] ?? '');
      const route = stack.join('');
      if (!route.startsWith(`${API}/`)) continue;
      for (const method of (match[3] ?? '').split(', ')) {
        if (method !== '' && method !== 'HEAD') owned.push(`${method} ${route}`);
      }
    }
    expect(owned.length, 'the route listing was not understood').toBeGreaterThan(40);
    expect(owned.sort()).toEqual(REGISTERED.map(({ method, route }) => `${method} ${route}`).sort());
  });

  it('probes routes that exist — a refused path the module never registered would prove nothing', () => {
    // The positive control for the whole list, without running a single write:
    // every probed method and path is one the composed application routes.
    for (const { method, route } of REGISTERED) {
      expect(h.app.hasRoute({ method, url: route }), `${method} ${route}`).toBe(true);
    }
  });
});
