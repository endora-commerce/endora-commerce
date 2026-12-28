import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261222T201644CatalogCategoryDefaultChannelBackfill } from '@endora-commerce/mod-catalog/migrations';
import { categoriesShownInChannel } from '../../../../packages/modules/catalog/src/backend/services/category-channel-scope.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #2680, #2871 review — a category created before 0.117.0 is on no sales channel: the
 * create path has bound new categories to the default channel since feature 163, but no migration
 * bound the older ones. Under the channel rule a default channel with some assignments would hide
 * every one of them, and a default channel with none would hide the whole older tree the moment the
 * first new root category is bound to it. The migration assigns every live category that is on
 * **no** channel to the system-default channel — `bindToDefaultIfEmpty`'s rule, set-based.
 *
 * The migration has already run against the template. Each test builds its own categories and runs
 * the class's `up` again, which is idempotent, inside **one transaction the test rolls back**,
 * because the back-fill is table-wide (`specs/conventions/backend-test-suite.md`).
 */
describe('catalog category_default_channel_backfill migration (#2680)', () => {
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

  async function runUp(): Promise<void> {
    const m = new Migration20261222T201644CatalogCategoryDefaultChannelBackfill(em.getDriver(), em.config);
    await m.up();
    for (const query of m.getQueries()) await em.execute(query as unknown as string);
    em.clear();
  }

  async function defaultChannel(): Promise<string> {
    const rows = await em.execute<Array<{ id: string }>>(`select "id"::text as "id" from "sales_channels" where "system_default"`);
    return rows[0]!.id;
  }

  async function otherChannel(): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"2680 other"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [id, `b2680-${id.slice(0, 8)}`],
    );
    return id;
  }

  async function category(parent: string | null = null, deleted = false): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into categories (id, slug, name, sort_order, is_active, parent_category_id, deleted_at, created_at, updated_at)
       values (?, ?, '{"en-US":"b2680"}'::jsonb, 0, true, ?, ?, now(), now())`,
      [id, `b2680-${id.slice(0, 8)}`, parent, deleted ? new Date() : null],
    );
    return id;
  }

  async function assign(channelId: string, categoryId: string): Promise<void> {
    await em.execute(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channelId, categoryId]);
  }

  async function channelsOf(categoryId: string): Promise<string[]> {
    const rows = await em.execute<Array<{ id: string }>>(
      `select "sales_channel_id"::text as "id" from "sales_channel_categories" where "category_id" = ? order by 1`,
      [categoryId],
    );
    return rows.map((row) => row.id);
  }

  /** The rule as the storefront applies it, through a stand-in for the kernel's accessor. */
  async function shown(channelId: string, ids: readonly string[]): Promise<string[]> {
    const rule = categoriesShownInChannel(
      {
        entityIdsInChannelSubquery: () => ({
          sql: 'select "category_id" from "sales_channel_categories" where "sales_channel_id" = ?',
          params: [channelId],
        }),
      },
      channelId,
    );
    const rows = await em.execute<Array<{ id: string }>>(
      `select c."id"::text as "id" from "categories" c where c."id" = any(?::uuid[]) and ${rule.sql('c')}`,
      [`{${ids.join(',')}}`, ...rule.params],
    );
    return rows.map((row) => row.id).sort();
  }

  it('assigns a category on no channel to a default channel that already has assignments', async () => {
    const def = await defaultChannel();
    const assigned = await category();
    await assign(def, assigned);
    const older = await category();
    const olderChild = await category(older);

    await runUp();

    expect(await channelsOf(assigned)).toEqual([def]);
    expect(await channelsOf(older)).toEqual([def]);
    expect(await channelsOf(olderChild)).toEqual([def]);
    expect(await shown(def, [assigned, older, olderChild])).toEqual([assigned, older, olderChild].sort());
  });

  it('keeps an older tree visible on a default channel with no assignments once a new root is bound', async () => {
    const def = await defaultChannel();
    await em.execute(`delete from sales_channel_categories where sales_channel_id = ?`, [def]);
    const older = await category();
    const olderChild = await category(older);

    await runUp();
    // What the create path does for a new root afterwards: `bindToDefaultIfEmpty`.
    const newRoot = await category();
    await assign(def, newRoot);

    expect(await shown(def, [older, olderChild, newRoot])).toEqual([older, olderChild, newRoot].sort());
  });

  it('leaves a category that is only on another channel where it is', async () => {
    const other = await otherChannel();
    const elsewhere = await category();
    await assign(other, elsewhere);

    await runUp();

    expect(await channelsOf(elsewhere)).toEqual([other]);
  });

  it('assigns no deleted category', async () => {
    const gone = await category(null, true);

    await runUp();

    expect(await channelsOf(gone)).toEqual([]);
  });

  it('changes nothing on a second run', async () => {
    await category();
    await runUp();
    const [before] = await em.execute<Array<{ n: string }>>(`select count(*)::text as n from sales_channel_categories`);

    await runUp();

    const [after] = await em.execute<Array<{ n: string }>>(`select count(*)::text as n from sales_channel_categories`);
    expect(after!.n).toBe(before!.n);
  });

  it('assigns nothing when there is no system-default channel', async () => {
    await em.execute(`update sales_channels set system_default = false where system_default`);
    const orphan = await category();

    await runUp();

    expect(await channelsOf(orphan)).toEqual([]);
  });
});
