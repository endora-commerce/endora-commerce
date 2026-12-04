import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, TaskDetailResponseSchema, type TaskCommandPort } from '@endora-commerce/contracts';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #1995 item 1 — "a private Task is assigned to nobody but its Creator"
 * (`specs/165-task-management/` FR-038) holds under concurrency. The checks
 * made before a Command read the Task unlocked, so making a Task private and
 * assigning somebody else to it could both pass them and both commit: a private
 * Task assigned to a colleague, who is rung about it.
 *
 * A second connection holds the Task's row as a Command does; both writes are
 * started, and the row is released once both are seen waiting on it — so both
 * have passed their checks, and only a re-check under the row lock can refuse
 * one. Whichever commits first, the other is `422 TASK_PRIVATE_ASSIGNEE`, the
 * pre-check's own refusal, and the Task is never private with the colleague
 * assigned.
 */
describe('tasks — making a Task private while it is being assigned (#1995)', () => {
  let h: BackendServerHandle;
  let port: TaskCommandPort;
  let colleague: { cookies: { b2b_session: string }; adminUserId: string; undo: () => void };
  const API = '/api/v1/admin/tasks';
  const ADMIN = { b2b_session: 'stub-admin-session' };
  const created: string[] = [];

  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'test: privacy and assignee race', fn);

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<TaskCommandPort>('taskCommandPort');
    colleague = await seedCrmAdmin(h.em(), 'task-privacy-race-colleague', ['tasks:read', 'tasks:write']);
  });

  afterAll(async () => {
    if (created.length > 0) {
      await h
        .em()
        .getConnection()
        .execute(`delete from "tasks" where "id" = any(?::uuid[])`, [`{${created.join(',')}}`]);
    }
    colleague.undo();
    await teardownBackendServer(h);
  });

  async function createTask(title: string): Promise<string> {
    const response = await h.app.inject({ method: 'POST', url: API, cookies: ADMIN, payload: { title } });
    expect(response.statusCode, response.body).toBe(201);
    const { id } = TaskDetailResponseSchema.parse(response.json()).data;
    created.push(id);
    return id;
  }

  /** The Task's privacy and assignees as committed. */
  async function stateOf(id: string): Promise<{ private: boolean; assigneeIds: string[] }> {
    const connection = h.em().getConnection();
    const [task] = (await connection.execute(`select "is_private" from "tasks" where "id" = ?`, [id])) as Array<{
      is_private: boolean;
    }>;
    const assignees = (await connection.execute(`select "admin_user_id" from "task_assignees" where "task_id" = ?`, [
      id,
    ])) as Array<{ admin_user_id: string }>;
    return { private: task!.is_private, assigneeIds: assignees.map((row) => row.admin_user_id) };
  }

  /**
   * Run `writes` together while a second connection holds the Task's row, and
   * release it once every write is seen waiting on it — by observation, never
   * by a sleep alone — or has finished without waiting, which the assertions
   * then catch.
   */
  async function race(taskId: string, writes: Array<() => Promise<unknown>>): Promise<PromiseSettledResult<unknown>[]> {
    const holder = h.em().fork();
    await holder.begin();
    try {
      await holder.execute(`select "id" from "tasks" where "id" = ? for update`, [taskId]);
      let finished = 0;
      const pending = Promise.allSettled(
        writes.map((write) =>
          write().finally(() => {
            finished += 1;
          }),
        ),
      );
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [waiting] = (await h
          .em()
          .getConnection()
          .execute(
            `select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'
                and query ilike '%from "tasks"%for update%'`,
          )) as Array<{ n: number }>;
        if (Number(waiting?.n) + finished >= writes.length) break;
        if (Date.now() > deadline) throw new Error('the writes neither waited on the Task row nor finished');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await holder.commit();
      return await pending;
    } catch (error) {
      await holder.rollback().catch(() => undefined);
      throw error;
    }
  }

  function expectOneRefused(outcomes: PromiseSettledResult<unknown>[]): void {
    const refused = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    expect(refused, JSON.stringify(outcomes.map((outcome) => outcome.status))).toHaveLength(1);
    expect(refused[0]!.reason).toMatchObject({ statusCode: 422, code: ERROR_CODES.TASK_PRIVATE_ASSIGNEE });
  }

  function expectNeverPrivateAndAssigned(state: { private: boolean; assigneeIds: string[] }): void {
    expect(state.private && state.assigneeIds.includes(colleague.adminUserId), JSON.stringify(state)).toBe(false);
  }

  it('taskCommandPort: setPrivate(true) racing setAssignees({ add }) — one is refused', async () => {
    const id = await createTask('Raced privacy, port');
    const outcomes = await race(id, [
      () => asAdmin(() => port.setPrivate(id, { private: true })),
      () => asAdmin(() => port.setAssignees(id, { add: [colleague.adminUserId], remove: [] })),
    ]);
    expectOneRefused(outcomes);
    expectNeverPrivateAndAssigned(await stateOf(id));
  });

  it('taskCommandPort: setPrivate(true) racing setAssignees({ set }) — one is refused', async () => {
    const id = await createTask('Raced privacy, port set');
    const outcomes = await race(id, [
      () => asAdmin(() => port.setAssignees(id, { set: [colleague.adminUserId] })),
      () => asAdmin(() => port.setPrivate(id, { private: true })),
    ]);
    expectOneRefused(outcomes);
    expectNeverPrivateAndAssigned(await stateOf(id));
  });

  it('PATCH { private: true } racing PATCH { addAssigneeIds } — one is refused', async () => {
    const id = await createTask('Raced privacy, route');
    const patch = async (payload: Record<string, unknown>) => {
      const response = await h.app.inject({ method: 'PATCH', url: `${API}/${id}`, cookies: ADMIN, payload });
      if (response.statusCode >= 400) {
        const { error } = response.json() as { error: { code: string } };
        throw Object.assign(new Error(response.body), { statusCode: response.statusCode, code: error.code });
      }
      return response;
    };
    const outcomes = await race(id, [
      () => patch({ private: true }),
      () => patch({ addAssigneeIds: [colleague.adminUserId] }),
    ]);
    expectOneRefused(outcomes);
    expectNeverPrivateAndAssigned(await stateOf(id));
  });

  it('the Creator assigning only themselves to a private Task is not refused', async () => {
    const id = await createTask('Private, the Creator assigned');
    await asAdmin(() => port.setPrivate(id, { private: true }));
    await asAdmin(() => port.setAssignees(id, { set: [TEST_ADMIN_ID] }));
    expect(await stateOf(id)).toEqual({ private: true, assigneeIds: [TEST_ADMIN_ID] });
  });
});
