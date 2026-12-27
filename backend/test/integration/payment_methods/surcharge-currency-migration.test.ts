import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrations, Migration20261214T141221PaymentMethodsSurchargeCurrency } from '@endora-commerce/mod-payment-methods/migrations';
import { MIGRATION_REGISTRY } from '../../../src/db/migrations-registry.generated.js';
import { PaymentMethod } from '../../helpers/package-entities.js';
import { setupMigratorTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Approved #2467 policy: positive legacy surcharges use the system-default
 * sales channel's default_currency, and missing or invalid currency fails when
 * paid rows exist. Restore the real legacy schema before inserting old data,
 * then drive the registered migrator including transaction and history writes.
 * This file owns a database clone because its DDL commits outside test rollback.
 */
describe('payment surcharge migration (#2467)', () => {
  let db: TestDb;
  const target = Migration20261214T141221PaymentMethodsSurchargeCurrency.name;
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    db.orm.em.getConnection().execute<T[]>(query, params);
  const applied = async () => (await db.orm.migrator.getExecuted()).some((row) => row.name === target);
  const up = () => db.orm.migrator.up({ migrations: [target] });
  const rows = () => sql('select * from payment_methods where id in (?, ?, ?) order by id', ids);
  const column = () => sql(`select is_nullable, character_maximum_length from information_schema.columns
    where table_schema = current_schema() and table_name = 'payment_methods' and column_name = 'currency'`);

  beforeAll(async () => {
    db = await setupMigratorTestDb();
    // Assert fresh-install registration before reverting to the upgrade schema.
    expect(await applied()).toBe(true);
    expect(migrations).toContain(Migration20261214T141221PaymentMethodsSurchargeCurrency);
    expect(MIGRATION_REGISTRY).toContainEqual({ moduleId: 'payment_methods', cls: Migration20261214T141221PaymentMethodsSurchargeCurrency });
  });
  afterAll(async () => { await db?.close(); });
  beforeEach(async () => {
    if (await applied()) await db.orm.migrator.down({ migrations: [target] });
    await sql('delete from payment_methods where id in (?, ?, ?)', ids);
    await sql("update sales_channels set system_default = true, default_currency = 'PLN' where id = ?", [db.systemDefaultChannelId]);
    expect(await column()).toEqual([]);
    expect(await applied()).toBe(false);
  });

  async function legacy(amounts: string[] = ['10.25', '0.00', '999999999999.99']) {
    for (const [index, amount] of amounts.entries()) {
      await sql(`insert into payment_methods
        (id, code, name, kind, adapter, status, additional_price, status_on_pending, status_on_success, status_on_failure, created_at, updated_at)
        values (?, ?, ?::jsonb, 'bank_transfer', 'bank_transfer', 'inactive', ?, 'new', 'paid', 'on_hold', '2026-01-01', '2026-02-01')`,
      [ids[index], `legacy-surcharge-${ids[index]}`, JSON.stringify({ en: 'Operator edited method', pl: 'Metoda operatora' }), amount]);
    }
  }

  async function unchangedExceptCurrency(before: Record<string, unknown>[]) {
    const after = await rows();
    expect(after.map(({ currency: _currency, ...record }) => record)).toEqual(before);
    expect(after).toHaveLength(before.length);
  }

  async function refused(message: RegExp) {
    const before = await rows();
    await expect(up()).rejects.toThrow(message);
    // The ALTER precedes the DO block: absence proves transactional DDL rollback.
    expect(await column()).toEqual([]);
    expect(await applied()).toBe(false);
    expect(await rows()).toEqual(before);
  }

  it.each(['PLN', 'EUR'])('upgrades persisted legacy methods with configured %s, preserving every other column', async (currency) => {
    await legacy();
    await sql('update sales_channels set default_currency = ? where id = ?', [currency, db.systemDefaultChannelId]);
    const before = await rows();
    await up();
    expect(await applied()).toBe(true);
    expect(await column()).toEqual([{ is_nullable: 'YES', character_maximum_length: 3 }]);
    await unchangedExceptCurrency(before);
    const reloaded = await db.orm.em.fork({ clear: true }).find(PaymentMethod, { id: { $in: ids } });
    expect(reloaded).toHaveLength(3);
    for (const row of reloaded) {
      expect(row.currency ?? null).toBe(Number(row.additionalPrice) > 0 ? currency : null);
    }
    expect((await rows()).find((row) => Number(row.additional_price) === 0)?.currency).toBeNull();
    // A completed migration is not replayed on the next upgrade invocation.
    expect(await up()).toEqual([]);
    await unchangedExceptCurrency(before);
  });

  it('chooses system-default channel EUR over currencies.is_default PLN', async () => {
    await legacy(['10.25']);
    await sql('update currencies set is_default = false where is_default = true');
    await sql(`insert into currencies (code, label, symbol, is_default, is_active, sort_order, decimal_places, symbol_position, created_at, updated_at)
      values ('PLN', 'Polish zloty', 'zl', true, true, 0, 2, 'suffix', now(), now())
      on conflict (code) do update set is_default = true`);
    await sql("update sales_channels set default_currency = 'EUR' where id = ?", [db.systemDefaultChannelId]);
    expect(await sql('select code from currencies where is_default = true')).toEqual([{ code: 'PLN' }]);
    await up();
    expect((await rows())[0]!.currency).toBe('EUR');
  });

  it('fails actionably with paid rows and no system-default channel; permits repair and retry', async () => {
    await legacy();
    await sql('update sales_channels set system_default = false where id = ?', [db.systemDefaultChannelId]);
    await refused(/Configure the system-default sales channel and set its default_currency to a valid three-letter uppercase currency code, then retry the migration/);
    await sql("update sales_channels set system_default = true, default_currency = 'EUR' where id = ?", [db.systemDefaultChannelId]);
    await up();
    expect(await applied()).toBe(true);
    expect((await rows()).filter((row) => Number(row.additional_price) > 0).map((row) => row.currency)).toEqual(['EUR', 'EUR']);
  });

  it.each(['eur', 'EU', '12!'])('refuses invalid default %s without partial upgrade', async (currency) => {
    await legacy(['10.25']);
    await sql('update sales_channels set default_currency = ? where id = ?', [currency, db.systemDefaultChannelId]);
    await refused(/Configure the system-default sales channel and set its default_currency to a valid three-letter uppercase currency code, then retry the migration/);
  });

  it.each([false, true])('does not require a default without paid rows (free legacy rows: %s)', async (hasFreeRows) => {
    if (hasFreeRows) await legacy(['0.00']);
    await sql('update sales_channels set system_default = false where id = ?', [db.systemDefaultChannelId]);
    const before = await rows();
    await up();
    expect(await applied()).toBe(true);
    await unchangedExceptCurrency(before);
    expect((await rows()).map((row) => row.currency)).toEqual(hasFreeRows ? [null] : []);
  });

  it('does not require a valid default when only free legacy rows exist', async () => {
    await legacy(['0.00']);
    await sql("update sales_channels set default_currency = 'bad' where id = ?", [db.systemDefaultChannelId]);
    await up();
    expect((await rows())[0]!.currency).toBeNull();
  });

  it.each(['-0.01', 'NaN'])('refuses historical surcharge %s rather than normalizing or losing records', async (amount) => {
    await legacy(['10.25', '0.00', amount]);
    await refused(/Invalid historical payment surcharge; repair explicitly before migrating/);
  });

  it('rejects a post-migration NaN surcharge while preserving valid positive and zero writes', async () => {
    await legacy(['0.00']);
    await up();
    const write = (amount: string, currency: string | null) =>
      sql('update payment_methods set additional_price = ?::numeric, currency = ? where id = ?', [amount, currency, ids[0]]);
    await write('10.25', 'PLN');
    expect((await rows())[0]).toMatchObject({ additional_price: '10.25', currency: 'PLN' });
    await expect(write('NaN', 'PLN')).rejects.toThrow(/payment_methods_surcharge_currency_check/);
    expect((await rows())[0]).toMatchObject({ additional_price: '10.25', currency: 'PLN' });
    await write('0.00', null);
    expect((await rows())[0]).toMatchObject({ additional_price: '0.00', currency: null });
  });
});
