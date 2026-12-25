import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ModuleRegistration } from '@endora-commerce/platform/composition';
import {
  installGatingGraph,
  loadModulePresence,
  type ShippedModuleEntry,
} from '@endora-commerce/platform/lifecycle';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { repoRoot } from '../../../src/overlay/overlay-roots.js';
import { gatedEntityManager, readBarrier, type GatedRead } from '../../helpers/boot-race.js';
import { setupTestDb, type FirstBootTestDb } from '../../helpers/test-db.js';

/**
 * The server and the worker both write a registration row for every module a
 * release adds. Started together on the first start after an upgrade, both read
 * the row as missing and both insert it; before the fix the slower one ended its
 * boot on `module_registrations_pkey` (Postgres 23505).
 *
 * Two boot steps on their own EntityManager forks, held at a read barrier
 * (`helpers/boot-race.ts`), race over a database of this file's own. The gated
 * read is each step's first read of the registry.
 */
const NEW_MODULES = ['fixture_concurrent_b', 'fixture_concurrent_a'];
const SWITCHED_OFF = 'fixture_concurrent_off';

function entry(id: string): ShippedModuleEntry {
  return {
    manifest: { id, name: id, version: '1.2.3', dependencies: [] },
    filePath: join(repoRoot(), 'packages', 'modules', id, 'package.json'),
    origin: 'core',
  };
}

interface StoredRow {
  module_id: string;
  state: string;
  version: string;
  boot_converged_at: Date | string | null;
  installed_at: Date | string;
}

describe('_lifecycle — two processes booting together after an upgrade', () => {
  let db: FirstBootTestDb;

  beforeAll(async () => {
    db = await setupTestDb({ firstBoot: 'lifecycle_concurrent_boot' });
  });
  afterEach(async () => {
    await db.orm.em.fork().execute(`delete from "module_registrations" where "module_id" like 'fixture_%'`);
  });
  afterAll(async () => {
    await db.close();
    // Process singletons: leave them the way every other file expects them.
    registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((e) => e.manifest.id));
    installGatingGraph(REGISTERED_MANIFESTS.map((e) => e.manifest));
  });

  async function stored(): Promise<StoredRow[]> {
    return (await db.orm.em.fork().execute(
      `select "module_id","state","version","boot_converged_at","installed_at"
         from "module_registrations" where "module_id" like 'fixture_%' order by "module_id"`,
    )) as StoredRow[];
  }

  it('both go on, with one row per new module', async () => {
    const barrier = readBarrier();
    const keyOf = (method: GatedRead, args: unknown[]): string | null =>
      method === 'find' && args[0] === ModuleRegistration ? 'registry' : null;
    const boot = (): Promise<void> => {
      const em = gatedEntityManager(db.orm.em.fork(), barrier, keyOf);
      return loadModulePresence({ em: () => em, entries: NEW_MODULES.map(entry) });
    };
    const before = Date.now();
    const [a, b] = await Promise.allSettled([boot(), boot()]);

    expect(a.status, a.status === 'rejected' ? String(a.reason) : '').toBe('fulfilled');
    expect(b.status, b.status === 'rejected' ? String(b.reason) : '').toBe('fulfilled');

    const rows = await stored();
    expect(rows.map((row) => [row.module_id, row.state, row.version])).toEqual([
      ['fixture_concurrent_a', 'installed', '1.2.3'],
      ['fixture_concurrent_b', 'installed', '1.2.3'],
    ]);
    for (const row of rows) {
      expect(row.boot_converged_at).not.toBeNull();
      expect(Math.abs(new Date(row.installed_at).getTime() - before)).toBeLessThan(60_000);
    }
  });

  it('a row written in between keeps its state, and this process reads that state', async () => {
    const em = db.orm.em.fork();
    let reads = 0;
    const racing = new Proxy(em, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (prop !== 'find') return (value as () => unknown).bind(target);
        return async (...args: unknown[]) => {
          const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          reads += 1;
          if (reads === 1) {
            // Another process writes the row, and an operator switches the module off.
            await db.orm.em.fork().execute(
              `insert into "module_registrations"
                 ("module_id","state","version","installed_at","last_state_change_at")
               values (?, 'disabled', '9.9.9', now(), now())`,
              [SWITCHED_OFF],
            );
          }
          return result;
        };
      },
    }) as EntityManager;

    await loadModulePresence({ em: () => racing, entries: [entry(SWITCHED_OFF)] });

    expect((await stored()).map((row) => [row.state, row.version, row.boot_converged_at])).toEqual([
      ['disabled', '9.9.9', null],
    ]);
    expect(registryCache.enabledIds()).not.toContain(SWITCHED_OFF);
  });
});
