import { aggregateCommandSourceSchema, ERROR_CODES, type AggregateCommandOptions } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * What `catalogProductCommandPort`, `catalogAttributeCommandPort` (US6) and
 * `catalogCategoryCommandPort` (US8) (`specs/186-aggregate-ports/`, D-293.6)
 * add to the Command an admin route runs: the caller's `source` code, recorded
 * as `source` in the entry's `stateAfter` beside the actor, and the extension
 * input for the action's command hooks. One copy serves the module (R-20.6).
 *
 * A copy of `organizations`' twenty lines (research R-17.6, R-18.6, refs #1961): a
 * module's `commands/` is its own, and the move to
 * `@endora-commerce/platform/commands` that a third owner makes due is owed
 * when that surface is open for it, not done from here.
 *
 * One wrapper for every method rather than a `source` parameter on each
 * factory: the route runs the factory as it is, and the port runs the same
 * factory through this, so the two cannot record different states apart from
 * the one key only a port caller can set. A Command that answers `skipAudit`
 * records nothing, `source` included.
 *
 * A removal's `null` after-state becomes `{ source }`: a note about the write,
 * never a field of the removed record, so a reader tells a removal by the
 * entry's action, not by a `null` after-state
 * (`specs/conventions/audit-state.md` §8, issue #1989).
 *
 * The bus refuses an extension key no present hook module claims before the
 * Command's `capture` and `run`, so nothing is written; the port validates
 * `source` with {@link assertCallerSource} before it reads anything.
 */
export interface CallerOptions {
  readonly source?: string | undefined;
  readonly extensions?: Readonly<Record<string, unknown>> | undefined;
}

export function withCallerOptions<T>(command: Command<T>, options: CallerOptions): Command<T> {
  const { source, extensions } = options;
  if (source === undefined && extensions === undefined) return command;
  return {
    ...command,
    ...(extensions !== undefined ? { extensions } : {}),
    run: async (ctx) => {
      const outcome = await command.run(ctx);
      if (source === undefined || outcome.skipAudit) return outcome;
      return { ...outcome, after: { ...(outcome.after ?? {}), source } };
    },
  };
}

/**
 * Refuses a `source` outside {@link aggregateCommandSourceSchema} with
 * `422 VALIDATION_FAILED`, as every aggregate port does, before the method reads
 * or writes anything (issue #1922: a refusal after a first write is too late).
 */
export function assertCallerSource(options: AggregateCommandOptions): void {
  if (options.source !== undefined && !aggregateCommandSourceSchema.safeParse(options.source).success) {
    throw new HttpError(
      422,
      ERROR_CODES.VALIDATION_FAILED,
      'source must be a lower-case code of at most 64 characters.',
      [{ path: 'source', issue: 'invalid_format' }],
    );
  }
}
