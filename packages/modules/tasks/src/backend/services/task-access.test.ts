import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { TaskAccess, type TaskRow } from './task-access.js';

/**
 * `TaskAccess.assertMayChange` — who may write to a Task, a delete aside
 * (`specs/186-aggregate-ports/` R-23.3, issue #1995 item 3). A private Task and
 * a draft are changed by their Creator alone: under the bare system scope, and
 * for any other administrator, a private Task answers 403
 * `TASK_PRIVATE_READ_ONLY` (checked first) and a draft 403 `FORBIDDEN`. For an
 * administrator the draft row is unreachable through `loadVisible` (404) and is
 * held here as defence in depth.
 */
const CREATOR = '00000000-0000-4000-8000-000000199501';
const OTHER = '00000000-0000-4000-8000-000000199502';

/** `assertMayChange` reads nothing: its dependencies are never touched. */
const access = new TaskAccess({ emFactory: () => ({}) as never, visibility: {} as never, contexts: {} as never });

function row(state: { draft: boolean; private: boolean }): TaskRow {
  return { is_draft: state.draft, is_private: state.private, created_by_admin_user_id: CREATOR } as TaskRow;
}

const STATES = {
  published: { draft: false, private: false },
  draft: { draft: true, private: false },
  private: { draft: false, private: true },
  'private draft': { draft: true, private: true },
} as const;

type State = keyof typeof STATES;

async function outcome(run: <T>(fn: () => Promise<T>) => Promise<T>, state: State): Promise<string> {
  return run(async () => {
    try {
      access.assertMayChange(row(STATES[state]));
      return 'allowed';
    } catch (error) {
      const e = error as { statusCode?: number; code?: string };
      return `${e.statusCode} ${e.code}`;
    }
  });
}

const asSystem = <T>(fn: () => Promise<T>) => withSystemScope('test: assertMayChange, no administrator', fn);
const asCreator = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(CREATOR, 'test: assertMayChange, the Creator', fn);
const asOther = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(OTHER, 'test: assertMayChange, another admin', fn);

const FORBIDDEN = `403 ${ERROR_CODES.FORBIDDEN}`;
const PRIVATE_READ_ONLY = `403 ${ERROR_CODES.TASK_PRIVATE_READ_ONLY}`;

describe('TaskAccess.assertMayChange — private Tasks and drafts are their Creator’s to change (#1995)', () => {
  it.each<[State, string]>([
    ['published', 'allowed'],
    ['draft', FORBIDDEN],
    ['private', PRIVATE_READ_ONLY],
    ['private draft', PRIVATE_READ_ONLY],
  ])('under the bare system scope: a %s Task is %s', async (state, expected) => {
    expect(await outcome(asSystem, state)).toBe(expected);
  });

  it.each<State>(['published', 'draft', 'private', 'private draft'])(
    'acting for the Creator: a %s Task may be changed',
    async (state) => {
      expect(await outcome(asCreator, state)).toBe('allowed');
    },
  );

  it.each<[State, string]>([
    ['published', 'allowed'],
    ['draft', FORBIDDEN],
    ['private', PRIVATE_READ_ONLY],
    ['private draft', PRIVATE_READ_ONLY],
  ])('as another administrator: a %s Task is %s', async (state, expected) => {
    expect(await outcome(asOther, state)).toBe(expected);
  });
});
