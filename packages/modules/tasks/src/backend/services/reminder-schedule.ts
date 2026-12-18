import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { dateOnlyMoment } from '../domain/due-moment.js';
import { TASK_AUDIT_OBJECT_TYPE } from './task-history-service.js';

/**
 * The moment a relative reminder counts back from (data-model §5): the due
 * time when the Task has one, else 09:00 of its due date in `tasks.time_zone`,
 * else none.
 */
export function dueMomentOf(due: { dueOn: string | null; dueAt: Date | null }, timeZone: string): Date | null {
  if (due.dueAt) return due.dueAt;
  return due.dueOn ? dateOnlyMoment(due.dueOn, timeZone) : null;
}

/**
 * Why a relative reminder moved, recorded as `reason` on its
 * `tasks.reminder.moved_with_due` entry — a closed set: a changed due date or
 * time, or the time-zone pass re-deriving a date-only due moment (issue #505).
 */
export type ReminderMoveReason = 'due_changed' | 'time_zone_changed';

/** One relative reminder of a Task, as {@link followDueMoment} reads it under the Task's lock. */
interface RelativeReminderRow {
  id: string;
  offset_minutes: number | string;
  remind_at: Date | string;
  recipient_admin_user_ids: string[];
  created_by_admin_user_id: string;
}

/** What a reminder entry says of a relative reminder: ids, its mode, offset and moment — names and structure. */
function reminderState(row: RelativeReminderRow, remindAt: Date): Record<string, unknown> {
  return {
    reminderId: row.id,
    mode: 'relative',
    offsetMinutes: Number(row.offset_minutes),
    remindAt: remindAt.toISOString(),
    recipientIds: row.recipient_admin_user_ids,
    createdById: row.created_by_admin_user_id,
  };
}

/**
 * `tasks.reminder.moved_with_due` — one relative reminder moved to `remindAt`
 * with its Task's due moment, filed under the Task. A child Command of the
 * one that moved the due moment (issue #2535): its entry names the reminder's
 * setter and recipients, so the Task history shows it to them alone. Its
 * delivery rows go, so it fires again at the new moment. `false`, and nothing
 * recorded, when the reminder is no longer where it was read.
 */
export function moveReminderWithDueCommand(
  taskId: string,
  row: RelativeReminderRow,
  remindAt: Date,
  reason: ReminderMoveReason,
): Command<boolean> {
  const previous = new Date(row.remind_at);
  return {
    action: 'tasks.reminder.moved_with_due',
    objectType: TASK_AUDIT_OBJECT_TYPE,
    objectId: taskId,
    run: async ({ em }) => {
      const scoped = em as EntityManager;
      const moved = (await scoped.execute(
        `update "task_reminders" set "remind_at" = ? where "id" = ? and "remind_at" = ? returning "id"`,
        [remindAt, row.id, previous],
      )) as Array<{ id: string }>;
      if (moved.length === 0) return { result: false, skipAudit: true };
      await scoped.execute(`delete from "task_reminder_deliveries" where "reminder_id" = ?`, [row.id]);
      return {
        result: true,
        before: reminderState(row, previous),
        after: { ...reminderState(row, remindAt), reason },
      };
    },
  };
}

/**
 * `tasks.reminder.removed_with_due` — one relative reminder removed with its
 * Task's due moment, filed under the Task: a child Command of the one that
 * cleared the due date, recording the removed reminder in `stateBefore`
 * (`specs/conventions/audit-state.md` §8). That is how the reminder's setter
 * and recipients are told on the Task. `false`, and nothing recorded, when the
 * reminder is already gone.
 */
export function removeReminderWithDueCommand(taskId: string, row: RelativeReminderRow): Command<boolean> {
  return {
    action: 'tasks.reminder.removed_with_due',
    objectType: TASK_AUDIT_OBJECT_TYPE,
    objectId: taskId,
    run: async ({ em }) => {
      const removed = (await (em as EntityManager).execute(
        `delete from "task_reminders" where "id" = ? and "mode" = 'relative' returning "id"`,
        [row.id],
      )) as Array<{ id: string }>;
      if (removed.length === 0) return { result: false, skipAudit: true };
      return { result: true, before: reminderState(row, new Date(row.remind_at)), after: null };
    },
  };
}

/**
 * Keep a Task's relative reminders on its due moment (`specs/165-task-management/`
 * US7 scenario 3, research R-17) — run **inside** the Command that changed the
 * due date or time, on its transaction, by the id that Command locked.
 *
 * Each reminder that changes is its own child Command, run through `ctx.run`
 * (issue #2535; `specs/170-organization-roles/` research R-22), so each is
 * recorded under the Task with the reminder's setter and recipients, which the
 * Task history's per-reader reminder filter reads — never folded into the
 * parent's entry, which every reader of the Task is shown:
 *
 * - **A new moment** moves each relative reminder to it, less its offset —
 *   `tasks.reminder.moved_with_due`, with `reason`. A reminder whose moment
 *   moved is a new reminder: its delivery rows go, so it fires again at the new
 *   moment (a reminder already sent for an old due date says nothing about the
 *   new one). A reminder already at its moment is left, and not recorded.
 * - **No moment any more** removes them — `tasks.reminder.removed_with_due`.
 *
 * Absolute reminders are the caller's chosen moments and are never touched. A
 * Task holds at most `TASK_REMINDERS_MAX` reminders, so one statement per
 * reminder is bounded. Answers how many relative reminders moved (none when
 * they were removed).
 */
export async function followDueMoment(
  ctx: CommandContext,
  taskId: string,
  moment: Date | null,
  reason: ReminderMoveReason,
): Promise<number> {
  const run = ctx.run;
  // A context the bus built always has `run`; skipping the children would be a silent partial write.
  if (!run) throw new Error('followDueMoment runs its reminder Commands through the Command Bus (ctx.run).');
  const rows = (await (ctx.em as EntityManager).execute(
    `select "id", "offset_minutes", "remind_at", "recipient_admin_user_ids", "created_by_admin_user_id"
       from "task_reminders" where "task_id" = ? and "mode" = 'relative' order by "id"`,
    [taskId],
  )) as RelativeReminderRow[];
  if (moment === null) {
    for (const row of rows) await run(removeReminderWithDueCommand(taskId, row));
    return 0;
  }
  let moved = 0;
  for (const row of rows) {
    const remindAt = new Date(moment.getTime() - Number(row.offset_minutes) * 60_000);
    if (remindAt.getTime() === new Date(row.remind_at).getTime()) continue;
    if (await run(moveReminderWithDueCommand(taskId, row, remindAt, reason))) moved += 1;
  }
  return moved;
}
