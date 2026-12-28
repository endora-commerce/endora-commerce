import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TaskDetailResponseSchema,
  TaskPersonLookupResponseSchema,
  type TaskDetail,
  type TaskPerson,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { seedCrmAdmin, seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';

/**
 * `GET /tasks/lookups/people` — whom the Tasks list may be filtered by (issue
 * #502): the assignees and Creators of the Tasks the caller may see, by name,
 * for a reader of Tasks, and never an e-mail address.
 */
describe('tasks — the people the list is filtered by (#502)', () => {
  let h: BackendServerHandle;
  type Person = { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };
  const people: Record<'reader' | 'creator' | 'assignee' | 'left' | 'nameless' | 'idle' | 'secret' | 'outsider', Person> =
    {} as never;
  const API = '/api/v1/admin/tasks';
  /** In every name this file gives, so a search meets only its own people. */
  const token = `plk${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const createdTasks: string[] = [];

  const call = (method: 'GET' | 'POST' | 'DELETE', path: string, cookies: Record<string, string>, payload?: unknown) =>
    h.app.inject({ method, url: `${API}${path}`, cookies, ...(payload ? { payload: payload as Record<string, unknown> } : {}) });

  async function create(cookies: Record<string, string>, body: Record<string, unknown>): Promise<TaskDetail> {
    const response = await call('POST', '', cookies, { title: `${token} task`, ...body });
    expect(response.statusCode, response.body).toBe(201);
    const { data } = TaskDetailResponseSchema.parse(response.json());
    createdTasks.push(data.id);
    return data;
  }

  async function rename(who: Person, change: Partial<Pick<AdminUser, 'firstName' | 'lastName' | 'status'>>): Promise<void> {
    await h.em().nativeUpdate(AdminUser, { id: who.adminUserId }, change);
  }

  async function lookup(query: string, cookies = people.reader.cookies): Promise<TaskPerson[]> {
    const response = await call('GET', `/lookups/people?${query}`, cookies);
    expect(response.statusCode, response.body).toBe(200);
    // Not one address, whatever the shape says.
    expect(response.body).not.toContain('@');
    for (const row of (response.json() as { data: object[] }).data) expect(Object.keys(row).sort()).toEqual(['id', 'name']);
    return TaskPersonLookupResponseSchema.parse(response.json()).data;
  }
  const ids = (rows: TaskPerson[]) => rows.map((row) => row.id);

  beforeAll(async () => {
    h = await setupBackendServer();
    const seed = (label: string, permissions: string[]) => seedCrmAdmin(h.em(), `plk-${label}`, permissions);
    people.reader = await seed('reader', ['tasks:read']);
    people.creator = await seed('creator', ['tasks:read', 'tasks:write']);
    people.assignee = await seed('assignee', ['tasks:read']);
    people.left = await seed('left', ['tasks:read']);
    people.nameless = await seed('nameless', ['tasks:read']);
    people.idle = await seed('idle', ['tasks:read']);
    people.secret = await seed('secret', ['tasks:read', 'tasks:write']);
    people.outsider = await seed('outsider', ['orders:read']);
    await rename(people.creator, { firstName: 'Łucja', lastName: token });
    await rename(people.assignee, { firstName: 'Anna', lastName: token });
    await rename(people.left, { firstName: 'Bogdan', lastName: token });
    await rename(people.nameless, { firstName: '', lastName: '' });
    await rename(people.idle, { firstName: 'Idle', lastName: token });
    await rename(people.secret, { firstName: 'Secret', lastName: token });
    await create(people.creator.cookies, {
      assigneeIds: [people.assignee.adminUserId, people.left.adminUserId, people.nameless.adminUserId],
    });
    await create(people.secret.cookies, { private: true });
    await rename(people.left, { status: 'inactive' });
  });

  afterAll(async () => {
    if (createdTasks.length > 0) {
      await h.em().getConnection().execute(`delete from "tasks" where "id" in (${createdTasks.map(() => '?').join(',')})`, createdTasks);
    }
    for (const person of Object.values(people)) person.undo();
    await teardownBackendServer(h);
  });

  it('names the assignees and Creators of the Tasks the reader may see, somebody deactivated among them', async () => {
    expect((await lookup(`q=${token}`)).map((row) => row.name)).toEqual([`Anna ${token}`, `Bogdan ${token}`, `Łucja ${token}`]);
  });

  it('leaves out the Creator of a private Task, whom only that Creator is told', async () => {
    const hidden = people.secret.adminUserId;
    expect(ids(await lookup(`q=${token}`))).not.toContain(hidden);
    expect(await lookup(`id=${hidden}`)).toEqual([]);
    expect(ids(await lookup(`q=${token}`, people.secret.cookies))).toContain(hidden);
  });

  it('tells a sales representative the people of the Projects they reach, and of no other', async () => {
    const [reached, other] = [await seedCrmOrganization(h.em(), 'plk reached'), await seedCrmOrganization(h.em(), 'plk other')];
    const rep = await seedCrmSalesRep(h.em(), [reached], ['tasks:read', 'projects:read']);
    const admin = { b2b_session: 'stub-admin-session' };
    const projects: string[] = [];
    const inProject = async (organizationId: string, firstName: string): Promise<Person> => {
      const response = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/projects',
        cookies: admin,
        payload: {
          title: `${token} project`,
          organizationIds: [organizationId],
          // Everybody who may read Projects, so that only the Organization hides one from the representative.
          visibility: 'everyone',
          stages: [{ name: 'Only', color: '#3b82f6', plannedDurationDays: 1 }],
        },
      });
      expect(response.statusCode, response.body).toBe(201);
      const { data } = response.json() as { data: { id: string; stages: Array<{ id: string }> } };
      projects.push(data.id);
      const person = await seedCrmAdmin(h.em(), `plk-${firstName}`, ['tasks:read', 'projects:read']);
      await rename(person, { firstName, lastName: `rep${token}` });
      await create(admin, {
        assigneeIds: [person.adminUserId],
        context: { contextType: 'project', contextId: data.id, contextGroupId: data.stages[0]!.id },
      });
      return person;
    };
    const seen = await inProject(reached, 'Seen');
    const unseen = await inProject(other, 'Unseen');
    try {
      const all = [seen.adminUserId, unseen.adminUserId];
      expect(ids(await lookup(`q=rep${token}`, admin))).toEqual(all);
      expect(ids(await lookup(`q=rep${token}`, rep.cookies))).toEqual([seen.adminUserId]);
      expect(ids(await lookup(all.map((id) => `id=${id}`).join('&'), rep.cookies))).toEqual([seen.adminUserId]);
    } finally {
      for (const person of [rep, seen, unseen]) person.undo();
      await h.em().getConnection().execute(`delete from "projects" where "id" in (?, ?)`, projects);
    }
  });

  it('searches names without regard to case or diacritics, and never the e-mail address', async () => {
    expect(ids(await lookup(`q=${encodeURIComponent(`LUCJA ${token}`)}`))).toEqual([people.creator.adminUserId]);
    const { email } = await h.em().findOneOrFail(AdminUser, { id: people.assignee.adminUserId });
    expect(await lookup(`q=${encodeURIComponent(email)}`)).toEqual([]);
    expect(await lookup(`q=${encodeURIComponent(email.split('@')[0]!)}`)).toEqual([]);
  });

  it('names people by id, and leaves out an id nobody has', async () => {
    const found = await lookup(`id=${people.left.adminUserId}&id=${randomUUID()}&id=${people.assignee.adminUserId}`);
    expect(ids(found)).toEqual([people.assignee.adminUserId, people.left.adminUserId]);
  });

  it('gives somebody without a name a neutral label, in the reader’s language', async () => {
    expect(await lookup(`id=${people.nameless.adminUserId}`)).toEqual([
      { id: people.nameless.adminUserId, name: 'Administrator without a name' },
    ]);
    await h.em().nativeUpdate(AdminUser, { id: people.reader.adminUserId }, { preferredLanguage: 'pl' });
    expect((await lookup(`id=${people.nameless.adminUserId}`))[0]?.name).toBe('Administrator bez nazwy');
    await h.em().nativeUpdate(AdminUser, { id: people.reader.adminUserId }, { preferredLanguage: null });
  });

  it('names somebody without a name by that label wherever a task shows people (#3464)', async () => {
    const nobody = people.nameless.adminUserId;
    await h.em().nativeUpdate(AdminUser, { id: nobody }, { preferredLanguage: 'pl' });
    const { cookies, adminUserId } = await seedCrmAdmin(h.em(), 'plk-unnamed', ['tasks:read', 'tasks:write']);
    await rename({ cookies, adminUserId, undo: () => undefined }, { firstName: ' ', lastName: '' });
    const task = await create(cookies, { assigneeIds: [nobody] });
    const added = await call('POST', `/${task.id}/reminders`, cookies, { remindAt: '2031-01-01T08:00:00.000Z', recipientIds: [nobody] });
    expect(added.statusCode, added.body).toBe(201);
    const label = 'Administrator without a name';
    expect(added.json()).toMatchObject({ data: { recipients: [{ name: label }], createdBy: { name: label } } });
    const detail = TaskDetailResponseSchema.parse((await call('GET', `/${task.id}`, cookies)).json()).data;
    expect(detail).toMatchObject({
      assignees: [{ id: nobody, name: label }],
      createdBy: { id: adminUserId, name: label },
      reminders: [{ recipients: [{ name: label }], createdBy: { name: label } }],
    });
    for (const path of [`?assignee=${nobody}&creator=${adminUserId}`, `/board?assignee=${nobody}&creator=${adminUserId}`]) {
      const response = await call('GET', path, cookies);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(`"name":"${label}"`);
      expect(response.body).not.toContain('@');
    }
    const comment = await call('POST', `/${task.id}/comments`, cookies, { body: `Ask [[admin_user:${nobody}]]` });
    expect(comment.statusCode, comment.body).toBe(201);
    expect(comment.json()).toMatchObject({ data: { author: { name: label }, references: [{ id: nobody, label }] } });
    const history = await call('GET', `/${task.id}/history`, cookies);
    expect(history.json()).toMatchObject({ data: expect.arrayContaining([expect.objectContaining({ actor: { kind: 'admin', id: adminUserId, name: label } })]) });
    // In the reader's own language.
    const thread = await call('GET', `/${task.id}/comments`, people.nameless.cookies);
    expect(thread.json()).toMatchObject({ data: [{ author: { name: 'Administrator bez nazwy' }, references: [{ label: 'Administrator bez nazwy' }] }] });
    const own = TaskDetailResponseSchema.parse((await call('GET', `/${task.id}`, people.nameless.cookies)).json()).data;
    expect([own.assignees[0]?.name, own.createdBy?.name, own.reminders[0]?.createdBy?.name]).toEqual(
      Array(3).fill('Administrator bez nazwy'),
    );
    await h.em().nativeUpdate(AdminUser, { id: nobody }, { preferredLanguage: null });
  });

  it('answers twenty at most, in name order', async () => {
    const many: Person[] = [];
    for (let n = 0; n < 21; n += 1) {
      const person = await seedCrmAdmin(h.em(), `plk-many-${n}`, ['tasks:read']);
      await rename(person, { firstName: `Many${String(n).padStart(2, '0')}`, lastName: `x${token}` });
      many.push(person);
    }
    await create(people.creator.cookies, { assigneeIds: many.slice(0, 11).map((person) => person.adminUserId) });
    await create(people.creator.cookies, { assigneeIds: many.slice(11).map((person) => person.adminUserId) });
    const found = await lookup(`q=${encodeURIComponent(`x${token}`)}`);
    expect(ids(found)).toEqual(many.slice(0, 20).map((person) => person.adminUserId));
    for (const person of many) person.undo();
  });

  it('is for readers of Tasks, and takes a search or ids, not both', async () => {
    expect((await call('GET', '/lookups/people', people.outsider.cookies)).statusCode).toBe(403);
    expect((await call('GET', `/lookups/people?q=a&id=${randomUUID()}`, people.reader.cookies)).statusCode).toBe(400);
    const asked = (count: number) => Array.from({ length: count }, () => `id=${randomUUID()}`).join('&');
    expect((await call('GET', `/lookups/people?${asked(20)}`, people.reader.cookies)).statusCode).toBe(200);
    expect((await call('GET', `/lookups/people?${asked(21)}`, people.reader.cookies)).statusCode).toBe(400);
    expect((await call('GET', '/lookups/people?id=anna', people.reader.cookies)).statusCode).toBe(400);
  });
});
