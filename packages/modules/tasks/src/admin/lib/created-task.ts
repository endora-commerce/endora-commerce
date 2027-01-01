/**
 * The navigation-state key `TaskCreate` hands back to the record it was opened
 * from, after adding a Task there: the new Task's number. The record's Tasks
 * panel reads it to say which Task was just created.
 */
export const TASK_CREATED_STATE = 'tasksCreatedTask';

/** The number of the Task just created, out of a location's state — `null` for anything else. */
export function createdTaskOf(state: unknown): string | null {
  if (!state || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[TASK_CREATED_STATE];
  return typeof value === 'string' && value !== '' ? value : null;
}
