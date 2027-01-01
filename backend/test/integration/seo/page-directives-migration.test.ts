import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261222T185627SeoPageDirectives } from '@endora-commerce/mod-seo/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/220-page-robots-canonical/data-model.md` (T005): five nullable columns on
 * `seo_meta_overrides`, two checks — the robots token and exactly one canonical shape, a path
 * starting with one `/` — the reverse-lookup partial index, and `down`.
 */
type MigrationClass = new (driver: unknown, config: unknown) => { down(): Promise<void>; getQueries(): unknown[] };

const DIRECTIVE_COLUMNS = ['canonical_entity_id', 'canonical_entity_type', 'canonical_kind', 'canonical_path', 'robots'];

describe('seo page_directives migration (220 T005)', () => {
  let db: TestDb;
  let em: EntityManager;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  const rows = <T>(sql: string, params: unknown[] = []): Promise<T[]> => em.execute(sql, params) as Promise<T[]>;
  const columns = async () =>
    (await rows<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'seo_meta_overrides'`)).map(
      (r) => r.column_name,
    );
  const insert = (over: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = { id: randomUUID(), entity_type: 'category', entity_id: randomUUID(), locale: 'pl-PL', ...over };
    const names = Object.keys(row);
    return em.execute(
      `insert into seo_meta_overrides (${names.join(', ')}, created_at, updated_at) values (${names.map(() => '?').join(', ')}, now(), now())`,
      Object.values(row),
    );
  };

  it('adds the five nullable columns, inherit everywhere for an existing row', async () => {
    expect(await columns()).toEqual(expect.arrayContaining(DIRECTIVE_COLUMNS));
    const id = randomUUID();
    await insert({ id, title: 'T' });
    const [row] = await rows<Record<string, unknown>>(`select * from seo_meta_overrides where id = ?`, [id]);
    for (const column of DIRECTIVE_COLUMNS) expect(row![column], column).toBeNull();
  });

  it('adds the reverse-lookup partial index on the identity target', async () => {
    const [index] = await rows<{ indexdef: string }>(
      `select indexdef from pg_indexes where tablename = 'seo_meta_overrides' and indexname = 'seo_meta_overrides_canonical_target_idx'`,
    );
    expect(index?.indexdef).toMatch(/\(canonical_entity_id\) WHERE \(\(canonical_kind\)::text = 'entity'::text\)/);
  });

  it.each([
    ['a robots token', { robots: 'NOINDEX, FOLLOW' }],
    ['self', { canonical_kind: 'self' }],
    ['an identity target', { canonical_kind: 'entity', canonical_entity_type: 'product', canonical_entity_id: randomUUID() }],
    ['a prefixed path', { canonical_kind: 'path', canonical_path: '/en/c/drills' }],
    ['the home path', { canonical_kind: 'path', canonical_path: '/' }],
  ] as const)('accepts %s', async (_label, over) => {
    await expect(insert(over)).resolves.toBeDefined();
  });

  // One refusal per test: a refused statement aborts the test's transaction.
  it.each([
    ['an unknown robots token', { robots: 'NOINDEX' }, /robots_chk/],
    ['a lower-case robots token', { robots: 'noindex, follow' }, /robots_chk/],
    ['an unknown canonical kind', { canonical_kind: 'url' }, /canonical_chk/],
    ['a target without a kind', { canonical_path: '/x' }, /canonical_chk/],
    ['self with a target', { canonical_kind: 'self', canonical_path: '/x' }, /canonical_chk/],
    ['an identity target without its id', { canonical_kind: 'entity', canonical_entity_type: 'product' }, /canonical_chk/],
    ['an identity target with an unknown type', { canonical_kind: 'entity', canonical_entity_type: 'blog', canonical_entity_id: randomUUID() }, /canonical_chk/],
    ['an identity target with a path', { canonical_kind: 'entity', canonical_entity_type: 'product', canonical_entity_id: randomUUID(), canonical_path: '/x' }, /canonical_chk/],
    ['a path kind without a path', { canonical_kind: 'path' }, /canonical_chk/],
    ['a path not starting with /', { canonical_kind: 'path', canonical_path: 'en/c/drills' }, /canonical_chk/],
    ['a protocol-relative path', { canonical_kind: 'path', canonical_path: '//evil.example/x' }, /canonical_chk/],
    ['a path with an identity target', { canonical_kind: 'path', canonical_path: '/x', canonical_entity_id: randomUUID() }, /canonical_chk/],
  ] as const)('refuses %s', async (_label, over, message) => {
    await expect(insert(over)).rejects.toThrow(message);
  });

  it('down removes the columns, the checks and the index', async () => {
    const migration = new (Migration20261222T185627SeoPageDirectives as unknown as MigrationClass)(em.getDriver(), em.config);
    await migration.down();
    for (const query of migration.getQueries()) await em.execute(query as unknown as string);
    const left = await columns();
    for (const column of DIRECTIVE_COLUMNS) expect(left, column).not.toContain(column);
    expect(
      await rows(`select 1 from pg_indexes where tablename = 'seo_meta_overrides' and indexname = 'seo_meta_overrides_canonical_target_idx'`),
    ).toEqual([]);
    expect(
      await rows(`select conname from pg_constraint where conname in ('seo_meta_overrides_robots_chk', 'seo_meta_overrides_canonical_chk')`),
    ).toEqual([]);
  });
});
