import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Issue #3449 — the files of one worker share a database, and these rows decide what every file
 * after them sees: a status or a transition of the return workflow, and the stored content of an
 * e-mail. A file that leaves one behind breaks another, in one order of the files only.
 *
 * `setupBackendServer` notes the rows, and `teardownBackendServer` refuses the ones the file added,
 * and the workflow's own that it took away. It names them, so the file at fault fails and not a
 * later one. Put them back in `afterAll`, before the teardown: `resetReturnGraph(h.em())` for the
 * workflow, `resetEmailContents(h.em())` for the e-mails.
 */
const ROWS = `
  select 'return status ' || code as row, is_system as own from return_statuses
  union all
  select 'return transition ' || from_status_code || ' to ' || to_status_code, is_system from return_status_transitions
  union all
  select 'content of the e-mail ' || e.code || ' in ' || c.language || coalesce(' for the channel ' || c.sales_channel_id, '')
         || ' (' || c.subject || ')', false
    from transactional_email_contents c join transactional_emails e on e.id = c.email_id`;

/** Each row by name, and whether the platform seeded it. */
export type SharedRows = ReadonlyMap<string, boolean>;

export async function readSharedRows(em: EntityManager): Promise<SharedRows> {
  const rows = await em.getConnection().execute<Array<{ row: string; own: boolean }>>(ROWS);
  return new Map(rows.map((r) => [r.row, r.own]));
}

/** What a file left behind, one sentence per row; empty when nothing. */
export function leftBehind(before: SharedRows, after: SharedRows): string[] {
  return [
    ...[...after.keys()].filter((row) => !before.has(row)).map((row) => `added: ${row}`),
    ...[...before].filter(([row, own]) => own && !after.has(row)).map(([row]) => `removed: ${row}`),
  ];
}

/** Every e-mail back to its built-in content: the platform stores none of its own. */
export async function resetEmailContents(em: EntityManager): Promise<void> {
  await em.getConnection().execute('delete from transactional_email_contents');
}
