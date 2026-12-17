import { aggregateCommandSourceSchema, ERROR_CODES, type AggregateCommandOptions } from '@endora-commerce/contracts';
import { HttpError } from '../http/error-envelope.js';
import type { Command } from './command.js';

/**
 * What an aggregate port (`specs/186-aggregate-ports/`, D-293.6) adds to the
 * Command an admin route runs: the caller's `source` code and the extension
 * input for the action's command hooks.
 *
 * One helper for every port, here since issue #1961: each owner module used to
 * keep a copy of its own.
 */
export interface CallerOptions {
  readonly source?: string | undefined;
  readonly extensions?: Readonly<Record<string, unknown>> | undefined;
}

/**
 * The Command with the caller's options on it: `source` as
 * {@link Command.callerSource}, which the Command Bus records as the entry's
 * own `callerSource` column, beside the actor, and `extensions` as the Command's
 * extension input. It is pure: `run` is the Command's own, so the after-state
 * is exactly what the Command wrote, a field of the record called `source`
 * included, and a removal's `null` after-state stays `null` (issue #2672,
 * `specs/conventions/audit-state.md` §7, §8).
 *
 * One helper for every method rather than a `source` parameter on each
 * Command: the route runs its service's Command as it is, and the port runs the
 * same service method with this applied, so the two record the same state and
 * differ only in the column only a port caller can set.
 *
 * Returns the Command itself when the caller gives neither. The port validates
 * `source` with {@link assertCallerSource} before it reads anything; the bus
 * checks it again before the Command runs, and refuses an extension key no
 * present hook module claims before the Command's `capture` and `run`.
 */
export function withCallerOptions<T>(command: Command<T>, options: CallerOptions): Command<T> {
  const { source, extensions } = options;
  if (source === undefined && extensions === undefined) return command;
  return {
    ...command,
    ...(extensions !== undefined ? { extensions } : {}),
    ...(source !== undefined ? { callerSource: source } : {}),
  };
}

/**
 * Refuses a `source` outside {@link aggregateCommandSourceSchema} with
 * `422 VALIDATION_FAILED`, as every aggregate port does, before the method reads
 * or writes anything (issue #1922: a refusal after a first write is too late).
 */
export function assertCallerSource(options: Pick<AggregateCommandOptions, 'source'>): void {
  if (options.source !== undefined && !aggregateCommandSourceSchema.safeParse(options.source).success) {
    throw invalidCallerSource();
  }
}

/** The refusal of a caller code outside {@link aggregateCommandSourceSchema}. */
export function invalidCallerSource(): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    'source must be a lower-case code of at most 64 characters.',
    [{ path: 'source', issue: 'invalid_format' }],
  );
}
