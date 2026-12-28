import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * `specs/173-b2c-address-book-merge/` release 2 — the release-1 retirement job's
 * queue, `customers.address-book-retirement`, has no consumer any more. A job a
 * release-1 process left waiting, delayed for a retry or active when it died
 * would sit in Redis for good; so every boot of a process that consumes queues
 * removes the queue whole, and never builds a consumer for it. A Redis that
 * cannot be reached for it is logged at `warn` and does not stop the boot.
 */

const bull = vi.hoisted(() => ({
  queues: [] as Array<{
    name: string;
    opts: Record<string, unknown>;
    obliterate: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }>,
  workers: [] as Array<{ name: string }>,
  obliterateFails: false,
}));
vi.mock('bullmq', () => ({
  Queue: class {
    readonly upsertJobScheduler = vi.fn(async () => undefined);
    readonly add = vi.fn(async () => undefined);
    readonly obliterate = vi.fn(async () => {
      if (bull.obliterateFails) throw new Error('Connection is closed.');
    });
    readonly close = vi.fn(async () => undefined);
    constructor(
      readonly name: string,
      readonly opts: Record<string, unknown> = {},
    ) {
      bull.queues.push(this);
    }
  },
  Worker: class {
    constructor(readonly name: string) {
      bull.workers.push(this);
    }
  },
}));

const { RETIRED_ADDRESS_BOOK_QUEUE, removeRetiredAddressBookQueue } = await import('./retired-address-book-queue.js');
const { registerModule } = await import('../index.js');

function logger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

beforeEach(() => {
  bull.queues.length = 0;
  bull.workers.length = 0;
  bull.obliterateFails = false;
});

describe('removeRetiredAddressBookQueue', () => {
  it('names the release-1 queue', () => {
    expect(RETIRED_ADDRESS_BOOK_QUEUE).toBe('customers.address-book-retirement');
  });

  it('removes the queue whole, active jobs included, and closes it', async () => {
    const log = logger();
    const redis = {} as never;
    expect(await removeRetiredAddressBookQueue({ processRunsWorkers: true, moduleQueueRedis: redis, log, queuePrefix: 'p' })).toBe(
      true,
    );
    expect(bull.queues).toHaveLength(1);
    const [queue] = bull.queues;
    expect(queue!.name).toBe('customers.address-book-retirement');
    // The handle writes no `meta` hash of its own: BullMQ writes it from the
    // constructor, unawaited, and a write landing after `obliterate` would leave
    // the queue's key behind for good.
    expect(queue!.opts).toMatchObject({ connection: redis, prefix: 'p', skipMetasUpdate: true });
    expect(queue!.obliterate).toHaveBeenCalledWith({ force: true });
    expect(queue!.close).toHaveBeenCalledTimes(1);
    expect(bull.workers).toEqual([]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('does nothing in a process that consumes no queues, or with no connection', async () => {
    const log = logger();
    expect(await removeRetiredAddressBookQueue({ processRunsWorkers: false, moduleQueueRedis: {} as never, log })).toBe(false);
    expect(await removeRetiredAddressBookQueue({ processRunsWorkers: true, moduleQueueRedis: undefined, log })).toBe(false);
    expect(bull.queues).toEqual([]);
  });

  it('logs a failure at warn, closes the queue and lets the boot go on', async () => {
    bull.obliterateFails = true;
    const log = logger();
    await expect(
      removeRetiredAddressBookQueue({ processRunsWorkers: true, moduleQueueRedis: {} as never, log }),
    ).resolves.toBe(false);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![1]).toMatch(/customers\.address-book-retirement/);
    expect(log.error).not.toHaveBeenCalled();
    expect(bull.queues[0]!.close).toHaveBeenCalledTimes(1);
  });
});

/** A registration: `ctx.asFunction(...).singleton().disposer(...)`, kept and never built. */
function registration(): Record<string, unknown> {
  const self: Record<string, unknown> = {};
  for (const option of ['singleton', 'scoped', 'transient', 'disposer']) self[option] = () => self;
  return self;
}

async function composeAndMountRoutes(host: { processRunsWorkers: boolean; moduleQueueRedis: unknown }) {
  const routes: Array<(app: unknown) => Promise<void>> = [];
  const attached: unknown[] = [];
  const cradle = {
    ...host,
    customers: {
      plugin: async () => undefined,
      handle: () => ({ anonymizationSweepWorker: { sweep: vi.fn(async () => 0), hasDue: vi.fn(async () => false) } }),
    },
  };
  const noop = (): void => undefined;
  const ctx = {
    asFunction: registration,
    asValue: registration,
    di: { providePort: noop, register: noop },
    subscribe: noop,
    onBoot: noop,
    routes: (mount: (app: unknown) => Promise<void>) => {
      routes.push(mount);
    },
    worker: (worker: unknown) => {
      attached.push(worker);
    },
    cradle: () => cradle,
    log: logger(),
    buyerSelfServiceCallGrant: () => ({}),
  } as unknown as ModuleContext;
  registerModule(ctx);
  const app = { log: {}, addHook: noop };
  for (const mount of routes) await mount(app);
  return { attached };
}

describe('customers composition — the retired queue on boot', () => {
  it('in a process that consumes queues: the retired queue is removed and nothing consumes it', async () => {
    const { attached } = await composeAndMountRoutes({ processRunsWorkers: true, moduleQueueRedis: {} });
    const retired = bull.queues.filter((queue) => queue.name === RETIRED_ADDRESS_BOOK_QUEUE);
    expect(retired).toHaveLength(1);
    expect(retired[0]!.obliterate).toHaveBeenCalledWith({ force: true });
    expect(bull.workers.map((worker) => worker.name)).not.toContain(RETIRED_ADDRESS_BOOK_QUEUE);
    expect(attached.every((worker) => (worker as { name: string }).name !== RETIRED_ADDRESS_BOOK_QUEUE)).toBe(true);
  });

  it('in a process that consumes none: the queue is left alone', async () => {
    await composeAndMountRoutes({ processRunsWorkers: false, moduleQueueRedis: undefined });
    expect(bull.queues.filter((queue) => queue.name === RETIRED_ADDRESS_BOOK_QUEUE)).toEqual([]);
  });
});
