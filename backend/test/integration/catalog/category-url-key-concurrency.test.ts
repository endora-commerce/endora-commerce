import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { HttpError } from '@endora-commerce/platform/http';
import { CategoryUrlKeyService } from '../../../../packages/modules/catalog/src/backend/services/category-url-key.service.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Feature 214 (T012; SC-004, research R-7) — two categories written at once with the same key, each
 * in its own transaction on its own connection, never both succeed: the writer takes the advisory
 * lock of every key it touches (`catalog.category-url-key:` + key, sorted) and checks under it, and
 * the unique index and the exclusion constraint stand behind it.
 *
 * 100 writes per kind: 50 rounds of two racing writes for the Global key, 50 for a Channel key.
 * These writes commit, so the file seeds its own channel and categories under a per-run prefix and
 * deletes them afterwards.
 */
describe('214 T012 — concurrent writes of one key never both succeed (SC-004)', () => {
  let db: TestDb;
  const writer = new CategoryUrlKeyService();
  const p = `t214c${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const channelId = randomUUID();
  const categories: string[] = [];

  const sql = async (statement: string, params: unknown[] = []): Promise<void> => {
    await db.orm.em.fork().getConnection().execute(statement, params);
  };

  beforeAll(async () => {
    db = await setupTestDb();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214"}'::jsonb, 'en-US', '["en-US"]'::jsonb, 'PLN', now(), now())`,
      [channelId, `${p}-web`],
    );
  });

  afterAll(async () => {
    if (categories.length > 0) {
      await sql(`delete from "categories" where "id" in (${categories.map(() => '?').join(', ')})`, categories);
    }
    await sql(`delete from "sales_channels" where "id" = ?`, [channelId]);
    await db.close();
  });

  async function pair(round: number): Promise<[string, string]> {
    const ids: string[] = [];
    for (const side of ['a', 'b']) {
      const id = randomUUID();
      await sql(
        `insert into "categories" ("id", "name", "slug", "sort_order", "is_active", "custom_field_values", "created_at", "updated_at")
         values (?, '{"en-US":"T214"}'::jsonb, ?, 0, true, '{}'::jsonb, now(), now())`,
        [id, `${p}-${round}-${side}`],
      );
      categories.push(id);
      ids.push(id);
    }
    return [ids[0]!, ids[1]!];
  }

  /** One write in its own transaction: `true` when it committed, `false` when it was refused 409. */
  async function attempt(categoryId: string, write: { channelId: string | null; key: string }): Promise<boolean> {
    try {
      await db.orm.em.fork().transactional((em) =>
        writer.lockAndCheck(em, categoryId, [{ channelId: write.channelId, languageCode: null, key: write.key }], { mode: 'interactive' }),
      );
      return true;
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 409) return false;
      throw error;
    }
  }

  it('a Global key: exactly one of two racing writes wins, 50 rounds', async () => {
    for (let round = 0; round < 50; round++) {
      const [a, b] = await pair(round);
      const key = `${p}-g-${round}`;
      const results = await Promise.all([attempt(a, { channelId: null, key }), attempt(b, { channelId: null, key })]);
      expect(results.filter(Boolean), `round ${round}`).toHaveLength(1);
    }
  }, 120_000);

  it('a Channel key: exactly one of two racing writes wins, 50 rounds', async () => {
    for (let round = 50; round < 100; round++) {
      const [a, b] = await pair(round);
      const key = `${p}-c-${round}`;
      const results = await Promise.all([attempt(a, { channelId, key }), attempt(b, { channelId, key })]);
      expect(results.filter(Boolean), `round ${round}`).toHaveLength(1);
    }
  }, 120_000);
});
