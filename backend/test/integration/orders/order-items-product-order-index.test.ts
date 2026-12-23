import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/215-product-reviews/` (PR B3b) — the index that serves the orders of one product
 * (`OrderReadPort.listPurchasesOfProductForCustomer`): the product first, so its lines are found
 * without probing every order of the organisation, then the order id the read joins on.
 */
describe('order_items (product_id, order_id)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(() => db.beginTx());
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  it('has the index, in that column order', async () => {
    const rows = await db
      .em()
      .execute<Array<{ indexdef: string }>>(
        `select "indexdef" from "pg_indexes" where "indexname" = 'order_items_product_id_order_id_index'`,
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toMatch(/ON public\.order_items USING btree \(product_id, order_id\)$/);
  });
});
