import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ProjectLinkListResponseSchema, RFQ_CREATED_BY_ADMIN_EVENT, type ProjectDetail, type ProjectLink } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { PROJECTS_ADMIN, callProjects, createProject, deleteProjects } from './helpers.js';

const ORIGIN_TYPE = 'projects_project';
type Cookies = { b2b_session: string };

/**
 * `specs/213-quote-base-document/` T035 (FR-004, FR-042; research R-10) — a quote created based on
 * another, with no Project origin, joins the base quote's Project through the Projects module's own
 * link Command, as the administrator who created it, under 207's checks. An explicit Project origin
 * wins. A refusal leaves the quote created and links nothing; a base in no Project, Projects off and a
 * redelivered event do nothing more.
 */
describe('projects — a quote based on another joins the base’s Project', () => {
  let h: BackendServerHandle;
  const created: string[] = [];
  const people: Array<{ undo: () => void }> = [];

  const originService = () => h.container.resolve<{ onCreated: (payload: unknown) => Promise<unknown> }>('projectsQuoteRequestOriginLinkService');
  async function project(title: string): Promise<ProjectDetail> {
    const detail = await createProject(h, { title, organizationIds: [TEST_ORGANIZATION_ID], visibility: 'everyone' });
    created.push(detail.id);
    return detail;
  }
  async function quote(extra: Record<string, unknown> = {}, cookies: Cookies = PROJECTS_ADMIN): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies,
      payload: { organizationId: TEST_ORGANIZATION_ID, customerAccountId: TEST_CUSTOMER_ID, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 30 }], ...extra },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
  async function links(projectId: string): Promise<ProjectLink[]> {
    const res = await callProjects(h, 'GET', `/${projectId}/links`);
    expect(res.statusCode, res.body).toBe(200);
    return ProjectLinkListResponseSchema.parse(res.json()).data.filter((link) => link.kind === 'quote_request');
  }
  const linkRowsOf = (quoteRequestId: string) =>
    h.em().fork().getConnection().execute(`select "project_id" from "project_links" where "record_kind" = 'quote_request' and "record_id" = ?`, [quoteRequestId]) as Promise<
      Array<{ project_id: string }>
    >;
  async function linkAudit(projectId: string) {
    h.em().clear();
    return h.auditLogService.query({ objectType: 'project', objectId: projectId, action: 'projects.project.link_add' });
  }
  /** Run `act`, answering what the subscriber's service answered for each create it was asked about. */
  async function outcomesOf<T>(act: () => Promise<T>): Promise<{ result: T; outcomes: unknown[] }> {
    const spy = vi.spyOn(originService(), 'onCreated');
    try {
      const result = await act();
      return { result, outcomes: await Promise.all(spy.mock.results.map((entry) => entry.value)) };
    } finally {
      spy.mockRestore();
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);
  afterAll(async () => {
    for (const person of people) person.undo();
    await deleteProjects(h, created);
    await teardownBackendServer(h);
  });

  it('B joins A’s Project, linked as the creating administrator, audited with the origin source', async () => {
    const p = await project('Base project');
    const a = await quote({ origin: { type: ORIGIN_TYPE, id: p.id } });
    const { result: b, outcomes } = await outcomesOf(() => quote({ baseQuoteRequestId: a }));
    expect(outcomes).toEqual(['linked']);
    expect((await links(p.id)).map((link) => link.recordId).sort()).toEqual([a, b].sort());
    const audit = (await linkAudit(p.id)).find((row) => (row.stateAfter as { recordId?: string } | null)?.recordId === b);
    expect(audit).toMatchObject({ actorAdminUserId: TEST_ADMIN_ID, stateAfter: { recordKind: 'quote_request', recordId: b, source: 'quote_request_origin' } });
  });

  it('an explicit Project origin wins over the base’s Project', async () => {
    const p = await project('Base project, not chosen');
    const chosen = await project('Chosen project');
    const a = await quote({ origin: { type: ORIGIN_TYPE, id: p.id } });
    const b = await quote({ baseQuoteRequestId: a, origin: { type: ORIGIN_TYPE, id: chosen.id } });
    expect(await linkRowsOf(b)).toEqual([{ project_id: chosen.id }]);
  });

  it('a refusal (an administrator without projects:write) leaves B created and unlinked', async () => {
    const p = await project('Base project, refused');
    const a = await quote({ origin: { type: ORIGIN_TYPE, id: p.id } });
    const reader = await seedCrmAdmin(h.em(), 'base-reader', ['projects:read', 'rfqs:handle']);
    people.push(reader);
    // FR-023 (spec 202): an unmapped role holding rfqs:handle is fail-closed while product_visibility_rules
    // is on; the test server switches it on, the module ships off.
    await withModulesDeactivated(['product_visibility_rules'], async () => {
      const { result: b, outcomes } = await outcomesOf(() => quote({ baseQuoteRequestId: a }, reader.cookies));
      expect(outcomes).toEqual(['refused']);
      expect(await linkRowsOf(b)).toEqual([]);
    });
    expect((await links(p.id)).map((link) => link.recordId)).toEqual([a]);
  });

  it('A in no Project: nothing more', async () => {
    const a = await quote();
    const { result: b, outcomes } = await outcomesOf(() => quote({ baseQuoteRequestId: a }));
    expect(outcomes).toEqual(['not-ours']);
    expect(await linkRowsOf(b)).toEqual([]);
  });

  it('a redelivered event links nothing twice', async () => {
    const p = await project('Base project, redelivered');
    const a = await quote({ origin: { type: ORIGIN_TYPE, id: p.id } });
    let payload: unknown;
    const off = h.eventBus.on(RFQ_CREATED_BY_ADMIN_EVENT as never, ((event: unknown) => {
      if ((event as { baseQuoteRequestId?: string }).baseQuoteRequestId === a) payload = event;
    }) as never);
    let b: string;
    try {
      b = await quote({ baseQuoteRequestId: a });
    } finally {
      off();
    }
    const auditBefore = (await linkAudit(p.id)).length;
    const spy = vi.spyOn(originService(), 'onCreated');
    try {
      h.eventBus.emit(RFQ_CREATED_BY_ADMIN_EVENT as never, payload as never);
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1), { timeout: 5_000, interval: 20 });
      expect(await spy.mock.results[0]!.value).toBe('already-linked');
    } finally {
      spy.mockRestore();
    }
    expect(await linkRowsOf(b)).toEqual([{ project_id: p.id }]);
    expect(await linkAudit(p.id)).toHaveLength(auditBefore);
  });

  it('Projects off: nothing is linked, and nothing is caught up once back on', async () => {
    const p = await project('Base project, off');
    const a = await quote({ origin: { type: ORIGIN_TYPE, id: p.id } });
    let b = '';
    await withModuleOff('projects', 'deactivated', async () => {
      b = await quote({ baseQuoteRequestId: a });
    });
    expect(await linkRowsOf(b)).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await linkRowsOf(b)).toEqual([]);
  });
});
