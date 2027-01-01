import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, expect, describe, it } from 'vitest';
import { Migration20270101T090000OrdersKeptCustomerNotes as Subject } from '../../../../packages/modules/orders/src/migrations/20270101T090000_orders_kept_customer_notes.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3938 — whose text the note of an order placed before the upgrade is. The migration has already run
 * here, so its statements run by hand, down and up again, and everything is rolled back.
 */
async function statements(direction: 'up' | 'down'): Promise<string[]> {
  const migration = new Subject(undefined as never, undefined as never);
  await migration[direction]();
  return migration.getQueries().map(String);
}

describe('#3938 — the source of an existing note', () => {
  let db: TestDb;
  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(() => db.beginTx());
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  const run = async (direction: 'up' | 'down') => {
    for (const sql of await statements(direction)) await db.em().execute(sql);
  };

  async function order(note: string | null, organizationId: string = randomUUID()): Promise<string> {
    const id = randomUUID();
    const json = '{}';
    await db.em().execute(
      `insert into "orders" ("id", "business_id", "organization_id", "placed_by_customer_account_id", "sales_channel_id", "status", "delivery_address", "billing_address",
         "delivery_method_id", "delivery_method_snapshot", "payment_method_id", "payment_method_snapshot", "subtotal", "tax_total", "delivery_total", "total", "currency",
         "customer_note", "placed_at", "created_at", "updated_at")
       values (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, 10, 0, 0, 10, 'PLN', ?, now(), now(), now())`,
      [id, `T-${id.slice(0, 8)}`, organizationId, randomUUID(), randomUUID(), json, json, randomUUID(), json, randomUUID(), json, note],
    );
    return id;
  }
  const sources = async () =>
    new Map(
      (await db.em().execute<Array<{ id: string; customer_note_source: string }>>(`select "id", "customer_note_source" from "orders"`)).map(
        (row) => [row.id, row.customer_note_source],
      ),
    );

  it('is the partner for an order of the external API, by either record, and the customer for the rest', async () => {
    await run('down');
    const [typed, byIntake, byAudit] = [await order('Ring twice'), await order('PO-1'), await order('PO-2')];
    await db.em().execute(`alter table "order_placement_intents" drop constraint "order_placement_intents_api_key_id_foreign", drop constraint "order_placement_intents_organization_id_foreign"`);
    await db.em().execute(
      `insert into "order_placement_intents" ("id", "api_key_id", "organization_id", "idempotency_key", "payload_fingerprint", "status", "order_id", "created_at", "updated_at")
       values (?, ?, ?, 'k', 'f', 'succeeded', ?, now(), now())`,
      [randomUUID(), randomUUID(), randomUUID(), byIntake],
    );
    await db.em().execute(
      `insert into "audit_log_entries" ("id", "action", "object_type", "object_id", "acted_at")
       values (?, 'order.place_via_api_key', 'order', ?, now())`,
      [randomUUID(), byAudit],
    );
    // A request that never learnt which order it placed: only an order of its Organization, placed meanwhile, is in doubt.
    const organizationId = randomUUID();
    const [inDoubt, known, earlier] = [await order('PO-3', organizationId), await order('Ring', organizationId), await order('Ring', organizationId)];
    await db.em().execute(`update "orders" set "placed_at" = now() - interval '1 day' where "id" = ?`, [earlier]);
    await db.em().execute(
      `insert into "order_placement_intents" ("id", "api_key_id", "organization_id", "idempotency_key", "payload_fingerprint", "status", "created_at", "updated_at")
       values (?, ?, ?, 'k', 'f', 'pending', now() - interval '1 second', now())`,
      [randomUUID(), randomUUID(), organizationId],
    );
    await db.em().execute(
      `insert into "audit_log_entries" ("id", "action", "object_type", "object_id", "acted_at") values (?, 'order.place', 'order', ?, now())`,
      [randomUUID(), known],
    );
    await run('up');
    const stored = await sources();
    expect([typed, byIntake, byAudit].map((id) => stored.get(id))).toEqual(['customer', 'partner', 'partner']);
    expect([inDoubt, known, earlier].map((id) => stored.get(id))).toEqual(['unknown', 'customer', 'customer']);
  });

  it('gives a note that was put away back to its order on the way down', async () => {
    const id = await order(null);
    await db.em().execute(
      `insert into "order_kept_customer_notes" ("order_id", "note", "order_status", "order_ended_at", "put_away_at", "retention_years")
       values (?, 'Ring twice', 'completed', now(), now(), 6)`,
      [id],
    );
    await run('down');
    expect(await db.em().execute(`select "customer_note" from "orders" where "id" = ?`, [id])).toEqual([{ customer_note: 'Ring twice' }]);
  });
});
