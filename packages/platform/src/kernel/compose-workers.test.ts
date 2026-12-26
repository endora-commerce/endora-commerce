import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { Worker } from 'bullmq';
import { composeModules } from './compose.js';
import { createRootContainer } from './container.js';
import { EventBus } from '../events/index.js';
import { registryCache } from './lifecycle/registry-cache.js';
import type { ModuleContext } from './module-context.js';

/**
 * `ComposedModules.workers()` — the composition's live worker list (issue
 * #2408), which its shutdown drains.
 *
 * `sink.workers` is copied from each module's sink as soon as `registerModule`
 * returns, so a worker attached inside a `ctx.routes` body is missing from it.
 * The live list is also per composition, never the process-global per-module
 * registry: two compositions in one process must not drain each other's.
 */

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

function fakeWorker(name: string): Worker {
  return {
    name,
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    isPaused: vi.fn(() => false),
    processFn: async () => undefined,
    on: vi.fn(),
    close: vi.fn(async () => {}),
  } as unknown as Worker;
}

function composeWith(moduleId: string, worker: Worker, where: 'register' | 'routes') {
  return composeModules(
    [
      {
        id: moduleId,
        version: '1.0.0',
        registerModule: (ctx: ModuleContext) => {
          if (where === 'register') ctx.worker(worker);
          else ctx.routes(() => void ctx.worker(worker));
        },
      },
    ],
    { container: createRootContainer(), eventBus: new EventBus(), log: silent },
  );
}

afterEach(() => {
  registryCache.__setEnabledForTesting([]);
});

describe('ComposedModules.workers()', () => {
  it('includes a worker attached inside a route plugin, after registerModule returned', async () => {
    const worker = fakeWorker('late');
    const composed = composeWith('fixture_late_worker', worker, 'routes');
    expect(composed.workers()).toEqual([]);

    const app = Fastify();
    for (const plugin of composed.sink.plugins) await plugin(app);

    expect(composed.workers()).toEqual([worker]);
    // The registration-pass copy does not see it; that is why the list exists.
    expect(composed.sink.workers).toEqual([]);
    await app.close();
  });

  it('includes a worker attached during registration', () => {
    const worker = fakeWorker('early');
    const composed = composeWith('fixture_early_worker', worker, 'register');
    expect(composed.workers()).toEqual([worker]);
  });

  it('is per composition — a second composition in the process does not see the workers of the first', () => {
    const first = fakeWorker('first');
    const second = fakeWorker('second');
    const a = composeWith('fixture_worker_a', first, 'register');
    const b = composeWith('fixture_worker_b', second, 'register');
    expect(a.workers()).toEqual([first]);
    expect(b.workers()).toEqual([second]);
  });
});
