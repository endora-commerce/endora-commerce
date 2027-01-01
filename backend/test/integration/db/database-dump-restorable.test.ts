import { execFile, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { Migration20261224T034322CatalogAdminNameKeyRestorable } from '@endora-commerce/mod-catalog/migrations';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';

/**
 * Issue #3027 — a dump of the database restores completely.
 *
 * `pg_dump` and `pg_restore` run with an empty `search_path`. A function that a generated column,
 * an index or a constraint evaluates while rows are loaded must therefore name every function of
 * ours by its schema (or bind it when it is created); otherwise the table's rows are left out.
 * Trigger functions are not judged: a dump creates the triggers after it has loaded the rows.
 *
 * The database is this file's own: the rows are committed, as `pg_dump` reads over a connection
 * of its own.
 */
const run = promisify(execFile);

/** Required on CI; a developer's machine without the client tools still runs the other cases. */
const canDump =
  process.env['CI'] !== undefined ||
  ['pg_dump', 'pg_restore'].every((tool) => spawnSync(tool, ['--version']).status === 0);

const NAMES = ['Łącznik śrubowy', 'Dübel', ''];

describe('a database dump restores completely (issue #3027)', () => {
  let db: FirstBootTestDb;
  let source: Client;
  let sourceUrl: string;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'dump_restorable' });
    sourceUrl = db.orm.config.get('clientUrl')!;
    source = new Client({ connectionString: sourceUrl });
    await source.connect();
    for (const [index, name] of NAMES.entries()) {
      const id = randomUUID();
      await source.query(
        `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
         values ($1, $2, $3, 'configurable', 'active', $4, '', now(), now())`,
        [id, `DUMP-${index}`, `dump-${index}`, name],
      );
      await source.query(
        `insert into product_variants (id, parent_product_id, sku, created_at, updated_at) values ($1, $2, $3, now(), now())`,
        [randomUUID(), id, `DUMP-${index}-V`],
      );
    }
  }, 120_000);

  afterAll(async () => {
    await source?.end();
    await db?.close();
  });

  const keysOf = async (client: Client) =>
    (await client.query('select sku, admin_name_key, admin_search_key from public.products order by sku')).rows;

  const rowCounts = async (client: Client): Promise<Record<string, number>> => {
    const { rows } = await client.query<{ name: string }>(
      `select quote_ident(schemaname) || '.' || quote_ident(tablename) as name from pg_tables
        where schemaname not in ('pg_catalog', 'information_schema') order by 1`,
    );
    const counts: Record<string, number> = {};
    for (const { name } of rows) counts[name] = (await client.query<{ n: number }>(`select count(*)::int as n from ${name}`)).rows[0]!.n;
    return counts;
  };

  it.runIf(canDump)('pg_restore of a pg_dump reports no error and brings back every row', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dump-restorable-'));
    const name = `dump_restorable_${randomBytes(4).toString('hex')}_test`;
    const target = new URL(sourceUrl);
    target.pathname = `/${name}`;
    await source.query(`create database "${name}" template template0`);
    try {
      const file = join(directory, 'shop.dump');
      await run('pg_dump', ['--format=custom', `--file=${file}`, `--dbname=${sourceUrl}`]);
      await run('pg_restore', ['--no-owner', '--exit-on-error', `--dbname=${target.toString()}`, file]);

      const restored = new Client({ connectionString: target.toString() });
      await restored.connect();
      try {
        const expected = await rowCounts(source);
        expect(expected['public.products']).toBe(NAMES.length);
        expect(await rowCounts(restored)).toEqual(expected);
        expect(await keysOf(restored)).toEqual(await keysOf(source));
      } finally {
        await restored.end();
      }
    } finally {
      await source.query(`drop database if exists "${name}" with (force)`);
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('a product is written with an empty search_path, as pg_restore writes it', async () => {
    await source.query('begin');
    try {
      await source.query(`set local search_path = ''`);
      const { rows } = await source.query(
        `insert into public.products (id, sku, slug, type, status, name, description, created_at, updated_at)
         values ($1, 'DUMP-P', 'dump-p', 'configurable', 'active', 'Żaba', '', now(), now()) returning admin_name_key`,
        [randomUUID()],
      );
      expect(rows).toEqual([{ admin_name_key: 'zaba' }]);
    } finally {
      await source.query('rollback');
    }
  });

  it('no function a column, index or constraint evaluates calls another of ours without its schema', async () => {
    const { rows } = await source.query<{ name: string; body: string; stored: boolean }>(
      `select p.proname as name, p.prosrc as body,
              exists (select 1 from pg_depend d
                       where d.refclassid = 'pg_proc'::regclass and d.refobjid = p.oid
                         and d.classid in ('pg_attrdef'::regclass, 'pg_class'::regclass, 'pg_constraint'::regclass)) as stored
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and not exists (select 1 from pg_depend e
                           where e.classid = 'pg_proc'::regclass and e.objid = p.oid and e.deptype = 'e')`,
    );
    const evaluated = rows.filter((row) => row.stored);
    expect(evaluated.map((row) => row.name)).toContain('catalog_admin_name_key');
    // The set grows while it is walked: a function reached through another one is evaluated too.
    const found: string[] = [];
    for (const caller of evaluated) {
      for (const callee of rows) {
        const call = new RegExp(`(public\\.)?\\b${callee.name}"?\\s*\\(`).exec(caller.body);
        if (call === null) continue;
        if (call[1] === undefined) found.push(`${caller.name} -> ${callee.name}`);
        if (!evaluated.includes(callee)) evaluated.push(callee);
      }
    }
    expect(found).toEqual([]);
  });

  it('the migration replaces the function alone: products and its indexes are not rewritten', async () => {
    const files = async () =>
      (
        await source.query(
          `select c.relname, pg_relation_filenode(c.oid) as file, coalesce(i.indisvalid, true) as valid
             from pg_class c left join pg_index i on i.indexrelid = c.oid
            where c.oid = 'products'::regclass or i.indrelid = 'products'::regclass order by 1`,
        )
      ).rows;
    const statements = async (direction: 'up' | 'down') => {
      const migration = new Migration20261224T034322CatalogAdminNameKeyRestorable(db.orm.em.getDriver(), db.orm.config);
      await migration[direction]();
      return migration.getQueries().map(String);
    };
    const keys = await keysOf(source);
    const before = await files();
    expect(before.length).toBeGreaterThan(3);

    for (const sql of await statements('down')) await source.query(sql);
    await expect(
      source.query(`begin; set local search_path = ''; select public.catalog_admin_name_key('a', 'b')`),
    ).rejects.toThrow(/catalog_admin_fold/);
    await source.query('rollback');

    for (const sql of await statements('up')) await source.query(sql);
    expect(await files()).toEqual(before);
    expect(await keysOf(source)).toEqual(keys);
  });
});
