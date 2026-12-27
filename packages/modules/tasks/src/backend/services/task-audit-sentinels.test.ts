/**
 * The audit-state rule for Tasks (`specs/conventions/audit-state.md`, D-288,
 * issue #470; owner ruling O-1 2026-11-10: a title is a value): the platform
 * audit log carries **names and structure** of a Task, never its values. The
 * values the Task's history shows live in `task_value_changes`, written in the
 * same Command.
 *
 * One sentinel test per Command that writes a Task's values, each run through
 * the **real** `CommandBus` with a recording audit port and an in-memory
 * EntityManager: what is under test is what the Command hands the bus.
 */
import { AssertionError } from 'node:assert';
import { describe, expect, it, vi } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Task } from '../entities/task.entity.js';
import { TaskAttachmentService } from './attachment-service.js';
import {
  changeTaskCustomFieldsCommand,
  createTaskCommand,
  deleteTaskCommand,
  rederiveTaskDueCommand,
  updateTaskCommand,
} from './task-commands.js';

// ---------------------------------------------------------------------------
// A local copy of `expectNoAuditValues` from `@endora-commerce/test-kit/audit`
// (#1004): this branch is not stacked on it. Replace with the import once
// #1004 has merged.
// ---------------------------------------------------------------------------
type Sentinel = string | number;

function expectNoAuditValues(entries: readonly RecordAuditInput[], sentinels: readonly Sentinel[]): void {
  if (entries.length === 0) throw new AssertionError({ message: 'no audit entry to inspect' });
  const leaks: string[] = [];
  const hit = (text: string, sentinel: Sentinel) =>
    typeof sentinel === 'number' ? text.includes(String(sentinel)) : text.toLowerCase().includes(sentinel.toLowerCase());
  const walk = (value: unknown, path: string): void => {
    if (value === null || value === undefined || value instanceof Date) return;
    if (Array.isArray(value)) return value.forEach((item, index) => walk(item, `${path}[${index}]`));
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        for (const sentinel of sentinels) if (typeof sentinel === 'string' && hit(key, sentinel)) leaks.push(`${path}{${key}}`);
        walk(child, `${path}.${key}`);
      }
      return;
    }
    for (const sentinel of sentinels) {
      if (typeof value === 'number' ? value === sentinel : hit(String(value), sentinel)) leaks.push(`${path} = ${JSON.stringify(value)}`);
    }
  };
  entries.forEach((entry, index) => {
    walk(entry.stateBefore, `[${index}] ${entry.action} stateBefore`);
    walk(entry.stateAfter, `[${index}] ${entry.action} stateAfter`);
  });
  if (leaks.length > 0) throw new AssertionError({ message: `the audit log carries tenant-scoped values:\n  ${leaks.join('\n  ')}` });
}
// ---------------------------------------------------------------------------

const ADMIN = '00000000-0000-4000-8000-0000000004a1';
const ASSET = '00000000-0000-4000-8000-0000000004e1';
const S = {
  title: 'S470-TITLE',
  titleNew: 'S470-TITLE-NEW',
  note: 'S470-NOTE',
  customField: 'S470-CF',
  customFieldNew: 'S470-CF-NEW',
  file: 'S470-FILE.pdf',
} as const;
const SENTINELS: readonly Sentinel[] = Object.values(S);

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

/** Enough of MikroORM's EntityManager for the Commands under test, keyed by class name. */
class FakeEm {
  readonly tables = new Map<string, Row[]>();
  #sequence = 0;
  table(name: string): Row[] {
    let rows = this.tables.get(name);
    if (!rows) this.tables.set(name, (rows = []));
    return rows;
  }
  #matches(row: Row, where: Where = {}): boolean {
    return Object.entries(where).every(([key, wanted]) =>
      wanted !== null && typeof wanted === 'object' && !Array.isArray(wanted) ? true : row[key] === wanted,
    );
  }
  create<T extends object>(entity: new () => T, data: Partial<T>): T {
    const row = Object.assign(new entity(), data);
    this.table(entity.name).push(row as Row);
    return row;
  }
  async findOne(entity: { name: string }, where: Where): Promise<Row | null> {
    return this.table(entity.name).find((row) => this.#matches(row, where)) ?? null;
  }
  async find(entity: { name: string }, where: Where = {}): Promise<Row[]> {
    return this.table(entity.name).filter((row) => this.#matches(row, where));
  }
  remove(row: object): this {
    const rows = this.table(row.constructor.name);
    rows.splice(rows.indexOf(row as Row), 1);
    return this;
  }
  async nativeDelete(entity: { name: string }, where: Where): Promise<number> {
    const rows = this.table(entity.name);
    const doomed = rows.filter((row) => this.#matches(row, where));
    for (const row of doomed) rows.splice(rows.indexOf(row), 1);
    return doomed.length;
  }
  /**
   * The raw statements the Commands under test run: the Task number sequence,
   * and the relative reminders `followDueMoment` reads, moves and removes —
   * rows kept under their column names in `task_reminders` and
   * `task_reminder_deliveries`.
   */
  async execute(sql: string, params: unknown[] = []): Promise<Row[]> {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text.includes('nextval')) return [{ value: (this.#sequence += 1) }];
    const reminders = this.table('task_reminders');
    const relativeOf = (taskId: unknown) =>
      reminders.filter((row) => row['task_id'] === taskId && row['mode'] === 'relative');
    if (/^select .* from "task_reminders"/.test(text)) return relativeOf(params[0]).map((row) => ({ ...row }));
    if (text.startsWith('update "task_reminders"')) {
      const [remindAt, id, previous] = params as [Date, string, Date];
      const row = reminders.find(
        (candidate) => candidate['id'] === id && (candidate['remind_at'] as Date).getTime() === new Date(previous).getTime(),
      );
      if (!row) return [];
      row['remind_at'] = new Date(remindAt);
      return [{ id }];
    }
    if (text.startsWith('delete from "task_reminder_deliveries"')) {
      const deliveries = this.table('task_reminder_deliveries');
      const doomed = deliveries.filter((row) => row['reminder_id'] === params[0]);
      for (const row of doomed) deliveries.splice(deliveries.indexOf(row), 1);
      return [];
    }
    if (text.startsWith('delete from "task_reminders"')) {
      const doomed = text.includes('"task_id" = ?')
        ? relativeOf(params[0])
        : reminders.filter((row) => row['id'] === params[0] && row['mode'] === 'relative');
      for (const row of doomed) reminders.splice(reminders.indexOf(row), 1);
      return doomed.map((row) => ({ ...row }));
    }
    return [];
  }
  async flush(): Promise<void> {}
  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }
  fork(): this {
    return this;
  }
  valueChanges(): Row[] {
    return this.table('TaskValueChange');
  }
}

function harness() {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const auditLog = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('a Command records through recordWithin');
    },
    query: async () => [],
    findByObjectIds: async () => [],
    queryFacets: async () => ({ actions: [], objectTypes: [] }),
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const commandBus = new CommandBus({ em } as never, auditLog as never, events as never);
  return { em, entries, commandBus, auditLog };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN, 'tasks audit-state sentinel test', fn);
}

function seedTask(em: FakeEm): Task {
  return em.create(Task, {
    id: '00000000-0000-4000-8000-0000000004b1',
    number: 'TASK-000470',
    title: S.title,
    description: 'plain',
    status: 'open',
    contextNote: S.note,
    customFieldValues: { risk: S.customField },
  } as never);
}

function storedFor(h: ReturnType<typeof harness>, entry: RecordAuditInput): Row {
  const pointer = (entry.stateAfter?.valueChangeId ?? entry.stateBefore?.valueChangeId) as string | undefined;
  expect(pointer, `${entry.action} carries a valueChangeId`).toEqual(expect.any(String));
  const row = h.em.valueChanges().find((change) => change.id === pointer);
  expect(row?.taskId, `${entry.action}'s value-store row`).toBe(entry.objectId);
  return row as Row;
}

describe('tasks audit state carries names, never values (#470)', () => {
  it('tasks.task.create — title, context note and custom-field values go to the store', async () => {
    const h = harness();
    await asAdmin(() =>
      h.commandBus.run(
        createTaskCommand(null, {
          title: S.title,
          description: 'plain',
          assigneeIds: [],
          dueOn: null,
          contextNote: S.note,
          status: 'open',
          customFieldValues: { risk: S.customField },
        }),
      ),
    );
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.stateAfter).toMatchObject({ changedFields: ['contextNote', 'title'], changedCustomFields: ['risk'] });
    expect(storedFor(h, h.entries[0]!)).toMatchObject({
      before: null,
      after: { title: S.title, contextNote: S.note, customFieldValues: { risk: S.customField } },
    });
  });

  it('tasks.task.update — a new title goes to the store, the entry names it', async () => {
    const h = harness();
    seedTask(h.em);
    await asAdmin(() =>
      h.commandBus.run(updateTaskCommand('00000000-0000-4000-8000-0000000004b1', { title: S.titleNew }, { timeZone: 'Europe/Warsaw' })),
    );
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.stateAfter).toMatchObject({ changedFields: ['title'] });
    expect(storedFor(h, h.entries[0]!)).toMatchObject({ before: { title: S.title }, after: { title: S.titleNew } });
  });

  it('tasks.task.custom_fields_change — the values go to the store, the entry names the keys', async () => {
    const h = harness();
    seedTask(h.em);
    await asAdmin(() =>
      h.commandBus.run(changeTaskCustomFieldsCommand('00000000-0000-4000-8000-0000000004b1', async () => ({ risk: S.customFieldNew }))),
    );
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.stateAfter).toMatchObject({ changedCustomFields: ['risk'] });
    expect(storedFor(h, h.entries[0]!)).toMatchObject({
      before: { customFieldValues: { risk: S.customField } },
      after: { customFieldValues: { risk: S.customFieldNew } },
    });
  });

  it('tasks.task.delete — the entry says which Task by its number', async () => {
    const h = harness();
    seedTask(h.em);
    await asAdmin(() => h.commandBus.run(deleteTaskCommand('00000000-0000-4000-8000-0000000004b1', h.auditLog as never)));
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries.find((entry) => entry.action === 'tasks.task.delete')?.stateBefore).toMatchObject({
      number: 'TASK-000470',
    });
  });

  it('tasks.attachment.add — the file name goes to the store', async () => {
    const h = harness();
    const task = seedTask(h.em);
    const asset = { id: ASSET, filename: S.file, mimeType: 'application/pdf', visibility: 'private', sizeBytes: '10' };
    const service = new TaskAttachmentService({
      emFactory: () => h.em,
      commandBus: h.commandBus,
      access: {
        loadVisible: async () => ({ id: task.id }),
        assertMayChange: () => undefined,
        visibleIds: async (ids: readonly string[]) => new Set(ids),
      },
      assets: {
        findById: async () => asset,
        findByIds: async () => [asset],
        visibleToCaller: async (ids: readonly string[]) => new Set(ids),
        resolveUrls: async (ids: readonly string[]) => new Map(ids.map((id) => [id, '/files/x'])),
      },
      assetsLibrary: {},
      adminUsers: { findByIds: async () => [] },
    } as never);
    await asAdmin(() => service.add(task.id, ASSET, 'en'));
    expectNoAuditValues(h.entries, SENTINELS);
    expect(h.entries[0]?.stateAfter).toMatchObject({ attachmentId: expect.any(String), changedFields: ['fileName'] });
    expect(storedFor(h, h.entries[0]!)).toMatchObject({ before: null, after: { fileName: S.file } });
  });

  it('tasks.task.update for a changed time zone (#505) — the dates and the reason, never a value', async () => {
    const h = harness();
    const task = seedTask(h.em);
    task.dueAt = new Date('2032-03-12T03:30:00.000Z');
    task.dueOn = '2032-03-12';
    await asAdmin(() =>
      h.commandBus.run(
        rederiveTaskDueCommand(task.id, {
          seen: { dueOn: '2032-03-12', dueAt: '2032-03-12T03:30:00.000Z' },
          dueOn: '2032-03-11',
          moment: null,
        }),
      ),
    );
    expectNoAuditValues(h.entries, SENTINELS);
    expect(task.dueOn).toBe('2032-03-11');
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'tasks.task.update', objectId: task.id });
    // #2535 — no count of reminders: it would tell every reader that hidden reminders moved.
    expect(h.entries[0]?.stateBefore).toEqual({ dueOn: '2032-03-12' });
    expect(h.entries[0]?.stateAfter).toEqual({ dueOn: '2032-03-11', reason: 'time_zone_changed' });
    const { TASKS_AUDIT_KEYS } = await import('./task-audit-state.js');
    const keys = [...Object.keys(h.entries[0]!.stateBefore ?? {}), ...Object.keys(h.entries[0]!.stateAfter ?? {})];
    expect(keys.filter((key) => !TASKS_AUDIT_KEYS.has(key))).toEqual([]);
  });

  it('tasks.task.update for a changed time zone leaves a Task whose due moment moved meanwhile, and records nothing', async () => {
    const h = harness();
    const task = seedTask(h.em);
    task.dueAt = new Date('2032-03-12T03:30:00.000Z');
    task.dueOn = '2032-03-12';
    await asAdmin(() =>
      h.commandBus.run(
        rederiveTaskDueCommand(task.id, {
          seen: { dueOn: '2032-03-12', dueAt: '2032-03-12T09:00:00.000Z' },
          dueOn: '2032-03-11',
          moment: null,
        }),
      ),
    );
    expect(task.dueOn).toBe('2032-03-12');
    expect(h.entries).toEqual([]);
  });

  it('does not list `source`: a port caller’s code is the entry’s own `callerSource` (issue #2672)', async () => {
    const { TASKS_AUDIT_KEYS } = await import('./task-audit-state.js');
    expect(TASKS_AUDIT_KEYS.has('source')).toBe(false);
  });

  it('holds the snapshot to TASKS_AUDIT_KEYS', async () => {
    const { TASKS_AUDIT_KEYS, auditSnapshot } = await import('./task-commands.js').then(async (commands) => ({
      ...(await import('./task-audit-state.js')),
      auditSnapshot: commands.auditSnapshot,
    }));
    const h = harness();
    const keys = Object.keys(auditSnapshot(seedTask(h.em)));
    expect(keys.filter((key) => !TASKS_AUDIT_KEYS.has(key))).toEqual([]);
  });
});


/**
 * Issue #2535 — a relative reminder that follows a changed due moment is
 * recorded as its own entry, `tasks.reminder.moved_with_due`, filed under the
 * Task: a child Command of the one that moved the due moment, naming the
 * reminder's setter and recipients, so the history's per-reader reminder filter
 * keeps it from anyone else. Whichever Command moved it — an operator's due-date
 * edit or the time-zone pass — the entry is the same but for its `reason`.
 */
describe('relative reminders that follow the due moment are recorded per reminder (#2535)', () => {
  const TASK_ID = '00000000-0000-4000-8000-0000000004b1';
  const SETTER = '00000000-0000-4000-8000-0000000025a1';
  const NAMED = '00000000-0000-4000-8000-0000000025a2';
  const FIRST = '00000000-0000-4000-8000-0000000025b1';
  const SECOND = '00000000-0000-4000-8000-0000000025b2';
  const ABSOLUTE = '00000000-0000-4000-8000-0000000025b3';

  function seedReminder(h: ReturnType<typeof harness>, row: { id: string; mode: 'relative' | 'absolute'; offset: number | null; at: string }) {
    h.em.table('task_reminders').push({
      id: row.id,
      task_id: TASK_ID,
      mode: row.mode,
      offset_minutes: row.offset,
      remind_at: new Date(row.at),
      recipient_admin_user_ids: [SETTER, NAMED],
      created_by_admin_user_id: SETTER,
    });
    h.em.table('task_reminder_deliveries').push({ reminder_id: row.id, admin_user_id: SETTER, outcome: 'delivered' });
  }

  const reminderEntries = (h: ReturnType<typeof harness>, action: string) =>
    h.entries.filter((entry) => entry.action === action);

  async function expectReminderKeys(entries: readonly RecordAuditInput[]): Promise<void> {
    const { TASK_REMINDER_AUDIT_KEYS } = (await import('./task-audit-state.js')) as unknown as {
      TASK_REMINDER_AUDIT_KEYS: ReadonlySet<string>;
    };
    expect(TASK_REMINDER_AUDIT_KEYS, 'task-audit-state.ts exports TASK_REMINDER_AUDIT_KEYS').toBeInstanceOf(Set);
    const keys = entries.flatMap((entry) => [...Object.keys(entry.stateBefore ?? {}), ...Object.keys(entry.stateAfter ?? {})]);
    expect(keys.filter((key) => !TASK_REMINDER_AUDIT_KEYS.has(key))).toEqual([]);
  }

  it('an operator’s due-date edit records the parent entry and one moved_with_due per moved reminder', async () => {
    const h = harness();
    const task = seedTask(h.em);
    task.dueAt = new Date('2032-03-10T10:00:00.000Z');
    task.dueOn = '2032-03-10';
    seedReminder(h, { id: FIRST, mode: 'relative', offset: 60, at: '2032-03-10T09:00:00.000Z' });
    seedReminder(h, { id: SECOND, mode: 'relative', offset: 1440, at: '2032-03-09T10:00:00.000Z' });
    seedReminder(h, { id: ABSOLUTE, mode: 'absolute', offset: null, at: '2032-03-08T08:00:00.000Z' });

    await asAdmin(() =>
      h.commandBus.run(updateTaskCommand(TASK_ID, { dueAt: new Date('2032-03-11T15:30:00.000Z') }, { timeZone: 'Europe/Warsaw' })),
    );

    expectNoAuditValues(h.entries, SENTINELS);
    const moved = reminderEntries(h, 'tasks.reminder.moved_with_due');
    expect(moved).toHaveLength(2);
    const byId = new Map(moved.map((entry) => [entry.stateBefore?.['reminderId'], entry]));
    expect(byId.get(FIRST)).toMatchObject({
      objectType: 'task',
      objectId: TASK_ID,
      actorAdminUserId: ADMIN,
      stateBefore: {
        reminderId: FIRST,
        mode: 'relative',
        offsetMinutes: 60,
        remindAt: '2032-03-10T09:00:00.000Z',
        recipientIds: [SETTER, NAMED],
        createdById: SETTER,
      },
      stateAfter: {
        reminderId: FIRST,
        mode: 'relative',
        offsetMinutes: 60,
        remindAt: '2032-03-11T14:30:00.000Z',
        recipientIds: [SETTER, NAMED],
        createdById: SETTER,
        reason: 'due_changed',
      },
    });
    expect(byId.get(SECOND)?.stateAfter).toMatchObject({ remindAt: '2032-03-10T15:30:00.000Z', reason: 'due_changed' });
    // Each moved reminder fires again; the absolute one is neither moved nor re-armed.
    expect(h.em.table('task_reminder_deliveries').map((row) => row['reminder_id'])).toEqual([ABSOLUTE]);

    const parent = reminderEntries(h, 'tasks.task.update');
    expect(parent).toHaveLength(1);
    expect(parent[0]?.stateAfter).not.toHaveProperty('remindersMoved');
    await expectReminderKeys(moved);
  });

  it('records nothing for a reminder already at its moment', async () => {
    const h = harness();
    const task = seedTask(h.em);
    task.dueAt = new Date('2032-03-10T10:00:00.000Z');
    seedReminder(h, { id: FIRST, mode: 'relative', offset: 60, at: '2032-03-11T14:30:00.000Z' });

    await asAdmin(() =>
      h.commandBus.run(updateTaskCommand(TASK_ID, { dueAt: new Date('2032-03-11T15:30:00.000Z') }, { timeZone: 'Europe/Warsaw' })),
    );

    expect(reminderEntries(h, 'tasks.reminder.moved_with_due')).toEqual([]);
    expect(h.em.table('task_reminder_deliveries')).toHaveLength(1);
  });

  it('the time-zone pass on a date-only Task records no Task entry, and one moved_with_due per reminder', async () => {
    const h = harness();
    const task = seedTask(h.em);
    task.dueOn = '2032-03-12';
    seedReminder(h, { id: FIRST, mode: 'relative', offset: 60, at: '2032-03-12T07:00:00.000Z' });

    const changed = await asAdmin(() =>
      h.commandBus.run(
        rederiveTaskDueCommand(TASK_ID, {
          seen: { dueOn: '2032-03-12', dueAt: null },
          dueOn: null,
          moment: new Date('2032-03-12T13:00:00.000Z'),
        }),
      ),
    );

    expect(changed).toBe(true);
    expectNoAuditValues(h.entries, SENTINELS);
    expect(reminderEntries(h, 'tasks.task.update')).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'tasks.reminder.moved_with_due',
      objectType: 'task',
      objectId: TASK_ID,
      stateBefore: { reminderId: FIRST, remindAt: '2032-03-12T07:00:00.000Z', createdById: SETTER, recipientIds: [SETTER, NAMED] },
      stateAfter: { reminderId: FIRST, remindAt: '2032-03-12T12:00:00.000Z', reason: 'time_zone_changed' },
    });
    await expectReminderKeys(h.entries);
  });

  it('a cleared due date removes each relative reminder with the state it recorded before (#2535)', async () => {
    const h = harness();
    const task = seedTask(h.em);
    task.dueOn = '2032-03-12';
    seedReminder(h, { id: FIRST, mode: 'relative', offset: 60, at: '2032-03-12T07:00:00.000Z' });
    seedReminder(h, { id: ABSOLUTE, mode: 'absolute', offset: null, at: '2032-03-08T08:00:00.000Z' });

    await asAdmin(() => h.commandBus.run(updateTaskCommand(TASK_ID, { dueOn: null }, { timeZone: 'Europe/Warsaw' })));

    expectNoAuditValues(h.entries, SENTINELS);
    const removed = reminderEntries(h, 'tasks.reminder.removed_with_due');
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatchObject({ objectType: 'task', objectId: TASK_ID, actorAdminUserId: ADMIN, stateAfter: null });
    expect(removed[0]?.stateBefore).toEqual({
      reminderId: FIRST,
      mode: 'relative',
      offsetMinutes: 60,
      remindAt: '2032-03-12T07:00:00.000Z',
      recipientIds: [SETTER, NAMED],
      createdById: SETTER,
    });
    expect(h.em.table('task_reminders').map((row) => row['id'])).toEqual([ABSOLUTE]);
    expect(reminderEntries(h, 'tasks.task.update')).toHaveLength(1);
    await expectReminderKeys(removed);
  });
});
