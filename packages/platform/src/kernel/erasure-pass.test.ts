import { afterEach, describe, expect, it, vi } from 'vitest';
import { asValue } from 'awilix';
import type { CustomerAccountReadPort, ModuleManifest } from '@endora-commerce/contracts';
import { EventBus } from '../events/index.js';
import { getTenantContext } from '../tenancy/tenant-context.js';
import { composeModules, type ModuleEntry } from './compose.js';
import { erasureCaller } from '../db/module-write-guard.js';
import { createRootContainer } from './container.js';
import {
  ErasurePassCompositionError,
  erasurePassDeclarationsFrom,
  redisErasurePassLock,
  type ErasurePass,
  type ErasurePassDeclaration,
  type ErasurePassHandle,
  ErasurePassRegistry,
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
  uses: moduleId === 'widgets' ? ['bellPort'] : [],
  grants: moduleId === 'bell' ? { bellPort: { erases: ['forget'] } } : {},
}));
/** For a composition without the owner of `bellPort`, or with one that publishes nothing. */
const NO_GRANTS = DECLARED.map((entry) => ({ ...entry, grants: {} }));

/** Accounts answered in one page. */
const offering = (...ids: string[]): ErasurePass['accounts'] => async ({ after }) => ids.filter((id) => after === null || id > after);

const pass = (over: Partial<ErasurePass> = {}): ErasurePass => ({
  id: 'rows',
  scopeReason: 'test: erase',
  hasWork: async () => true,
  accounts: offering('a'),
  erase: async () => undefined,
  ...over,
});

function compose(
  registers: Readonly<Record<string, (ctx: ModuleContext) => void>>,
  options: {
    readonly declarations?: readonly ErasurePassDeclaration[];
    readonly without?: string;
    /** The customers' side; by default every id is anonymised. */
    readonly customers?: Partial<CustomerAccountReadPort>;
  } = {},
) {
  const container = createRootContainer();
  const customers = { findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id, anonymizedAt: new Date() })), ...options.customers };
  container.register({ customerAccountReadPort: asValue(customers) });
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const entries: ModuleEntry[] = ALL.filter((id) => id !== options.without).map((id) => ({
    id,
    version: '1.0.0',
    registerModule: (ctx) => registers[id]?.(ctx),
  }));
  composeModules(entries, { container, eventBus: new EventBus(), log, erasurePasses: options.declarations ?? (registers['bell'] === undefined ? NO_GRANTS : DECLARED) });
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
      widgets: (ctx) => void ctx.erasurePass(pass({ erase: async () => void scopes.push(getTenantContext()?.mode) })),
      gadgets: (ctx) => void ctx.erasurePass(pass({ erase: other })),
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
    const { passes } = compose({ widgets: (ctx) => void ctx.erasurePass(pass({ hasWork, erase: run })) });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(run).not.toHaveBeenCalled();
    expect(asked).toEqual([ambient]);
    hasWork.mockRejectedValueOnce(new Error('no database'));
    await passes.runWhileOff();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([
    [new Error('Key (email)=(ann@example.test) already exists'), 'Error'],
    [Object.assign(new Error('Key (email)=(ann@example.test) already exists'), { code: '23505' }), '23505'],
    [Object.assign(new TypeError('no'), { code: '550 <ann@example.test>' }), 'TypeError'],
    [new ModuleDisabledError('bell'), 'MODULE_DISABLED'],
  ])('logs a pass that fails (%s) by a code, never by the text of the error, and runs the others', async (failure, reason) => {
    const other = vi.fn(async () => undefined);
    const { passes, log } = compose({
      widgets: (ctx) =>
        void ctx.erasurePass(
          pass({
            accounts: async () => {
              throw failure;
            },
          }),
        ),
      gadgets: (ctx) => void ctx.erasurePass(pass({ erase: other })),
    });
    presence({ deactivated: ['widgets', 'gadgets'] });
    await passes.runWhileOff();
    expect(other).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toEqual({ module: 'widgets', pass: 'rows', reason });
  });

  it('carries the run past an account that fails, names it, and says once how many failed', async () => {
    const erased: string[] = [];
    const { passes, log } = compose({
      widgets: (ctx) =>
        void ctx.erasurePass(
          pass({
            accounts: offering('a', 'b', 'c'),
            erase: async (id) => {
              if (id === 'b') throw Object.assign(new Error('the row of ann@example.test is locked'), { code: '55P03' });
              erased.push(id);
            },
          }),
        ),
    });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(erased).toEqual(['a', 'c']);
    expect(log.warn.mock.calls.map(([details]) => details)).toEqual([
      ({ module: 'widgets', pass: 'rows', customerAccountId: 'b', reason: '55P03' }),
      expect.objectContaining({ failed: 1 }),
    ]);
  });
});

describe("the module's own clock", () => {
  it('runs the pass only while the module is on, and never beside the daily run', async () => {
    let handle!: ErasurePassHandle;
    let finish!: () => void;
    const run = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { passes } = compose({ widgets: (ctx) => void (handle = ctx.erasurePass(pass({ erase: run }))) });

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
            erase: () => Promise.reject(new ModuleDisabledError('bell')),
          }),
        )),
    });
    presence();
    await expect(handle.runOnce()).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(await handle.runOnce().catch(() => 'released')).toBe('released');
  });
});

describe('one account at once, for a subscriber', () => {
  it('is erased in the system scope when it is anonymised, and a failure is thrown', async () => {
    let handle!: ErasurePassHandle;
    const scopes: unknown[] = [];
    const erase = vi.fn(async () => void scopes.push(getTenantContext()?.mode));
    const findByIds = vi.fn(async (ids: readonly string[]) => ids.map((id) => ({ id, anonymizedAt: id === 'a' ? new Date() : null })));
    compose({ widgets: (ctx) => void (handle = ctx.erasurePass(pass({ erase }))) }, { customers: { findByIds: findByIds as never } });
    presence();
    expect(await handle.runFor('a')).toBe('done');
    expect(await handle.runFor('b')).toBe('idle');
    expect(scopes).toEqual(['system']);
    // The event bus logs the text of what a subscriber throws.
    erase.mockRejectedValueOnce(Object.assign(new Error('the row of ann@example.test is locked'), { code: '55P03' }));
    const error = await handle.runFor('a').catch((caught: unknown) => caught as Error);
    expect(String(error)).toMatch(/was not erased: 55P03/);
    expect(String(error)).not.toContain('ann@example.test');
    presence({ deactivated: ['widgets'] });
    expect(await handle.runFor('a')).toBe('absent');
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
            erase: async (_id, run) => {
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
    expect(() => port!.forget('x')).toThrow(/after what it was handed out for was done/);
  });

  it('answers nothing for an owner that is not installed or not composed', async () => {
    const seen: unknown[] = [];
    const widgets = (ctx: ModuleContext): void =>
      void ctx.erasurePass(pass({ ports: ['bellPort'], erase: async (_id, { port }) => void seen.push(port('bellPort')) }));
    const installed = compose({ bell, widgets });
    presence({ deactivated: ['widgets'], gone: ['bell'] });
    await installed.passes.runWhileOff();
    const alone = compose({ widgets }, { without: 'bell' });
    await alone.passes.runWhileOff();
    expect(seen).toEqual([undefined, undefined]);
  });

  it('hands over the granted methods only, and says to an erasing one whose pass it is', async () => {
    const heard: unknown[] = [];
    const methods = (ctx: ModuleContext): void =>
      ctx.di.providePort(
        'bellPort',
        ctx
          .asFunction(() => ({
            forget: async () => void heard.push(erasureCaller()),
            find: async () => void heard.push(erasureCaller() ?? 'nobody'),
            wipe: async () => void heard.push('wiped'),
          }))
          .singleton(),
      );
    const { passes, log } = compose(
      {
        bell: methods,
        widgets: (ctx) =>
          void ctx.erasurePass(
            pass({
              ports: ['bellPort'],
              erase: async (_id, run) => {
                const port = run.port<Record<'forget' | 'find' | 'wipe', () => Promise<void>>>('bellPort')!;
                await port.forget();
                await port.find();
                await port.wipe();
              },
            }),
          ),
      },
      { declarations: DECLARED.map((entry) => (entry.moduleId === 'bell' ? { ...entry, grants: { bellPort: { reads: ['find'], erases: ['forget'] } } } : entry)) },
    );
    presence({ deactivated: ['widgets', 'bell'] });
    await passes.runWhileOff();
    expect(heard).toEqual([{ moduleId: 'widgets', customerAccountId: 'a' }, 'nobody']);
    expect(erasureCaller()).toBeUndefined();
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ customerAccountId: 'a', reason: expect.stringContaining("'bellPort.wipe', which 'bell' does not grant") });
  });

  it('while the module is off what waits is cleared after the accounts, with its erasing ports; while it is on it is not', async () => {
    const steps: unknown[] = [];
    let handle!: ErasurePassHandle;
    const { passes, log } = compose({
      bell: (ctx) => ctx.di.providePort('bellPort', ctx.asFunction(() => ({ forget: async () => void steps.push(erasureCaller()) })).singleton()),
      widgets: (ctx) =>
        void (handle = ctx.erasurePass(
          pass({
            ports: ['bellPort'],
            erase: async (id) => void steps.push(id),
            clearWaiting: async (run) => run.port<BellPort>('bellPort')!.forget('x'),
          }),
        )),
    });
    presence();
    expect(await handle.runOnce()).toBe('done');
    expect(steps).toEqual(['a']);
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(steps).toEqual(['a', 'a', { moduleId: 'widgets', customerAccountId: null }]);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('grants no method in a composition without declarations', async () => {
    const forget = vi.fn();
    const container = createRootContainer();
    container.register({
      customerAccountReadPort: asValue({ findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id, anonymizedAt: new Date() })) }),
      bellPort: asValue({ forget }),
    });
    const registry = new ErasurePassRegistry({ container });
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const handle = registry.register(
      'widgets',
      pass({ ports: ['bellPort'], erase: async (_id, run) => run.port<{ forget: () => void }>('bellPort')!.forget() }),
      log as never,
    );
    registry.seal({ ownerOf: () => 'bell' });
    presence();
    await handle.runOnce();
    expect(forget).not.toHaveBeenCalled();
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ reason: expect.stringContaining("'bellPort.forget', which 'bell' does not grant") });
  });

  it('refuses a port the pass did not name', async () => {
    const { passes, log } = compose({
      bell,
      widgets: (ctx) => void ctx.erasurePass(pass({ erase: async (_id, { port }) => port('bellPort') })),
    });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ reason: expect.stringContaining('does not name') });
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

  it('a port that is not marked on both sides', () => {
    const register = {
      bell: (ctx: ModuleContext) => ctx.di.providePort('bellPort', asValue({})),
      gadgets: (ctx: ModuleContext) => void ctx.erasurePass(pass({ ports: ['bellPort'] })),
    };
    const uses = (entry: ErasurePassDeclaration): ErasurePassDeclaration => (entry.moduleId === 'gadgets' ? { ...entry, uses: ['bellPort'] } : entry);
    expect(refusal(() => compose(register))).toMatchObject({ moduleId: 'gadgets', message: expect.stringContaining('`erasurePorts.uses`') });
    expect(refusal(() => compose(register, { declarations: NO_GRANTS.map(uses) }))).toMatchObject({
      moduleId: 'gadgets',
      message: expect.stringContaining("'bellPort' of 'bell'"),
    });
    expect(refusal(() => compose(register, { declarations: DECLARED.map(uses) }))).toBeUndefined();
  });

  it('a grant of a port the module does not publish', () => {
    expect(refusal(() => compose({}, { declarations: DECLARED }))).toMatchObject({ moduleId: 'bell', message: expect.stringContaining('not a port this module publishes') });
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
    erasurePorts: { uses: ['bellPort'], grants: { widgetPort: { reads: ['find'] } } },
    activation: { settingCode: 'widgets.enabled', default: true, keepsPersonalDataWhileOff: true },
  } as unknown as ModuleManifest;
  expect(erasurePassDeclarationsFrom([manifest])).toEqual([
    { moduleId: 'widgets', keepsPersonalDataWhileOff: true, uses: ['bellPort'], grants: { widgetPort: { reads: ['find'] } } },
  ]);
});

describe('the pages of accounts', () => {
  it('follow a cursor of the pass, with its reading ports, and end where it says so', async () => {
    const erased: string[] = [];
    const cursors: Array<string | null> = [];
    const ports: Array<{ find(): Promise<string>; forget(): Promise<void> }> = [];
    const { passes, log } = compose(
      {
        bell: (ctx) =>
          ctx.di.providePort('bellPort', ctx.asFunction(() => ({ find: async () => 'found', forget: async () => undefined })).singleton()),
        widgets: (ctx) =>
          void ctx.erasurePass(
            pass({
              ports: ['bellPort'],
              accounts: async ({ after, port }) => {
                ports.push(port('bellPort')!);
                expect(await ports.at(-1)!.find()).toBe('found');
                expect(() => ports.at(-1)!.forget()).toThrow(/called for one account/);
                cursors.push(after);
                if (after === null) return { accounts: ['z'], next: 'row 1' };
                return after === 'row 1' ? { accounts: [], next: 'row 2' } : { accounts: ['a'], next: null };
              },
              erase: async (id) => void erased.push(id),
            }),
          ),
      },
      { declarations: DECLARED.map((entry) => (entry.moduleId === 'bell' ? { ...entry, grants: { bellPort: { reads: ['find'], erases: ['forget'] } } } : entry)) },
    );
    presence({ deactivated: ['widgets', 'bell'] });
    await passes.runWhileOff();
    expect(cursors).toEqual([null, 'row 1', 'row 2']);
    expect(erased).toEqual(['z', 'a']);
    expect(log.warn).not.toHaveBeenCalled();
    expect(() => ports[0]!.find()).toThrow(/after what it was handed out for was done/);
  });

  it('that do not go on end the run', async () => {
    const { passes, log } = compose({ widgets: (ctx) => void ctx.erasurePass(pass({ accounts: async () => ({ accounts: [], next: 'row 1' }) })) });
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    expect(log.warn.mock.calls[0]![0]).toMatchObject({ reason: expect.stringContaining('does not go on') });
  });
});

describe('which accounts are handed over', () => {
  const erasedOf = async (customers: Partial<CustomerAccountReadPort>, over: Partial<ErasurePass>, ...ids: string[]) => {
    const erased: string[] = [];
    const { passes, log } = compose(
      { widgets: (ctx) => void ctx.erasurePass(pass({ accounts: offering(...ids), erase: async (id) => void erased.push(id), ...over })) },
      { customers },
    );
    presence({ deactivated: ['widgets'] });
    await passes.runWhileOff();
    return { erased, warned: log.warn.mock.calls.map(([details]) => details) };
  };
  const record = (id: string, over: object = {}) => ({ id, deletedAt: null, anonymizedAt: null, ...over }) as never;

  it('the anonymised ones; not a live one, nor a deleted one that can still be restored', async () => {
    const { erased, warned } = await erasedOf(
      { findByIds: async () => [record('a', { anonymizedAt: new Date() }), record('b'), record('c', { deletedAt: new Date() })] },
      {},
      'a', 'b', 'c',
    );
    expect(erased).toEqual(['a']);
    expect(warned).toEqual([]);
  });

  it('not one without a record, unless the pass takes those', async () => {
    const findById = vi.fn(async () => null);
    const customers = { findByIds: async () => [], findById };
    expect(await erasedOf(customers, {}, 'a')).toEqual({ erased: [], warned: [] });
    expect(findById).not.toHaveBeenCalled();
    expect(await erasedOf(customers, { erasesAccountsWithoutRecord: true }, 'a')).toEqual({ erased: ['a'], warned: [] });
  });

  it('with such a pass, one the batch leaves out is asked by itself: no record is erased, an answer or a failure is not', async () => {
    const findById = vi.fn(async (id: string) => {
      if (id === 'b') throw new Error('timeout');
      return id === 'c' ? record('c') : null;
    });
    const { erased, warned } = await erasedOf({ findByIds: async () => [], findById: findById as never }, { erasesAccountsWithoutRecord: true }, 'a', 'b', 'c');
    expect(erased).toEqual(['a']);
    expect(warned).toEqual([expect.objectContaining({ failed: 0, unanswered: 1 })]);
  });

  it('none when the customers side does not answer', async () => {
    const { erased, warned } = await erasedOf({ findByIds: () => Promise.reject(new Error('no database')) }, {}, 'a');
    expect(erased).toEqual([]);
    expect(warned).toEqual([expect.objectContaining({ reason: 'Error' })]);
  });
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
