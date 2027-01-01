import { asValue, createContainer } from 'awilix';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import { defineModuleManifest } from '@endora-commerce/contracts';
import { AuditLogService, ErasurePassRegistry, ErasurePassRunRecord, ModuleRegistration } from '@endora-commerce/platform/composition';
import { ModuleDepGraph, ModuleLifecycleOrchestrator, type LoadedManifestRegistry } from '@endora-commerce/platform/lifecycle';
import type { IMigrator } from '@mikro-orm/core';
import { coreMigrationOwnership } from '../../../src/db/configured-migrations.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3966 — how an erasure pass ended, as the run writes it to `erasure_pass_runs` and the modules screen
 * reads it, against PostgreSQL. The rules of the standing itself are `erasure-pass.test.ts`'s, in the platform.
 * The rows are committed, since two connections have to see them; the module is this file's own.
 */
const MODULE = 'erasure_runs_fixture';

describe('the notes of the erasure passes (#3966)', () => {
  let db: TestDb;
  let redis: Redis;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const em = (): EntityManager => db.orm.em.fork() as EntityManager;
  const rows = (): Promise<ErasurePassRunRecord[]> => em().find(ErasurePassRunRecord, { moduleId: MODULE }, { orderBy: { passId: 'asc' } });

  /** A process: its own registry, with its own lock, over the one database. */
  function aProcess(erase: () => Promise<unknown> = async () => undefined, passId = 'rows') {
    const container = createContainer();
    container.register({
      emFactory: asValue(em),
      customerAccountReadPort: asValue({ findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id, anonymizedAt: new Date() })) }),
    });
    const registry = new ErasurePassRegistry({ container: container as never });
    const handle = registry.register(
      MODULE,
      { id: passId, scopeReason: 'test: erasure runs', hasWork: async () => true, accounts: async ({ after }) => (after === null ? ['a'] : []), erase },
      log as never,
    );
    return { registry, handle, standing: async () => (await registry.standings()).get(MODULE) };
  }

  function orchestrator(): ModuleLifecycleOrchestrator {
    const manifest = defineModuleManifest({ id: MODULE, name: MODULE, version: '1.0.0', dependencies: [] });
    const registry: LoadedManifestRegistry = {
      modules: new Map([[MODULE, { manifest, filePath: '<test>' }]]) as never,
      graph: new ModuleDepGraph([manifest]),
      participants: [],
    };
    const migrator = { down: async () => [], up: async () => [], getPending: async () => [], getExecuted: async () => [] };
    return new ModuleLifecycleOrchestrator({
      orm: db.orm,
      redis,
      em,
      auditLog: new AuditLogService(em),
      registry,
      migrationOwnership: { ...coreMigrationOwnership(), migrationNamesFor: () => [] },
      migratorFor: async () => migrator as unknown as IMigrator,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
  }

  const clear = async (): Promise<void> => {
    await em().nativeDelete(ErasurePassRunRecord, { moduleId: MODULE });
    await em().nativeDelete(ModuleRegistration, { moduleId: MODULE });
  };

  beforeAll(async () => {
    db = await setupTestDb();
    redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379', { maxRetriesPerRequest: null, lazyConnect: false });
  }, 60_000);
  beforeEach(async () => {
    log.warn.mockClear();
    await clear();
    const now = new Date();
    const manager = em();
    manager.create(ModuleRegistration, { moduleId: MODULE, state: 'installed', version: '1.0.0', installedAt: now, lastStateChangeAt: now });
    await manager.flush();
    registryCache.__setEnabledForTesting([MODULE]);
  });
  afterEach(() => registryCache.__setEnabledForTesting([]));
  afterAll(async () => {
    await clear();
    redis.disconnect();
    await db.close();
  });

  it('a complete run writes the time, a failed one keeps it and adds its own, the next complete one clears that', async () => {
    const erase = vi.fn(async (): Promise<unknown> => undefined);
    const { registry, handle, standing } = aProcess(erase);
    await handle.runOnce();
    const first = await standing();
    expect(first).toEqual({ completedAt: expect.any(Date), failedAt: null });

    registryCache.__setEnabledForTesting([MODULE], { deactivated: [MODULE] });
    erase.mockRejectedValueOnce(new Error('account a is locked'));
    await registry.runWhileOff();
    const failed = await standing();
    expect(failed).toEqual({ completedAt: first!.completedAt, failedAt: expect.any(Date) });
    expect(JSON.stringify(await rows())).not.toContain('locked');

    await registry.runWhileOff();
    const last = await standing();
    expect(last!.failedAt).toBeNull();
    expect(last!.completedAt!.getTime()).toBeGreaterThan(failed!.failedAt!.getTime());
  });

  it('two processes that end at once leave one row', async () => {
    const processes = Array.from({ length: 6 }, () => aProcess());
    expect(await Promise.all(processes.map(({ handle }) => handle.runOnce()))).toEqual(Array(6).fill('done'));
    expect(await rows()).toHaveLength(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([true, false])('an uninstall takes the rows along (hard: %s), and a run that ends later writes none', async (hard) => {
    await aProcess().handle.runOnce();
    await aProcess(undefined, 'files').handle.runOnce();
    expect(await rows()).toHaveLength(2);
    let hold = false;
    let go!: () => void;
    const running = aProcess(() => (hold ? new Promise<void>((resolve) => (go = resolve)) : Promise.resolve()), 'held');
    // The same run does write its row before the uninstall.
    await running.handle.runOnce();
    expect(await rows()).toHaveLength(3);
    hold = true;
    const outcome = running.handle.runOnce();
    await vi.waitFor(() => expect(go).toBeDefined());

    await orchestrator().uninstall(MODULE, { hard });
    expect(await rows()).toEqual([]);
    go();
    expect(await outcome).toBe('done');
    expect(await rows()).toEqual([]);
    // None because of the uninstall, not because the statement failed.
    expect(log.warn).not.toHaveBeenCalled();
  }, 30_000);

  it('a run that ends during an uninstall waits for it, and writes none either', async () => {
    const { handle } = aProcess();
    await handle.runOnce();
    expect(await rows()).toHaveLength(1);
    await em().nativeDelete(ErasurePassRunRecord, { moduleId: MODULE });
    let outcome!: Promise<unknown>;
    await em().transactional(async (uninstall) => {
      await uninstall.execute(`update "module_registrations" set "state" = 'uninstalled' where "module_id" = ?`, [MODULE]);
      outcome = handle.runOnce();
      await vi.waitFor(async () => {
        const [waiting] = (await em().execute(
          `select count(*)::int as "n" from pg_stat_activity where "wait_event_type" = 'Lock' and "query" like 'insert into "erasure_pass_runs"%' and datname = current_database()`,
        )) as Array<{ n: number }>;
        expect(waiting!.n).toBe(1);
      });
    });
    expect(await outcome).toBe('done');
    expect(await rows()).toEqual([]);
    // None because of the uninstall, not because the statement failed.
    expect(log.warn).not.toHaveBeenCalled();
  });
});
