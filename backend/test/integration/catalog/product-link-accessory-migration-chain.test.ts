import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  Migration20261216T101034CatalogProductLinkAccessoryKind,
  Migration20261216T101038CatalogProductsAttributeValuesGin,
  Migration20261216T101042CatalogProductVariantsAttributeValuesGin,
} from '@endora-commerce/mod-catalog/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/208-quote-line-editing/` T029 / T035 (R-8) — the three spec 208 `catalog` migrations as one chain:
 * down in reverse order, then up again, with accessory rows present. Each case rolls back its transaction.
 *
 *  - `down` of the chain deletes accessory rows only, keeps every other link and drops both GIN indexes;
 *  - a second `up` restores the kind check and both indexes, and an accessory row is accepted again;
 *  - `up` is idempotent over an existing index (`if not exists`);
 *  - the attribute filter's containment predicate is served by the GIN index (planner forced off
 *    sequential scans), on both tables.
 */
describe('catalog spec 208 migrations: down and up again with accessory rows (T029, T035)', () => {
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

  const chain = [
    Migration20261216T101034CatalogProductLinkAccessoryKind,
    Migration20261216T101038CatalogProductsAttributeValuesGin,
    Migration20261216T101042CatalogProductVariantsAttributeValuesGin,
  ] as const;

  async function runAll(direction: 'up' | 'down'): Promise<void> {
    const order = direction === 'up' ? chain : [...chain].reverse();
    for (const Ctor of order) {
      const m = new Ctor(em.getDriver(), em.config);
      await m[direction]();
      for (const query of m.getQueries()) await em.execute(query as unknown as string);
    }
  }

  const indexes = async (): Promise<string[]> =>
    (
      (await em.execute(
        `select "indexname" from pg_indexes where "indexname" in ('products_attribute_values_gin', 'product_variants_variant_attribute_values_gin') order by 1`,
      )) as Array<{ indexname: string }>
    ).map((r) => r.indexname);

  async function product(attributes = '{}'): Promise<string> {
    const id = randomUUID();
    const stamp = id.slice(0, 8);
    await em.execute(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "attribute_values", "created_at", "updated_at")
       values (?, ?, ?, 'simple', 'active', '{"en-US":"chain"}', '{}', ?::jsonb, now(), now())`,
      [id, `T029C-${stamp}`, `t029c-${stamp}`, attributes],
    );
    return id;
  }
  async function link(source: string, target: string, kind: string): Promise<void> {
    await em.execute(
      `insert into "product_links" ("id", "source_product_id", "target_product_id", "kind", "position", "created_at", "updated_at")
       values (?, ?, ?, ?, 0, now(), now())`,
      [randomUUID(), source, target, kind],
    );
  }
  const kindsOf = async (source: string): Promise<string[]> =>
    ((await em.execute(`select "kind" from "product_links" where "source_product_id" = ? order by "kind"`, [source])) as Array<{ kind: string }>).map((r) => r.kind);

  it('after up both indexes exist', async () => {
    expect(await indexes()).toEqual(['product_variants_variant_attribute_values_gin', 'products_attribute_values_gin']);
  });

  it('down (reverse order) removes accessory rows and both indexes only; a second up restores everything', async () => {
    const [source, a, b, c] = [await product(), await product(), await product(), await product()];
    await link(source, a, 'accessory');
    await link(source, b, 'accessory');
    await link(source, a, 'cross_sell');
    await link(source, c, 'up_sell');
    await link(a, source, 'related');

    await runAll('down');
    expect(await indexes()).toEqual([]);
    expect(await kindsOf(source)).toEqual(['cross_sell', 'up_sell']);
    expect(await kindsOf(a)).toEqual(['related']);

    await runAll('up');
    expect(await indexes()).toEqual(['product_variants_variant_attribute_values_gin', 'products_attribute_values_gin']);
    await link(source, a, 'accessory');
    expect(await kindsOf(source)).toEqual(['accessory', 'cross_sell', 'up_sell']);
  });

  it('down twice and up twice are harmless (if exists / if not exists)', async () => {
    await runAll('down');
    await runAll('down'); // the check constraint and indexes are already in the old shape
    await runAll('up');
    await runAll('up');
    expect(await indexes()).toHaveLength(2);
  });

  it('the filter’s containment predicate is served by the GIN index on products and on variants', async () => {
    await product('{"k": "v"}');
    await em.execute('set local enable_seqscan = off');
    const plan = async (sql: string): Promise<string> =>
      ((await em.execute(`explain ${sql}`)) as Array<Record<string, string>>).map((r) => Object.values(r)[0]).join('\n');
    const products = await plan(`select 1 from "products" where ("attribute_values" @> '{"k":"v"}'::jsonb or "attribute_values" @> '{"k":["v"]}'::jsonb)`);
    expect(products).toMatch(/products_attribute_values_gin/);
    const variants = await plan(`select 1 from "product_variants" where ("variant_attribute_values" @> '{"k":"v"}'::jsonb or "variant_attribute_values" @> '{"k":["v"]}'::jsonb)`);
    expect(variants).toMatch(/product_variants_variant_attribute_values_gin/);
  });
});
