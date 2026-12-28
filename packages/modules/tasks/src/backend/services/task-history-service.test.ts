import { describe, expect, it, vi } from 'vitest';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { showsReminder, TaskHistoryService } from './task-history-service.js';

/**
 * Issue #470 (D-288) — a Task's audit entry names what changed and points at
 * the Task's own value store; the history serves the values from there, read by
 * the Task's id, and an entry written before #470 as it is stored (O-4).
 */
const TASK = '00000000-0000-4000-8000-0000000004b1';
const OTHER_TASK = '00000000-0000-4000-8000-0000000004b2';
const V1 = '00000000-0000-4000-8000-0000000004f1';
const ADMIN = '00000000-0000-4000-8000-0000000004a1';

interface StoredRow {
  id: string;
  taskId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

function build(
  entries: Array<{ before: unknown; after: unknown; action?: string; callerSource?: string; customerId?: string }>,
  stored: StoredRow[] = [],
  canSeeContext = true,
  mayReadCustomFields = true,
) {
  const execute = vi.fn(async (_sql: string, [taskId, ids]: [string, string]) =>
    stored.filter((row) => row.taskId === taskId && ids.includes(row.id)),
  );
  const service = new TaskHistoryService({
    emFactory: () => ({ execute }) as never,
    tasks: { findVisibleRow: async () => ({ id: TASK }) } as never,
    visibility: { canSeeContext: async () => canSeeContext },
    access: { visibleIds: async (ids: readonly string[]) => new Set(ids) },
    auditLog: {
      query: async () =>
        entries.map((entry, index) => ({
          id: `entry-${index}`,
          actedAt: new Date(Date.UTC(2026, 10, 10, 12) - index * 1000),
          action: entry.action ?? 'tasks.task.update',
          actorAdminUserId: null,
          actorCustomerAccountId: entry.customerId ?? null,
          stateBefore: entry.before,
          stateAfter: entry.after,
          callerSource: entry.callerSource ?? null,
        })) as never,
    },
    adminUsers: { findByIds: async () => [] } as never,
    mayReadCustomFields: async () => mayReadCustomFields,
  } as never);
  const list = (limit = 50, cursor?: string) =>
    withSystemScopeActingFor(ADMIN, 'test: task history', () => service.list(TASK, { limit, ...(cursor ? { cursor } : {}) }, 'en'));
  return { list, execute };
}

describe('TaskHistoryService — values from the Task’s own store (#470)', () => {
  it('serves the stored values in place of the names', async () => {
    const { list, execute } = build(
      [{ before: { number: 'TASK-1' }, after: { number: 'TASK-1', changedFields: ['title'], valueChangeId: V1 } }],
      [{ id: V1, taskId: TASK, before: { title: 'Call back' }, after: { title: 'Call back today' } }],
    );
    const page = await list();
    expect(page.data[0]).toMatchObject({
      before: { number: 'TASK-1', title: 'Call back' },
      after: { number: 'TASK-1', title: 'Call back today' },
    });
    expect(page.data[0]?.after).not.toHaveProperty('valueChangeId');
    expect(execute.mock.calls[0]?.[1]).toEqual([TASK, `{${V1}}`]);
  });

  it('reads only this Task’s rows: a pointer to another Task’s row serves the names, never its values', async () => {
    const { list } = build(
      [{ before: null, after: { changedFields: ['title'], valueChangeId: V1 } }],
      [{ id: V1, taskId: OTHER_TASK, before: null, after: { title: 'Not yours' } }],
    );
    const page = await list();
    expect(page.data[0]?.after).toEqual({ changedFields: ['title'] });
  });

  it('blanks a stored context note when the reader may not see the context the entry names', async () => {
    const { list } = build(
      [{ before: null, after: { contextType: 'project', contextId: 'p-1', changedFields: ['contextNote'], valueChangeId: V1 } }],
      [{ id: V1, taskId: TASK, before: null, after: { contextNote: 'From PRJ-1' } }],
      false,
    );
    const page = await list();
    expect(page.data[0]?.after).toEqual({ contextType: null, contextId: null, contextNote: null });
  });

  // Issue #3628 — told apart from the system, and never named: the reader's reach may not show the person.
  it('says that a customer wrote an entry, without a name', async () => {
    const { list } = build([
      { before: null, after: { title: 'A' }, customerId: '00000000-0000-4000-8000-0000000004c1' },
      { before: null, after: { title: 'B' } },
    ]);
    expect((await list()).data.map((item) => item.actor)).toEqual([
      { kind: 'customer', id: null, name: null },
      { kind: 'system', id: null, name: null },
    ]);
  });

  it('serves an entry written before #470 as it is stored, and reads no store for it', async () => {
    const { list, execute } = build([{ before: { title: 'Old' }, after: { title: 'Older' } }]);
    const page = await list();
    expect(page.data[0]).toMatchObject({ before: { title: 'Old' }, after: { title: 'Older' } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('serves the code the caller named itself with, of a new entry and of one recorded before 0.116.0 (#2720)', async () => {
    const { list } = build([
      { before: { status: 'open' }, after: { status: 'done' }, callerSource: 'erp.sync' },
      { before: { status: 'open' }, after: { status: 'done', source: 'erp.sync' } },
      { before: { status: 'open' }, after: { status: 'done' } },
    ]);
    const { data } = await list();
    expect(data.map((row) => row.callerSource)).toEqual(['erp.sync', 'erp.sync', null]);
    for (const row of data) expect(row.after).toEqual({ status: 'done' });
  });
});

/**
 * Owner ruling (2026-11-10, #470; feature 162 P2 = a, as CRM and Projects): a
 * Task's custom-field values — and the names of the changed ones — are served
 * in its history only to a reader holding `custom_fields:read`.
 */
describe('TaskHistoryService — custom fields need custom_fields:read', () => {
  const entries = [
    { before: null, after: { number: 'TASK-1', changedCustomFields: ['risk'], valueChangeId: V1 } },
    // Written before #470: the values are in the audit row itself (O-4).
    { before: { customFieldValues: { risk: 'low' } }, after: { customFieldValues: { risk: 'high' } } },
  ];
  const stored = [{ id: V1, taskId: TASK, before: null, after: { customFieldValues: { risk: 'S470-CF' } } }];

  it('serves them to a reader who may read custom fields', async () => {
    const page = await build(entries, stored, true, true).list();
    expect(page.data[0]?.after).toEqual({ number: 'TASK-1', customFieldValues: { risk: 'S470-CF' } });
    expect(page.data[1]).toMatchObject({ before: { customFieldValues: { risk: 'low' } } });
  });

  it('serves neither the values nor the names to one who may not — new entries and old alike', async () => {
    const page = await build(entries, stored, true, false).list();
    expect(JSON.stringify(page.data)).not.toContain('risk');
    expect(page.data[0]?.after).toEqual({ number: 'TASK-1' });
    expect(page.data[1]).toMatchObject({ before: {}, after: {} });
  });

  it('still hides the names when no row is found', async () => {
    const page = await build([{ before: null, after: { changedCustomFields: ['risk'] } }], [], true, false).list();
    expect(page.data[0]?.after).toEqual({});
  });
});

/**
 * Issue #1989 — a removal's after-state may carry write notes (a port caller's
 * `source`) and no field of the removed reminder (`specs/conventions/audit-state.md`
 * §8). Who set the reminder and whom it names are read from the side that
 * carries them, not from whichever side is not null.
 */
describe('showsReminder — reads the side that names the reminder (#1989)', () => {
  const READER = '00000000-0000-4000-8000-0000000019a1';
  const removed = {
    reminderId: '00000000-0000-4000-8000-0000000019b1',
    mode: 'absolute',
    recipientIds: [READER],
    createdById: READER,
  };

  it('shows a removal its setter reads, when the after-state carries only the caller’s source', () => {
    expect(
      showsReminder({ action: 'tasks.reminder.remove', stateBefore: removed, stateAfter: { source: 'x' } }, READER),
    ).toBe(true);
  });

  it('shows a removal to a recipient, when the after-state carries only the caller’s source', () => {
    expect(
      showsReminder(
        { action: 'tasks.reminder.remove', stateBefore: { ...removed, createdById: ADMIN }, stateAfter: { source: 'x' } },
        READER,
      ),
    ).toBe(true);
  });

  it('still hides a removal from a reader it does not name', () => {
    expect(
      showsReminder({ action: 'tasks.reminder.remove', stateBefore: removed, stateAfter: { source: 'x' } }, ADMIN),
    ).toBe(false);
  });

  it('reads an addition from its after-state, its setter being the actor', () => {
    expect(
      showsReminder(
        { action: 'tasks.reminder.add', actorAdminUserId: READER, stateBefore: null, stateAfter: { recipientIds: [] } },
        READER,
      ),
    ).toBe(true);
  });
});

/**
 * Issue #2535 — a relative reminder moved with the due date is recorded as its
 * own `tasks.reminder.moved_with_due` entry, naming its setter and recipients,
 * so the reminder filter shows it to them alone. Entries the time-zone pass
 * wrote before carry `remindersMoved`, a count of reminders nobody may be
 * credited with seeing: the history serves them without it, and leaves out an
 * entry that recorded nothing else (O-4: the stored rows stay as they are).
 */
describe('reminders moved with the due date (#2535)', () => {
  const SETTER = '00000000-0000-4000-8000-0000000025a1';
  const NAMED = '00000000-0000-4000-8000-0000000025a2';
  const moved = {
    action: 'tasks.reminder.moved_with_due',
    stateBefore: {
      reminderId: '00000000-0000-4000-8000-0000000025b1',
      mode: 'relative',
      offsetMinutes: 60,
      remindAt: '2032-03-10T09:00:00.000Z',
      recipientIds: [NAMED],
      createdById: SETTER,
    },
    stateAfter: {
      reminderId: '00000000-0000-4000-8000-0000000025b1',
      mode: 'relative',
      offsetMinutes: 60,
      remindAt: '2032-03-11T09:00:00.000Z',
      recipientIds: [NAMED],
      createdById: SETTER,
      reason: 'due_changed',
    },
  };

  it('shows a moved reminder to whoever set it and to those it names, and to nobody else', () => {
    expect(showsReminder(moved, SETTER)).toBe(true);
    expect(showsReminder(moved, NAMED)).toBe(true);
    expect(showsReminder(moved, ADMIN)).toBe(false);
    expect(showsReminder(moved, null)).toBe(false);
  });

  it('serves a stored time-zone entry without its count of moved reminders', async () => {
    const { list } = build([
      { before: { dueOn: '2032-03-13' }, after: { dueOn: '2032-03-12', remindersMoved: 2, reason: 'time_zone_changed' } },
    ]);
    const page = await list();
    expect(page.data).toHaveLength(1);
    expect(page.data[0]).toMatchObject({ before: { dueOn: '2032-03-13' } });
    expect(page.data[0]?.after).toEqual({ dueOn: '2032-03-12', reason: 'time_zone_changed' });
  });

  it('leaves out a stored time-zone entry that recorded only moved reminders, and pages over what it shows', async () => {
    const entries = [
      { action: 'tasks.task.update', before: { dueOn: '2032-03-12' }, after: { dueOn: '2032-03-12', remindersMoved: 1, reason: 'time_zone_changed' } },
      { action: 'tasks.task.update', before: { dueOn: '2032-03-13' }, after: { dueOn: '2032-03-12', remindersMoved: 0, reason: 'time_zone_changed' } },
      { action: 'tasks.task.create', before: null, after: { number: 'TASK-1' } },
    ];
    const all = await build(entries).list();
    expect(all.data.map((entry) => entry.id)).toEqual(['entry-1', 'entry-2']);
    expect(JSON.stringify(all.data)).not.toContain('remindersMoved');

    const first = await build(entries).list(1);
    expect(first.data.map((entry) => entry.id)).toEqual(['entry-1']);
    expect(first.pagination.hasMore).toBe(true);
    const second = await build(entries).list(1, first.pagination.cursor ?? undefined);
    expect(second.data.map((entry) => entry.id)).toEqual(['entry-2']);
    expect(second.pagination.hasMore).toBe(false);
  });
});
