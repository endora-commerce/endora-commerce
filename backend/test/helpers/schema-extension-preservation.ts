import { MikroORM, type Options } from '@mikro-orm/postgresql';

/**
 * The core column-preservation walk (`specs/178-extensible-columns/` FR-080,
 * `contracts/preservation-test.md`).
 *
 * Applies a configured migration order to an empty database **one migration at
 * a time**. After each step, every extensible table that now exists and has not
 * been seeded yet receives the three fixture elements an extension would add —
 * a nullable column, a defaulted NOT NULL column and a nullable column with a
 * unique partial index — and every table seeded earlier is re-checked. A core
 * migration that rebuilds a host table without carrying its `x_*` columns
 * forward is reported naming the table, the element and the first migration
 * after which it was absent.
 *
 * Side tables ride the same walk (`specs/187-side-table-extensions/` FR-070,
 * research R-16): for every `sideTableHosts` table, right after the migration
 * that creates it, a `preservation_<host>_links` table keyed by a cascading
 * foreign key to the host's `id` — the shape a declared side table has — and
 * after every later step that foreign key must still exist, still point at the
 * host and still cascade. A host rebuild with `drop table … cascade` drops it
 * silently, which is the break the upgrade promise of a side table is about.
 *
 * It drives the migrator, so it lives here rather than in a test file: the
 * callers run it on a database of their own (`throwawayDatabase`), never on the
 * invocation's shared run database — the reason `test/migrator-driving-tests.ts`
 * exists — and that ledger's subject is test files calling the migrator on the
 * shared one.
 */

export interface PreservationFinding {
  readonly table: string;
  readonly element: string;
  /** The first migration after which the element was missing or changed. */
  readonly afterMigration: string;
}

export interface PreservationReport {
  /** table → the migration after which it was seeded (the one that created it). */
  readonly seededAfter: ReadonlyMap<string, string>;
  /** side-table host → the migration after which its `preservation_<host>_links` was created. */
  readonly sideTablesSeededAfter: ReadonlyMap<string, string>;
  readonly findings: readonly PreservationFinding[];
  /** How many migrations were applied, one at a time. */
  readonly steps: number;
  readonly elapsedMs: number;
}

/** What an extension adds, as the preservation contract §2 spells it. */
const FIXTURE_COLUMNS = [
  { name: 'x_fixture_note', dataType: 'text', nullable: true, defaultPrefix: null },
  { name: 'x_fixture_flag', dataType: 'boolean', nullable: false, defaultPrefix: 'false' },
  { name: 'x_fixture_code', dataType: 'character varying', nullable: true, defaultPrefix: null },
] as const;

const fixtureIndexName = (table: string): string => `${table}_x_fixture_code_uq`.slice(0, 63);

function seedSql(table: string): string[] {
  return [
    `alter table "${table}" add column "x_fixture_note" text null, ` +
      `add column "x_fixture_flag" boolean not null default false, ` +
      `add column "x_fixture_code" varchar(32) null`,
    `create unique index "${fixtureIndexName(table)}" on "${table}" ("x_fixture_code") ` +
      `where "x_fixture_code" is not null`,
  ];
}

interface CatalogRow {
  readonly kind: 'table' | 'column' | 'index';
  readonly table_name: string;
  readonly name: string;
  readonly data_type: string | null;
  readonly is_nullable: string | null;
  readonly column_default: string | null;
}

/**
 * One catalog round trip per step: which hosts exist, their fixture columns and
 * their fixture index (contract §"Cost budget").
 */
const CATALOG_SQL = `
  select 'table' as kind, t.table_name, t.table_name as name, null as data_type, null as is_nullable, null as column_default
    from information_schema.tables t
   where t.table_schema = current_schema() and t.table_name in (?)
  union all
  select 'column', c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default
    from information_schema.columns c
   where c.table_schema = current_schema() and c.table_name in (?) and c.column_name like 'x\\_fixture\\_%'
  union all
  select 'index', i.tablename, i.indexname, null, null, i.indexdef
    from pg_indexes i
   where i.schemaname = current_schema() and i.tablename in (?) and i.indexname like '%x\\_fixture\\_code\\_uq'`;

function missingElements(table: string, rows: readonly CatalogRow[]): string[] {
  const missing: string[] = [];
  for (const column of FIXTURE_COLUMNS) {
    const row = rows.find((r) => r.kind === 'column' && r.table_name === table && r.name === column.name);
    if (row === undefined) {
      missing.push(`column ${column.name}`);
      continue;
    }
    if (row.data_type !== column.dataType) missing.push(`column ${column.name} type (${row.data_type})`);
    if ((row.is_nullable === 'YES') !== column.nullable) missing.push(`column ${column.name} nullability`);
    if (column.defaultPrefix !== null) {
      const declared = row.column_default;
      if (declared === null || !declared.startsWith(column.defaultPrefix)) {
        missing.push(`column ${column.name} default (${declared === null ? 'none' : declared})`);
      }
    }
  }
  const index = rows.find((r) => r.kind === 'index' && r.table_name === table);
  if (index === undefined) missing.push(`index ${fixtureIndexName(table)}`);
  else {
    // `column_default` carries `indexdef` for an index row (see CATALOG_SQL).
    const definition = index.column_default;
    if (definition === null || !/unique/i.test(definition) || !/where/i.test(definition)) {
      missing.push(`index ${fixtureIndexName(table)} shape`);
    }
  }
  return missing;
}

/** The sample side table on `host` (research R-16). */
export const sideTableOf = (host: string): string => `preservation_${host}_links`;

function sideTableSql(host: string): string {
  return (
    `create table "${sideTableOf(host)}" ("host_id" uuid not null primary key, ` +
    `constraint "${sideTableOf(host)}_host_fk" foreign key ("host_id") references "${host}" ("id") on delete cascade)`
  );
}

interface SideTableRow {
  readonly kind: 'host' | 'fk';
  /** The host table for `host`, the side table for `fk`. */
  readonly name: string;
  readonly target: string | null;
  /** `pg_constraint.confdeltype`: `c` is `on delete cascade`. */
  readonly action: string | null;
}

/** One round trip per step: which side-table hosts exist, and every foreign key the side tables carry. */
const SIDE_TABLE_SQL = `
  select 'host' as kind, t.table_name as name, null as target, null as action
    from information_schema.tables t
   where t.table_schema = current_schema() and t.table_name in (?)
  union all
  select 'fk', side.relname, target.relname, c.confdeltype::text
    from pg_constraint c
    join pg_class side on side.oid = c.conrelid
    join pg_class target on target.oid = c.confrelid
    join pg_namespace n on n.oid = side.relnamespace
   where n.nspname = current_schema() and c.contype = 'f' and side.relname in (?)`;

function sideTableMissing(host: string, rows: readonly SideTableRow[]): string[] {
  const cascading = rows.some(
    (row) => row.kind === 'fk' && row.name === sideTableOf(host) && row.target === host && row.action === 'c',
  );
  return cascading ? [] : [`foreign key ${sideTableOf(host)} → ${host} on delete cascade`];
}

/**
 * Walk `config`'s migration order on the empty database `url`, seeding and
 * re-checking `hosts`. Opens and closes its own ORM.
 */
export async function walkPreservation(input: {
  readonly url: string;
  readonly config: Options;
  readonly hosts: readonly string[];
  /** Tables to hang a sample side table on (187 FR-070); none by default. */
  readonly sideTableHosts?: readonly string[];
}): Promise<PreservationReport> {
  const started = Date.now();
  const orm = await MikroORM.init({ ...input.config, clientUrl: input.url, debug: false });
  const seededAfter = new Map<string, string>();
  const sideTablesSeededAfter = new Map<string, string>();
  const findings: PreservationFinding[] = [];
  const reported = new Set<string>();
  let steps = 0;
  try {
    const migrator = orm.migrator;
    const connection = orm.em.getConnection();
    const pending = (await migrator.getPending()).map((migration) => migration.name);
    const hosts = [...input.hosts];
    const sideHosts = [...(input.sideTableHosts ?? [])];
    const sideTables = sideHosts.map(sideTableOf);
    const report = (table: string, element: string, afterMigration: string): void => {
      const key = `${table}:${element}`;
      if (reported.has(key)) return;
      reported.add(key);
      findings.push({ table, element, afterMigration });
    };
    for (const name of pending) {
      await migrator.up({ migrations: [name] });
      steps += 1;
      if (sideHosts.length > 0) {
        const sideRows = (await connection.execute(SIDE_TABLE_SQL, [sideHosts, sideTables], 'all')) as SideTableRow[];
        for (const host of sideHosts) {
          if (!sideTablesSeededAfter.has(host)) {
            if (!sideRows.some((row) => row.kind === 'host' && row.name === host)) continue;
            await connection.execute(sideTableSql(host));
            sideTablesSeededAfter.set(host, name);
            continue;
          }
          for (const element of sideTableMissing(host, sideRows)) report(sideTableOf(host), element, name);
        }
      }
      if (hosts.length === 0) continue;
      const rows = (await connection.execute(CATALOG_SQL, [hosts, hosts, hosts], 'all')) as CatalogRow[];
      for (const table of hosts) {
        const exists = rows.some((row) => row.kind === 'table' && row.table_name === table);
        if (!seededAfter.has(table)) {
          if (!exists) continue;
          for (const sql of seedSql(table)) await connection.execute(sql);
          seededAfter.set(table, name);
          continue;
        }
        const missing = exists ? missingElements(table, rows) : ['table'];
        for (const element of missing) report(table, element, name);
      }
    }
  } finally {
    await orm.close(true);
  }
  return { seededAfter, sideTablesSeededAfter, findings, steps, elapsedMs: Date.now() - started };
}

/** One line per finding, for an assertion message. */
export function describeFindings(findings: readonly PreservationFinding[]): string {
  return findings
    .map((finding) =>
      finding.element.startsWith('foreign key ')
        ? `${finding.table}: ${finding.element} is gone after ${finding.afterMigration} — a core migration ` +
          `rebuilt a side-table host and dropped the foreign key a declared side table hangs on`
        : `${finding.table}: ${finding.element} is gone after ${finding.afterMigration} — a core migration ` +
          `rebuilt an extensible table without carrying its x_* columns forward`,
    )
    .join('\n');
}
