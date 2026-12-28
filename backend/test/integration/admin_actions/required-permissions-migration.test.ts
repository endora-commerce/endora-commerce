import type { EntityManager } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AdminI18nTranslatePort } from '@endora-commerce/contracts';
import {
  migrations,
  Migration20261228T050319AdminActionsRequiredPermissions,
} from '@endora-commerce/mod-admin-actions/migrations';
import { AdminActionsService } from '../../../../packages/modules/admin_actions/src/backend/services/admin-actions-service.js';
import { MIGRATION_REGISTRY } from '../../../src/db/migrations-registry.generated.js';
import { setupMigratorTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3451 — `module_actions.required_permission` (one code) becomes
 * `required_permissions` (a jsonb list, any one code of which offers the
 * action). The upgrade is proved on rows written in the old shape: a gated row
 * keeps its code as a one-element list, an ungated row stays `null`, and the
 * palette goes on hiding the gated action from an operator without the code.
 * `down()` restores the single column from each list's first code.
 *
 * This file owns a database clone because its DDL commits outside any test
 * transaction (`test/migrator-driving-tests.ts`).
 */
describe('admin_actions required_permissions migration (#3451)', () => {
  let db: TestDb;
  const MODULE_ID = 'zz_3451_migration';
  const target = Migration20261228T050319AdminActionsRequiredPermissions.name;
  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    db.orm.em.getConnection().execute<T[]>(query, params);
  const applied = async () => (await db.orm.migrator.getExecuted()).some((row) => row.name === target);
  const columns = async () =>
    (
      await sql<{ column_name: string; data_type: string }>(
        `select column_name, data_type from information_schema.columns
          where table_schema = current_schema() and table_name = 'module_actions'
            and column_name in ('required_permission', 'required_permissions')
          order by column_name`,
      )
    ).map((c) => `${c.column_name}:${c.data_type}`);

  const i18n: AdminI18nTranslatePort = {
    translate: async (_m, key) => key,
    translatePlural: async () => {
      throw new Error('translatePlural is not used here');
    },
    translateRich: async () => {
      throw new Error('translateRich is not used here');
    },
  };
  async function visibleTo(held: string[]): Promise<string[]> {
    const svc = new AdminActionsService({
      em: () => db.orm.em.fork() as unknown as EntityManager,
      i18nService: i18n,
      permissionService: { listPermissions: async () => held },
    });
    const result = await svc.listVisibleForOperator({ language: 'en', adminUserId: 'u1' });
    return result.actions
      .filter((a) => a.moduleId === MODULE_ID)
      .map((a) => a.actionId)
      .sort();
  }

  beforeAll(async () => {
    db = await setupMigratorTestDb();
    expect(await applied()).toBe(true);
    expect(migrations).toContain(Migration20261228T050319AdminActionsRequiredPermissions);
    expect(MIGRATION_REGISTRY).toContainEqual({
      moduleId: 'admin_actions',
      cls: Migration20261228T050319AdminActionsRequiredPermissions,
    });
  });
  afterAll(async () => {
    await db?.close();
  });
  beforeEach(async () => {
    if (await applied()) await db.orm.migrator.down({ migrations: [target] });
    expect(await applied()).toBe(false);
    expect(await columns()).toEqual(['required_permission:character varying']);
    await sql(`delete from "module_actions" where "module_id" = ?`, [MODULE_ID]);
    // Two rows in the shape every installation before #3451 holds.
    await sql(
      `insert into "module_actions"
         ("module_id", "action_id", "label_key", "icon", "target_route", "required_permission", "keywords", "weight")
       values (?, 'gated', 'actions.gated.label', 'Package', '/gated', 'rfqs:handle', '[]'::jsonb, 100),
              (?, 'ungated', 'actions.ungated.label', 'Package', '/ungated', null, '[]'::jsonb, 100)`,
      [MODULE_ID, MODULE_ID],
    );
  });

  it('carries a gated row over as a one-code list and leaves an ungated row null', async () => {
    await db.orm.migrator.up({ migrations: [target] });
    expect(await applied()).toBe(true);
    expect(await columns()).toEqual(['required_permissions:jsonb']);
    const rows = await sql<{ action_id: string; required_permissions: unknown }>(
      `select "action_id", "required_permissions" from "module_actions" where "module_id" = ? order by "action_id"`,
      [MODULE_ID],
    );
    expect(rows).toEqual([
      { action_id: 'gated', required_permissions: ['rfqs:handle'] },
      { action_id: 'ungated', required_permissions: null },
    ]);
  });

  it('keeps the gated action hidden from an operator without its code after the upgrade', async () => {
    await db.orm.migrator.up({ migrations: [target] });
    expect(await visibleTo(['catalog:read'])).toEqual(['ungated']);
    expect(await visibleTo(['rfqs:handle'])).toEqual(['gated', 'ungated']);
  });

  it('restores the single column from the first code on the way down', async () => {
    await db.orm.migrator.up({ migrations: [target] });
    await sql(
      `update "module_actions" set "required_permissions" = '["rfqs:read", "rfqs:handle"]'::jsonb
        where "module_id" = ? and "action_id" = 'gated'`,
      [MODULE_ID],
    );
    await db.orm.migrator.down({ migrations: [target] });
    expect(await columns()).toEqual(['required_permission:character varying']);
    const rows = await sql<{ action_id: string; required_permission: string | null }>(
      `select "action_id", "required_permission" from "module_actions" where "module_id" = ? order by "action_id"`,
      [MODULE_ID],
    );
    expect(rows).toEqual([
      { action_id: 'gated', required_permission: 'rfqs:read' },
      { action_id: 'ungated', required_permission: null },
    ]);
    // Leave the clone migrated, as the template was.
    await db.orm.migrator.up({ migrations: [target] });
    await sql(`delete from "module_actions" where "module_id" = ?`, [MODULE_ID]);
  });
});
