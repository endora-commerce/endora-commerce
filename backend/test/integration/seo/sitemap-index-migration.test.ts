import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261222T144943SeoSitemapIndex } from '@endora-commerce/mod-seo/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/** `specs/217-sitemap-index/data-model.md` (T009): the three tables, their limits, and `down`. */
type MigrationClass = new (driver: unknown, config: unknown) => { down(): Promise<void>; getQueries(): unknown[] };

describe('seo sitemap_index migration (217 T009)', () => {
  let db: TestDb;
  let em: EntityManager;
  let channelId: string;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    const [row] = await rows<{ id: string }>(`select id from sales_channels order by code limit 1`);
    channelId = row!.id;
    await em.execute(`delete from sitemap_channel_state where sales_channel_id = ?`, [channelId]);
    await em.execute(`insert into sitemap_channel_state (sales_channel_id) values (?)`, [channelId]);
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  const rows = <T>(sql: string, params: unknown[] = []): Promise<T[]> => em.execute(sql, params) as Promise<T[]>;
  const columns = async (table: string) =>
    (await rows<{ column_name: string }>(`select column_name from information_schema.columns where table_name = ?`, [table])).map((r) => r.column_name);
  const insertFile = (over: Record<string, unknown> = {}) => {
    const row: Record<string, unknown> = {
      id: randomUUID(), sales_channel_id: channelId, generation: 1, type: 'widgets', contributor_module_id: 'sitemap_fixture', part: 1,
      first_key: '', url_count: 1, byte_size: 10, content_hash: 'a'.repeat(64), content_changed_at: new Date(), rendered_at: new Date(), payload: '<urlset/>',
      ...over,
    };
    const names = Object.keys(row);
    return em.execute(`insert into sitemap_file (${names.join(', ')}) values (${names.map(() => '?').join(', ')})`, Object.values(row));
  };

  it('creates the tables with the columns the builder and the fence need, and drops the cache', async () => {
    expect(await columns('sitemap_channel_state')).toEqual(
      expect.arrayContaining([
        'served_generation', 'retired_generation', 'retired_until', 'generation_seq', 'build_token',
        'generation_requested_at', 'refresh_requested_at', 'last_reconciled_at', 'scope_signature',
        'last_failure_code', 'last_failure_type', 'last_failure_module',
      ]),
    );
    // `mismatch_configured_host` is the later host-check migration's (FR-065, ruling of 2026-12-25).
    expect((await columns('sitemap_channel_host_check')).sort()).toEqual(['match_at', 'mismatch_at', 'mismatch_configured_host', 'mismatch_host', 'sales_channel_id']);
    expect(await columns('sitemap_file')).toContain('contributor_module_id');
    expect(await columns('sitemap_cache')).toEqual([]);
    const indexes = await rows<{ indexdef: string }>(`select indexdef from pg_indexes where tablename = 'sitemap_file'`);
    expect(indexes.map((i) => i.indexdef.replace(/^.*\(/, '('))).toEqual(
      expect.arrayContaining(['(sales_channel_id, generation, type, part)', '(sales_channel_id, generation, type, first_key)']),
    );
  });

  it('starts a channel idle, never built, and takes its files away with it', async () => {
    const [state] = await rows<Record<string, unknown>>(`select * from sitemap_channel_state where sales_channel_id = ?`, [channelId]);
    expect(state).toMatchObject({ status: 'idle', generation_seq: 0, served_generation: null, build_token: null });
    await insertFile();
    await em.execute(`delete from sitemap_channel_state where sales_channel_id = ?`, [channelId]);
    expect(await rows(`select 1 from sitemap_file where sales_channel_id = ?`, [channelId])).toEqual([]);
  });

  // One refusal per test: a refused statement aborts the test's transaction.
  it.each([
    ['a file over 50 000 URLs', { url_count: 50_001 }, /url_count_check/],
    ['a file over 50 MiB', { byte_size: 52_428_801 }, /byte_size_check/],
    ['part 0', { part: 0 }, /part_check/],
    ['a malformed type', { type: 'Widgets' }, /type_check/],
    ['the reserved pages type', { type: 'pages' }, /type_check/],
  ] as const)('refuses %s', async (_label, over, message) => {
    await expect(insertFile(over)).rejects.toThrow(message);
  });
  it('refuses a second file at the same place', async () => {
    await insertFile();
    await expect(insertFile()).rejects.toThrow(/sitemap_file_part_unique/);
  });
  it('refuses an unknown status', async () => {
    await expect(em.execute(`update sitemap_channel_state set status = 'paused' where sales_channel_id = ?`, [channelId])).rejects.toThrow(/status_check/);
  });

  it('down removes the tables and restores an empty sitemap_cache', async () => {
    const migration = new (Migration20261222T144943SeoSitemapIndex as unknown as MigrationClass)(em.getDriver(), em.config);
    await migration.down();
    for (const query of migration.getQueries()) await em.execute(query as unknown as string);
    expect(await columns('sitemap_file')).toEqual([]);
    expect(await columns('sitemap_channel_state')).toEqual([]);
    expect(await rows(`select * from sitemap_cache`)).toEqual([]);
    expect((await columns('sitemap_cache')).sort()).toEqual(['byte_size', 'generated_at', 'key', 'payload', 'url_count']);
  });
});
