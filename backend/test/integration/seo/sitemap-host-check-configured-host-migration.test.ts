import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261225T065651SeoSitemapHostCheckConfiguredHost } from '@endora-commerce/mod-seo/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/217-sitemap-index/spec.md` FR-065 (ruling of 2026-12-25): one nullable column on
 * `sitemap_channel_host_check`, the host configured when the last mismatch was seen — `null` for a
 * row written before it — and `down`.
 */
type MigrationClass = new (driver: unknown, config: unknown) => { down(): Promise<void>; getQueries(): unknown[] };

describe('seo sitemap host check configured-host migration', () => {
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
  const column = async () =>
    rows<{ data_type: string; character_maximum_length: number | null; is_nullable: string }>(
      `select data_type, character_maximum_length, is_nullable from information_schema.columns
        where table_name = 'sitemap_channel_host_check' and column_name = 'mismatch_configured_host'`,
    );

  it('adds a nullable host column, null on a row that does not set it', async () => {
    expect(await column()).toEqual([{ data_type: 'character varying', character_maximum_length: 259, is_nullable: 'YES' }]);
    await em.execute(`insert into sitemap_channel_host_check (sales_channel_id, mismatch_host, mismatch_at) values (?, 'internal:3000', now())`, [channelId]);
    const [row] = await rows<{ mismatch_configured_host: string | null }>(
      `select mismatch_configured_host from sitemap_channel_host_check where sales_channel_id = ?`,
      [channelId],
    );
    expect(row?.mismatch_configured_host).toBeNull();
  });

  it('down drops the column', async () => {
    const migration = new (Migration20261225T065651SeoSitemapHostCheckConfiguredHost as unknown as MigrationClass)(em.getDriver(), em.config);
    await migration.down();
    for (const query of migration.getQueries()) await em.execute(query as unknown as string);
    expect(await column()).toEqual([]);
  });
});
