import { afterEach, describe, expect, it, vi } from 'vitest';
import { asValue } from 'awilix';
import type { ModuleManifest } from '@endora-commerce/contracts';
import { EventBus } from '../events/index.js';
import { getTenantContext } from '../tenancy/tenant-context.js';
import { composeModules, type ModuleEntry } from './compose.js';
import { createRootContainer } from './container.js';
import {
  ErasurePassCompositionError,
  erasurePassDeclarationsFrom,
  redisErasurePassLock,
  type ErasurePass,
  type ErasurePassDeclaration,
  type ErasurePassHandle,
  type ErasurePassRegistry,
} from './erasure-pass.js';
import { ModuleDisabledError } from './lifecycle/plugin-helpers.js';
import { registryCache } from './lifecycle/registry-cache.js';
import type { ModuleContext } from './module-context.js';

/**
 * Issue #3915 — the erasure of an anonymised customer's data goes on while its
 * module is off: `ctx.erasurePass`, the composition's refusals, the daily run.
 */

const ALL = ['widgets', 'gadgets', 'bell'];
const DECLARED: readonly ErasurePassDeclaration[] = ALL.map((moduleId) => ({
  moduleId,
  keepsPersonalDataWhileOff: moduleId !== 'bell',
  dependencies: [],
  names: moduleId === 'widgets' ? ['bellPort'] : [],
}));

const pass = (over: Partial<ErasurePass> = {}): ErasurePass => ({
  id: 'rows',
  scopeReason: 'test: erase',
  hasWork: async () => true,
  run: async () => undefined,
  ...over,
});

function compose(
  registers: Readonly<Record<string, (ctx: ModuleContext) => void>>,
  options: { readonly declarations?: readonly ErasurePassDeclaration[]; readonly without?: string } = {},
) {
  const container = createRootContainer();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const entries: ModuleEntry[] = ALL.filter((id) => id !== options.without).map((id) => ({
    id,
    version: '1.0.0',
    registerModule: (ctx) => registers[id]?.(ctx),
  }));
  composeModules(entries, { container, eventBus: new EventBus(), log, erasurePasses: options.declarations ?? DECLARED });
  return { container, log, passes: container.resolve<ErasurePassRegistry>('erasurePassRegistry') };
}

const presence = (off: { readonly deactivated?: string[]; readonly disabled?: string[]; readonly gone?: string[] } = {}): void => {
  const away = [...(off.disabled ?? []), ...(off.gone ?? [])];
  registryCache.__setEnabledForTesting(
    ALL.filter((id) => !away.includes(id)),
    { deactivated: off.deactivated ?? [], disabled: off.disabled ?? [] },
  );
};

afterEach(() => registryCache.__setEnabledForTesting([]));

describe('the daily run for modules that are off (#3915)', () => {
  it.each([
    ['switched off by the operator', { deactivated: ['widgets'] }],
    ['disabled by the deployment', { disabled: ['widgets'] }],
  ])('runs the pass of a module %s, in the system scope, and no other', async (_how, off) => {
    const scopes: unknown[] = [];
    const other = vi.fn(async () => undefined);
    const { passes } = compose({
      widgets: (ctx) => void ctx.erasurePass(pass({ run: async () => void scopes.push(getTenantContext()?.mode) })),
      gadgets: (ctx) => void ctx.erasurePass(pass({ run: other })),
    });
    presence(off);
    await passes.runWhileOff();
    expect(scopes).toEqual(['system']);
    expect(other).not.toHaveBeenCalled();
  });

  it('does nothing at all with every module on, and nothing for a module that is not installed', async () => {
    const hasWork = vi.fn(async () => true);
    const { passes, log } = compose({ widgets: (ctx) => void ctx.erasurePass(pass({ hasWork })) });
    presence();
    await passes.runWhileOff();
    presence({ gone: ['widgets'] });
    await passes.runWhileOff();
    expect(hasWork).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('opens no scope when the pass has no work, and counts a question it cannot answer as work', async () => {
    const run = vi.fn(async () => undefined);
    const ambient = getTenantContext();
    const asked: unknown[] = [];
    const hasWork = vi.fn(async () => {
      asked.push(getTenantContext());
      return false;
    });
    const { passes } = compose({ widgets: (ctx) => void ctx.erasurePass(pass({ hasWork, run })) });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(run).not.toHaveBeenCalled();
    expect(asked).toEqual([ambient]);
    hasWork.mockRejectedValueOnce(new Error('no database'));
    await passes.runWhileOff();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([new Error('boom'), new ModuleDisabledError('bell')])('logs a pass that fails (%s) and runs the others', async (failure) => {
    const other = vi.fn(async () => undefined);
    const { passes, log } = compose({
      widgets: (ctx) =>
        void ctx.erasurePass(
          pass({
            run: async () => {
              throw failure;
            },
          }),
        ),
      gadgets: (ctx) => void ctx.erasurePass(pass({ run: other })),
    });
    presence({ deactivated: ['widgets', 'gadgets'] });
    await passes.runWhileOff();
    expect(other).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ pass: 'rows', error: failure.message });
  });

  it('carries the run past an account that fails, names it, and says once how many failed', async () => {
    const erased: string[] = [];
    const { passes, log } = compose({
      widgets: (ctx) =>
        void ctx.erasurePass(
          pass({
            run: async ({ account }) => {
              for (const id of ['a', 'b', 'c']) {
                await account(id, async () => {
                  if (id === 'b') throw new Error('locked');
                  erased.push(id);
                });
              }
            },
          }),
        ),
    });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(erased).toEqual(['a', 'c']);
    expect(log.warn.mock.calls.map(([details]) => details)).toEqual([
      expect.objectContaining({ customerAccountId: 'b', error: 'locked' }),
      expect.objectContaining({ failed: 1 }),
    ]);
  });
});

describe("the module's own clock", () => {
  it('runs the pass only while the module is on, and never beside the daily run', async () => {
    let handle!: ErasurePassHandle;
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { passes } = compose({ widgets: (ctx) => void (handle = ctx.erasurePass(pass({ run }))) });

    presence({ deactivated: ['widgets'] });
    expect(await handle.runOnce()).toBe('absent');
    const daily = passes.runWhileOff();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    // Switched on while the daily run is at work.
    presence();
    expect(await handle.runOnce()).toBe('busy');
    finish();
    await daily;

    const own = handle.runOnce();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    finish();
    expect(await own).toBe('done');
  });

  it('answers a refused port as a refusal, so a tick stops with the module it needs', async () => {
    let handle!: ErasurePassHandle;
    compose({
      widgets: (ctx) =>
        void (handle = ctx.erasurePass(
          pass({
            run: async ({ account }) => account('a', () => Promise.reject(new ModuleDisabledError('bell'))),
          }),
        )),
    });
    presence();
    await expect(handle.runOnce()).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(await handle.runOnce().catch(() => 'released')).toBe('released');
  });
});

describe('the ports a pass names', () => {
  interface BellPort {
    forget(id: string): Promise<string>;
  }
  const bell = (ctx: ModuleContext): void =>
    ctx.di.providePort('bellPort', ctx.asFunction((): BellPort => ({ forget: async (id) => `gone ${id}` })).singleton());

  it('hands one over while its owner is off, for the run alone; everywhere else it stays closed', async () => {
    let port: BellPort | undefined;
    let answer: string | undefined;
    const { passes, container } = compose({
      bell,
      widgets: (ctx) =>
        void ctx.erasurePass(
          pass({
            ports: ['bellPort'],
            run: async (run) => {
              port = run.port<BellPort>('bellPort');
              answer = await port!.forget('x');
              expect(() => container.resolve('bellPort')).toThrow(ModuleDisabledError);
            },
          }),
        ),
    });
    presence({ deactivated: ['widgets', 'bell'] });
    await passes.runWhileOff();
    expect(answer).toBe('gone x');
    expect(() => port!.forget('x')).toThrow(/after its run ended/);
  });

  it('answers nothing for an owner that is not installed or not composed', async () => {
    const seen: unknown[] = [];
    const widgets = (ctx: ModuleContext): void =>
      void ctx.erasurePass(pass({ ports: ['bellPort'], run: async ({ port }) => void seen.push(port('bellPort')) }));
    const installed = compose({ bell, widgets });
    presence({ deactivated: ['widgets'], gone: ['bell'] });
    await installed.passes.runWhileOff();
    const alone = compose({ widgets }, { without: 'bell' });
    await alone.passes.runWhileOff();
    expect(seen).toEqual([undefined, undefined]);
  });

  it('refuses a port the pass did not name', async () => {
    const { passes, log } = compose({
      bell,
      widgets: (ctx) => void ctx.erasurePass(pass({ run: async ({ port }) => port('bellPort') })),
    });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ error: expect.stringContaining('does not name') });
  });
});

describe('what the composition refuses', () => {
  const refusal = (register: () => unknown): unknown => {
    try {
      register();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  it('a pass of a module that does not declare keepsPersonalDataWhileOff', () => {
    const error = refusal(() => compose({ bell: (ctx) => void ctx.erasurePass(pass()) }));
    expect(error).toBeInstanceOf(ErasurePassCompositionError);
    expect(error).toMatchObject({ moduleId: 'bell', passId: 'rows', message: expect.stringContaining('keepsPersonalDataWhileOff') });
  });

  it('a port the manifest does not declare; a dependency of the module declares its ports', () => {
    const register = {
      bell: (ctx: ModuleContext) => ctx.di.providePort('bellPort', asValue({})),
      gadgets: (ctx: ModuleContext) => void ctx.erasurePass(pass({ ports: ['bellPort'] })),
    };
    expect(refusal(() => compose(register))).toMatchObject({ moduleId: 'gadgets', message: expect.stringContaining("'bellPort' of 'bell'") });
    const depends = DECLARED.map((entry) => (entry.moduleId === 'gadgets' ? { ...entry, dependencies: ['bell'] } : entry));
    expect(refusal(() => compose(register, { declarations: depends }))).toBeUndefined();
  });

  it('two passes of one module under one id', () => {
    const twice = (ctx: ModuleContext): void => {
      ctx.erasurePass(pass());
      ctx.erasurePass(pass());
    };
    expect(refusal(() => compose({ widgets: twice }))).toBeInstanceOf(ErasurePassCompositionError);
  });
});

it('reads what a pass is judged by from the manifest', () => {
  const manifest = {
    id: 'widgets',
    dependencies: ['auth'],
    acknowledgedDependencies: [{ moduleId: 'payments', port: 'paymentPort', reason: 'r' }],
    nonBindingDependencies: [{ moduleId: 'bell', name: 'bellPort', kind: 'degrades-without', whenAbsent: 'w', reason: 'r' }],
    activation: { settingCode: 'widgets.enabled', default: true, keepsPersonalDataWhileOff: true },
  } as unknown as ModuleManifest;
  expect(erasurePassDeclarationsFrom([manifest])).toEqual([
    { moduleId: 'widgets', keepsPersonalDataWhileOff: true, dependencies: ['auth'], names: ['paymentPort', 'bellPort'] },
  ]);
});

describe('the lease', () => {
  it('is taken once, released by its holder only, and freed by its expiry when a release fails', async () => {
    const held = new Map<string, string>();
    const redis = {
      set: vi.fn(async (key: string, token: string) => (held.has(key) ? null : (held.set(key, token), 'OK'))),
      eval: vi.fn(async (_script: string, _keys: number, key: string, token: string) => {
        if (held.get(key) === token) held.delete(key);
        return 1;
      }),
    };
    const lock = redisErasurePassLock(redis as never);
    const release = await lock.acquire('k');
    expect(await lock.acquire('k')).toBeNull();
    await release!();
    const second = await lock.acquire('k');
    expect(second).not.toBeNull();
    expect(redis.set.mock.calls[0]!.slice(2)).toEqual(['PX', 60_000, 'NX']);
    redis.eval.mockRejectedValueOnce(new Error('gone'));
    await expect(second!()).resolves.toBeUndefined();
  });
});
