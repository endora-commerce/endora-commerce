import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  migrations,
  Migration20261227T163343CustomersDropCustomerAddresses,
} from '@endora-commerce/mod-customers/migrations';
import { MIGRATION_REGISTRY } from '../../../src/db/migrations-registry.generated.js';
import { setupMigratorTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * `specs/173-b2c-address-book-merge/` release 2, T-M1 (FR-016, US6) — the
 * guarded drop of the retired personal address book.
 *
 * The migration refuses while any live row is left, a row the release-1 job
 * refused included, names both counts and the upgrade note, and leaves the
 * database as it was: the table, its columns, its indexes and its rows, and
 * the migration still pending. With only soft-deleted rows, an empty table or
 * no table at all, it proceeds and the table is gone.
 *
 * The real registered migrator is driven, as `pnpm run upgrade` drives it, so
 * the refusal is the error the migration output shows. `down()` restores the
 * release-1 table empty, which is what each case starts from. The file owns a
 * database clone because the DDL commits outside any test rollback.
 */
describe('customers — the guarded drop of customer_addresses (spec 173 release 2, T-M1)', () => {
  let db: TestDb;
  const target = Migration20261227T163343CustomersDropCustomerAddresses.name;
  // The clone holds no account, and a row needs one (`customer_addresses_customer_fk`).
  const organizationId = randomUUID();
  const customerAccountId = randomUUID();
  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    db.orm.em.getConnection().execute<T[]>(query, params);
  const applied = async () => (await db.orm.migrator.getExecuted()).some((row) => row.name === target);
  const up = () => db.orm.migrator.up({ migrations: [target] });
  const tableExists = async () =>
    (await sql<{ present: boolean }>(`select to_regclass('customer_addresses') is not null as "present"`))[0]!
      .present;

  /** The table's shape: every column with its type and nullability, and every index definition. */
  async function schema(): Promise<{ columns: unknown[]; indexes: unknown[] }> {
    const columns = await sql(
      `select column_name, data_type, is_nullable, character_maximum_length from information_schema.columns
        where table_schema = current_schema() and table_name = 'customer_addresses' order by column_name`,
    );
    const indexes = await sql(
      `select indexname, indexdef from pg_indexes
        where schemaname = current_schema() and tablename = 'customer_addresses' order by indexname`,
    );
    return { columns, indexes };
  }

  async function insertRow(input: { deleted?: boolean; mergeRefusal?: string | null }): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "customer_addresses"
         ("id", "customer_account_id", "kind", "recipient_name", "street", "city", "postal_code",
          "country", "phone", "is_default", "created_at", "updated_at", "deleted_at", "merge_refusal")
       values (?, ?, 'delivery', 'Anna Nowak', 'ul. Długa 5', 'Gdańsk', '80-001', 'PL', null,
               false, now(), now(), ?, ?)`,
      [id, customerAccountId, input.deleted ? new Date() : null, input.mergeRefusal ?? null],
    );
    return id;
  }

  async function refused(message: RegExp): Promise<void> {
    const shapeBefore = await schema();
    const rowsBefore = await sql('select * from "customer_addresses" order by "id"');
    await expect(up()).rejects.toThrow(message);
    expect(await applied()).toBe(false);
    expect(await tableExists()).toBe(true);
    expect(await schema()).toEqual(shapeBefore);
    expect(await sql('select * from "customer_addresses" order by "id"')).toEqual(rowsBefore);
  }

  beforeAll(async () => {
    db = await setupMigratorTestDb();
    await sql(
      `insert into "organizations" ("id", "name", "tax_id", "registered_address", "created_at", "updated_at")
       values (?, 'T-M1 Organization', ?, '{"street":"-","city":"-","postalCode":"-","country":"PL"}', now(), now())`,
      [organizationId, `PL${Date.now().toString().slice(-10)}`],
    );
    await sql(
      `insert into "customer_accounts"
         ("id", "organization_id", "email", "password_hash", "first_name", "last_name", "created_at", "updated_at")
       values (?, ?, ?, ?, 'Anna', 'Nowak', now(), now())`,
      [customerAccountId, organizationId, `t-m1-${customerAccountId}@example.test`, 'x'.repeat(60)],
    );
    // A fresh install has run it, and it is registered under its module.
    expect(await applied()).toBe(true);
    expect(await tableExists()).toBe(false);
    expect(migrations).toContain(Migration20261227T163343CustomersDropCustomerAddresses);
    expect(MIGRATION_REGISTRY).toContainEqual({
      moduleId: 'customers',
      cls: Migration20261227T163343CustomersDropCustomerAddresses,
    });
  });

  afterAll(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    if (await applied()) await db.orm.migrator.down({ migrations: [target] });
    expect(await applied()).toBe(false);
    expect(await tableExists()).toBe(true);
    await sql('delete from "customer_addresses"');
  });

  it('down() restores the release-1 table, empty, with its provenance columns and indexes', async () => {
    const { columns, indexes } = await schema();
    expect((columns as Array<{ column_name: string }>).map((c) => c.column_name)).toEqual([
      'city',
      'country',
      'created_at',
      'customer_account_id',
      'deleted_at',
      'id',
      'is_default',
      'kind',
      'merge_refusal',
      'merged_at',
      'merged_into_address_id',
      'phone',
      'postal_code',
      'recipient_name',
      'street',
      'updated_at',
    ]);
    expect((indexes as Array<{ indexname: string }>).map((i) => i.indexname)).toEqual([
      'customer_addresses_customer_account_id_index',
      'customer_addresses_kind_index',
      'customer_addresses_one_default_per_kind',
      'customer_addresses_pkey',
      'customer_addresses_retirement_pending_index',
    ]);
  });

  it('refuses while a row the job has not processed is live, and changes nothing', async () => {
    await insertRow({});
    await refused(/1 live row\(s\) not yet processed .* and 0 live row\(s\) it refused/);
  });

  it('refuses while a row the job refused is live, and changes nothing', async () => {
    await insertRow({ mergeRefusal: 'DICTIONARY_ENTRY_INACTIVE' });
    await refused(/0 live row\(s\) not yet processed .* and 1 live row\(s\) it refused/);
  });

  it('names both counts and points to the 0.118.0 upgrade note', async () => {
    await insertRow({});
    await insertRow({});
    await insertRow({ mergeRefusal: 'DICTIONARY_ENTRY_INACTIVE' });
    await insertRow({ deleted: true });
    await refused(/2 live row\(s\) not yet processed .* and 1 live row\(s\) it refused/);
    await expect(up()).rejects.toThrow(
      /docs\/docs\/upgrading-an-instance\/0\.118\.0\.md#personal-address-book-removed-2/,
    );
    await expect(up()).rejects.toThrow(/Nothing was changed/);
  });

  it('proceeds once every row is soft-deleted, and the table is gone', async () => {
    await insertRow({ deleted: true });
    await insertRow({ deleted: true, mergeRefusal: 'DICTIONARY_ENTRY_INACTIVE' });
    await up();
    expect(await applied()).toBe(true);
    expect(await tableExists()).toBe(false);
  });

  it('proceeds over an empty table — an installation whose book was never filled', async () => {
    await up();
    expect(await applied()).toBe(true);
    expect(await tableExists()).toBe(false);
  });

  it('proceeds when the table is not there at all', async () => {
    await sql('drop table "customer_addresses"');
    await up();
    expect(await applied()).toBe(true);
    expect(await tableExists()).toBe(false);
  });

  it('refuses inside a full upgrade run and leaves no migration of the run applied', async () => {
    // The state of an instance on the previous release: the drop pending, and
    // another migration of the same release pending before it — whichever the
    // database ran last before the drop. `allOrNothing` holds the whole run in
    // one transaction, so the refusal takes the other one back with it.
    const executed = (await db.orm.migrator.getExecuted()).map((row) => row.name);
    const previous = executed[executed.length - 1]!;
    expect(previous).not.toBe(target);
    await db.orm.migrator.down({ migrations: [previous] });
    const before = (await db.orm.migrator.getExecuted()).map((row) => row.name).sort();
    await insertRow({});

    await expect(db.orm.migrator.up()).rejects.toThrow(/1 live row\(s\) not yet processed/);

    expect((await db.orm.migrator.getExecuted()).map((row) => row.name).sort()).toEqual(before);
    expect(await tableExists()).toBe(true);
    expect(await sql('select "id" from "customer_addresses" where "deleted_at" is null')).toHaveLength(1);

    // And the same run passes once the table is empty, so the clone ends as it began.
    await sql('delete from "customer_addresses"');
    await db.orm.migrator.up();
    const after = (await db.orm.migrator.getExecuted()).map((row) => row.name);
    expect(after).toEqual(expect.arrayContaining([previous, target]));
  });

  it('stops on an object a deployment built on the table, rather than dropping it along', async () => {
    await sql('create view "deployment_customer_addresses_view" as select "id" from "customer_addresses"');
    try {
      await expect(up()).rejects.toThrow(/depend/);
      expect(await applied()).toBe(false);
      expect(await tableExists()).toBe(true);
      const [view] = await sql<{ present: boolean }>(
        `select to_regclass('deployment_customer_addresses_view') is not null as "present"`,
      );
      expect(view!.present).toBe(true);
    } finally {
      await sql('drop view if exists "deployment_customer_addresses_view"');
    }
  });
});

