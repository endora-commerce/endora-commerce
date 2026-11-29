import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { Migration20261125T082019OrganizationsMergePointer } from '@endora-commerce/mod-organizations/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/192-organization-merge/` R-14a — the merge pointer's migration rolls
 * back on a database that holds a merged Organization (issue #2014).
 *
 * `up()` lets a merged loser release its tax ID to the survivor; `down()`
 * restores the 177 rule `is_personal = (tax_id is null)`, which such a loser
 * breaks. The loser is written as `organization.merge.finalize` leaves it
 * (`merge-finalize.command.ts`): archived, pointing at the survivor, its tax ID
 * moved to the survivor in one Command.
 */
describe('organizations — the merge pointer migration', () => {
  let db: TestDb;
  let em: EntityManager;

  async function run(direction: 'up' | 'down'): Promise<void> {
    const migration = new Migration20261125T082019OrganizationsMergePointer(em.getDriver(), em.config);
    await migration[direction]();
    for (const query of migration.getQueries()) await em.execute(query as string);
  }

  const taxId = (): string => `MP${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`;

  async function company(tax: string): Promise<string> {
    const id = randomUUID();
    await em.execute(
      `insert into "organizations"
         ("id","name","tax_id","status","vat_status","is_personal","registered_address","path","created_at","updated_at")
       values (?, ?, ?, 'active', 'vat_payer', false, '{}'::jsonb, ?, now(), now())`,
      [id, `Merge pointer ${id.slice(0, 6)}`, tax, `/${id}/`],
    );
    return id;
  }

  /** A completed merge in which the survivor took the loser's tax ID. */
  async function mergedTakingTaxId(): Promise<{ survivorId: string; loserId: string; loserTaxId: string }> {
    const loserTaxId = taxId();
    const survivorId = await company(taxId());
    const loserId = await company(loserTaxId);
    await em.execute(
      `update "organizations"
          set "deleted_at" = now(), "merged_into_organization_id" = ?, "merged_at" = now(), "merge_id" = ?, "tax_id" = null
        where "id" = ?`,
      [survivorId, randomUUID(), loserId],
    );
    await em.execute(`update "organizations" set "tax_id" = ? where "id" = ?`, [loserTaxId, survivorId]);
    return { survivorId, loserId, loserTaxId };
  }

  async function presence(): Promise<{ definition: string; validated: boolean } | undefined> {
    const [row] = (await em.execute(
      `select pg_get_constraintdef(oid) as "definition", convalidated as "validated" from pg_constraint
        where conrelid = 'organizations'::regclass and conname = 'organizations_tax_id_presence'`,
    )) as Array<{ definition: string; validated: boolean }>;
    return row;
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

  it('down() succeeds once a merged loser holds no tax ID, and restores the 177 rule validated', async () => {
    await run('up');
    const { survivorId, loserId, loserTaxId } = await mergedTakingTaxId();

    await run('down');

    expect(await presence()).toEqual({ definition: 'CHECK ((is_personal = (tax_id IS NULL)))', validated: true });
    const rows = (await em.execute(
      `select "id", "tax_id", "deleted_at" is not null as "archived" from "organizations" where "id" in (?, ?)`,
      [survivorId, loserId],
    )) as Array<{ id: string; tax_id: string; archived: boolean }>;
    const byId = new Map(rows.map((row) => [row.id, row]));
    // The survivor keeps the tax ID it took; the archived loser gets the
    // placeholder derived from its own id.
    expect(byId.get(survivorId)).toMatchObject({ tax_id: loserTaxId, archived: false });
    expect(byId.get(loserId)).toMatchObject({ tax_id: loserId.replace(/-/g, '').toUpperCase(), archived: true });
  });

  it('up() runs again after such a rollback', async () => {
    await run('up');
    await mergedTakingTaxId();
    await run('down');
    await run('up');
    expect((await presence())?.validated).toBe(true);
  });
});
