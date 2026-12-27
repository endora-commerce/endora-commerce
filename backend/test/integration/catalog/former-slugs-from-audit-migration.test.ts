import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261226T152659CatalogProductFormerSlugs } from '@endora-commerce/mod-catalog/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3088 — the migration that adds `product_former_slugs` fills it and `category_former_slugs`
 * from the audit log: every Global key an entry shows replaced, for the last live record that had
 * it, unless a record has the key now. Everything runs in a transaction that is rolled back.
 */
describe('former Global keys from the audit log (#3088)', () => {
  let db: TestDb;
  let em: EntityManager;
  let p: string;
  const at = (day: number): string => new Date(Date.UTC(2026, 5, day)).toISOString();

  async function run(direction: 'up' | 'down'): Promise<string[]> {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const migration = new Migration20261226T152659CatalogProductFormerSlugs(em.getDriver(), em.config);
      const trx = em.getTransactionContext();
      if (trx) migration.setTransactionContext(trx);
      await migration[direction]();
      for (const query of migration.getQueries()) await em.execute(query as string);
      return warn.mock.calls.map((call) => String(call[0]));
    } finally {
      warn.mockRestore();
    }
  }

  async function product(slug: string, deletedAt: string | null = null): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "products" ("id","sku","slug","type","name","deleted_at","created_at","updated_at") values (?, ?, ?, 'simple', 'P', ?, now(), now())`,
      [id, `${p}-${id.slice(0, 8)}`, `${p}-${slug}`, deletedAt],
    );
    return id;
  }
  async function category(slug: string, deletedAt: string | null = null): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "categories" ("id","name","slug","sort_order","is_active","deleted_at","custom_field_values","created_at","updated_at")
       values (?, '{"en-US":"C"}'::jsonb, ?, 0, true, ?, '{}'::jsonb, now(), now())`,
      [id, `${p}-${slug}`, deletedAt],
    );
    return id;
  }
  /** One entry of `action`: the Global key went from `was` to `is`. */
  async function audited(action: string, id: string, day: number, was: string, is: string): Promise<void> {
    const state = (slug: string): string => {
      const keys = { slug: `${p}-${slug}`, keys: [] };
      return JSON.stringify(action.startsWith('product.scoped_values') ? { cells: {}, urlKey: keys } : keys);
    };
    await entry(action, id, day, state(was), state(is));
  }
  async function entry(action: string, id: string, day: number, before: string | null, after: string | null): Promise<void> {
    await em.execute(
      `insert into "audit_log_entries" ("id","acted_at","action","object_type","object_id","state_before","state_after") values (?, ?, ?, 'x', ?, ?::jsonb, ?::jsonb)`,
      [randomUUID(), at(day), action, id, before, after],
    );
  }
  async function rows(table: 'product' | 'category'): Promise<Record<string, string>> {
    const found = await em.execute<Array<{ slug: string; owner: string }>>(
      `select "slug", "${table}_id" as "owner" from "${table}_former_slugs" where "slug" like ? order by "slug"`,
      [`${p}-%`],
    );
    return Object.fromEntries(found.map((row) => [row.slug.slice(p.length + 1), row.owner]));
  }

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    em = await db.beginTx();
    p = `t3088${randomUUID().slice(0, 8)}`;
    await em.execute(`drop table "product_former_slugs"`);
    // Entries other files left in this database, so that the migration's count is this test's own.
    await em.execute(`delete from "audit_log_entries" where "action" like 'product.%' or "action" like 'category.%'`);
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  it('passes on an empty log and says so', async () => {
    expect(await run('up')).toEqual(['[catalog] Former Global keys taken from the audit log: 0 of products, 0 of categories.']);
    expect(await rows('product')).toEqual({});
  });

  it('takes the keys every recorded action replaced', async () => {
    const [a, b, c] = [await product('a-now'), await product('b-now'), await product('c-now')];
    await audited('product.url_keys.update', a, 1, 'a-1', 'a-2');
    await audited('product.url_keys.update', a, 2, 'a-2', 'a-now');
    await audited('product.scoped_values.save', b, 1, 'b-1', 'b-now');
    await audited('product.scoped_values.import', c, 1, 'c-1', 'c-now');
    const [d, e] = [await category('d-now'), await category('e-now')];
    await audited('category.update', d, 1, 'd-1', 'd-now');
    await audited('category.url_keys.set', e, 1, 'e-1', 'e-now');
    expect(await run('up')).toEqual(['[catalog] Former Global keys taken from the audit log: 4 of products, 2 of categories.']);
    expect(await rows('product')).toEqual({ 'a-1': a, 'a-2': a, 'b-1': b, 'c-1': c });
    expect(await rows('category')).toEqual({ 'd-1': d, 'e-1': e });
    expect(await em.execute(`select 1 as "ok" from "product_former_slugs" where "slug" = ? and "replaced_at" = ?`, [`${p}-a-1`, at(1)])).toEqual([
      { ok: 1 },
    ]);
  });

  it('leaves out what is no former Global key: other changes of a product, and entries without a state', async () => {
    const id = await product('now');
    await audited('product.url_keys.update', id, 1, 'now', 'now');
    await audited('product.update', id, 1, 'elsewhere', 'now');
    await entry('product.scoped_values.save', id, 1, '{"cells":{}}', '{"cells":{}}');
    await entry('product.url_keys.update', id, 1, null, null);
    const after = `{"slug":"${p}-now"}`;
    for (const state of [`"${p}-text"`, '7', 'null', `["${p}-list"]`, `[{"slug":"${p}-list"}]`]) {
      await entry('product.url_keys.update', id, 1, state, after);
      await entry('product.scoped_values.save', id, 1, state, after);
      await entry('product.scoped_values.save', id, 1, `{"urlKey":${state}}`, `{"urlKey":${after}}`);
    }
    await entry('product.url_keys.update', 'not-a-uuid', 1, `{"slug":"${p}-odd"}`, `{"slug":"${p}-odd-2"}`);
    await run('up');
    expect(await rows('product')).toEqual({});
  });

  it('a key a live record has now stays its own', async () => {
    const id = await product('b');
    await product('a');
    await audited('product.url_keys.update', id, 1, 'a', 'b');
    await run('up');
    expect(await rows('product')).toEqual({});
  });

  it('of several that had a key, the last one counts, in both tables', async () => {
    const [first, last] = [await product('p1'), await product('p2')];
    await audited('product.url_keys.update', last, 9, 'shared', 'p2');
    await audited('product.url_keys.update', first, 1, 'shared', 'p1');
    const [firstC, lastC] = [await category('c1'), await category('c2')];
    await audited('category.update', lastC, 9, 'shared', 'c2');
    await audited('category.update', firstC, 1, 'shared', 'c1');
    await run('up');
    expect(await rows('product')).toEqual({ shared: last });
    expect(await rows('category')).toEqual({ shared: lastC });
  });

  it('a deleted record keeps no key, and its key does not go back to an earlier owner', async () => {
    const [first, deleted] = [await category('c1'), await category('c2', at(20))];
    await audited('category.update', first, 1, 'shared', 'c1');
    await audited('category.update', deleted, 9, 'shared', 'c2');
    // Taken after the change and then deleted with it; and one deleted before the key was given up.
    await audited('category.update', first, 2, 'took-later', 'x');
    await category('took-later', at(10));
    await audited('category.update', first, 12, 'freed-before', 'y');
    await category('freed-before', at(3));
    await run('up');
    expect(await rows('category')).toEqual({ 'freed-before': first });
  });

  it('a row the service wrote before the migration stays', async () => {
    const [logged, written] = [await category('c1'), await category('c2')];
    await audited('category.update', logged, 1, 'shared', 'c1');
    await em.execute(`insert into "category_former_slugs" ("slug","category_id") values (?, ?)`, [`${p}-shared`, written]);
    await run('up');
    expect(await rows('category')).toEqual({ shared: written });
  });

  it('down drops the products table', async () => {
    await run('up');
    await run('down');
    expect(await em.execute(`select to_regclass('product_former_slugs') as "t"`)).toEqual([{ t: null }]);
  });
});
