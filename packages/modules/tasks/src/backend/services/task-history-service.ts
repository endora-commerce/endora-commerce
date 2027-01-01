import type {
  AdminUserReadPort,
  RecordHistoryPage,
  RecordHistoryQuery,
  TranslationLanguage,
} from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  readRecordHistory,
  withoutCustomFields,
  type AuditPort,
  type RecordHistoryStates,
  type RecordValueChange,
} from '@endora-commerce/platform/kernel';
import { personNamer } from './person-name.js';
import { actingAdminUserId, type TaskAccess } from './task-access.js';
import { taskNotFound } from './task-errors.js';
import type { TaskService } from './task-service.js';
import type { TaskVisibility } from './task-visibility.js';

/** The object type every Command about a Task is recorded under. */
export const TASK_AUDIT_OBJECT_TYPE = 'task';

export interface TaskHistoryServiceDeps {
  /** Reads the Task's own value store (#470), by the id of a Task the reader may see. */
  emFactory: () => EntityManager;
  tasks: Pick<TaskService, 'findVisibleRow'>;
  /** Whether the reader may see a context an entry names — the Task may have left it since. */
  visibility: Pick<TaskVisibility, 'canSeeContext'>;
  /** Which of the Tasks an entry names the reader may see. */
  access: Pick<TaskAccess, 'visibleIds'>;
  /** The kernel's audit port — a platform service. */
  auditLog: Pick<AuditPort, 'query'>;
  /** `admin_users`' read port — lazy, resolved per call. */
  adminUsers: AdminUserReadPort;
  /** A sentence of this module's bundle in the reader's language. */
  translate: (key: string, language: TranslationLanguage) => Promise<string>;
  /**
   * Whether the reader holds `custom_fields:read` (owner ruling 2026-11-10,
   * #470; feature 162 P2 = a, as CRM and Projects). Without it no entry serves
   * a Task's custom-field values, nor the names of the changed ones.
   */
  mayReadCustomFields: () => Promise<boolean>;
}

/**
 * `GET /tasks/:id/history` — **the audit log is the history**: every write of
 * a Task is a Command recorded against `task` and its id. The Task is read
 * through the visibility seam first, so a Task the caller may not see answers
 * 404 here exactly as it does by id. Served to `tasks:read`, not
 * `audit_log:read`.
 *
 * Audit states carry no description text (`task-commands.ts`), so an entry
 * resolves no reference tokens: `references` is always empty.
 *
 * Seeing the Task today does not mean seeing every context it was ever in: a
 * Task that left a Project the reader may not see still names it in its older
 * entries. Such a context is served blank — its type, id, group and note —
 * as {@link withoutContext} states (T144 F4).
 *
 * Nor does it mean seeing every Task an entry names (T093 F3): a related or
 * parent Task the reader may not see — private, a draft, in a hidden context,
 * or deleted — is served as `null`, the same as no Task at all
 * ({@link TASK_ID_KEYS}).
 *
 * And a reminder is shown only to whoever set it and to those it names, as
 * `GET /tasks/:id/reminders` shows it (admin-api §1): any other reader's
 * history **leaves out** a `tasks.reminder.*` entry altogether, as the
 * reminders list leaves the reminder out — redacting its state would still
 * say that a reminder exists. Paging counts the entries the reader is shown.
 * A relative reminder moved or removed with the due moment is such an entry
 * too, `tasks.reminder.moved_with_due` / `.removed_with_due`, written by the
 * Command that moved the due moment (issue #2535).
 *
 * Entries the time-zone pass wrote before #2535 counted the reminders it
 * moved as `remindersMoved` on the `tasks.task.update` entry every reader is
 * shown. The stored rows stay as they are (O-4); the history serves them
 * without the count, and leaves out one that recorded nothing else — its due
 * date unchanged ({@link recordsOnlyRemindersMoved}) — before paging.
 */
const CONTEXT_KEYS = ['contextType', 'contextId', 'contextGroupId', 'contextNote'] as const;

/** The audited keys whose value is a Task's id (relation and hierarchy entries). */
export const TASK_ID_KEYS = ['relatedTaskId', 'parentTaskId'] as const;

/** The action prefix of every entry about one reminder. */
const REMINDER_ACTION_PREFIX = 'tasks.reminder.';

function asRecord(state: unknown): Record<string, unknown> | null {
  return state !== null && typeof state === 'object' && !Array.isArray(state) ? (state as Record<string, unknown>) : null;
}

/** The Task ids an audited state names. */
function taskIdsOf(state: unknown): string[] {
  const record = asRecord(state);
  if (!record) return [];
  return TASK_ID_KEYS.map((key) => record[key]).filter((value): value is string => typeof value === 'string');
}

/**
 * Whether `reader` may be shown a reminder entry: they set the reminder or it
 * names them. The setter is recorded as `createdById`; an entry recording a
 * reminder being set names no setter but its actor, who set it.
 *
 * Both are read from the side that carries them, not from whichever side is
 * not `null`: a removal may record an after-state holding only notes about
 * the write — never a field of the removed reminder
 * (`specs/conventions/audit-state.md` §8), as a port write recorded before
 * issue #2672 did with its caller's `source` — beside the reminder in
 * `stateBefore` (issue #1989).
 */
export function showsReminder(
  entry: { action: string; actorAdminUserId?: string | null; stateBefore?: unknown; stateAfter?: unknown },
  reader: string | null,
): boolean {
  if (!entry.action.startsWith(REMINDER_ACTION_PREFIX)) return true;
  if (reader === null) return false;
  const namesReminder = (record: Record<string, unknown> | null): Record<string, unknown> | null =>
    record && ('createdById' in record || 'recipientIds' in record) ? record : null;
  const state =
    namesReminder(asRecord(entry.stateAfter)) ??
    namesReminder(asRecord(entry.stateBefore)) ??
    asRecord(entry.stateAfter) ??
    asRecord(entry.stateBefore);
  if (!state) return false;
  const setter = typeof state['createdById'] === 'string'
    ? state['createdById']
    : entry.action === 'tasks.reminder.add' ? (entry.actorAdminUserId ?? null) : null;
  if (setter === reader) return true;
  return Array.isArray(state['recipientIds']) && state['recipientIds'].includes(reader);
}

/** The count of moved reminders a time-zone entry carried before #2535. */
const REMINDERS_MOVED_KEY = 'remindersMoved';

/** An audited state without the count of moved reminders a stored time-zone entry carries (#2535). */
export function withoutRemindersMoved(state: unknown): unknown {
  const record = asRecord(state);
  if (!record || !Object.hasOwn(record, REMINDERS_MOVED_KEY)) return state;
  const out = { ...record };
  delete out[REMINDERS_MOVED_KEY];
  return out;
}

/**
 * Whether an entry is a stored time-zone `tasks.task.update` that recorded
 * only reminders moving (#2535): its due date is the same on both sides, so
 * the entry exists because reminders moved — reminders the reader may not be
 * shown, and nobody can be credited with seeing. Since #2535 such a move is
 * recorded per reminder instead, and the Command records no entry of its own.
 */
export function recordsOnlyRemindersMoved(entry: { action: string; stateBefore?: unknown; stateAfter?: unknown }): boolean {
  if (entry.action !== 'tasks.task.update') return false;
  const before = asRecord(entry.stateBefore);
  const after = asRecord(entry.stateAfter);
  if (!before || !after || after['reason'] !== 'time_zone_changed') return false;
  return (before['dueOn'] ?? null) === (after['dueOn'] ?? null);
}

/** An audited state with its context blanked. */
export function withoutContext(state: Record<string, unknown>): Record<string, unknown> {
  const out = { ...state };
  for (const key of CONTEXT_KEYS) if (Object.hasOwn(out, key)) out[key] = null;
  return out;
}

/** The context an audited state names, if any. */
function contextOf(state: unknown): { contextType: string; contextId: string } | null {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return null;
  const { contextType, contextId } = state as Record<string, unknown>;
  return typeof contextType === 'string' && typeof contextId === 'string' ? { contextType, contextId } : null;
}

export class TaskHistoryService {
  constructor(private readonly deps: TaskHistoryServiceDeps) {}

  async list(taskId: string, query: RecordHistoryQuery, language: TranslationLanguage): Promise<RecordHistoryPage> {
    const task = await this.deps.tasks.findVisibleRow(taskId);
    if (!task) throw taskNotFound();
    const reader = actingAdminUserId();
    return readRecordHistory(this.deps, {
      objectType: TASK_AUDIT_OBJECT_TYPE,
      objectId: task.id,
      query,
      shows: (entry) => showsReminder(entry, reader) && !recordsOnlyRemindersMoved(entry),
      nameAdmins: (admins) => personNamer(admins, language, this.deps.translate),
      valueChanges: (ids) => this.#valueChanges(task.id, ids),
      serve: async (entries) => {
        const visible = await this.#visibleState(entries);
        return entries.map((entry) => ({ before: visible(entry.before), after: visible(entry.after) }));
      },
    });
  }

  /** What this reader sees of a state of the page's entries. */
  async #visibleState(entries: readonly RecordHistoryStates[]): Promise<(state: unknown) => unknown> {
    // Each context the page names, asked once, under the reader's own context.
    const seen = new Map<string, boolean>();
    for (const entry of entries) {
      for (const state of [entry.before, entry.after]) {
        const context = contextOf(state);
        if (!context) continue;
        const key = `${context.contextType}:${context.contextId}`;
        if (!seen.has(key)) seen.set(key, await this.deps.visibility.canSeeContext(context));
      }
    }
    // Every Task the page names, asked once, in one read.
    const named = entries.flatMap((entry) => [...taskIdsOf(entry.before), ...taskIdsOf(entry.after)]);
    const visibleTasks = named.length > 0 ? await this.deps.access.visibleIds(named) : new Set<string>();
    const withoutHiddenTasks = (state: unknown): unknown => {
      const record = asRecord(state);
      if (!record || !TASK_ID_KEYS.some((key) => typeof record[key] === 'string' && !visibleTasks.has(record[key]))) {
        return state;
      }
      const out = { ...record };
      for (const key of TASK_ID_KEYS) {
        if (typeof out[key] === 'string' && !visibleTasks.has(out[key])) out[key] = null;
      }
      return out;
    };
    const mayReadCustomFields = await this.deps.mayReadCustomFields();
    return (raw) => {
      const counted = withoutRemindersMoved(raw);
      const state = mayReadCustomFields ? counted : withoutCustomFields(counted);
      const context = contextOf(state);
      if (!context || seen.get(`${context.contextType}:${context.contextId}`)) return withoutHiddenTasks(state);
      return withoutHiddenTasks(withoutContext(state as Record<string, unknown>));
    };
  }

  /**
   * The stored values of the page's entries, by row id — read by the Task's own
   * id. A row holds a value for every name its entry carries.
   */
  async #valueChanges(taskId: string, ids: readonly string[]): Promise<Map<string, RecordValueChange>> {
    const rows = (await this.deps.emFactory().execute(
      `select v."id", v."before", v."after" from "task_value_changes" v
        where v."task_id" = ? and v."id" = any(?::uuid[])`,
      [taskId, `{${ids.join(',')}}`],
    )) as Array<{ id: string } & Pick<RecordValueChange, 'before' | 'after'>>;
    return new Map(rows.map((row) => [row.id, { before: row.before, after: row.after, holdsEveryName: true }]));
  }
}
