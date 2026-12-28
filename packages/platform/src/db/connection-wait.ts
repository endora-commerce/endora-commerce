/**
 * How long a request, a job or a hook waits for a pooled database connection.
 * The driver's own default is without end. Past this limit the wait fails, and
 * a transaction it belongs to rolls back and gives its connections back.
 *
 * Longer than any wait in memory that ends in a refusal of its own (a cart's
 * 10 seconds), so that one answers first. It covers opening a connection too.
 */
export const DATABASE_CONNECTION_WAIT_MS = 20_000;

/** What `pg-pool` says of a wait for a used-up pool, and of a server that did not answer. */
const MESSAGES = ['timeout exceeded when trying to connect', 'Connection terminated due to connection timeout'];

/** Whether `error` is the driver's own refusal after {@link DATABASE_CONNECTION_WAIT_MS}. It carries no code. */
export function isConnectionWaitTimeout(error: Error): boolean {
  return MESSAGES.some((message) => error.message === message);
}
