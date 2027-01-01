import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261228T165759OrganizationsRoleNameCanonical } from '@endora-commerce/mod-organizations/migrations';
import { canonicalRoleName } from '../../../../packages/modules/organizations/src/backend/services/organization-role-name.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2733 — the migration that stores every custom role's name in its
 * canonical form and keeps the roles that collide in it.
 *
 * `name_normalized` held `name.trim().toLowerCase()`. The migration rewrites it
 * with `canonicalRoleName` — in TypeScript, in batches, so the stored value is
 * exactly what the role Commands compute (no SQL copy of NFKC, of `\p{Cf}` or
 * of the case mapping exists) — flags every role but the oldest, by
 * (`created_at`, `id`), of a group that collides, and makes the partial unique
 * index skip the flagged ones. Nothing is renamed and nothing is removed.
 *
 * The test database is already migrated, so "before" is reached by `down()`.
 * Everything runs in a transaction that is rolled back.
 */
describe('organizations — role names in their canonical form (migration)', () => {
  let db: TestDb;
  let em: EntityManager;

  async function run(direction: 'up' | 'down'): Promise<void> {
    const migration = new Migration20261228T165759OrganizationsRoleNameCanonical(em.getDriver(), em.config);
    const trx = em.getTransactionContext();
    if (trx) migration.setTransactionContext(trx);
    await migration[direction]();
    for (const query of migration.getQueries()) await em.execute(query as string);
  }

  async function organization(): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","is_personal","created_at","updated_at")
       values (?, ?, ?, 'active', 'vat_payer', '{}'::jsonb, ?, false, now(), now())`,
      [id, `Canonical ${id.slice(0, 8)}`, `CANON${id.replace(/-/g, '').slice(0, 13).toUpperCase()}`, `/${id}/`],
    );
    return id;
  }

  /** A custom role as the code before issue #2733 wrote it: `name_normalized` trimmed and lower-cased in JavaScript. */
  async function legacyRole(organizationId: string, name: string, createdAt = '2026-01-01T00:00:00Z', id = randomUUID()): Promise<string> {
    await em.execute(
      `insert into "organization_roles" ("id","organization_id","kind","name","name_normalized","created_at","updated_at")
       values (?, ?, 'custom', ?, ?, ?::timestamptz, now())`,
      [id, organizationId, name, name.trim().toLowerCase(), createdAt],
    );
    return id;
  }

  interface Row {
    id: string;
    name: string;
    name_normalized: string;
    name_collision_kept: boolean;
  }

  async function row(id: string): Promise<Row> {
    const [found] = (await em.execute(
      `select "id","name","name_normalized","name_collision_kept" from "organization_roles" where "id" = ?`,
      [id],
    )) as Row[];
    return found!;
  }

  async function legacyRow(id: string): Promise<{ name: string; name_normalized: string }> {
    const [found] = (await em.execute(`select "name","name_normalized" from "organization_roles" where "id" = ?`, [id])) as Array<{
      name: string;
      name_normalized: string;
    }>;
    return found!;
  }

  /** Runs `statement` under a savepoint and answers the error it raised, if any. */
  async function refusal(statement: string, params: unknown[] = []): Promise<string | null> {
    await em.execute('savepoint "canonical_probe"');
    try {
      await em.execute(statement, params);
      await em.execute('release savepoint "canonical_probe"');
      return null;
    } catch (err) {
      await em.execute('rollback to savepoint "canonical_probe"');
      return err instanceof Error ? err.message : String(err);
    }
  }

  async function columns(): Promise<Array<{ column_name: string; data_type: string }>> {
    return (await em.execute(
      `select "column_name", "data_type" from information_schema.columns
        where table_schema = current_schema() and table_name = 'organization_roles'
          and column_name in ('name_normalized', 'name_collision_kept') order by column_name`,
    )) as Array<{ column_name: string; data_type: string }>;
  }

  async function uniqueIndex(): Promise<string | null> {
    const [found] = (await em.execute(
      `select "indexdef" from pg_indexes where schemaname = current_schema() and indexname = 'organization_roles_custom_name_unique'`,
    )) as Array<{ indexdef: string }>;
    return found?.indexdef ?? null;
  }

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    await run('down');
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  it('down() leaves the schema before it: the legacy column, the old index, no flag', async () => {
    expect(await columns()).toEqual([{ column_name: 'name_normalized', data_type: 'character varying' }]);
    expect(await uniqueIndex()).toMatch(/\(organization_id, name_normalized\) WHERE \(kind = 'custom'::text\)$/);
  });

  it('stores exactly what canonicalRoleName answers, for names that exercise every step of it', async () => {
    const inputs = [
      'Buyers',
      '  Sales    Team ',
      'Sales\u00A0Team',
      'Sales\u3000Team',
      '\uFF22\uFF55\uFF59\uFF45\uFF52\uFF53',
      '\uFB01nance',
      'Team \u216B',
      'Cafe\u0301',
      'Buy\u200Bers',
      'Buy\u00ADers',
      '\u200EBuyers\u200F',
      'Stra\u00DFe',
      'STRASSE',
      '\u1E9E',
      '\u0130stanbul',
      '\u0131',
      'CZ\u0141ONEK',
      '\u0410dministrator',
      '\u200B',
      '\uFDFA'.repeat(10),
    ];
    const ids: string[] = [];
    // One Organization per name: the legacy index would refuse two of them in one.
    for (const name of inputs) ids.push(await legacyRole(await organization(), name));
    await run('up');
    for (const [index, name] of inputs.entries()) {
      const stored = await row(ids[index]!);
      expect(stored.name, JSON.stringify(name)).toBe(name);
      expect(stored.name_normalized, JSON.stringify(name)).toBe(canonicalRoleName(name));
      expect(stored.name_collision_kept).toBe(false);
    }
    // Spot values, independent of the function: what the migration computed is the pinned table's.
    expect((await row(ids[4]!)).name_normalized).toBe('buyers');
    expect((await row(ids[12]!)).name_normalized).toBe('strasse');
    expect((await row(ids[11]!)).name_normalized).toBe('stra\u00DFe');
    expect((await row(ids[14]!)).name_normalized).toBe('i\u0307stanbul');
    expect((await row(ids[18]!)).name_normalized).toBe('');
    // NFKC made it longer than the 80 characters `name` allows.
    expect((await row(ids[19]!)).name_normalized.length).toBeGreaterThan(80);
  });

  it('keeps every role of a colliding group, flagging all but the oldest by created_at, then id', async () => {
    const org = await organization();
    const other = await organization();
    const oldest = await legacyRole(org, 'Buyer', '2026-01-01T00:00:00Z');
    const wide = await legacyRole(org, '\uFF22uyer', '2026-02-01T00:00:00Z');
    const hidden = await legacyRole(org, 'Bu\u200Byer', '2026-03-01T00:00:00Z');
    // Two created in the same instant: the lower id stays unflagged.
    const tieLow = await legacyRole(org, 'Sales Team', '2026-01-05T00:00:00Z', '00000000-0000-4000-8000-0000000000a1');
    const tieHigh = await legacyRole(org, 'Sales  Team', '2026-01-05T00:00:00Z', '00000000-0000-4000-8000-0000000000a2');
    const alone = await legacyRole(org, 'Approvers');
    // Another Organization's look-alike is no collision.
    const elsewhere = await legacyRole(other, '\uFF22UYER', '2025-01-01T00:00:00Z');
    // A name a predefined role uses is not this migration's to flag: the Commands check it on a rename.
    const predefinedLookalike = await legacyRole(org, '\uFF2Dember');

    await run('up');

    expect(await row(oldest)).toMatchObject({ name: 'Buyer', name_normalized: 'buyer', name_collision_kept: false });
    expect(await row(wide)).toMatchObject({ name: '\uFF22uyer', name_normalized: 'buyer', name_collision_kept: true });
    expect(await row(hidden)).toMatchObject({ name: 'Bu\u200Byer', name_normalized: 'buyer', name_collision_kept: true });
    expect(await row(tieLow)).toMatchObject({ name_normalized: 'sales team', name_collision_kept: false });
    expect(await row(tieHigh)).toMatchObject({ name_normalized: 'sales team', name_collision_kept: true });
    expect(await row(alone)).toMatchObject({ name_normalized: 'approvers', name_collision_kept: false });
    expect(await row(elsewhere)).toMatchObject({ name_normalized: 'buyer', name_collision_kept: false });
    expect(await row(predefinedLookalike)).toMatchObject({ name_normalized: 'member', name_collision_kept: false });
  });

  it('makes the unique index skip the flagged roles only', async () => {
    const org = await organization();
    await legacyRole(org, 'Buyer', '2026-01-01T00:00:00Z');
    await legacyRole(org, '\uFF22uyer', '2026-02-01T00:00:00Z');
    await run('up');
    expect(await uniqueIndex()).toMatch(
      /\(organization_id, name_normalized\) WHERE \(\(kind = 'custom'::text\) AND \(NOT name_collision_kept\)\)$/,
    );
    const insert = (kept: boolean) =>
      refusal(
        `insert into "organization_roles" ("id","organization_id","kind","name","name_normalized","name_collision_kept")
         values (?, ?, 'custom', 'BUYER', 'buyer', ?)`,
        [randomUUID(), org, kept],
      );
    expect(await insert(false)).toMatch(/organization_roles_custom_name_unique/);
    expect(await insert(true)).toBeNull();
  });

  const batchSize = Migration20261228T165759OrganizationsRoleNameCanonical.BATCH_SIZE;

  it(`works through more roles than one batch of ${batchSize}`, async () => {
    const org = await organization();
    const total = batchSize * 2 + 7;
    await em.execute(
      `insert into "organization_roles" ("id","organization_id","kind","name","name_normalized","created_at","updated_at")
       select gen_random_uuid(), ?, 'custom', 'Role' || chr(12288) || n, 'role' || chr(12288) || n,
              timestamptz '2026-01-01' + n * interval '1 second', now()
         from generate_series(1, ?) as n`,
      [org, total],
    );
    await run('up');
    const [counts] = (await em.execute(
      `select count(*)::int as "all", count(*) filter (where "name_normalized" = 'role ' || substr("name", 6))::int as "canonical"
         from "organization_roles" where "organization_id" = ? and "kind" = 'custom'`,
      [org],
    )) as Array<{ all: number; canonical: number }>;
    expect(counts).toEqual({ all: total, canonical: total });
  });

  it('is repeatable: a second up() changes nothing', async () => {
    const org = await organization();
    const ids = [
      await legacyRole(org, 'Buyer', '2026-01-01T00:00:00Z'),
      await legacyRole(org, '\uFF22uyer', '2026-02-01T00:00:00Z'),
      await legacyRole(org, 'Sales\u3000Team'),
    ];
    await run('up');
    const first = await Promise.all(ids.map(row));
    const index = await uniqueIndex();
    await run('up');
    expect(await Promise.all(ids.map(row))).toEqual(first);
    expect(await uniqueIndex()).toBe(index);
  });

  it('down() after up() restores the legacy values, column and index; up() again restores the flags', async () => {
    const org = await organization();
    const oldest = await legacyRole(org, 'Buyer', '2026-01-01T00:00:00Z');
    const wide = await legacyRole(org, '\uFF22uyer', '2026-02-01T00:00:00Z');
    const spaced = await legacyRole(org, 'Sales\u3000Team');
    const before = await Promise.all([oldest, wide, spaced].map(legacyRow));
    await run('up');
    await run('down');
    expect(await Promise.all([oldest, wide, spaced].map(legacyRow))).toEqual(before);
    expect(await columns()).toEqual([{ column_name: 'name_normalized', data_type: 'character varying' }]);
    await run('up');
    expect(await row(wide)).toMatchObject({ name_normalized: 'buyer', name_collision_kept: true });
    expect(await row(oldest)).toMatchObject({ name_normalized: 'buyer', name_collision_kept: false });
  });
});
