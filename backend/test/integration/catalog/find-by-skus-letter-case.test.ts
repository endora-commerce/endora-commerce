import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import { CatalogProductReadService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-product-read.service.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3410 — `findBySkus` / `findVariantsBySkus` take `matchCase`.
 *
 * The default stays exact: orders API intake, price lists, inventory, import_export and
 * product_reviews ask without it, and a SKU is unique case-sensitively (`DEMO-X` and `demo-x`
 * may both be live). `matchCase: 'insensitive'` answers every live row whose SKU equals a
 * requested one ignoring letter case, never collapsed to one per SKU, so the caller sees how
 * many rows a requested SKU matches.
 *
 * Rows are inserted with raw SQL inside the test transaction, which is rolled back.
 */

let db: TestDb;

beforeAll(async () => {
  db = await setupTestDb();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await db.beginTx();
});
afterEach(async () => {
  await db.rollbackTx();
});

function portOver(em: EntityManager): CatalogProductReadPort {
  return new CatalogProductReadService(() => em);
}

/** A SKU stem no other row holds, in upper case. */
function stem(): string {
  return `I3410-${randomUUID().slice(0, 8).toUpperCase()}`;
}

async function insertProduct(
  em: EntityManager,
  sku: string,
  values: { deletedAt?: string | null; status?: 'active' | 'inactive' } = {},
): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "products" ("id", "sku", "slug", "type", "status", "deleted_at", "name", "description", "created_at", "updated_at")
     values (?, ?, ?, 'simple', ?, ?, '{"en-US":"Letter case"}', '{}', now(), now())`,
    [id, sku, `i3410-${id.slice(0, 13)}`, values.status ?? 'active', values.deletedAt ?? null],
  );
  return id;
}

async function insertVariant(em: EntityManager, parentId: string, sku: string, deletedAt: string | null = null): Promise<string> {
  const id = randomUUID();
  await em.execute(
    `insert into "product_variants" ("id", "parent_product_id", "sku", "deleted_at", "created_at", "updated_at")
     values (?, ?, ?, ?, now(), now())`,
    [id, parentId, sku, deletedAt],
  );
  return id;
}

const DELETED_AT = '2026-12-01T10:00:00.000Z';

describe('issue #3410 — findBySkus matchCase [integration]', () => {
  it('stays exact by default: a lower-case SKU does not find the upper-case product', async () => {
    const em = db.em();
    const sku = stem();
    await insertProduct(em, sku);
    const port = portOver(em);

    expect(await port.findBySkus([sku.toLowerCase()])).toEqual([]);
    expect(await port.findBySkus([sku.toLowerCase()], { liveOnly: true })).toEqual([]);
    expect(await port.findBySkus([sku.toLowerCase()], { matchCase: 'exact' })).toEqual([]);
    expect((await port.findBySkus([sku])).map((p) => p.sku)).toEqual([sku]);
  });

  it('finds the one product whose SKU differs only in letter case, with its real SKU', async () => {
    const em = db.em();
    const sku = stem();
    const id = await insertProduct(em, sku);

    const found = await portOver(em).findBySkus([sku.toLowerCase()], { matchCase: 'insensitive' });
    expect(found.map((p) => [p.id, p.sku])).toEqual([[id, sku]]);
  });

  it('answers both live products when DEMO-X and demo-x are live; exact still answers one', async () => {
    const em = db.em();
    const upper = stem();
    const lower = upper.toLowerCase();
    const upperId = await insertProduct(em, upper);
    const lowerId = await insertProduct(em, lower);
    const port = portOver(em);

    const mixed = `${upper.slice(0, 3)}${lower.slice(3)}`;
    const found = await port.findBySkus([mixed], { matchCase: 'insensitive' });
    expect(found.map((p) => p.id).sort()).toEqual([upperId, lowerId].sort());
    expect((await port.findBySkus([upper])).map((p) => p.id)).toEqual([upperId]);
  });

  it('never answers a deleted product, and honours activeOnly', async () => {
    const em = db.em();
    const sku = stem();
    await insertProduct(em, sku.toLowerCase(), { deletedAt: DELETED_AT });
    const liveId = await insertProduct(em, sku);
    const inactive = stem();
    const inactiveId = await insertProduct(em, inactive, { status: 'inactive' });
    const port = portOver(em);

    const found = await port.findBySkus([sku.toLowerCase(), inactive.toLowerCase()], { matchCase: 'insensitive' });
    expect(found.map((p) => p.id).sort()).toEqual([liveId, inactiveId].sort());
    expect(
      await port.findBySkus([sku.toLowerCase(), inactive.toLowerCase()], { matchCase: 'insensitive', activeOnly: true }),
    ).toMatchObject([{ id: liveId, sku }]);
  });

  it('answers nothing for no SKUs', async () => {
    expect(await portOver(db.em()).findBySkus([], { matchCase: 'insensitive' })).toEqual([]);
    expect(await portOver(db.em()).findVariantsBySkus([], { matchCase: 'insensitive' })).toEqual([]);
  });
});

describe('issue #3410 — findVariantsBySkus matchCase [integration]', () => {
  it('stays exact by default, and finds the one live variant ignoring letter case', async () => {
    const em = db.em();
    const parent = await insertProduct(em, stem());
    const sku = stem();
    const variantId = await insertVariant(em, parent, sku);
    const port = portOver(em);

    expect(await port.findVariantsBySkus([sku.toLowerCase()])).toEqual([]);
    expect(await port.findVariantsBySkus([sku.toLowerCase()], { matchCase: 'exact' })).toEqual([]);
    const found = await port.findVariantsBySkus([sku.toLowerCase()], { matchCase: 'insensitive' });
    expect(found.map((v) => [v.id, v.sku, v.parentProductId])).toEqual([[variantId, sku, parent]]);
  });

  it('answers every live variant of the SKU in any letter case, and no deleted one', async () => {
    const em = db.em();
    const parent = await insertProduct(em, stem());
    const sku = stem();
    const upperId = await insertVariant(em, parent, sku);
    const lowerId = await insertVariant(em, parent, sku.toLowerCase());
    const gone = await insertProduct(em, stem(), { deletedAt: DELETED_AT });
    await insertVariant(em, gone, `${sku.slice(0, 2).toLowerCase()}${sku.slice(2)}`, DELETED_AT);

    const found = await portOver(em).findVariantsBySkus([sku], { matchCase: 'insensitive' });
    expect(found.map((v) => v.id).sort()).toEqual([upperId, lowerId].sort());
  });
});

/**
 * Postgres `lower()` and JavaScript `toLowerCase()` disagree on `İ` (U+0130): in this database
 * (`C.UTF-8`) `lower('İ')` is `i`, in JavaScript it is `i` + U+0307. So the insensitive answer names,
 * per row, the requested SKUs Postgres matched it to, and a caller groups on that.
 */
describe('issue #3410 — matchedSkus: the grouping is Postgres lower(), not toLowerCase() [integration]', () => {
  it('this database lowers İ differently from JavaScript', async () => {
    const [row] = (await db.em().execute(`select lower('İ') as "lowered"`)) as Array<{ lowered: string }>;
    expect(row?.lowered).toBe('i');
    expect('İ'.toLowerCase()).not.toBe('i');
  });

  it('names, per product, every requested SKU it matched as Postgres lowers them', async () => {
    const em = db.em();
    const base = stem();
    const id = await insertProduct(em, `${base}-İ`);
    const requestedLower = `${base.toLowerCase()}-i`;
    const requestedMixed = `${base.slice(0, 2)}${base.slice(2).toLowerCase()}-I`;

    const found = await portOver(em).findBySkus([requestedLower, requestedMixed, stem()], { matchCase: 'insensitive' });
    expect(found.map((p) => [p.id, p.sku, [...(p.matchedSkus ?? [])].sort()])).toEqual([
      [id, `${base}-İ`, [requestedLower, requestedMixed].sort()],
    ]);
  });

  it('names, per variant, every requested SKU it matched', async () => {
    const em = db.em();
    const parent = await insertProduct(em, stem());
    const base = stem();
    const variantId = await insertVariant(em, parent, `${base}-İ`);
    const requested = `${base.toLowerCase()}-i`;

    const found = await portOver(em).findVariantsBySkus([requested], { matchCase: 'insensitive' });
    expect(found.map((v) => [v.id, v.matchedSkus])).toEqual([[variantId, [requested]]]);
  });

  it('an exact answer carries no matchedSkus', async () => {
    const em = db.em();
    const sku = stem();
    await insertVariant(em, await insertProduct(em, sku), `${sku}-V`);
    const port = portOver(em);
    const [product] = await port.findBySkus([sku]);
    const [variant] = await port.findVariantsBySkus([`${sku}-V`]);
    expect(product).not.toHaveProperty('matchedSkus');
    expect(variant).not.toHaveProperty('matchedSkus');
  });
});

describe('issue #3410 — the letter-case indexes [integration]', () => {
  it('indexes lower("sku") among live rows on products and on product_variants', async () => {
    const rows = (await db.em().execute(
      `select "tablename", "indexdef" from "pg_indexes"
        where "indexname" in ('products_sku_lower_live_index', 'product_variants_sku_lower_live_index')
        order by "tablename"`,
    )) as Array<{ tablename: string; indexdef: string }>;
    expect(rows.map((r) => r.tablename)).toEqual(['product_variants', 'products']);
    for (const row of rows) {
      expect(row.indexdef).toMatch(/lower\(\(sku\)::text\)/);
      expect(row.indexdef).toMatch(/WHERE \(deleted_at IS NULL\)/);
    }
  });
});
