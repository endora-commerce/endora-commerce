import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { randomUUID } from 'node:crypto';
import { Migration20261223T115027ImportExportImportProfileAllowSeoColumns } from '@endora-commerce/mod-import-export/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Spec 216 (FR-010, `data-model.md` §5; T013) — `import_profiles.allow_seo_columns`: every profile that
 * exists when the migration runs reads `false` (an existing profile does not start writing SEO after
 * the upgrade), a profile written without the column gets `false`, and `down()` drops it. Each case
 * runs in a transaction that is rolled back; the statements come from the migration class.
 */
describe('216 — import_profiles.allow_seo_columns migration [integration]', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });

  afterAll(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    await db.beginTx();
  });

  const migration = (em: EntityManager) =>
    new Migration20261223T115027ImportExportImportProfileAllowSeoColumns(em.getDriver(), em.config);

  async function apply(em: EntityManager, direction: 'up' | 'down'): Promise<void> {
    const m = migration(em);
    await m[direction]();
    for (const query of m.getQueries()) await em.execute(query as string);
  }

  async function rawProfile(em: EntityManager, name: string): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into import_profiles (id, name, entity, locale_mapping, created_at, updated_at)
       values (?, ?, 'products', '[]'::jsonb, now(), now())`,
      [id, name],
    );
    return id;
  }

  const column = (em: EntityManager) =>
    em.execute(
      `select data_type, is_nullable, column_default from information_schema.columns
        where table_name = 'import_profiles' and column_name = 'allow_seo_columns'`,
    );

  it('reads false for every profile that existed before it, and for one written without the column', async () => {
    try {
      const em = db.em();
      await apply(em, 'down');
      const before = await rawProfile(em, `m216-before-${randomUUID().slice(0, 8)}`);
      await apply(em, 'up');
      const after = await rawProfile(em, `m216-after-${randomUUID().slice(0, 8)}`);
      const rows = await em.execute<Array<{ id: string; allow_seo_columns: boolean }>>(
        `select id, allow_seo_columns from import_profiles where id in (?, ?)`,
        [before, after],
      );
      expect(new Map(rows.map((r) => [r.id, r.allow_seo_columns]))).toEqual(new Map([[before, false], [after, false]]));
      expect(await column(em)).toEqual([{ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' }]);
    } finally {
      await db.rollbackTx();
    }
  });

  it('down() drops the column', async () => {
    try {
      const em = db.em();
      await apply(em, 'down');
      expect(await column(em)).toEqual([]);
    } finally {
      await db.rollbackTx();
    }
  });
});
