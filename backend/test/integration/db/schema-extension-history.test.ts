import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Migration } from '@mikro-orm/migrations';
import type { MikroORM } from '@mikro-orm/postgresql';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import { AuditLogService } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import {
  activeSchemaExtensionContext,
  migrateUpVerified,
  schemaExtensionMigrationName,
  verifySchemaExtensions,
} from '@endora-commerce/platform/db';
import { SCHEMA_EXTENSIONS_EXIT, runSchemaExtensionsCommand } from '@endora-commerce/platform/lifecycle';
import type { ColumnExtension } from '@endora-commerce/platform/kernel';

import {
  DECLARING_MODULE,
  declare,
  openFixtureOrm,
  throwawayDatabase,
  type FixtureOptions,
  type ThrowawayDatabase,
} from '../../helpers/schema-extension-fixture.js';

/**
 * `specs/178-extensible-columns/` D-291 R-A4 / R-A5 (tasks.md T068, T069) —
 * what `migrateUpVerified` may do to the migration history and the ledger
 * beyond running migrations.
 *
 * R-A4: it prunes rows of `mikro_orm_migrations` only when the name carries the
 * reserved stamp and is not in the current migration list, inside the `up`
 * transaction, each pruned name logged at `info`.
 * R-A5: it marks `orphaned` the `applied` ledger rows of a module that has no
 * discovered declaration at all — a package removed without `uninstall --hard`
 * — so `drop --confirm` can clean up after it; boot stays read-only.
 */

const declaration = declare({
  columns: {
    erpCode: { type: 'varchar', length: 64, nullable: true, index: 'unique' },
    creditTier: { type: 'smallint', default: 0 },
  },
});

const STALE = 'Migration10000101T000000AcmeErpSchemaExtensionsdeadbeef0000';
const STALE_OTHER = 'Migration10000101T000000OtherModSchemaExtensions0123456789ab';
const NOT_GENERATED = 'Migration20990101T000000FixtureHostNotInTheList';

let db: ThrowawayDatabase;
const opened: MikroORM[] = [];

beforeEach(async () => {
  db = await throwawayDatabase('x178hist');
});
afterEach(async () => {
  for (const orm of opened.splice(0)) await orm.close(true);
  await db.drop();
});

async function migrate(
  declarations: readonly ColumnExtension[],
  options: FixtureOptions = {},
): Promise<{ orm: MikroORM; info: string[]; error: unknown }> {
  const orm = await openFixtureOrm(db.url, declarations, { platform: true, ...options });
  opened.push(orm);
  const info: string[] = [];
  let error: unknown = null;
  try {
    await migrateUpVerified(orm, activeSchemaExtensionContext(), () => {}, (line) => void info.push(line));
  } catch (caught) {
    error = caught;
  }
  return { orm, info, error };
}

const history = async (): Promise<string[]> =>
  (await db.query<{ name: string }>(`select name from mikro_orm_migrations order by name`)).map((row) => row.name);

const ledger = async (): Promise<Record<string, string>> =>
  Object.fromEntries(
    (
      await db.query<{ module_id: string; physical_name: string; status: string }>(
        `select module_id, physical_name, status from schema_extensions order by physical_name`,
      )
    ).map((row) => [`${row.module_id}:${row.physical_name}`, row.status]),
  );

const insertHistory = (...names: string[]): Promise<unknown> =>
  db.query(
    `insert into mikro_orm_migrations (name, executed_at) select unnest($1::text[]), now()`,
    [names],
  );

describe('T068 — pruning the history of generated steps (R-A4)', () => {
  it('deletes only reserved-stamp names not in the current list, logging each at info', async () => {
    await migrate([declaration]);
    const current = schemaExtensionMigrationName(DECLARING_MODULE, [declaration]);
    await insertHistory(STALE, STALE_OTHER, NOT_GENERATED);

    const { info, error } = await migrate([declaration]);
    expect(error).toBeNull();
    const after = await history();
    expect(after).toContain(current);
    expect(after).toContain(NOT_GENERATED);
    expect(after).not.toContain(STALE);
    expect(after).not.toContain(STALE_OTHER);
    expect(info.filter((line) => line.includes(STALE))).toHaveLength(1);
    expect(info.filter((line) => line.includes(STALE_OTHER))).toHaveLength(1);
    expect(info.some((line) => line.includes(NOT_GENERATED) || line.includes(current))).toBe(false);
  });

  it('prunes a stale generated row even when nothing is declared any more', async () => {
    await migrate([declaration]);
    const current = schemaExtensionMigrationName(DECLARING_MODULE, [declaration]);
    await migrate([]);
    expect(await history()).not.toContain(current);
  });

  it('rolls the pruning back with a failed up', async () => {
    await migrate([declaration]);
    await insertHistory(STALE);
    class Migration20261110T000009FixtureHostFails extends Migration {
      override async up(): Promise<void> {
        this.addSql('select * from "no_such_table_x178"');
      }
    }
    const { error } = await migrate([declaration], { hostMigrations: [Migration20261110T000009FixtureHostFails] });
    expect(error).not.toBeNull();
    expect(await history()).toContain(STALE);
  });
});

describe('T069 — the ledger of a vanished package (R-A5)', () => {
  it('marks the rows of a module with no declaration orphaned at migrate, drop then succeeds', async () => {
    await migrate([declaration]);
    expect(Object.values(await ledger()).every((status) => status === 'applied')).toBe(true);

    const { orm } = await migrate([]);
    const rows = await ledger();
    expect(Object.keys(rows).length).toBeGreaterThan(0);
    expect(Object.values(rows).every((status) => status === 'orphaned')).toBe(true);

    const out: string[] = [];
    const code = await runSchemaExtensionsCommand(['drop', DECLARING_MODULE, '--confirm'], {
      orm: async () => orm,
      declarations: () => [],
      commandBus: async () => new CommandBus(orm as never, new AuditLogService(() => orm.em.fork() as never), new EventBus()),
      out: (line) => void out.push(line),
      err: (line) => void out.push(line),
    });
    expect(code, out.join('')).toBe(SCHEMA_EXTENSIONS_EXIT.ok);
    expect(Object.values(await ledger()).every((status) => status === 'dropped')).toBe(true);
  });

  it('re-attaches the rows when the same package returns', async () => {
    await migrate([declaration]);
    await migrate([]);
    await migrate([declaration]);
    expect(Object.values(await ledger()).every((status) => status === 'applied')).toBe(true);
  });

  it('leaves a module that still declares something to its generated step', async () => {
    await migrate([declaration]);
    await db.query(
      `insert into schema_extensions (id, module_id, host_table, kind, physical_name, declared_key, spec, spec_hash,
         status, platform_version, package_version, applied_at)
       values (gen_random_uuid(), 'other_mod', 'x178_hosts', 'column', 'x_other_mod_note', 'note', '{}', 'h',
         'applied', '0', null, now())`,
    );
    await migrate([declaration]);
    const rows = await ledger();
    expect(rows['other_mod:x_other_mod_note']).toBe('orphaned');
    for (const [key, status] of Object.entries(rows)) {
      if (key.startsWith(`${DECLARING_MODULE}:`)) expect(status).toBe('applied');
    }
  });

  it('boot stays read-only: the verifier marks nothing', async () => {
    const { orm } = await migrate([declaration]);
    await verifySchemaExtensions(
      (sql, params = []) => orm.em.getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>,
      { declarations: [], hosts: new Map(), ownership: null },
      () => {},
    );
    expect(Object.values(await ledger()).every((status) => status === 'applied')).toBe(true);
  });

  // Review finding 8 — the declarations are a process-global; a context that
  // disagrees with the ORM's own generated steps (another configuration wrote
  // it last, or none ever did) must not orphan a module that still declares.
  it('marks nothing when the context disagrees with the ORM it migrates', async () => {
    const { orm } = await migrate([declaration]);
    const info: string[] = [];
    await migrateUpVerified(orm, { declarations: [], hosts: new Map(), ownership: null }, () => {}, (line) => void info.push(line));
    expect(Object.values(await ledger()).every((status) => status === 'applied')).toBe(true);
  });
});

describe("the notice for another deployment's rows (#1947)", () => {
  let root: string;
  const info: string[] = [];
  const dropHints = (): string[] => info.filter((line) => line.includes('schema-extensions drop'));
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'x1947-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const overlay = (deployment: string, moduleId: string): void =>
    void mkdirSync(join(root, 'apps', deployment, 'modules', moduleId), { recursive: true });

  /** The notices of one run as `deployment`. */
  async function migrateAs(
    deployment: string | null,
    declarations: readonly ColumnExtension[],
  ): Promise<string[]> {
    const orm = await openFixtureOrm(db.url, declarations, { platform: true });
    opened.push(orm);
    const said: string[] = [];
    info.length = 0;
    const context = { ...activeSchemaExtensionContext(), migrated: { deploymentRoot: root, deployment } };
    await migrateUpVerified(orm, context, (line) => void said.push(line), (line) => void info.push(line));
    return said.filter((line) => line.includes('extension columns of the deployment'));
  }

  it('names the deployment and its module once, and a run under it takes the rows back', async () => {
    overlay('acme', DECLARING_MODULE);
    overlay('beta', 'beta_board');
    expect(await migrateAs('acme', [declaration])).toEqual([]);
    const elements = Object.keys(await ledger()).length;

    const [notice, ...rest] = await migrateAs(null, []);
    expect(rest).toEqual([]);
    expect(notice).toContain("of the deployment 'acme'");
    expect(notice).toContain('with no DEPLOYMENT set');
    expect(notice).toContain(`${DECLARING_MODULE} (${String(elements)} columns and indexes)`);
    expect(Object.values(await ledger()).every((status) => status === 'orphaned')).toBe(true);
    // The columns are in use elsewhere, so the run does not suggest dropping them.
    expect(info.some((line) => line.includes('is orphaned'))).toBe(true);
    expect(dropHints()).toEqual([]);
    // Orphaned already: nothing is about to change, so nothing is said.
    expect(await migrateAs(null, [])).toEqual([]);

    expect(await migrateAs('acme', [declaration])).toEqual([]);
    expect(Object.values(await ledger()).every((status) => status === 'applied')).toBe(true);
    expect(await migrateAs('beta', [])).toEqual([expect.stringContaining('with DEPLOYMENT=beta')]);
  });

  it('says it before the run, so a run that fails has said it', async () => {
    overlay('acme', DECLARING_MODULE);
    await migrateAs('acme', [declaration]);
    class Migration20261110T000009FixtureHostFails extends Migration {
      override async up(): Promise<void> {
        this.addSql('select * from "no_such_table_x1947"');
      }
    }
    const orm = await openFixtureOrm(db.url, [], {
      platform: true,
      hostMigrations: [Migration20261110T000009FixtureHostFails],
    });
    opened.push(orm);
    const said: string[] = [];
    const context = { ...activeSchemaExtensionContext(), migrated: { deploymentRoot: root, deployment: null } };
    await expect(migrateUpVerified(orm, context, (line) => void said.push(line), () => {})).rejects.toThrow();
    expect(said).toEqual([expect.stringContaining("of the deployment 'acme'")]);
    expect(Object.values(await ledger()).every((status) => status === 'applied')).toBe(true);
  });

  it('says nothing of a removed package, nor of a module this deployment holds itself', async () => {
    overlay('beta', 'beta_board');
    await migrateAs(null, [declaration]);
    expect(await migrateAs(null, [])).toEqual([]);
    expect(dropHints()).not.toEqual([]);

    overlay('acme', DECLARING_MODULE);
    overlay('beta', DECLARING_MODULE);
    await migrateAs('acme', [declaration]);
    expect(await migrateAs('acme', [])).toEqual([]);
  });
});

/** Review cleanups — what the boot verifier says. */
describe('the boot verifier names the cause', () => {
  const execOf = (orm: MikroORM) => (sql: string, params: unknown[] = []) =>
    orm.em.getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>;

  it('on a database not migrated yet: a named drift error saying to migrate, not a missing relation', async () => {
    const orm = await openFixtureOrm(db.url, [declaration], { platform: true });
    opened.push(orm);
    const error = await verifySchemaExtensions(execOf(orm), activeSchemaExtensionContext(), () => {}).catch((e) => e);
    expect((error as Error).name).toBe('SchemaExtensionDriftError');
    expect((error as Error).message).not.toMatch(/does not exist.*relation|relation .* does not exist/);
    expect((error as Error).message).toMatch(/migrate up/);
  });

  it('for an applied element dropped by hand: names the restoring statement', async () => {
    const { orm } = await migrate([declaration]);
    await db.query(`alter table "x178_hosts" drop column "x_acme_erp_credit_tier"`);
    const error = await verifySchemaExtensions(execOf(orm), activeSchemaExtensionContext(), () => {}).catch((e) => e);
    expect((error as Error).name).toBe('SchemaExtensionDriftError');
    expect((error as Error).message).toMatch(/recorded as applied/);
    expect((error as Error).message).toMatch(/alter table "x178_hosts" add column "x_acme_erp_credit_tier"/);
  });
});
