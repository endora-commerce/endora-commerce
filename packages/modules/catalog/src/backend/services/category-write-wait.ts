import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * Issue #2949 — how long a category Command waits for a row, a reference or a unique value another
 * transaction holds, usually a categories file: as long as a move waits for the tree. Without it a
 * write hung for as long as the file ran.
 */
export const CATEGORY_WRITE_WAIT = '30s';

/** The bound each transaction's category Command runs under, for {@link resumeCategoryWriteWait}. */
const bounds = new WeakMap<EntityManager, string>();

const setLockTimeout = (em: EntityManager, value: string): Promise<unknown> =>
  em.execute(`select set_config('lock_timeout', ?, true)`, [value]);

/**
 * `409 CATEGORY_TREE_BUSY`: a category write waited past its time — a move for the tree, any write
 * for a row a categories file or another write holds.
 */
export function categoryTreeBusy(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CATEGORY_TREE_BUSY,
    'This category or the category tree is being changed, for example by a categories file being imported. Nothing was changed; try again in a moment.',
  );
}

/**
 * Whether a statement gave up because `lock_timeout` elapsed. A `nowait` that finds the row held
 * raises the same `55P03`; only the timeout is reported by the server's interrupt handler
 * (`routine`, which is never translated, as the message is).
 */
function lockTimedOut(err: unknown): boolean {
  const of = (key: 'code' | 'routine'): unknown =>
    (err as Record<string, unknown> | null)?.[key] ?? (err as { cause?: Record<string, unknown> } | null)?.cause?.[key];
  return of('code') === '55P03' && of('routine') === 'ProcessInterrupts';
}

/**
 * Runs `command` with every lock wait of its transaction bounded, and answers a wait that ran out
 * with `409 CATEGORY_TREE_BUSY`. What it wrote is flushed inside the bound, and the
 * transaction's own `lock_timeout` is then put back: the Command may be part of another one's
 * transaction. A Command inside a bounded one keeps that one's bound.
 */
async function runBounded<TResult>(command: Command<TResult>, ctx: CommandContext, timeout: string): Promise<Awaited<ReturnType<Command<TResult>['run']>>> {
  const { em } = ctx;
  const around = bounds.get(em);
  const bound = around ?? timeout;
  const [previous] = await em.execute<Array<{ value: string }>>(`select current_setting('lock_timeout') as "value"`);
  await setLockTimeout(em, bound);
  bounds.set(em, bound);
  try {
    const outcome = await command.run(ctx);
    // A skipped entry is a run that changed nothing, so there is nothing to flush.
    // command-coverage-ignore: flushes only what the Command wrote on its own `em`.
    if (!outcome.skipAudit) await em.flush();
    await setLockTimeout(em, previous?.value ?? '0');
    return outcome;
  } catch (err) {
    if (lockTimedOut(err)) throw categoryTreeBusy();
    // A refusal need not end the transaction: a caller that handles it goes on with its own value.
    // Where a statement failed, the transaction takes no other and rolls back.
    if (err instanceof HttpError) await setLockTimeout(em, previous?.value ?? '0').catch(rethrowIfModuleDisabled);
    throw err;
  } finally {
    if (around === undefined) bounds.delete(em);
  }
}

/**
 * After a shorter wait of its own (the URL keys' locks), goes back to the bound of the Command
 * around it, so its later waits are the Command's again. Does nothing outside a category Command:
 * a categories file keeps the waits it has.
 */
export async function resumeCategoryWriteWait(em: EntityManager): Promise<void> {
  const bound = bounds.get(em);
  if (bound !== undefined) await setLockTimeout(em, bound);
}

/**
 * Every Command of the Category aggregate is made through this, so no wait of one is without a
 * bound (`commands/category-write-wait.test.ts` holds the list). Only tests pass `timeout`.
 */
export function boundedCategoryCommand<TResult>(command: Command<TResult>, timeout: string = CATEGORY_WRITE_WAIT): Command<TResult> {
  return { ...command, run: (ctx) => runBounded(command, ctx, timeout) };
}
