import { describe, expect, it } from 'vitest';
import { defineModuleManifest } from '@endora-commerce/contracts';

import { STATE_CHANGED_CHANNEL } from '../../kernel/lifecycle/registry-cache.js';
import { ModuleDepGraph } from './dep-graph.js';
import type { LoadedManifestRegistry } from './manifest-loader.js';
import { ModuleLifecycleOrchestrator } from './orchestrator.js';

/**
 * Issue #2483 — `install` of a module that is already installed (the refresh
 * branch, issue #2566) announces the state change like a first install does.
 *
 * The refresh re-runs the lifecycle participants, so `_i18n` rewrites the
 * module's `translation_bundles` rows. Every running backend serves
 * translations from an in-process snapshot that is dropped only by the
 * `b2b:module:state-changed` message (D-174), and `endora upgrade --finish`
 * reaches every module through this branch (`module:install --all`). Without
 * the publish, the backends keep serving the snapshot they built before the
 * upgrade until they are restarted.
 */

interface Row {
  moduleId: string;
  state: string;
  version: string;
  installedAt: Date;
  lastStateChangeAt: Date;
  lastInstallFailedAt: Date | null;
  lastInstallError: string | null;
  bootConvergedAt: Date | null;
}

class FakeEm {
  constructor(readonly rows: Row[]) {}
  async findOne(_entity: unknown, where: { moduleId: string }): Promise<Row | null> {
    return this.rows.find((r) => r.moduleId === where.moduleId) ?? null;
  }
  async find(): Promise<Row[]> {
    return this.rows;
  }
}

class FakeRedis {
  readonly store = new Map<string, string>();
  readonly published: Array<{ channel: string; message: string }> = [];
  async set(key: string, value: string): Promise<'OK' | null> {
    if (this.store.has(key)) return null;
    this.store.set(key, value);
    return 'OK';
  }
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async eval(_script: string, _n: number, key: string, expected: string): Promise<number> {
    if (this.store.get(key) !== expected) return 0;
    this.store.delete(key);
    return 1;
  }
  async publish(channel: string, message: string): Promise<number> {
    this.published.push({ channel, message });
    return 0;
  }
}

function registry(onModuleInstalled: () => Promise<void>): LoadedManifestRegistry {
  const manifest = defineModuleManifest({
    id: 'upgraded',
    name: 'upgraded',
    version: '1.0.0',
    dependencies: [],
  });
  return {
    modules: new Map([['upgraded', { manifest, filePath: '<test:upgraded>/manifest.ts' }]]) as never,
    graph: new ModuleDepGraph([manifest]),
    participants: [
      {
        moduleId: 'fixture_projection',
        participant: { onModuleInstalled, onModuleHardUninstalled: async () => {} },
      },
    ] as never,
  };
}

function installedRow(): Row {
  return {
    moduleId: 'upgraded',
    state: 'installed',
    version: '1.0.0',
    installedAt: new Date('2026-01-01T00:00:00Z'),
    lastStateChangeAt: new Date('2026-01-01T00:00:00Z'),
    lastInstallFailedAt: null,
    lastInstallError: null,
    bootConvergedAt: null,
  };
}

function orchestrator(reg: LoadedManifestRegistry, redis: FakeRedis, em: FakeEm) {
  const silent = { info: () => {}, warn: () => {}, error: () => {} };
  return new ModuleLifecycleOrchestrator({
    orm: {} as never,
    redis: redis as never,
    em: () => em as never,
    auditLog: { record: async () => {} } as never,
    registry: reg,
    migratorFor: async () => ({ getPending: async () => [] }) as never,
    log: silent,
  });
}

describe('install of an already-installed module (issue #2483)', () => {
  it('publishes the module state change after the projections are refreshed', async () => {
    const redis = new FakeRedis();
    const order: string[] = [];
    const reg = registry(async () => {
      order.push(`participant (published so far: ${String(redis.published.length)})`);
    });

    const result = await orchestrator(reg, redis, new FakeEm([installedRow()])).install('upgraded');

    expect(result.state).toBe('already-installed');
    expect(redis.published).toEqual([
      {
        channel: STATE_CHANGED_CHANNEL,
        message: JSON.stringify({ moduleId: 'upgraded', newState: 'installed' }),
      },
    ]);
    // After the participants, never before: a backend that drops its snapshot
    // on the message must rebuild it from the rows the participants wrote.
    expect(order).toEqual(['participant (published so far: 0)']);
  });

  it('publishes nothing when the refresh fails', async () => {
    const redis = new FakeRedis();
    const reg = registry(async () => {
      throw new Error('bundle unreadable');
    });

    await expect(
      orchestrator(reg, redis, new FakeEm([installedRow()])).install('upgraded'),
    ).rejects.toThrow('bundle unreadable');
    expect(redis.published).toEqual([]);
  });
});
