import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Command } from '@endora-commerce/platform/commands';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION } from './commands/customer-erasure.command.js';
import { registerModule } from './index.js';
import { CUSTOMER_ERASURE_QUEUE, startCustomerErasure } from './workers/customer-erasure-worker.js';

const bull = vi.hoisted(() => ({ schedules: [] as unknown[][], workers: [] as Array<{ name: string; process: () => Promise<unknown> }>, closed: 0 }));
vi.mock('bullmq', () => ({
  Queue: class {
    upsertJobScheduler = async (...args: unknown[]) => void bull.schedules.push(args);
    close = async () => void (bull.closed += 1);
  },
  Worker: class {
    constructor(name: string, process: () => Promise<unknown>) {
      bull.workers.push({ name, process });
    }
  },
}));

const ERASURE = { action: SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION, moduleId: 'shopping_lists' } as const;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Issue #3942 — what this module keeps about a customer goes when their account is anonymised. */
describe('shopping_lists — the erasure for an anonymised customer', () => {
  afterEach(() => void Object.assign(bull, { schedules: [], workers: [], closed: 0 }));

  it('is listed in the manifest, asks for its grant, and declares what it keeps while the module is off', () => {
    expect(manifest.erasureActions).toEqual([SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION]);
    expect(manifest.activation).toMatchObject({ keepsPersonalDataWhileOff: true });
    const grants = sealedErasureGrants([ERASURE]);
    const asked = vi.spyOn(grants.registry, 'grant');
    composeModuleForTest({ module: { id: 'shopping_lists', registerModule }, erasureGrantRegistry: grants.registry }).dispose();
    expect(asked.mock.calls).toEqual([['shopping_lists', SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION]]);
  });

  const setUp = (hasRows = true) => {
    const all = Array.from({ length: 501 }, (_, n) => id(n + 1));
    const ran: Command<unknown>[] = [];
    const modes: Array<string | undefined> = [];
    const grants = sealedErasureGrants([ERASURE]);
    const module = composeModuleForTest({
      module: { id: 'shopping_lists', registerModule },
      erasureGrantRegistry: grants.registry,
      values: {
        emFactory: () => ({
          getConnection: () => ({
            execute: async (sql: string, [after, limit]: [string, number] = ['', 0]) => {
              modes.push(getTenantContext()?.mode);
              if (/^select exists/.test(sql)) return [{ any: hasRows }];
              return all.filter((one) => one > after).slice(0, limit).map((one) => ({ id: one }));
            },
          }),
        }),
        commandBus: {
          run: async (command: Command<unknown>) => {
            ran.push(command);
            return { clearedEvents: 0 };
          },
        },
        customerAccountReadPort: {
          findByIds: async (ids: readonly string[]) =>
            ids
              .filter((one) => one !== id(501))
              .map((one) => ({ id: one, deletedAt: new Date(), anonymizedAt: one === id(7) ? new Date() : null })),
          findById: async () => null,
        },
      },
    });
    return { module, ran, modes, grant: grants.grantOf(ERASURE.action) };
  };

  it('goes on while the module is off: every page, and only accounts that are anonymised or gone', async () => {
    const { module, ran, grant } = setUp();
    module.registryCache.setSwitchedOff(['shopping_lists']);
    await module.erasurePassRegistry.runWhileOff();
    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([
      [SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION, id(7), grant],
      [SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION, id(501), grant],
    ]);
    module.dispose();
  });

  it('asks one question outside any scope when no account has rows here', async () => {
    const { module, ran, modes } = setUp(false);
    module.registryCache.setSwitchedOff(['shopping_lists']);
    await module.erasurePassRegistry.runWhileOff();
    expect(modes).toEqual([undefined]);
    expect(ran).toEqual([]);
    module.dispose();
  });

  it('runs its pass once a day, only where the process runs workers', async () => {
    const attach = vi.fn();
    const closers: Array<() => Promise<void>> = [];
    const runOnce = vi.fn(async () => 'idle' as const);
    const input = { pass: { runOnce }, moduleQueueRedis: {} as never, attach, onClose: (close: () => Promise<void>) => void closers.push(close) };
    expect(await startCustomerErasure({ ...input, processRunsWorkers: false })).toBe(false);
    expect(await startCustomerErasure({ ...input, processRunsWorkers: true, moduleQueueRedis: undefined })).toBe(false);
    expect(attach).not.toHaveBeenCalled();
    expect(await startCustomerErasure({ ...input, processRunsWorkers: true })).toBe(true);
    expect(bull.workers.map(({ name }) => name)).toEqual([CUSTOMER_ERASURE_QUEUE]);
    expect(bull.schedules).toEqual([[CUSTOMER_ERASURE_QUEUE, { every: 86_400_000 }, { name: 'tick', data: {} }]]);
    await bull.workers[0]!.process();
    expect(runOnce).toHaveBeenCalledOnce();
    await closers[0]!();
    expect(bull.closed).toBe(1);
  });
});
