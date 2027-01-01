import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  PROJECTS_EVENTS,
  ProjectLinkListResponseSchema,
  RecordHistoryPageSchema,
  RFQ_CREATED_BY_ADMIN_EVENT,
  type ProjectDetail,
  type ProjectLink,
  type QuoteRequestCommandPort,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedCrmAdmin, seedCrmOrder, seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { PROJECTS_ADMIN, callProjects, createProject, deleteProjects } from './helpers.js';

/** The origin type `projects` answers (`specs/207-new-quote-entry-points/contracts/entry-points.md` §1), written literally. */
const ORIGIN_TYPE = 'projects_project';

type Cookies = { b2b_session: string };
type Person = { cookies: Cookies; adminUserId: string; undo: () => void };

/**
 * `specs/207-new-quote-entry-points/` User Story 1 — a Quote Request created
 * with a Project as its origin is linked to that Project, through the Projects
 * module's own link Command, as the administrator who created it (FR-006,
 * FR-009), at most once (FR-010) — and an origin that does not hold changes
 * nothing about the create (FR-007, SC-003).
 *
 * Every create goes through the real `POST /api/v1/admin/quote-requests`, and
 * every assertion reads back through the Projects API and the audit trail:
 * nothing here looks at the create reply for a link, because `quote_requests`
 * knows nothing of one.
 */
describe('projects — a quote request created from a project (207 US1)', () => {
  let h: BackendServerHandle;
  let orgB: string;
  let orgOther: string;
  let channelId: string;
  const created: string[] = [];
  const people: Person[] = [];

  async function project(title: string, organizationIds: string[], extra: Record<string, unknown> = {}): Promise<ProjectDetail> {
    const detail = await createProject(h, { title, organizationIds, visibility: 'everyone', ...extra });
    created.push(detail.id);
    return detail;
  }

  /** `POST /api/v1/admin/quote-requests` — the request the create screen sends; the raw response. */
  const postQuoteRequest = (
    origin?: unknown,
    options: { cookies?: Cookies; priced?: boolean; organizationId?: string } = {},
  ) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: options.cookies ?? PROJECTS_ADMIN,
      payload: {
        organizationId: options.organizationId ?? TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [
          options.priced === false
            ? { productId: SEED_PRODUCT_101_ID, quantity: 2 }
            : { productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 30 },
        ],
        ...(origin === undefined ? {} : { origin }),
      },
    });

  async function createQuoteRequest(
    origin?: unknown,
    options: { cookies?: Cookies; priced?: boolean } = {},
  ): Promise<{ id: string; businessId: string; version: number }> {
    const response = await postQuoteRequest(origin, options);
    expect(response.statusCode, response.body).toBe(201);
    return (response.json() as { data: { id: string; businessId: string; version: number } }).data;
  }

  async function links(projectId: string): Promise<ProjectLink[]> {
    const response = await callProjects(h, 'GET', `/${projectId}/links`);
    expect(response.statusCode, response.body).toBe(200);
    return ProjectLinkListResponseSchema.parse(response.json()).data;
  }

  /** The `projects.project.link_add` entries of a Project, oldest first. */
  async function linkAudit(projectId: string) {
    h.em().clear();
    const rows = await h.auditLogService.query({ objectType: 'project', objectId: projectId, action: 'projects.project.link_add' });
    return rows.reverse();
  }

  async function linkHistory(projectId: string) {
    const response = await callProjects(h, 'GET', `/${projectId}/history?limit=100`);
    expect(response.statusCode, response.body).toBe(200);
    return RecordHistoryPageSchema.parse(response.json()).data.filter((entry) => entry.action === 'projects.project.link_add');
  }

  /** The Project a Quote Request is linked to, read from the store: whatever anybody may see. */
  async function linkRowsOf(quoteRequestId: string): Promise<Array<{ project_id: string }>> {
    return (await h
      .em()
      .getConnection()
      .execute(`select "project_id" from "project_links" where "record_kind" = 'quote_request' and "record_id" = ?`, [
        quoteRequestId,
      ])) as Array<{ project_id: string }>;
  }

  /** Every `PROJECTS_EVENTS.RECORD_LINKED` announced while `act` runs. */
  async function recordLinkedDuring<T>(act: () => Promise<T>): Promise<{ result: T; events: Array<Record<string, unknown>> }> {
    const events: Array<Record<string, unknown>> = [];
    const off = h.eventBus.on(PROJECTS_EVENTS.RECORD_LINKED as never, ((payload: Record<string, unknown>) => {
      events.push(payload);
    }) as never);
    try {
      return { result: await act(), events };
    } finally {
      off();
    }
  }

  /**
   * A create reply with what differs between two creates by construction — ids,
   * numbers, versions and timestamps — taken out, so two replies compare equal
   * exactly when the origin changed nothing else.
   */
  function comparable(body: string): unknown {
    const VOLATILE = /^(id|.*Id|businessId|number|reference|version|.*At)$/;
    const strip = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(strip);
      if (value !== null && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([key]) => !VOLATILE.test(key) || key === 'organizationId' || key === 'customerAccountId')
            .map(([key, inner]) => [key, strip(inner)]),
        );
      }
      return value;
    };
    return strip(JSON.parse(body));
  }

  /** The subscriber's service, by its registration name — what a spy on it observes is what the handler ran. */
  const originService = () =>
    h.container.resolve<{ onCreated: (payload: unknown) => Promise<unknown> }>('projectsQuoteRequestOriginLinkService');

  /**
   * Create with and without `origin` as `cookies`; the two replies must be the
   * same, and nothing linked. Unless the service is stubbed (`observe: false`),
   * the subscriber must have asked it once — for the create with an origin
   * only — and been answered `refused`: a case that links nothing for another
   * reason proves nothing.
   */
  async function expectNoLinkAndSameReply(
    origin: unknown,
    projectId: string | null,
    cookies: Cookies = PROJECTS_ADMIN,
    observe = true,
  ) {
    const spy = observe ? vi.spyOn(originService(), 'onCreated') : null;
    try {
      const plain = await postQuoteRequest(undefined, { cookies });
      expect(plain.statusCode, plain.body).toBe(201);
      expect(spy?.mock.calls ?? []).toEqual([]);
      const { result: withOrigin, events } = await recordLinkedDuring(() => postQuoteRequest(origin, { cookies }));
      expect(withOrigin.statusCode, withOrigin.body).toBe(201);
      expect(comparable(withOrigin.body)).toEqual(comparable(plain.body));
      if (spy) {
        expect(spy).toHaveBeenCalledTimes(1);
        expect(await spy.mock.results[0]!.value).toBe('refused');
      }
      await expectNothingLinked(withOrigin, events, projectId);
    } finally {
      spy?.mockRestore();
    }
  }

  async function expectNothingLinked(
    withOrigin: { json: () => unknown },
    events: unknown[],
    projectId: string | null,
  ): Promise<void> {
    const id = (withOrigin.json() as { data: { id: string } }).data.id;
    expect(await linkRowsOf(id)).toEqual([]);
    expect(events).toEqual([]);
    if (projectId !== null) expect(await linkAudit(projectId)).toEqual([]);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    orgB = await seedCrmOrganization(h.em(), 'origin B');
    orgOther = await seedCrmOrganization(h.em(), 'origin other');
  });

  afterAll(async () => {
    for (const person of people) person.undo();
    await h.em().getConnection().execute(`delete from "projects" where "merged_into_project_id" = any(?::uuid[])`, [
      `{${created.join(',')}}`,
    ]);
    await deleteProjects(h, created);
    await teardownBackendServer(h);
  });

  describe('linked (FR-006, FR-009)', () => {
    it('a Project with one Organization: linked once, by the creating administrator, audited with the origin source, one event, one history entry', async () => {
      const single = await project('Origin single', [TEST_ORGANIZATION_ID]);
      const { result: rfq, events } = await recordLinkedDuring(() =>
        createQuoteRequest({ type: ORIGIN_TYPE, id: single.id }),
      );

      const listed = (await links(single.id)).filter((link) => link.kind === 'quote_request');
      expect(listed).toEqual([
        expect.objectContaining({
          recordId: rfq.id,
          available: true,
          number: rfq.businessId,
          linkedBy: expect.objectContaining({ id: TEST_ADMIN_ID }),
        }),
      ]);

      const audit = await linkAudit(single.id);
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'projects.project.link_add',
        objectType: 'project',
        objectId: single.id,
        actorAdminUserId: TEST_ADMIN_ID,
        // Issue #2672 — the origin's code is the entry's own `callerSource`, not a key of the state.
        callerSource: 'quote_request_origin',
        stateAfter: {
          recordKind: 'quote_request',
          recordId: rfq.id,
          organizationId: TEST_ORGANIZATION_ID,
        },
      });
      expect(audit[0]!.stateAfter).not.toHaveProperty('source');
      expect(audit[0]!.stateBefore ?? null).toBeNull();

      expect(events).toEqual([
        expect.objectContaining({ projectId: single.id, recordKind: 'quote_request', recordId: rfq.id }),
      ]);

      const history = await linkHistory(single.id);
      expect(history).toHaveLength(1);
      expect(history[0]!.actor).toMatchObject({ kind: 'admin', id: TEST_ADMIN_ID });
    });

    it('a Project with two Organizations: a Quote Request for the second is linked', async () => {
      const two = await project('Origin two', [orgB, TEST_ORGANIZATION_ID]);
      const rfq = await createQuoteRequest({ type: ORIGIN_TYPE, id: two.id });
      expect((await links(two.id)).map((link) => link.recordId)).toEqual([rfq.id]);
    });

    it('a redelivered event links nothing more (FR-010)', async () => {
      const again = await project('Origin redelivered', [TEST_ORGANIZATION_ID]);
      const rfq = await createQuoteRequest({ type: ORIGIN_TYPE, id: again.id });
      expect(await linkAudit(again.id)).toHaveLength(1);

      // Inside a scope, so the dispatch is awaited: a bare emit is dispatched with `void`.
      const { events } = await recordLinkedDuring(() =>
        h.eventBus.run(async () => {
          h.eventBus.emit(RFQ_CREATED_BY_ADMIN_EVENT as never, {
            eventId: randomUUID(),
            occurredAt: new Date().toISOString(),
            rfqId: rfq.id,
            organizationId: TEST_ORGANIZATION_ID,
            adminUserId: TEST_ADMIN_ID,
            origin: { type: ORIGIN_TYPE, id: again.id },
          } as never);
        }),
      );
      expect(events).toEqual([]);
      expect(await linkRowsOf(rfq.id)).toEqual([{ project_id: again.id }]);
      expect(await linkAudit(again.id)).toHaveLength(1);
    });

    it('create and share, the share refused: the Quote Request is linked all the same', async () => {
      const shared = await project('Origin share refused', [TEST_ORGANIZATION_ID]);
      // A line with no agreed price: the share that follows the create is refused.
      const rfq = await createQuoteRequest({ type: ORIGIN_TYPE, id: shared.id }, { priced: false });
      const share = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/quote-requests/${rfq.id}/share`,
        cookies: PROJECTS_ADMIN,
        headers: { 'if-match': `"${rfq.version}"` },
        payload: {},
      });
      // The refusal that matters, not any 4xx: an unpriced line (FR-026 of the share).
      expect(share.statusCode, share.body).toBe(409);
      expect((share.json() as { error: { code: string } }).error.code).toBe('QUOTE_INCOMPLETE');
      expect((await links(shared.id)).map((link) => link.recordId)).toEqual([rfq.id]);
    });

    it('with crm off, the link is made as with crm on (FR-017)', async () => {
      const crmOff = await project('Origin crm off', [TEST_ORGANIZATION_ID]);
      const rfq = await withModuleOff('crm', 'deactivated', () => createQuoteRequest({ type: ORIGIN_TYPE, id: crmOff.id }));
      expect((await links(crmOff.id)).map((link) => link.recordId)).toEqual([rfq.id]);
      expect(await linkAudit(crmOff.id)).toHaveLength(1);
    });
  });

  describe('not linked, and the create reply is the same as without an origin (FR-007, SC-003)', () => {
    it('the Quote Request’s Organization is not one of the Project’s', async () => {
      const elsewhere = await project('Origin other organization', [orgB]);
      await expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: elsewhere.id }, elsewhere.id);
    });

    it('a Project id that does not exist', async () => {
      await expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: randomUUID() }, null);
    });

    it('the id of a record of another kind (an Order)', async () => {
      const order = await seedCrmOrder(h.em(), { organizationId: TEST_ORGANIZATION_ID });
      await expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: order.id }, null);
    });

    it('an internal Project (no Organization)', async () => {
      const internal = await project('Origin internal', []);
      await expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: internal.id }, internal.id);
    });

    it('a Project merged into another', async () => {
      const survivor = await project('Origin survivor', [TEST_ORGANIZATION_ID]);
      const loser = await project('Origin merged away', [TEST_ORGANIZATION_ID]);
      const start = await callProjects(h, 'POST', `/${survivor.id}/merges`, {
        payload: { loserId: loser.id, acknowledgeIrreversible: true },
      });
      expect(start.statusCode, start.body).toBe(202);
      expect(await h.recordMergeRuntime.run((start.json() as { data: { id: string } }).data.id)).toBe('completed');
      await expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: loser.id }, loser.id);
      expect(await linkAudit(survivor.id)).toEqual([]);
    });

    it('a Project visible to Members only, created by a sales representative who is not one', async () => {
      const rep = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], ['projects:read', 'projects:write', 'rfqs:handle']);
      people.push(rep);
      const hidden = await project('Origin members only', [TEST_ORGANIZATION_ID], { visibility: 'members_and_listed' });
      // FR-023 (spec 202): an unmapped role holding rfqs:handle is fail-closed while
      // product_visibility_rules is on; the test server switches it on, the module ships off.
      await withModulesDeactivated(['product_visibility_rules'], () => expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: hidden.id }, hidden.id, rep.cookies));
    });

    it('a Project with an Organization outside the representative’s reach', async () => {
      const rep = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], ['projects:read', 'projects:write', 'rfqs:handle']);
      people.push(rep);
      const wide = await project('Origin out of reach', [TEST_ORGANIZATION_ID, orgOther]);
      // FR-023 (spec 202): an unmapped role holding rfqs:handle is fail-closed while
      // product_visibility_rules is on; the test server switches it on, the module ships off.
      await withModulesDeactivated(['product_visibility_rules'], () => expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: wide.id }, wide.id, rep.cookies));
    });

    it('an administrator without projects:write', async () => {
      const reader = await seedCrmAdmin(h.em(), 'origin-reader', ['projects:read', 'rfqs:handle']);
      people.push(reader);
      const open = await project('Origin read only', [TEST_ORGANIZATION_ID]);
      // FR-023 (spec 202): an unmapped role holding rfqs:handle is fail-closed while
      // product_visibility_rules is on; the test server switches it on, the module ships off.
      await withModulesDeactivated(['product_visibility_rules'], () => expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: open.id }, open.id, reader.cookies));
    });

    // No matrix case for projects:write without rfqs:handle: every admin create
    // is gated `requireAdmin('rfqs:handle')` on `POST /api/v1/admin/quote-requests`
    // (`quote_requests` `routes.admin.ts`), so no role can create through that
    // API and then reach the origin subscriber without already holding
    // `rfqs:handle`. The subscriber's refusal for a missing `rfqs:handle`
    // (`missing-permission`, `missingPermissions: ['rfqs:handle']`) is covered
    // by `quote-request-origin-link-service.test.ts` instead — do not invent a
    // fake create path here (issue #2472).

    it('the origin handler throws: the create replies 201 with the same body, and nothing is linked (FR-007, research R-02)', async () => {
      const thrown = vi.spyOn(originService(), 'onCreated').mockRejectedValue(new ModuleDisabledError('quote_requests'));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const target = await project('Origin handler throws', [TEST_ORGANIZATION_ID]);
        await expectNoLinkAndSameReply({ type: ORIGIN_TYPE, id: target.id }, target.id, PROJECTS_ADMIN, false);
        expect(thrown).toHaveBeenCalledTimes(1);
      } finally {
        thrown.mockRestore();
        warn.mockRestore();
      }
    });
  });

  describe('somebody else’s origin, and nobody’s create', () => {
    it('an origin of another type (crm_opportunity) is not projects’: nothing is linked', async () => {
      const target = await project('Origin crm type', [TEST_ORGANIZATION_ID]);
      const spy = vi.spyOn(originService(), 'onCreated');
      let rfq: { id: string };
      try {
        rfq = await createQuoteRequest({ type: 'crm_opportunity', id: target.id });
        // The subscriber returns at its one compare: the service is never asked.
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
      expect(await linkRowsOf(rfq.id)).toEqual([]);
      expect(await linkAudit(target.id)).toEqual([]);
    });

    it('a create under the system scope, by no administrator, carrying a Project origin: nothing is linked (FR-006)', async () => {
      const target = await project('Origin no administrator', [TEST_ORGANIZATION_ID]);
      const port = h.container.resolve<QuoteRequestCommandPort>('quoteRequestCommandPort');
      const spy = vi.spyOn(originService(), 'onCreated');
      let record: { id: string };
      try {
        record = await withSystemScope('test: a server-side create naming a project', () =>
          port.create({
            organizationId: TEST_ORGANIZATION_ID,
            customerAccountId: TEST_CUSTOMER_ID,
            salesChannelId: channelId,
            items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
            origin: { type: ORIGIN_TYPE, id: target.id },
          }),
        );
        await expect.poll(() => spy.mock.calls.length).toBe(1);
        expect(await spy.mock.results[0]!.value).toBe('refused');
      } finally {
        spy.mockRestore();
      }
      expect(await linkRowsOf(record.id)).toEqual([]);
      expect(await linkAudit(target.id)).toEqual([]);
    });
  });
});
