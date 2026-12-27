import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  RecordHistoryPageSchema,
  TaskContextLookupResponseSchema,
  TaskDetailResponseSchema,
  TaskLinkResponseSchema,
  TaskListResponseSchema,
  TaskRecordLookupResponseSchema,
  type TaskDetail,
  type TaskLink,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import {
  createCrmOpportunity,
  restoreDefaultCrmWorkflow,
  seedCrmAdmin,
  seedCrmOrder,
  seedCrmOrganization,
  seedCrmSalesRep,
  submitCrmQuoteRequest,
} from '../../helpers/seed-crm.js';

/**
 * Links from a Task to an Opportunity, an Order and a Quote Request
 * (`specs/165-task-management/` User Story 6, FR-031 – FR-033, research R-16;
 * quickstart US6 row).
 *
 * A link is validated when it is made — the record's owner present, the
 * caller holding the owner's read code, the record findable through its port
 * — and refused otherwise with 422 `TASK_LINK_INVALID`. Linking a record twice
 * is **idempotent**: the second call answers the existing link (200) and
 * records nothing. A link **does not narrow or widen who sees the Task**
 * (Q2 = A): a reader who may not read the record still sees the Task, with
 * the link unavailable. While the owner is off the link is unavailable and
 * kept; it is named again when the owner is back. Each link and unlink is in
 * the Task's history. `GET /tasks?linkedKind=&linkedId=` lists the visible
 * Tasks linked to one record — what the record's *Tasks* panel reads.
 *
 * The Project/Stage picker (scenario 3: a Task placed in a Project behaves as
 * in feature 163) reads `GET /tasks/lookups/contexts`, through each present
 * context owner's descriptor.
 */
describe('tasks — links to Opportunities, Orders and Quote Requests (US6)', () => {
  let h: BackendServerHandle;
  type Person = { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };
  /** Reads and writes Tasks and reads Orders and Quote Requests, but not CRM. */
  let noCrm: Person;
  /** Reads Tasks only. */
  let reader: Person;
  let order: { id: string; businessId: string | null };
  let quote: { id: string; businessId: string };
  let opportunity: { id: string; number: string };
  let project: { id: string; number: string; stageId: string };
  const admin = { b2b_session: 'stub-admin-session' };
  const API = '/api/v1/admin/tasks';
  const createdTasks: string[] = [];

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: unknown, cookies = admin) =>
    h.app.inject({
      method,
      url: `${API}${path}`,
      cookies,
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  function refusal(response: Awaited<ReturnType<typeof call>>, status: number, code: string): void {
    expect(response.statusCode, response.body).toBe(status);
    expect((response.json() as { error: { code: string } }).error.code).toBe(code);
  }

  async function create(body: Record<string, unknown>, cookies = admin): Promise<TaskDetail> {
    const response = await call('POST', '', body, cookies);
    expect(response.statusCode, response.body).toBe(201);
    const { data } = TaskDetailResponseSchema.parse(response.json());
    createdTasks.push(data.id);
    return data;
  }

  async function read(id: string, cookies = admin): Promise<TaskDetail> {
    const response = await call('GET', `/${id}`, undefined, cookies);
    expect(response.statusCode, response.body).toBe(200);
    return TaskDetailResponseSchema.parse(response.json()).data;
  }

  async function link(taskId: string, kind: string, id: string, cookies = admin): Promise<{ status: number; link: TaskLink }> {
    const response = await call('POST', `/${taskId}/links`, { kind, id }, cookies);
    expect([200, 201], response.body).toContain(response.statusCode);
    return { status: response.statusCode, link: TaskLinkResponseSchema.parse(response.json()).data };
  }

  async function history(id: string): Promise<Array<{ action: string; before: unknown; after: unknown }>> {
    const response = await call('GET', `/${id}/history?limit=50`);
    expect(response.statusCode, response.body).toBe(200);
    return RecordHistoryPageSchema.parse(response.json()).data;
  }

  async function linkedTo(kind: string, id: string, cookies = admin): Promise<string[]> {
    const response = await call('GET', `?linkedKind=${kind}&linkedId=${id}&limit=100`, undefined, cookies);
    expect(response.statusCode, response.body).toBe(200);
    return TaskListResponseSchema.parse(response.json()).items.map((task) => task.id);
  }

  const storedLinks = async (taskId: string): Promise<string[]> =>
    (
      (await h
        .em()
        .getConnection()
        .execute(`select "record_kind", "record_id" from "task_record_links" where "task_id" = ?`, [taskId])) as Array<{
        record_kind: string;
        record_id: string;
      }>
    )
      .map((row) => `${row.record_kind}:${row.record_id}`)
      .sort();

  const unavailable = (kind: string, recordId: string) =>
    expect.objectContaining({ kind, recordId, available: false, label: null, url: null });

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
    noCrm = await seedCrmAdmin(h.em(), 'links-no-crm', ['tasks:read', 'tasks:write', 'orders:read', 'rfqs:handle']);
    reader = await seedCrmAdmin(h.em(), 'links-reader', ['tasks:read']);
    order = await seedCrmOrder(h.em());
    quote = await submitCrmQuoteRequest(h);
    opportunity = await createCrmOpportunity(h, { title: 'Linked deal', organizationId: TEST_ORGANIZATION_ID });
    const projectResponse = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/projects',
      cookies: admin,
      payload: {
        title: 'Linked project picker',
        organizationIds: [],
        stages: [{ name: 'Survey', color: '#3b82f6', plannedDurationDays: 1 }],
      },
    });
    expect(projectResponse.statusCode, projectResponse.body).toBe(201);
    const created = (projectResponse.json() as { data: { id: string; number: string; stages: Array<{ id: string }> } })
      .data;
    project = { id: created.id, number: created.number, stageId: created.stages[0]!.id };
  });

  afterAll(async () => {
    for (const person of [noCrm, reader]) person?.undo();
    const connection = h.em().getConnection();
    if (createdTasks.length > 0) {
      await connection.execute(`delete from "tasks" where "id" = any(?::uuid[])`, [`{${createdTasks.join(',')}}`]);
    }
    if (project) await connection.execute(`delete from "projects" where "id" = ?`, [project.id]);
    if (opportunity) await connection.execute(`delete from "crm_opportunities" where "id" = ?`, [opportunity.id]);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('links a new Task to an Opportunity, an Order and a Quote Request, each shown named, with its address', async () => {
    const task = await create({
      title: 'Follow up the deal',
      links: [
        { kind: 'quote_request', id: quote.id },
        { kind: 'order', id: order.id },
        { kind: 'opportunity', id: opportunity.id },
        // The same record twice is one link.
        { kind: 'order', id: order.id },
      ],
    });
    expect(task.links.map((l) => [l.kind, l.recordId, l.available, l.label, l.url])).toEqual([
      ['opportunity', opportunity.id, true, opportunity.number, `/crm/opportunities/${opportunity.id}`],
      ['order', order.id, true, order.businessId, `/orders/${order.id}`],
      ['quote_request', quote.id, true, quote.businessId, `/quote-requests/${quote.id}`],
    ]);
    expect(await storedLinks(task.id)).toEqual(
      [`opportunity:${opportunity.id}`, `order:${order.id}`, `quote_request:${quote.id}`].sort(),
    );
    const [creation] = (await history(task.id)).filter((entry) => entry.action === 'tasks.task.create');
    expect(creation?.after).toMatchObject({
      links: [
        { kind: 'quote_request', recordId: quote.id },
        { kind: 'order', recordId: order.id },
        { kind: 'opportunity', recordId: opportunity.id },
      ],
    });
  });

  it('links and unlinks an existing Task — idempotently — and records each in its history', async () => {
    const task = await create({ title: 'Linked later' });
    const first = await link(task.id, 'order', order.id);
    expect(first.status).toBe(201);
    expect(first.link).toMatchObject({ kind: 'order', recordId: order.id, available: true, label: order.businessId });
    const again = await link(task.id, 'order', order.id);
    expect(again.status).toBe(200);
    expect(again.link.id).toBe(first.link.id);
    expect((await read(task.id)).links.map((l) => l.id)).toEqual([first.link.id]);

    const removed = await call('DELETE', `/${task.id}/links/${first.link.id}`);
    expect(removed.statusCode, removed.body).toBe(204);
    expect((await read(task.id)).links).toEqual([]);
    refusal(await call('DELETE', `/${task.id}/links/${first.link.id}`), 404, 'NOT_FOUND');

    const entries = (await history(task.id)).filter((entry) => entry.action.startsWith('tasks.task.'));
    const linkEntries = entries.filter((e) => e.action === 'tasks.task.link' || e.action === 'tasks.task.unlink');
    // Newest first: one link, one unlink — the second link call recorded nothing.
    expect(linkEntries.map((e) => [e.action, e.before, e.after])).toEqual([
      ['tasks.task.unlink', { link: { kind: 'order', recordId: order.id } }, { link: null }],
      ['tasks.task.link', { link: null }, { link: { kind: 'order', recordId: order.id } }],
    ]);
  });

  it('refuses a record that does not exist, of any kind — 422 TASK_LINK_INVALID — and creates nothing', async () => {
    const task = await create({ title: 'Nothing to link' });
    for (const kind of ['opportunity', 'order', 'quote_request']) {
      refusal(await call('POST', `/${task.id}/links`, { kind, id: randomUUID() }), 422, 'TASK_LINK_INVALID');
    }
    const before = await h.em().getConnection().execute(`select count(*)::int as n from "tasks"`);
    refusal(
      await call('POST', '', { title: 'Never made', links: [{ kind: 'order', id: randomUUID() }] }),
      422,
      'TASK_LINK_INVALID',
    );
    expect(await h.em().getConnection().execute(`select count(*)::int as n from "tasks"`)).toEqual(before);
    expect(await storedLinks(task.id)).toEqual([]);
  });

  it('refuses a record the caller may not read — no crm:read — with the same 422', async () => {
    const task = await create({ title: 'Not my deal', assigneeIds: [] }, noCrm.cookies);
    refusal(
      await call('POST', `/${task.id}/links`, { kind: 'opportunity', id: opportunity.id }, noCrm.cookies),
      422,
      'TASK_LINK_INVALID',
    );
    refusal(
      await call('POST', '', { title: 'Not my deal either', links: [{ kind: 'opportunity', id: opportunity.id }] }, noCrm.cookies),
      422,
      'TASK_LINK_INVALID',
    );
    // What they may read, they may link.
    expect((await link(task.id, 'order', order.id, noCrm.cookies)).status).toBe(201);
  });

  it('issue #3238 — names a linked Quote Request to rfqs:read; linking one, and its picker, still ask for rfqs:handle', async () => {
    const quoteViewer = await seedCrmAdmin(h.em(), 'links-quote-viewer', ['tasks:read', 'tasks:write', 'rfqs:read']);
    try {
      const linked = await create({ title: 'About a quote', links: [{ kind: 'quote_request', id: quote.id }] });
      const seen = await read(linked.id, quoteViewer.cookies);
      expect(seen.links.map((l) => [l.kind, l.recordId, l.available, l.label])).toEqual([
        ['quote_request', quote.id, true, quote.businessId],
      ]);

      const own = await create({ title: 'Mine, no quote', assigneeIds: [] }, quoteViewer.cookies);
      refusal(
        await call('POST', `/${own.id}/links`, { kind: 'quote_request', id: quote.id }, quoteViewer.cookies),
        422,
        'TASK_LINK_INVALID',
      );
      const lookup = async (query: string) => {
        const response = await call('GET', `/lookups/records?kind=quote_request&${query}`, undefined, quoteViewer.cookies);
        expect(response.statusCode, response.body).toBe(200);
        return TaskRecordLookupResponseSchema.parse(response.json()).data.map((option) => option.id);
      };
      // The link picker offers no Quote Request to a reader who may not link one.
      expect(await lookup(`q=${quote.businessId}`)).toEqual([]);
      expect(await lookup(`q=${quote.businessId}&purpose=link`)).toEqual([]);
      expect(await lookup(`id=${quote.id}&purpose=link`)).toEqual([]);

      // Filtering the list by a linked Quote Request is reading it: offered, named and listed.
      expect(await lookup(`q=${quote.businessId}&purpose=filter`)).toEqual([quote.id]);
      expect(await lookup(`id=${quote.id}&purpose=filter`)).toEqual([quote.id]);
      expect(await linkedTo('quote_request', quote.id, quoteViewer.cookies)).toContain(linked.id);
    } finally {
      quoteViewer.undo();
    }
  });

  it('refuses a reader without tasks:write (403), and a Task the caller may not see (404)', async () => {
    const task = await create({ title: 'Read only' });
    refusal(await call('POST', `/${task.id}/links`, { kind: 'order', id: order.id }, reader.cookies), 403, 'FORBIDDEN');
    refusal(await call('POST', `/${randomUUID()}/links`, { kind: 'order', id: order.id }), 404, 'TASK_NOT_FOUND');
    refusal(await call('POST', `/${task.id}/links`, { kind: 'project', id: project.id }), 400, 'VALIDATION_FAILED');
  });

  it('leaves the Task visible to a reader who may not read the record, with the link unavailable (Q2 = A)', async () => {
    const task = await create({ title: 'Visible anyway', links: [{ kind: 'opportunity', id: opportunity.id }] });
    const response = await call('GET', `/${task.id}`, undefined, noCrm.cookies);
    expect(response.statusCode, response.body).toBe(200);
    const seen = TaskDetailResponseSchema.parse(response.json()).data;
    expect(seen.links).toEqual([unavailable('opportunity', opportunity.id)]);
    expect(response.body).not.toContain(opportunity.number);
    // The link widens nothing either: the record's Tasks are listed by visibility alone.
    expect(await linkedTo('opportunity', opportunity.id, noCrm.cookies)).toContain(task.id);
  });

  it('lists the visible Tasks linked to one record — and not a private Task the reader may not see', async () => {
    const shown = await create({ title: 'On the order', links: [{ kind: 'order', id: order.id }] });
    const hidden = await create({ title: 'Private on the order', links: [{ kind: 'order', id: order.id }] });
    await h.em().getConnection().execute(`update "tasks" set "is_private" = true where "id" = ?`, [hidden.id]);
    const elsewhere = await create({ title: 'Not on the order' });
    const forReader = await linkedTo('order', order.id, reader.cookies);
    expect(forReader).toContain(shown.id);
    expect(forReader).not.toContain(hidden.id);
    expect(forReader).not.toContain(elsewhere.id);
  });

  it('shows a link unavailable while CRM is off, keeps it, refuses a new one, and names it again when CRM is back', async () => {
    const task = await create({ title: 'Deal while off', links: [{ kind: 'opportunity', id: opportunity.id }] });
    const spare = await create({ title: 'Spare' });
    await withModuleOff('crm', 'deactivated', async () => {
      expect((await read(task.id)).links).toEqual([unavailable('opportunity', opportunity.id)]);
      refusal(
        await call('POST', `/${spare.id}/links`, { kind: 'opportunity', id: opportunity.id }),
        422,
        'TASK_LINK_INVALID',
      );
      expect(await storedLinks(task.id)).toEqual([`opportunity:${opportunity.id}`]);
    });
    expect((await read(task.id)).links).toEqual([
      expect.objectContaining({ kind: 'opportunity', available: true, label: opportunity.number }),
    ]);
  });

  it('lets a link of a switched-off owner be removed', async () => {
    const task = await create({ title: 'Removed while off', links: [{ kind: 'quote_request', id: quote.id }] });
    const [only] = (await read(task.id)).links;
    await withModuleOff('quote_requests', 'deactivated', async () => {
      expect((await read(task.id)).links).toEqual([unavailable('quote_request', quote.id)]);
      const removed = await call('DELETE', `/${task.id}/links/${only!.id}`);
      expect(removed.statusCode, removed.body).toBe(204);
    });
    expect(await storedLinks(task.id)).toEqual([]);
  });

  it('refuses another Task’s link id, and a malformed one — 404', async () => {
    const one = await create({ title: 'One', links: [{ kind: 'order', id: order.id }] });
    const two = await create({ title: 'Two' });
    const [theirs] = (await read(one.id)).links;
    refusal(await call('DELETE', `/${two.id}/links/${theirs!.id}`), 404, 'NOT_FOUND');
    refusal(await call('DELETE', `/${two.id}/links/not-a-uuid`), 404, 'NOT_FOUND');
    expect(await storedLinks(one.id)).toEqual([`order:${order.id}`]);
  });

  describe('the link picker — GET /tasks/lookups/records', () => {
    const records = async (kind: string, q: string, cookies = admin) => {
      const response = await call('GET', `/lookups/records?kind=${kind}&q=${encodeURIComponent(q)}`, undefined, cookies);
      expect(response.statusCode, response.body).toBe(200);
      return TaskRecordLookupResponseSchema.parse(response.json()).data;
    };

    it('offers the records of each kind by number, each only to its readers and while its owner is on', async () => {
      expect((await records('opportunity', opportunity.number)).map((o) => o.id)).toEqual([opportunity.id]);
      expect((await records('order', String(order.businessId))).map((o) => o.id)).toContain(order.id);
      expect((await records('quote_request', quote.businessId)).map((o) => o.id)).toEqual([quote.id]);
      expect(await records('opportunity', opportunity.number, noCrm.cookies)).toEqual([]);
      await withModuleOff('crm', 'deactivated', async () => {
        expect(await records('opportunity', opportunity.number)).toEqual([]);
      });
    });

    // Issue #502 — a reader filters the list by a linked record, so the lookup is
    // `tasks:read`; each kind is still its own readers'.
    const KINDS = ['opportunity', 'order', 'quote_request'] as const;
    const READ_CODE = { opportunity: 'crm:read', order: 'orders:read', quote_request: 'rfqs:handle' } as const;
    const target = (kind: (typeof KINDS)[number]) =>
      kind === 'opportunity'
        ? { id: opportunity.id, number: opportunity.number }
        : kind === 'order'
          ? { id: order.id, number: String(order.businessId) }
          : { id: quote.id, number: quote.businessId };
    const byId = async (kind: string, id: string, cookies = admin) => {
      const response = await call('GET', `/lookups/records?kind=${kind}&id=${id}`, undefined, cookies);
      expect(response.statusCode, response.body).toBe(200);
      return TaskRecordLookupResponseSchema.parse(response.json()).data;
    };

    it.each(KINDS)('gives a reader of Tasks without the right to read a record of the kind nothing: %s', async (kind) => {
      const { id, number } = target(kind);
      const others = KINDS.filter((other) => other !== kind).map((other) => READ_CODE[other]);
      const person = await seedCrmAdmin(h.em(), `links-not-${kind}`, ['tasks:read', ...others]);
      try {
        for (const cookies of [reader.cookies, person.cookies]) {
          expect(await records(kind, number, cookies)).toEqual([]);
          expect(await records(kind, '', cookies)).toEqual([]);
          expect(await byId(kind, id, cookies)).toEqual([]);
        }
      } finally {
        person.undo();
      }
    });

    it.each(KINDS)('names a record to a reader of Tasks and of the kind, by number and by id, without tasks:write: %s', async (kind) => {
      const { id, number } = target(kind);
      const person = await seedCrmAdmin(h.em(), `links-reads-${kind}`, ['tasks:read', READ_CODE[kind]]);
      try {
        expect((await records(kind, number, person.cookies)).map((o) => o.id)).toContain(id);
        expect(await byId(kind, id, person.cookies)).toEqual([expect.objectContaining({ id, label: number })]);
        expect(await byId(kind, randomUUID(), person.cookies)).toEqual([]);
      } finally {
        person.undo();
      }
    });

    it('names no record of an organization somebody else looks after to a sales representative', async () => {
      const codes = ['tasks:read', 'crm:read', 'orders:read', 'rfqs:handle'];
      const elsewhere = await seedCrmOrganization(h.em(), 'links elsewhere');
      // An organization nobody looks after is in everybody's reach (#305), so this one gets somebody.
      const owner = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], codes);
      const rep = await seedCrmSalesRep(h.em(), [elsewhere], codes);
      try {
        for (const kind of KINDS) {
          const { id, number } = target(kind);
          expect((await byId(kind, id, owner.cookies)).map((o) => o.id), kind).toEqual([id]);
          expect(await byId(kind, id, rep.cookies), kind).toEqual([]);
          expect((await records(kind, number, rep.cookies)).map((o) => o.id), kind).not.toContain(id);
        }
      } finally {
        for (const person of [owner, rep]) person.undo();
        await h.em().nativeDelete(OrganizationSalesRepAssignment, { adminUserId: owner.adminUserId });
      }
    });

    it('answers nothing by id while the owner is off, and refuses a search and an id together', async () => {
      await withModuleOff('crm', 'deactivated', async () => {
        expect(await byId('opportunity', opportunity.id)).toEqual([]);
      });
      expect((await call('GET', `/lookups/records?kind=order&q=a&id=${order.id}`)).statusCode).toBe(400);
      expect((await call('GET', `/lookups/records?kind=order&q=a&purpose=other`)).statusCode).toBe(400);
    });

    it('is for readers of Tasks, and linking stays a writer’s', async () => {
      const outsider = await seedCrmAdmin(h.em(), 'links-outsider', ['orders:read']);
      refusal(await call('GET', '/lookups/records?kind=order&q=', undefined, outsider.cookies), 403, 'FORBIDDEN');
      outsider.undo();
      const task = await create({ title: 'Not the reader’s to link' });
      refusal(await call('POST', `/${task.id}/links`, { kind: 'order', id: order.id }, reader.cookies), 403, 'FORBIDDEN');
    });
  });

  describe('the Project/Stage picker — GET /tasks/lookups/contexts (scenario 3)', () => {
    const contexts = async (q: string) => {
      const response = await call('GET', `/lookups/contexts?q=${encodeURIComponent(q)}`);
      expect(response.statusCode, response.body).toBe(200);
      return TaskContextLookupResponseSchema.parse(response.json()).data;
    };

    it('offers a Project with its Stages, and a Task placed there behaves as in feature 163', async () => {
      const found = await contexts(project.number);
      expect(found).toEqual([
        { contextType: 'project', id: project.id, label: expect.stringContaining(project.number), groups: [{ id: project.stageId, label: 'Survey' }] },
      ]);
      const task = await create({ title: 'Into the Project' });
      const placed = await call('PATCH', `/${task.id}`, {
        context: { contextType: 'project', contextId: project.id, contextGroupId: project.stageId },
      });
      expect(placed.statusCode, placed.body).toBe(200);
      expect(TaskDetailResponseSchema.parse(placed.json()).data.context).toMatchObject({
        type: 'project',
        id: project.id,
        groupId: project.stageId,
        groupLabel: 'Survey',
      });
    });

    it('offers nothing of a context owner that is off', async () => {
      await withModuleOff('projects', 'deactivated', async () => {
        expect(await contexts(project.number)).toEqual([]);
      });
    });
  });
});
