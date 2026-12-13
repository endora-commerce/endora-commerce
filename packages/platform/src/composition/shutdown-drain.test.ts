import { afterEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { Worker } from 'bullmq';
import { composeModules } from '../kernel/compose.js';
import { createRootContainer } from '../kernel/container.js';
import { EventBus } from '../events/index.js';
import { registryCache } from '../kernel/lifecycle/registry-cache.js';
import type { ModuleContext } from '../kernel/module-context.js';
import {
  createCompositionDispose,
  drainWorkers,
  workerDrainPlugin,
} from './shutdown.js';

/**
 * A composition's shutdown order (issue #2408).
 *
 * awilix 14 refuses every uncached resolution while a container is disposing,
 * and a port gate is a transient registration. A worker drained by its
 * container disposer therefore cannot finish a job that resolves through the
 * cradle. The composition closes its workers first — on `app.close()` and again
 * at the start of `dispose()` — so an in-flight job drains while the container
 * still resolves.
 *
 * No Postgres, no Redis: the worker is a stand-in with BullMQ's `close()`
 * contract — it resolves once the in-flight job has finished.
 */

const MODULE_ID = 'fixture_shutdown_module';
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

interface FakeWorker {
  readonly worker: Worker;
  /** Start a job that, one tick later, calls `onRun`. */
  startJob(onRun: () => void): void;
  readonly close: ReturnType<typeof vi.fn>;
}

function fakeWorker(name = 'fixture-queue'): FakeWorker {
  const closedHandlers: Array<() => void> = [];
  let inFlight: Promise<void> = Promise.resolve();
  let closing: Promise<void> | undefined;
  const close = vi.fn((): Promise<void> => {
    closing ??= inFlight.then(() => {
      for (const handler of closedHandlers) handler();
    });
    return closing;
  });
  const worker = {
    name,
    pause: vi.fn(async () => {}),
    resume: vi.fn(),
    isPaused: vi.fn(() => false),
    processFn: async () => undefined,
    on: (event: string, handler: () => void) => {
      if (event === 'closed') closedHandlers.push(handler);
      return worker;
    },
    close,
  };
  return {
    worker: worker as unknown as Worker,
    close,
    startJob(onRun) {
      inFlight = new Promise<void>((resolve) => setImmediate(resolve)).then(onRun);
    },
  };
}

interface ShutdownCradle {
  readonly svc: { record(id: string): void };
  readonly fixtureWorker: Worker;
}

function composeFixture(fake: FakeWorker, recorded: string[]) {
  const container = createRootContainer();
  const composed = composeModules(
    [
      {
        id: MODULE_ID,
        version: '1.0.0',
        registerModule: (ctx: ModuleContext) => {
          ctx.di.register({
            // Transient, as every port gate is: awilix 14 refuses to build it
            // while the container is disposing.
            svc: ctx.asFunction(() => ({ record: (id: string) => recorded.push(id) })).transient(),
            fixtureWorker: ctx
              .asFunction(() => fake.worker)
              .singleton()
              .disposer((w: Worker) => w.close()),
          });
          // Attached inside a route plugin, after `registerModule` has
          // returned — where webhooks, the outbox drain and record-merge attach
          // theirs.
          ctx.routes(() => {
            ctx.worker(ctx.cradle<ShutdownCradle>().fixtureWorker);
          });
        },
      },
    ],
    { container, eventBus: new EventBus(), log: silent },
  );
  return { container, composed };
}

afterEach(() => {
  registryCache.__setEnabledForTesting([]);
});

describe('composition shutdown — workers drain before the container disposes', () => {
  it('lets an in-flight job resolve a transient registration through the cradle', async () => {
    registryCache.__setEnabledForTesting([MODULE_ID]);
    const recorded: string[] = [];
    const fake = fakeWorker();
    const { container, composed } = composeFixture(fake, recorded);

    const app = Fastify();
    for (const plugin of composed.sink.plugins) await plugin(app);

    // Live, not the registration-pass snapshot.
    expect(composed.workers()).toEqual([fake.worker]);
    expect(composed.sink.workers).toEqual([]);

    fake.startJob(() => {
      (container.cradle as unknown as ShutdownCradle).svc.record('job-1');
    });

    const dispose = createCompositionDispose({
      workers: () => composed.workers(),
      unsubscribes: composed.sink.unsubscribes,
      container,
      afterContainer: async () => {},
    });

    await expect(dispose()).resolves.toBeUndefined();
    expect(recorded).toEqual(['job-1']);
    await app.close();
  });

  it('runs the sequence once when dispose() is called twice concurrently', async () => {
    const container = createRootContainer();
    const disposeContainer = vi.spyOn(container, 'dispose');
    const afterContainer = vi.fn(async () => {});
    const unsubscribe = vi.fn();
    const fake = fakeWorker();
    const dispose = createCompositionDispose({
      workers: () => [fake.worker],
      unsubscribes: [unsubscribe],
      container,
      afterContainer,
    });

    await expect(Promise.all([dispose(), dispose()])).resolves.toEqual([undefined, undefined]);
    await expect(dispose()).resolves.toBeUndefined();
    expect(disposeContainer).toHaveBeenCalledTimes(1);
    expect(afterContainer).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('drains, unsubscribes, disposes the container, then runs the tail — in that order', async () => {
    const container = createRootContainer();
    const order: string[] = [];
    const fake = fakeWorker();
    fake.close.mockImplementation(async () => {
      order.push('worker.close');
    });
    vi.spyOn(container, 'dispose').mockImplementation(async () => {
      order.push('container.dispose');
    });
    const dispose = createCompositionDispose({
      workers: () => [fake.worker],
      unsubscribes: [() => order.push('unsubscribe')],
      container,
      afterContainer: async () => {
        order.push('tail');
      },
    });

    await dispose();
    expect(order).toEqual(['worker.close', 'unsubscribe', 'container.dispose', 'tail']);
  });
});

describe('drainWorkers', () => {
  it('closes every worker in parallel and does not reject when one close fails', async () => {
    const ok = fakeWorker('ok');
    const failing = fakeWorker('failing');
    failing.close.mockImplementation(() => Promise.reject(new Error('close failed')));
    let releaseOk!: () => void;
    ok.close.mockImplementation(() => new Promise<void>((resolve) => (releaseOk = resolve)));

    const drained = drainWorkers([ok.worker, failing.worker]);
    // Both closes were started before the first one settled.
    expect(ok.close).toHaveBeenCalledTimes(1);
    expect(failing.close).toHaveBeenCalledTimes(1);
    releaseOk();
    await expect(drained).resolves.toBeUndefined();
  });

  it('closes a worker whose module is absent as well', async () => {
    registryCache.__setEnabledForTesting([]);
    const recorded: string[] = [];
    const fake = fakeWorker();
    const { composed } = composeFixture(fake, recorded);
    const app = Fastify();
    for (const plugin of composed.sink.plugins) await plugin(app);

    await drainWorkers(composed.workers());
    expect(fake.close).toHaveBeenCalledTimes(1);
    await app.close();
  });
});

describe('workerDrainPlugin', () => {
  it('drains the workers on app.close() before any onClose hook runs', async () => {
    const order: string[] = [];
    const fake = fakeWorker();
    fake.close.mockImplementation(async () => {
      order.push('worker.close');
    });
    const app = Fastify();
    await workerDrainPlugin(() => [fake.worker])(app);
    app.addHook('onClose', async () => {
      order.push('onClose');
    });
    await app.ready();
    await app.close();
    expect(order).toEqual(['worker.close', 'onClose']);
  });
});
