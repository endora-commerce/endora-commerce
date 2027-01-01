import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3896 — `returns.default_cost_bearer_outside_window` is retired. A shop that had it set to
 * `shop` keeps saying so through `returns.return_shipping_cost_bearer`, at the same scope; a
 * `customer` value is not carried over (nothing is stated in its place), and the old setting goes,
 * with its channel values.
 *
 * The migration has already run against this database, so its statements are executed by hand
 * inside the fixture's transaction, after the old row is put back; every change is rolled back.
 */

const MIGRATION_DIR = '../../../../packages/modules/returns/src/migrations/';
const OLD = 'returns.default_cost_bearer_outside_window';
const NEW = 'returns.return_shipping_cost_bearer';

type MigrationClass = new (driver: never, config: never) => Migration;

async function statements(): Promise<string[]> {
  const barrel = (await import(new URL(`${MIGRATION_DIR}index.js`, import.meta.url).href)) as {
    migrations: Array<MigrationClass & { name: string }>;
  };
  const found = barrel.migrations.filter((m) => /ReturnsRetireCostBearerOutsideWindow$/.test(m.name));
  expect(found, 'one returns migration retires the setting').toHaveLength(1);
  const migration = new found[0]!(undefined as never, undefined as never);
  await migration.up();
  return migration.getQueries().map((query) => String(query));
}

interface Row {
  id: string;
  global_value: unknown;
}

describe('#3896 — retiring returns.default_cost_bearer_outside_window', () => {
  let db: TestDb;
  let channels: string[];

  beforeAll(async () => {
    db = await setupTestDb();
  });
  beforeEach(async () => {
    await db.beginTx();
    // Three channels of this test's own, rolled back with the rest.
    channels = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, id] of channels.entries()) {
      await db.em().execute(
        `insert into "sales_channels" ("id", "code", "name", "default_language", "default_currency", "created_at", "updated_at")
         values (?, ?, '{"en": "Test"}', 'en', 'PLN', now(), now())`,
        [id, `t3896_${index}_${id.slice(0, 8)}`],
      );
    }
  });
  afterEach(() => db.rollbackTx());
  afterAll(() => db.close());

  const em = (): EntityManager => db.em();
  const setting = async (code: string): Promise<Row | undefined> =>
    ((await em().execute('select "id", "global_value" from "settings" where "code" = ?', [code])) as Row[])[0];
  const values = async (code: string): Promise<Record<string, unknown>> => {
    const rows = (await em().execute(
      `select v."sales_channel_id" as "channel", v."value" from "setting_values" v join "settings" s on s."id" = v."setting_id" where s."code" = ?`,
      [code],
    )) as Array<{ channel: string; value: unknown }>;
    return Object.fromEntries(rows.map((r) => [r.channel, r.value]));
  };

  /** The `returns` settings group, made as the reconciler makes it where nothing booted on this database. */
  async function returnsGroup(): Promise<string> {
    const found = (await em().execute(`select "id" from "setting_groups" where "code" = 'returns'`)) as Array<{ id: string }>;
    if (found[0]) return found[0].id;
    const id = randomUUID();
    await em().execute(
      `insert into "setting_groups" ("id", "code", "name", "owner_module", "created_at", "updated_at") values (?, 'returns', 'Returns', 'returns', now(), now())`,
      [id],
    );
    return id;
  }

  /** The old row as a release before this one stored it, with its values. */
  async function restoreOld(global: string | null, channelValues: Record<number, string>): Promise<void> {
    const group = { group_id: await returnsGroup() };
    const id = randomUUID();
    await em().execute(
      `insert into "settings" ("id", "code", "name", "group_id", "value_type", "default_value", "owner_module", "enum_options", "global_value", "created_at", "updated_at")
       values (?, ?, 'Return cost bearer outside the free-return window', ?, 'string', '"customer"', 'returns', '["customer","shop"]', ?, now(), now())`,
      [id, OLD, group.group_id, global === null ? null : JSON.stringify(global)],
    );
    for (const [index, value] of Object.entries(channelValues)) {
      await em().execute(
        `insert into "setting_values" ("id", "setting_id", "sales_channel_id", "value", "created_at", "updated_at") values (?, ?, ?, ?, now(), now())`,
        [randomUUID(), id, channels[Number(index)], JSON.stringify(value)],
      );
    }
  }

  const run = async (): Promise<void> => {
    for (const sql of await statements()) await em().execute(sql);
  };

  it('copies a shop-wide "shop" and a channel "shop", and drops "customer"', async () => {
    await em().execute(`delete from "setting_values" where "setting_id" = (select "id" from "settings" where "code" = ?)`, [NEW]);
    await em().execute(`update "settings" set "global_value" = null where "code" = ?`, [NEW]);
    await restoreOld('shop', { 0: 'shop', 1: 'customer' });
    await run();

    expect(await setting(OLD)).toBeUndefined();
    expect(await values(OLD)).toEqual({});
    expect((await setting(NEW))!.global_value).toBe('shop');
    // The channel that said "customer" under a shop-wide "shop" does not inherit "shop": nothing is stated there.
    expect(await values(NEW)).toEqual({ [channels[0]!]: 'shop', [channels[1]!]: 'unstated' });
  });

  it('copies a channel "shop" under a shop-wide "customer", and nothing else', async () => {
    await em().execute(`delete from "setting_values" where "setting_id" = (select "id" from "settings" where "code" = ?)`, [NEW]);
    await em().execute(`update "settings" set "global_value" = null where "code" = ?`, [NEW]);
    await restoreOld('customer', { 2: 'shop', 1: 'customer' });
    await run();

    expect(await setting(OLD)).toBeUndefined();
    expect((await setting(NEW))!.global_value).toBeNull();
    expect(await values(NEW)).toEqual({ [channels[2]!]: 'shop' });
  });

  it('creates the new setting when the platform has not started on this release yet', async () => {
    await em().execute(`delete from "settings" where "code" = ?`, [OLD]);
    await restoreOld(null, { 0: 'shop' });
    const group = ((await em().execute(`select "group_id" from "settings" where "code" = ?`, [OLD])) as Array<{ group_id: string }>)[0]!;
    await em().execute(`delete from "settings" where "code" = ?`, [NEW]);
    await run();

    const created = (await em().execute(
      `select "value_type", "default_value", "owner_module", "group_id", "enum_options" from "settings" where "code" = ?`,
      [NEW],
    )) as Array<Record<string, unknown>>;
    expect(created).toEqual([
      { value_type: 'string', default_value: 'unstated', owner_module: 'returns', group_id: group.group_id, enum_options: ['unstated', 'customer', 'shop'] },
    ]);
    expect(await values(NEW)).toEqual({ [channels[0]!]: 'shop' });
    expect(await setting(OLD)).toBeUndefined();
  });

  it('does nothing where the old setting is gone already', async () => {
    const before = await values(NEW);
    await run();
    await run();
    expect(await setting(OLD)).toBeUndefined();
    expect(await values(NEW)).toEqual(before);
  });
});
