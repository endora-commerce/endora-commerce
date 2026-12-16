import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { BackendServerHandle } from './test-server.js';

/**
 * Forcing an overlap between two Commands (`specs/213-quote-base-document/` T019, T020; the
 * method of T031). Starting two calls together proves nothing, so one of them is **held**: the
 * next Command of `action` the composed bus runs pauses inside its own transaction, `before` its
 * `run` (the transaction is open, nothing is locked yet) and `after` it (every lock it took is
 * still held, nothing is committed). The test opens each gate when it is ready; a gate it does
 * not ask for is passed straight through. Only the first such Command is held.
 *
 * It wraps `run` on the one `commandBus` instance the modules resolve, so every caller of that
 * instance is covered, and `restore()` puts the bus back. Nothing of the Command itself changes:
 * its locks, checks and writes are the ones the route runs.
 */
export interface HeldCommand {
  /** Resolves once the held Command reached the `before` gate. */
  readonly atStart: Promise<void>;
  /** Resolves once the held Command's `run` returned, its transaction still open. */
  readonly atEnd: Promise<void>;
  /** Lets the held Command start its `run`. */
  start(): void;
  /** Lets the held Command's transaction commit. */
  commit(): void;
  /** Opens both gates, so a test that failed half-way leaves no transaction open, and puts the bus back. */
  restore(): void;
}

interface Deferred {
  readonly promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function holdCommand(h: BackendServerHandle, action: string, gates: { before?: boolean; after?: boolean }): HeldCommand {
  const bus = h.container.resolve<CommandBus>('commandBus');
  const previous = bus.run;
  const forward: CommandBus['run'] = previous.bind(bus);
  const atStart = deferred();
  const atEnd = deferred();
  const start = deferred();
  const commit = deferred();
  let taken = false;
  function run<TResult>(command: Command<TResult>): Promise<TResult> {
    if (taken || command.action !== action) return forward(command);
    taken = true;
    return forward({
      ...command,
      run: async (ctx) => {
        if (gates.before) {
          atStart.resolve();
          await start.promise;
        }
        const outcome = await command.run(ctx);
        if (gates.after) {
          atEnd.resolve();
          await commit.promise;
        }
        return outcome;
      },
    });
  }
  bus.run = run;
  return {
    atStart: atStart.promise,
    atEnd: atEnd.promise,
    start: start.resolve,
    commit: commit.resolve,
    restore: () => {
      start.resolve();
      commit.resolve();
      bus.run = previous;
    },
  };
}

/**
 * Resolves once another backend of this run's database waits on a lock, in a statement matching
 * `statement` — read from `pg_locks` beside `pg_stat_activity`. Throws when the wait is never
 * seen: an overlap the test meant to force did not happen, so its end state proves nothing.
 */
export async function waitUntilBlocked(em: EntityManager, statement: RegExp, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await em.getConnection().execute<Array<{ query: string }>>(
      `select a."query" from pg_locks l join pg_stat_activity a on a."pid" = l."pid"
        where not l."granted" and a."datname" = current_database() and a."pid" <> pg_backend_pid()`,
    );
    const waiting = rows.find((row) => statement.test(row.query));
    if (waiting) return waiting.query;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`no statement matching ${statement} was seen waiting on a lock`);
}
