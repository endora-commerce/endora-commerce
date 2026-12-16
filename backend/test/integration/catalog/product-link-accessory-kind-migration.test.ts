import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261216T101034CatalogProductLinkAccessoryKind } from '@endora-commerce/mod-catalog/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/208-quote-line-editing/` T029 (S3, `data-model.md` §2.1) — the `accessory` kind migration.
 *
 * `up` has already run against the template. Each case runs inside one transaction the test rolls back
 * (PostgreSQL DDL is transactional), with the statements taken off the shipped class:
 *
 *  - after `up`, an `accessory` row is accepted and an unknown kind is still refused;
 *  - `down` deletes the accessory rows **before** restoring the three-value check (it would fail
 *    otherwise), and keeps every other kind.
 */
describe('catalog product_link_accessory_kind migration (spec 208 T029)', () => {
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

  async function run(direction: 'up' | 'down'): Promise<void> {
    const m = new Migration20261216T101034CatalogProductLinkAccessoryKind(em.getDriver(), em.config);
    await m[direction]();
    for (const query of m.getQueries()) await em.execute(query as unknown as string);
  }

  async function product(): Promise<string> {
    const id = randomUUID();
    const stamp = id.slice(0, 8);
    await em.execute(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "created_at", "updated_at")
       values (?, ?, ?, 'simple', 'active', '{"en-US":"Accessory kind"}', '{}', now(), now())`,
      [id, `T029M-${stamp}`, `t029m-${stamp}`],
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

  /** An insert the check refuses, inside a savepoint so the test's transaction survives it. */
  async function refusedLink(source: string, target: string, kind: string): Promise<string> {
    await em.execute('savepoint "refused_link"');
    try {
      await link(source, target, kind);
      return 'accepted';
    } catch (err) {
      return String((err as Error).message);
    } finally {
      await em.execute('rollback to savepoint "refused_link"');
    }
  }

  async function kindsOf(source: string): Promise<string[]> {
    const rows = (await em.execute(`select "kind" from "product_links" where "source_product_id" = ? order by "kind"`, [source])) as Array<{
      kind: string;
    }>;
    return rows.map((r) => r.kind);
  }

  it('after up, accessory is accepted beside cross_sell for the same target; an unknown kind is refused', async () => {
    const [source, target] = [await product(), await product()];
    await link(source, target, 'cross_sell');
    await link(source, target, 'accessory');
    expect(await kindsOf(source)).toEqual(['accessory', 'cross_sell']);
    expect(await refusedLink(source, target, 'bundle')).toMatch(/chk_product_links_kind/);
  });

  it('down deletes accessory rows first, then restores the three-value check', async () => {
    const [source, target, other] = [await product(), await product(), await product()];
    await link(source, target, 'accessory');
    await link(source, other, 'accessory');
    await link(source, target, 'related');

    await run('down');
    expect(await kindsOf(source)).toEqual(['related']);
    expect(await refusedLink(source, target, 'accessory')).toMatch(/chk_product_links_kind/);

    await run('up');
    await link(source, target, 'accessory');
    expect(await kindsOf(source)).toEqual(['accessory', 'related']);
  });
});
