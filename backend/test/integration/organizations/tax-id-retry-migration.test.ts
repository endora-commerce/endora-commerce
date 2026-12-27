import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261227T213000OrganizationsTaxIdRetry } from '@endora-commerce/mod-organizations/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #1878 — of the lookups that went unanswered before the upgrade, only a
 * recent one of an Organization still pending verification is scheduled. Runs in
 * a transaction that is rolled back.
 */
describe('organizations — the tax-ID retry migration', () => {
  let db: TestDb;
  let em: EntityManager;

  async function run(direction: 'up' | 'down'): Promise<void> {
    const migration = new Migration20261227T213000OrganizationsTaxIdRetry(em.getDriver(), em.config);
    const trx = em.getTransactionContext();
    if (trx) migration.setTransactionContext(trx);
    await migration[direction]();
    for (const query of migration.getQueries()) await em.execute(query as string);
  }

  async function organization(over: { status?: string; outcome?: string | null; days?: number; deleted?: boolean } = {}): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","registered_address","path","vat_validation_outcome","vat_validated_at","deleted_at","created_at","updated_at")
       values (?, 'Retry', ?, ?, 'vat_payer', '{"street":"-","city":"-","postalCode":"-","country":"DE"}'::jsonb, ?, ?,
               now() - make_interval(days => ?), ?, now(), now())`,
      [id, id.replaceAll('-', '').toUpperCase(), over.status ?? 'pending_verification', `/${id}/`,
       over.outcome === undefined ? 'deferred' : over.outcome, over.days ?? 1, over.deleted ? new Date() : null],
    );
    return id;
  }

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    em = await db.beginTx();
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  it('schedules only a recent unanswered lookup of a pending Organization, and can be undone', async () => {
    await run('down');
    const due = await organization({ days: 29 });
    const left = [
      await organization({ days: 31 }),
      await organization({ status: 'active' }),
      await organization({ status: 'rejected' }),
      await organization({ outcome: 'failed' }),
      await organization({ outcome: null }),
      await organization({ deleted: true }),
    ];
    await run('up');
    const scheduled = await em.execute<Array<{ id: string; tax_id_retry_attempts: number; now: boolean }>>(
      `select "id", "tax_id_retry_attempts", "tax_id_retry_since" = now() as "now" from "organizations"
        where "id" = any(?::uuid[]) and "tax_id_retry_at" is not null`,
      [`{${[due, ...left].join(',')}}`],
    );
    expect(scheduled).toEqual([{ id: due, tax_id_retry_attempts: 0, now: true }]);
  });
});
