import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { sealedErasureGrants } from '@endora-commerce/test-kit/command-middleware';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { manifest } from '../manifest.js';
import { SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION } from './commands/customer-erasure.command.js';
import { registerModule } from './index.js';
import { ShoppingListsCustomerErasureService } from './services/customer-erasure.service.js';
import { CUSTOMER_ERASURE_QUEUE, runCustomerErasureJob, startCustomerErasure } from './workers/customer-erasure-worker.js';

const bull = vi.hoisted(() => ({ schedules: [] as unknown[][], workers: [] as string[], closed: 0 }));
vi.mock('bullmq', () => ({
  Queue: class {
    upsertJobScheduler = async (...args: unknown[]) => void bull.schedules.push(args);
    close = async () => void (bull.closed += 1);
  },
  Worker: class {
    constructor(name: string) {
      bull.workers.push(name);
    }
  },
}));

const ERASURE = { action: SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION, moduleId: 'shopping_lists' } as const;
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Issue #3942 — what this module keeps about a customer goes when their account is anonymised. */
describe('shopping_lists — the erasure for an anonymised customer', () => {
  afterEach(() => void Object.assign(bull, { schedules: [], workers: [], closed: 0 }));

  it('is listed in the manifest, asks for its grant, and says that the data stays while the module is off', () => {
    expect(manifest.erasureActions).toEqual([SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION]);
    expect(manifest.activation).toMatchObject({ keepsPersonalDataWhileOff: true });
    const grants = sealedErasureGrants([ERASURE]);
    const asked = vi.spyOn(grants.registry, 'grant');
    composeModuleForTest({ module: { id: 'shopping_lists', registerModule }, erasureGrantRegistry: grants.registry }).dispose();
    expect(asked.mock.calls).toEqual([['shopping_lists', SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION]]);
  });

  /** The daily pass over 501 accounts: 7 is anonymised, 501 no longer exists, and `fail` is thrown for 7. */
  const setUpPass = (fail?: Error) => {
    const all = Array.from({ length: 501 }, (_, n) => id(n + 1));
    const ran: Command<unknown>[] = [];
    const warn = vi.fn();
    const grant = sealedErasureGrants([ERASURE]).grantOf(ERASURE.action);
    const service = new ShoppingListsCustomerErasureService({
      emFactory: () =>
        ({
          getConnection: () => ({
            execute: async (_sql: string, [after]: string[]) => all.filter((one) => one > after!).slice(0, 500).map((one) => ({ id: one })),
          }),
        }) as unknown as EntityManager,
      commandBus: {
        run: async (command: Command<unknown>) => {
          ran.push(command);
          if (fail !== undefined && command.objectId === id(7)) throw fail;
          return undefined;
        },
      } as never,
      customerAccounts: {
        findByIds: async (ids: readonly string[]) =>
          ids
            .filter((one) => one !== id(501))
            .map((one) => ({ id: one, deletedAt: new Date(), anonymizedAt: one === id(7) ? new Date() : null })),
      } as never,
      erasure: grant,
      log: { warn },
    });
    return { service, ran, grant, warn };
  };

  it('goes through every page, and keeps the rows of live accounts and of deleted ones that can be restored', async () => {
    const { service, ran, grant, warn } = setUpPass();
    await service.reconcile();
    expect(ran.map((command) => [command.action, command.objectId, command.erasure])).toEqual([
      [SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION, id(7), grant],
      [SHOPPING_LISTS_ERASE_FOR_ACCOUNT_ACTION, id(501), grant],
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('goes on to the next account when one fails, and says how many failed', async () => {
    const { service, ran, warn } = setUpPass(new Error('locked'));
    await service.reconcile();
    expect(ran.map((command) => command.objectId)).toEqual([id(7), id(501)]);
    expect(warn.mock.calls.map(([context]) => context)).toEqual([{ customerAccountId: id(7), error: 'locked' }, { failed: 1 }]);
  });

  it('stops when a module it needs is switched off', async () => {
    const { service, ran } = setUpPass(new ModuleDisabledError('customer_accounts'));
    await expect(service.reconcile()).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(ran).toHaveLength(1);
  });

  describe('the daily tick', () => {
    const setUp = (hasWork: () => Promise<boolean>, isPresent = true) => {
      const modes: Array<string | undefined> = [];
      const probe = vi.fn(async () => {
        modes.push(getTenantContext()?.mode);
        return hasWork();
      });
      const reconcile = vi.fn(async () => void modes.push(getTenantContext()?.mode));
      const warn = vi.fn();
      return { modes, probe, reconcile, warn, deps: { isPresent: () => isPresent, erasure: { hasWork: probe, reconcile }, log: { warn } } };
    };

    it('asks nothing while the module is off', async () => {
      const { deps, probe, reconcile } = setUp(async () => true, false);
      await runCustomerErasureJob(deps);
      expect(probe).not.toHaveBeenCalled();
      expect(reconcile).not.toHaveBeenCalled();
    });

    it('enters no scope when no account has rows here', async () => {
      const { deps, modes, reconcile } = setUp(async () => false);
      await runCustomerErasureJob(deps);
      expect(modes).toEqual([undefined]);
      expect(reconcile).not.toHaveBeenCalled();
    });

    it('runs in the system scope, also when the question fails', async () => {
      const { deps, modes } = setUp(() => Promise.reject(new Error('no answer')));
      await runCustomerErasureJob(deps);
      expect(modes).toEqual([undefined, 'system']);
    });

    it('logs a failed pass and passes on a switched-off module', async () => {
      const { deps, reconcile, warn } = setUp(async () => true);
      reconcile.mockRejectedValueOnce(new Error('later'));
      await runCustomerErasureJob(deps);
      expect(warn).toHaveBeenCalledOnce();
      reconcile.mockRejectedValueOnce(new ModuleDisabledError('customer_accounts'));
      await expect(runCustomerErasureJob(deps)).rejects.toBeInstanceOf(ModuleDisabledError);
    });

    it('is scheduled once a day, only where the process runs workers', async () => {
      const attach = vi.fn();
      const closers: Array<() => Promise<void>> = [];
      const input = { deps: setUp(async () => true).deps, moduleQueueRedis: {} as never, attach, onClose: (close: () => Promise<void>) => void closers.push(close) };
      expect(await startCustomerErasure({ ...input, processRunsWorkers: false })).toBe(false);
      expect(await startCustomerErasure({ ...input, processRunsWorkers: true, moduleQueueRedis: undefined })).toBe(false);
      expect(attach).not.toHaveBeenCalled();
      expect(await startCustomerErasure({ ...input, processRunsWorkers: true })).toBe(true);
      expect(bull.workers).toEqual([CUSTOMER_ERASURE_QUEUE]);
      expect(bull.schedules).toEqual([[CUSTOMER_ERASURE_QUEUE, { every: 86_400_000 }, { name: 'tick', data: {} }]]);
      await closers[0]!();
      expect(bull.closed).toBe(1);
    });
  });
});
