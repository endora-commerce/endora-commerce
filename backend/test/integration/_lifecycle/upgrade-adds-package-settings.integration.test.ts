import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import {
  defineModuleManifest,
  defineModuleSettingsManifest,
  type ModuleManifest,
} from '@endora-commerce/contracts';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { AuditLogService, ModuleRegistration } from '@endora-commerce/platform/composition';
import { Setting, SettingGroup } from '@endora-commerce/platform/kernel';
import {
  REGISTERED_MANIFESTS,
  type RegisteredManifestEntry,
} from '../../../src/lifecycle/registered-manifests.js';
import {
  buildStaticRegistry,
  ModuleLifecycleOrchestrator,
} from '@endora-commerce/platform/lifecycle';
import { migrationOwnershipOf } from '../../../src/db/configured-migrations.js';
import { repoRoot } from '../../../src/overlay/overlay-roots.js';

/**
 * Issue #2566 — upgrading an instance registers the settings a release adds to
 * a module package the instance already has installed.
 *
 * In an instance every core module is an installed package. The boot settings
 * reconcile excludes packages (D-157.6(b), `deploymentShippedEntries`), so
 * `install` is a package's only settings author — and `install` answered
 * `already-installed` before reconciling anything. `endora upgrade --finish`
 * runs `module:install --all`, so a setting the new release declared (0.114.0's
 * `organizations.registration.conflict_policy`, for one) was never written, and
 * the admin API answered `404 SETTING_NOT_REGISTERED` for it.
 *
 * The shape here is the upgrade's: the same module id and the same manifest
 * `version` (manifest versions do not move between releases), installed once
 * with the old declaration, then installed again by an orchestrator built over
 * the new one — which is what the next release's `module:install --all` is.
 */

const MODULE_ID = 'fixture_upgraded_package';
const OLD_CODE = `${MODULE_ID}.existing`;
const NEW_CODE = `${MODULE_ID}.added_by_release`;

const PACKAGE_MANIFEST_PATH = join(repoRoot(), 'node_modules', '@vendor', MODULE_ID, 'package.json');

function manifestDeclaring(codes: readonly string[]): ModuleManifest {
  return defineModuleManifest({
    id: MODULE_ID,
    name: 'Fixture upgraded package',
    version: '1.0.0',
    dependencies: [],
    settings: defineModuleSettingsManifest({
      moduleCode: MODULE_ID,
      groups: [{ code: MODULE_ID, name: 'Fixture upgraded package' }],
      settings: codes.map((code) => ({
        code,
        name: code,
        groupCode: MODULE_ID,
        valueType: 'number' as const,
        defaultValue: 30,
      })),
    }),
  });
}

function orchestratorOver(
  db: TestDb,
  redis: Redis,
  manifest: ModuleManifest,
  installHook: () => Promise<void>,
): ModuleLifecycleOrchestrator {
  const entries: RegisteredManifestEntry[] = [
    ...REGISTERED_MANIFESTS,
    { manifest, filePath: PACKAGE_MANIFEST_PATH, origin: 'package' },
  ];
  const registry = buildStaticRegistry(entries);
  const fixture = registry.modules.get(MODULE_ID)!;
  (registry.modules as Map<string, typeof fixture>).set(MODULE_ID, { ...fixture, installHook });
  return new ModuleLifecycleOrchestrator({
    orm: db.orm,
    redis,
    em: () => db.em(),
    auditLog: new AuditLogService(() => db.em()),
    registry,
    migrationOwnership: migrationOwnershipOf([], [MODULE_ID]),
    migratorFor: async () =>
      ({
        getPending: async () => [],
        up: async () => [],
        down: async () => [],
      }) as never,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
}

describe('upgrading an installed package registers its new settings [integration]', () => {
  let db: TestDb;
  let redis: Redis;

  beforeAll(async () => {
    db = await setupTestDb();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
      lazyConnect: false,
    });
  }, 60_000);

  beforeEach(async () => {
    await db.beginTx();
    await db.em().nativeDelete(ModuleRegistration, { moduleId: MODULE_ID });
    await db.em().nativeDelete(Setting, { ownerModule: MODULE_ID });
    await db.em().nativeDelete(SettingGroup, { ownerModule: MODULE_ID });
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  afterAll(async () => {
    redis.disconnect();
    await db.close();
  });

  it('the next release’s install writes the added setting, without re-running the hook', async () => {
    let hookCalled = 0;
    const hook = async (): Promise<void> => {
      hookCalled++;
    };

    const first = await orchestratorOver(db, redis, manifestDeclaring([OLD_CODE]), hook).install(
      MODULE_ID,
    );
    expect(first.state).toBe('installed');
    expect(await db.em().findOne(Setting, { code: NEW_CODE })).toBeNull();

    const upgraded = await orchestratorOver(
      db,
      redis,
      manifestDeclaring([OLD_CODE, NEW_CODE]),
      hook,
    ).install(MODULE_ID);

    expect(upgraded.state).toBe('already-installed');
    expect(upgraded.settings.addedSettings).toBe(1);
    const added = await db.em().findOne(Setting, { code: NEW_CODE });
    expect(added?.ownerModule).toBe(MODULE_ID);
    expect(hookCalled).toBe(1);
    const row = await db.em().findOne(ModuleRegistration, { moduleId: MODULE_ID });
    expect(row?.state).toBe('installed');
  }, 60_000);

  it('an install with nothing new adds nothing', async () => {
    const manifest = manifestDeclaring([OLD_CODE]);
    const noHook = async (): Promise<void> => {};
    await orchestratorOver(db, redis, manifest, noHook).install(MODULE_ID);

    const again = await orchestratorOver(db, redis, manifest, noHook).install(MODULE_ID);

    expect(again.state).toBe('already-installed');
    expect(again.settings).toEqual({
      addedGroups: 0,
      addedSettings: 0,
      updatedGroups: 0,
      updatedSettings: 0,
    });
  }, 60_000);
});
