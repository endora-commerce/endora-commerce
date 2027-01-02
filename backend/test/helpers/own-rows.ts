import type { BackendServerHandle } from './test-server.js';

/**
 * For a file that writes to more tables than it can name: what was in the database before it, and the
 * removal of every row that came since.
 *
 * A server that starts empties the tables it knows, and not every table is one of them, so a row left
 * in another stays for the next file of the same worker to count. A file that writes to a few tables
 * deletes its own rows by id; the Organization merge writes to every module's.
 */
export interface RowsBefore {
  /** Table name → its primary key columns, as SQL, and the keys it held. */
  readonly tables: ReadonlyMap<string, { readonly key: string; readonly held: readonly string[] }>;
}

/** The keys of every table that has a primary key. Call it once the server is up. */
export async function rowsBefore(h: BackendServerHandle): Promise<RowsBefore> {
  const connection = h.em().fork().getConnection();
  const keyed = (await connection.execute(
    `select c.relname as "table", string_agg(format('%I', a.attname), ', ' order by a.attname) as "columns"
       from pg_index i
       join pg_class c on c.oid = i.indrelid
       join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
      where i.indisprimary and c.relkind = 'r' and c.relnamespace = current_schema()::regnamespace
      group by c.relname`,
  )) as Array<{ table: string; columns: string }>;
  const tables = new Map<string, { key: string; held: string[] }>();
  for (const { table, columns } of keyed) {
    const key = `jsonb_build_array(${columns})::text`;
    const rows = (await connection.execute(`select ${key} as "key" from "${table}"`)) as Array<{ key: string }>;
    tables.set(table, { key, held: rows.map((row) => row.key) });
  }
  return { tables };
}

/**
 * Delete every row {@link rowsBefore} did not see. Triggers are off for the one transaction
 * (`session_replication_role = replica`), so neither the order of the tables nor an append-only
 * table stands in the way.
 */
export async function deleteRowsSince(h: BackendServerHandle, before: RowsBefore): Promise<void> {
  await h.em().fork().transactional(async (em) => {
    await em.execute('set local session_replication_role = replica');
    for (const [table, { key, held }] of before.tables) {
      await em.execute(`delete from "${table}" where not (${key} = any(select jsonb_array_elements_text(?::jsonb)))`, [
        JSON.stringify(held),
      ]);
    }
  });
}
