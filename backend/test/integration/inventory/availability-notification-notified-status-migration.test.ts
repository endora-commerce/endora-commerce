import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261115T182156InventoryAvailabilityNotificationNotifiedStatus } from '@endora-commerce/mod-inventory/migrations';
import { Product } from '../../helpers/package-entities.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #1291 — the stock worker stamped `notified_at` on a subscription it consumed and left
 * `status = 'queued'`. The migration turns every such row into `notified` and touches nothing
 * else: a queued row still waiting, and a row already `notified` or `cancelled`, keep their state.
 *
 * Everything runs in one transaction the test rolls back, and the assertions read only the rows
 * this file inserts — the product the subscriptions point at included, so the file passes on a
 * fresh database whatever ran before it.
 */
describe('inventory availability-notification notified-status migration (issue #1291)', () => {
  let db: TestDb;
  let em: EntityManager;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  let productId: string;
  beforeEach(async () => {
    em = await db.beginTx();
    const stamp = Math.random().toString(36).slice(2, 10);
    const product = em.create(Product, {
      sku: `M1291-${stamp}`,
      slug: `m1291-${stamp}`,
      type: 'simple',
      status: 'active',
      name: 'Notified-status migration probe',
      visibility: 'public',
      attributeValues: { defaultPrice: 10 },
    });
    await em.persist(product).flush();
    productId = product.id;
  });
  afterEach(async () => db.rollbackTx());
  afterAll(async () => db.close());

  const EMAIL = (tag: string): string => `m1291-${tag}@example.test`;

  async function seed(tag: string, status: string, notified: boolean): Promise<void> {
    await em.execute(
      `insert into availability_notifications (id, product_id, email, status, requested_at, notified_at)
       values (gen_random_uuid(), ?, ?, ?, now(), ${notified ? 'now()' : 'null'})`,
      [productId, EMAIL(tag), status],
    );
  }

  async function statusOf(tag: string): Promise<string | undefined> {
    const rows = (await em.execute(`select status from availability_notifications where email = ?`, [
      EMAIL(tag),
    ])) as Array<{ status: string }>;
    return rows[0]?.status;
  }

  async function up(): Promise<void> {
    const migration = new Migration20261115T182156InventoryAvailabilityNotificationNotifiedStatus(
      em.getDriver(),
      em.config,
    );
    await migration.up();
    for (const sql of migration.getQueries().map((q) => String(q))) await em.execute(sql);
  }

  it('marks a consumed row the worker left queued as notified, and leaves every other row alone', async () => {
    await seed('stuck', 'queued', true);
    await seed('waiting', 'queued', false);
    await seed('notified', 'notified', true);
    await seed('cancelled', 'cancelled', true);

    await up();

    expect(await statusOf('stuck')).toBe('notified');
    expect(await statusOf('waiting')).toBe('queued');
    expect(await statusOf('notified')).toBe('notified');
    expect(await statusOf('cancelled')).toBe('cancelled');
  });

  it('is a no-op on a second run', async () => {
    await seed('again', 'queued', true);
    await up();
    await up();
    expect(await statusOf('again')).toBe('notified');
  });
});
