import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMMAND_OBSERVE_MAX_IN_FLIGHT,
  type CommandMiddlewareDeclaration,
  type ErrorCode,
  type ModuleOrigin,
} from '@endora-commerce/contracts';
import type { PlatformLogger } from '../../kernel/logging.js';
import {
  CommandMiddlewareOrderContradictionError,
  CommandMiddlewareOriginError,
  CommandMiddlewarePhaseMismatchError,
  CommandRefusedError,
  DuplicateCommandMiddlewareError,
  StaleCommandMiddlewareOrderError,
  UndeclaredCommandMiddlewareError,
  UnorderedCommandMiddlewareError,
  UnregisteredCommandMiddlewareError,
  admissionFailed,
  admissionTimeout,
  isCommandAdmissionRefusal,
  middlewareReentry,
} from './errors.js';
import { CommandMiddlewareRegistry, type CommandMiddlewareCompositionInput } from './registry.js';
import type { CommandAdmissionMeta, CommandMiddlewareEntry, CommandRunOutcome } from './types.js';

/**
 * `specs/189-command-middleware/` T010 (FR-002, FR-004, FR-031): registering
 * and sealing the command-middleware registry, and every composition refusal of
 * `contracts/command-middleware-api.md` §5.
 */

type Declared = CommandMiddlewareDeclaration & { readonly moduleId: string };

const admit = (id: string): CommandMiddlewareEntry => ({ id, phase: 'admit', admit: () => undefined });
const observe = (id: string): CommandMiddlewareEntry => ({ id, phase: 'observe', observe: () => undefined });

function input(
  declarations: readonly Declared[],
  extra: Partial<CommandMiddlewareCompositionInput> = {},
): CommandMiddlewareCompositionInput {
  const origins: Record<string, ModuleOrigin> = {};
  for (const declaration of declarations) origins[declaration.moduleId] = 'core';
  return { declarations, moduleDependencies: {}, origins, ...extra, ...(extra.origins ? { origins: { ...origins, ...extra.origins } } : {}) };
}

function catchError(fn: () => void): Error {
  try {
    fn();
  } catch (err) {
    return err as Error;
  }
  throw new Error('expected a throw');
}

describe('CommandMiddlewareRegistry — register and seal (189 T010)', () => {
  it('seals a matching declaration and registration, and plans it', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_hold', [admit('hold'), observe('timing')]);
    registry.seal(
      input([
        { moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: ['organization.'] },
        { moduleId: 'acme_hold', id: 'timing', phase: 'observe', actions: '*' },
      ]),
    );
    expect(registry.isSealed).toBe(true);
    expect(registry.plan()).toEqual([
      { moduleId: 'acme_hold', id: 'hold', phase: 'admit', origin: 'core', position: 1, actions: ['organization.'], erasures: [] },
      { moduleId: 'acme_hold', id: 'timing', phase: 'observe', origin: 'core', position: null, actions: '*', erasures: [] },
    ]);
  });

  it('refuses a registration after sealing, and a second seal', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.seal(input([]));
    expect(() => registry.register('acme_hold', [admit('hold')])).toThrow(/sealed.*acme_hold.*hold/);
    expect(() => registry.seal(input([]))).toThrow(/already sealed/);
  });

  it('refuses a non-kebab id at registration', () => {
    const registry = new CommandMiddlewareRegistry();
    expect(() => registry.register('acme_hold', [admit('Hold_It')])).toThrow(/acme_hold.*Hold_It.*kebab/);
  });

  it('refuses one id registered twice by a module', () => {
    const registry = new CommandMiddlewareRegistry();
    const error = catchError(() => registry.register('acme_hold', [admit('hold'), observe('hold')]));
    expect(error).toBeInstanceOf(DuplicateCommandMiddlewareError);
    expect(error.message).toMatch(/acme_hold.*hold/);
  });

  it('refuses a registration with no declaration', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_hold', [admit('hold')]);
    const error = catchError(() => registry.seal(input([], { origins: { acme_hold: 'core' } })));
    expect(error).toBeInstanceOf(UndeclaredCommandMiddlewareError);
    expect(error.message).toMatch(/acme_hold.*hold.*commandMiddleware/);
  });

  it('refuses a declaration with no registration', () => {
    const registry = new CommandMiddlewareRegistry();
    const error = catchError(() =>
      registry.seal(input([{ moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: '*' }])),
    );
    expect(error).toBeInstanceOf(UnregisteredCommandMiddlewareError);
    expect(error.message).toMatch(/acme_hold.*hold.*ctx\.commandMiddleware/);
  });

  it('ignores the declaration of a module this composition does not compose', () => {
    const registry = new CommandMiddlewareRegistry();
    expect(() =>
      registry.seal({
        declarations: [{ moduleId: 'acme_absent', id: 'hold', phase: 'admit', actions: '*' }],
        moduleDependencies: {},
        origins: {},
      }),
    ).not.toThrow();
  });

  it('refuses a phase mismatch between declaration and registration', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_hold', [observe('hold')]);
    const error = catchError(() =>
      registry.seal(input([{ moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: '*' }])),
    );
    expect(error).toBeInstanceOf(CommandMiddlewarePhaseMismatchError);
    expect(error.message).toMatch(/acme_hold.*hold.*admit.*observe/);
  });

  it('refuses an admit declared by a module of origin package, citing D-296.3', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_pkg', [admit('hold')]);
    const error = catchError(() =>
      registry.seal(
        input([{ moduleId: 'acme_pkg', id: 'hold', phase: 'admit', actions: '*' }], { origins: { acme_pkg: 'package' } }),
      ),
    );
    expect(error).toBeInstanceOf(CommandMiddlewareOriginError);
    expect(error.message).toMatch(/acme_pkg.*hold.*D-296\.3/);
  });

  it('accepts an observe from a package, and an admit from a deployment overlay', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_pkg', [observe('timing')]);
    registry.register('acme_overlay', [admit('hold')]);
    registry.seal(
      input(
        [
          { moduleId: 'acme_pkg', id: 'timing', phase: 'observe', actions: '*' },
          { moduleId: 'acme_overlay', id: 'hold', phase: 'admit', actions: '*' },
        ],
        { origins: { acme_pkg: 'package', acme_overlay: 'deployment' } },
      ),
    );
    expect(registry.plan().map((entry) => [entry.moduleId, entry.origin])).toEqual([
      ['acme_overlay', 'deployment'],
      ['acme_pkg', 'package'],
    ]);
  });
});

/**
 * Issue #1977: sealing applies the manifest rules to every composed
 * declaration, so a manifest that never went through `defineModuleManifest`
 * is held to the same budgets and filter grammar.
 */
describe('CommandMiddlewareRegistry — declaration rules at seal (issue #1977)', () => {
  // Declarations as a hand-built manifest might carry them: unchecked shapes.
  const unchecked = (declaration: Record<string, unknown>): Declared => declaration as unknown as Declared;

  it('refuses an admit timeoutMs above the admit maximum, naming the module', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_hold', [admit('hold')]);
    const error = catchError(() =>
      registry.seal(input([{ moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: '*', timeoutMs: 501 }])),
    );
    expect(error.message).toMatch(/acme_hold.*hold.*timeoutMs of 501.*500 ms/);
  });

  it('refuses an observe timeoutMs above the observe maximum, naming the module', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_pkg', [observe('timing')]);
    const error = catchError(() =>
      registry.seal(
        input([{ moduleId: 'acme_pkg', id: 'timing', phase: 'observe', actions: '*', timeoutMs: 5001 }], {
          origins: { acme_pkg: 'package' },
        }),
      ),
    );
    expect(error.message).toMatch(/acme_pkg.*timing.*timeoutMs of 5001.*5000 ms/);
  });

  it.each([
    ['an entry outside the filter grammar', { actions: ['Organization.Register'] }],
    ['an empty filter list', { actions: [] }],
    ['a non-positive timeoutMs', { actions: '*', timeoutMs: 0 }],
    ['an unknown key', { actions: '*', retries: 3 }],
  ])('refuses a declaration with %s, naming the module and the middleware', (_label, shape) => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_pkg', [observe('timing')]);
    const error = catchError(() =>
      registry.seal(input([unchecked({ moduleId: 'acme_pkg', id: 'timing', phase: 'observe', ...shape })])),
    );
    expect(error.message).toMatch(/acme_pkg.*timing/);
  });

  it('refuses one id declared twice by a module, though it registered once', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_pkg', [observe('timing')]);
    const error = catchError(() =>
      registry.seal(
        input([
          { moduleId: 'acme_pkg', id: 'timing', phase: 'observe', actions: '*' },
          { moduleId: 'acme_pkg', id: 'timing', phase: 'observe', actions: ['organization.'] },
        ]),
      ),
    );
    expect(error.message).toMatch(/acme_pkg.*timing.*twice/);
  });

  it('refuses a filter entry a shorter prefix in the same list covers', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_pkg', [observe('timing')]);
    const error = catchError(() =>
      registry.seal(
        input([{ moduleId: 'acme_pkg', id: 'timing', phase: 'observe', actions: ['organization.', 'organization.register'] }]),
      ),
    );
    expect(error.message).toMatch(/acme_pkg.*timing.*already covers/);
  });

  it('accepts a declaration at the phase maximum', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_hold', [admit('hold'), observe('timing')]);
    registry.seal(
      input([
        { moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: ['organization.register'], timeoutMs: 500 },
        { moduleId: 'acme_hold', id: 'timing', phase: 'observe', actions: '*', timeoutMs: 5000 },
      ]),
    );
    expect(registry.isSealed).toBe(true);
  });

  it('does not judge the declarations of a module this composition does not compose', () => {
    const registry = new CommandMiddlewareRegistry();
    expect(() =>
      registry.seal({
        declarations: [{ moduleId: 'acme_absent', id: 'timing', phase: 'observe', actions: '*', timeoutMs: 9000 }],
        moduleDependencies: {},
        origins: {},
      }),
    ).not.toThrow();
  });
});

describe('CommandMiddlewareRegistry — admit order (189 T010, FR-030, FR-031)', () => {
  function twoAdmits(
    a: CommandMiddlewareDeclaration['actions'],
    b: CommandMiddlewareDeclaration['actions'],
    extra: Partial<CommandMiddlewareCompositionInput> = {},
  ): CommandMiddlewareRegistry {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_b', [admit('rule')]);
    registry.register('acme_a', [admit('rule')]);
    registry.seal(
      input(
        [
          { moduleId: 'acme_a', id: 'rule', phase: 'admit', actions: a },
          { moduleId: 'acme_b', id: 'rule', phase: 'admit', actions: b },
        ],
        extra,
      ),
    );
    return registry;
  }

  it('refuses two overlapping admits from modules with no dependency path, naming both and the remedy', () => {
    const error = catchError(() => twoAdmits('*', ['quote.convert']));
    expect(error).toBeInstanceOf(UnorderedCommandMiddlewareError);
    expect(error.message).toMatch(/acme_a#rule.*acme_b#rule/);
    expect(error.message).toMatch(/commandMiddlewareOrder/);
    expect(error.message).toMatch(/divergence\.ts/);
  });

  it('detects overlap between a prefix and an action under it', () => {
    expect(() => twoAdmits(['organization.'], ['organization.admin_patch'])).toThrow(UnorderedCommandMiddlewareError);
  });

  it('accepts two disjoint admits with no order, deterministically by module id', () => {
    const registry = twoAdmits(['organization.'], ['quote.']);
    expect(registry.plan().map((entry) => entry.moduleId)).toEqual(['acme_a', 'acme_b']);
  });

  it('orders by the deployment tie-break, first runs first', () => {
    const registry = twoAdmits('*', '*', { commandMiddlewareOrder: ['acme_b', 'acme_a'] });
    expect(registry.plan().map((entry) => [entry.moduleId, entry.position])).toEqual([
      ['acme_b', 1],
      ['acme_a', 2],
    ]);
  });

  it('orders by the dependency graph, and refuses an order entry that contradicts it', () => {
    const registry = twoAdmits('*', '*', { moduleDependencies: { acme_a: ['acme_b'], acme_b: [] } });
    expect(registry.plan().map((entry) => entry.moduleId)).toEqual(['acme_b', 'acme_a']);
    const error = catchError(() =>
      twoAdmits('*', '*', { moduleDependencies: { acme_a: ['acme_b'], acme_b: [] }, commandMiddlewareOrder: ['acme_a', 'acme_b'] }),
    );
    expect(error).toBeInstanceOf(CommandMiddlewareOrderContradictionError);
    expect(error.message).toMatch(/acme_b.*acme_a/);
  });

  it('refuses a stale order entry naming a module that contributes no admit', () => {
    const error = catchError(() => twoAdmits('*', '*', { commandMiddlewareOrder: ['acme_a', 'acme_b', 'acme_gone'] }));
    expect(error).toBeInstanceOf(StaleCommandMiddlewareOrderError);
    expect(error.message).toMatch(/acme_gone/);
  });

  it('never orders observers: listed by module id, then registration order', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_z', [observe('one')]);
    registry.register('acme_y', [observe('two'), observe('one')]);
    registry.seal(
      input([
        { moduleId: 'acme_z', id: 'one', phase: 'observe', actions: '*' },
        { moduleId: 'acme_y', id: 'one', phase: 'observe', actions: '*' },
        { moduleId: 'acme_y', id: 'two', phase: 'observe', actions: '*' },
      ]),
    );
    expect(registry.plan().map((entry) => `${entry.moduleId}#${entry.id}`)).toEqual(['acme_y#two', 'acme_y#one', 'acme_z#one']);
  });
});

describe('CommandMiddlewareRegistry — declared erasures (189 D-296.11, FR-063; issue #2161)', () => {
  const ERASURES: ReadonlySet<string> = new Set(['customer_account.anonymized', 'organization.anonymized']);
  const REFUSE = 'ACME_HOLD_REFUSED' as ErrorCode;

  function refusingAll(
    actions: CommandMiddlewareDeclaration['actions'],
    log?: PlatformLogger,
  ): CommandMiddlewareRegistry {
    const registry = new CommandMiddlewareRegistry(log ? { log } : {});
    registry.register('acme_hold', [
      {
        id: 'hold',
        phase: 'admit',
        admit: () => {
          throw new CommandRefusedError(REFUSE);
        },
      },
    ]);
    registry.seal({
      ...input([{ moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions }], { origins: { acme_hold: 'deployment' } }),
      erasureActions: ERASURES,
    });
    return registry;
  }

  const meta = (action: string): CommandAdmissionMeta =>
    Object.freeze({
      action,
      objectType: action.split('.')[0]!,
      objectId: 'x-1',
      actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null } as const,
      organizationId: null,
      requestMeta: { requestId: null },
      lineage: { ancestors: [], depth: 0, viaHook: false },
    });

  const refusedBy = (registry: CommandMiddlewareRegistry, action: string, underErasure = false): string | null => {
    const answer = registry.admit(meta(action), underErasure);
    if (answer instanceof Promise) throw new Error('expected a synchronous answer');
    return answer?.error.code ?? null;
  };

  it("lets both erasures through a catch-all '*' admit, and still refuses everything else", () => {
    const registry = refusingAll('*');
    expect(refusedBy(registry, 'customer_account.anonymized')).toBeNull();
    expect(refusedBy(registry, 'organization.anonymized')).toBeNull();
    expect(refusedBy(registry, 'customer_account.update')).toBe(REFUSE);
    expect(refusedBy(registry, 'module.anything')).toBe(REFUSE);
  });

  it('lets both erasures through a prefix admit, and still refuses the rest of the prefix', () => {
    const registry = refusingAll(['customer_account.', 'organization.']);
    expect(refusedBy(registry, 'customer_account.anonymized')).toBeNull();
    expect(refusedBy(registry, 'organization.anonymized')).toBeNull();
    expect(refusedBy(registry, 'customer_account.update')).toBe(REFUSE);
    expect(refusedBy(registry, 'organization.admin_patch')).toBe(REFUSE);
  });

  it('refuses an erasure an admit names exactly — a legal hold — and only that one', () => {
    // A prefix beside the exact listing: the manifest rules refuse an entry a
    // prefix in the same list covers, so the prefix is another object type's.
    const registry = refusingAll(['organization.', 'customer_account.anonymized']);
    expect(refusedBy(registry, 'customer_account.anonymized')).toBe(REFUSE);
    expect(refusedBy(registry, 'organization.anonymized')).toBeNull();
    expect(refusedBy(registry, 'organization.update')).toBe(REFUSE);
  });

  it('applies only exact listings to a Command running under an erasure', () => {
    const registry = refusingAll(['customer_account.', 'address.', 'organization.anonymized']);
    expect(refusedBy(registry, 'address.anonymized', true)).toBeNull();
    expect(refusedBy(registry, 'customer_account.update', true)).toBeNull();
    expect(refusedBy(registry, 'organization.anonymized', true)).toBe(REFUSE);
    expect(refusedBy(registry, 'address.anonymized', false)).toBe(REFUSE);
    expect(refusedBy(refusingAll('*'), 'address.anonymized', true)).toBeNull();
  });

  it('answers which actions are declared erasures', () => {
    const registry = refusingAll('*');
    expect(registry.isErasure('customer_account.anonymized')).toBe(true);
    expect(registry.isErasure('customer_account.update')).toBe(false);
  });

  it('lists in the plan the erasures each entry names exactly, and nothing for a catch-all or a prefix', () => {
    expect(refusingAll('*').plan()[0]!.erasures).toEqual([]);
    expect(refusingAll(['customer_account.', 'organization.']).plan()[0]!.erasures).toEqual([]);
    expect(
      refusingAll(['organization.anonymized', 'address.', 'customer_account.anonymized']).plan()[0]!.erasures,
    ).toEqual(['customer_account.anonymized', 'organization.anonymized']);
  });

  it('logs one boot warn line, ids only, per admit that names an erasure exactly', () => {
    const lines: Array<{ level: string; obj: Record<string, unknown>; msg: string }> = [];
    const log: PlatformLogger = {
      info: (obj, msg) => void lines.push({ level: 'info', obj: obj as Record<string, unknown>, msg }),
      warn: (obj, msg) => void lines.push({ level: 'warn', obj: obj as Record<string, unknown>, msg }),
      error: (obj, msg) => void lines.push({ level: 'error', obj: obj as Record<string, unknown>, msg }),
    };
    refusingAll(['customer_account.anonymized'], log);
    expect(lines).toEqual([
      {
        level: 'warn',
        obj: { middleware: 'acme_hold#hold', erasures: ['customer_account.anonymized'] },
        msg: 'kernel.command-middleware.erasure-admission',
      },
    ]);
    lines.length = 0;
    refusingAll('*', log);
    refusingAll(['customer_account.'], log);
    expect(lines).toEqual([]);
  });

  it('tells an admission refusal from any other failure (isCommandAdmissionRefusal)', () => {
    expect(isCommandAdmissionRefusal(new CommandRefusedError(REFUSE))).toBe(true);
    expect(isCommandAdmissionRefusal(admissionFailed('acme_hold#hold', 'x.y'))).toBe(true);
    expect(isCommandAdmissionRefusal(admissionTimeout('acme_hold#hold', 'x.y'))).toBe(true);
    expect(isCommandAdmissionRefusal(middlewareReentry('acme_hold#hold', 'x.y'))).toBe(false);
    expect(isCommandAdmissionRefusal(new Error('boom'))).toBe(false);
    expect(isCommandAdmissionRefusal(undefined)).toBe(false);
  });

  it('treats no erasure specially when the composition supplies none', () => {
    const registry = new CommandMiddlewareRegistry();
    registry.register('acme_hold', [
      { id: 'hold', phase: 'admit', admit: () => { throw new CommandRefusedError(REFUSE); } },
    ]);
    registry.seal(input([{ moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: '*' }]));
    expect(refusedBy(registry, 'customer_account.anonymized')).toBe(REFUSE);
    expect(registry.isErasure('customer_account.anonymized')).toBe(false);
  });
});

describe('CommandMiddlewareRegistry — observe in-flight cap (189 T022, FR-023)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // The cap tests below run with a small cap (issue #2328). At the production
  // cap every test schedules a thousand-plus fake macrotasks, budget timers and
  // AsyncLocalStorage runs, which took up to 8 s of CPU-bound wall clock on a
  // loaded runner against the 10 s test timeout. The cap logic does not depend
  // on its value, so it is proven at CAP; the production value is pinned here.
  const CAP = 3;

  it('defaults the cap to the contract constant, and refuses a cap that is not a positive integer', () => {
    expect(COMMAND_OBSERVE_MAX_IN_FLIGHT).toBe(1000);
    expect(new CommandMiddlewareRegistry().maxObserveInFlight).toBe(COMMAND_OBSERVE_MAX_IN_FLIGHT);
    expect(new CommandMiddlewareRegistry({ maxObserveInFlight: CAP }).maxObserveInFlight).toBe(CAP);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new CommandMiddlewareRegistry({ maxObserveInFlight: bad })).toThrow(/maxObserveInFlight/);
    }
  });

  const outcome: CommandRunOutcome = Object.freeze({
    root: Object.freeze({
      action: 'widget.create',
      objectType: 'widget',
      objectId: 'w-1',
      actor: { kind: 'system', actorAdminUserId: null, impersonatedCustomerAccountId: null } as const,
      organizationId: null,
      requestMeta: { requestId: null, ipAddress: null, userAgent: null },
      lineage: { ancestors: [], depth: 0, viaHook: false },
    }),
    committed: true,
    refusal: null,
    errorCode: null,
    durationMs: 1,
    commands: [
      { action: 'widget.create', objectType: 'widget', objectId: 'w-1', depth: 0, viaHook: false, refused: false, audited: true, notedFields: {} },
    ],
  });

  it('drops a call beyond the cap, counts it, and logs the count at most once a minute', async () => {
    vi.useFakeTimers();
    const lines: Array<{ msg: string; obj: Record<string, unknown> }> = [];
    const log = {
      info: () => {},
      warn: (obj: object, msg: string) => void lines.push({ msg, obj: obj as Record<string, unknown> }),
      error: () => {},
    };
    let started = 0;
    const registry = new CommandMiddlewareRegistry({ log, maxObserveInFlight: CAP });
    registry.register('acme_metrics', [
      {
        id: 'slow',
        phase: 'observe',
        observe: () => {
          started += 1;
          return new Promise<void>(() => undefined);
        },
      },
    ]);
    registry.seal(input([{ moduleId: 'acme_metrics', id: 'slow', phase: 'observe', actions: '*', timeoutMs: 5000 }]));

    for (let i = 0; i < CAP + 2; i += 1) registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(CAP);
    expect(lines.filter((line) => line.msg === 'command.observe.dropped').map((line) => line.obj['dropped'])).toEqual([1]);
    expect(lines.find((line) => line.msg === 'command.observe.dropped')?.obj['maxInFlight']).toBe(CAP);

    registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(lines.filter((line) => line.msg === 'command.observe.dropped')).toHaveLength(1);

    // A minute later the pending count is flushed without another drop (issue #1978).
    // Two rate-limited drops sat behind the first logged one.
    await vi.advanceTimersByTimeAsync(61_000);
    expect(lines.filter((line) => line.msg === 'command.observe.dropped').map((line) => line.obj['dropped'])).toEqual([
      1, 2,
    ]);
    expect(started).toBe(CAP);

    // A timed-out call that never settles keeps its slot: the cap counts the
    // handler's own promise, not the budget race (FR-023), so a handler stuck on
    // a dead sink cannot pile up one pending promise per Command.
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines.filter((line) => line.msg === 'command.observe.timeout')).toHaveLength(CAP);
    registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(CAP);
  });

  // Issue #1978 — drops after the once-per-minute log used to sit in `dropped`
  // forever when no further drop arrived to open the next window.
  it('flushes the trailing drop count after a burst then silence', async () => {
    vi.useFakeTimers();
    const lines: Array<{ msg: string; obj: Record<string, unknown> }> = [];
    const log = {
      info: () => {},
      warn: (obj: object, msg: string) => void lines.push({ msg, obj: obj as Record<string, unknown> }),
      error: () => {},
    };
    const registry = new CommandMiddlewareRegistry({ log, maxObserveInFlight: CAP });
    registry.register('acme_metrics', [
      {
        id: 'slow',
        phase: 'observe',
        observe: () => new Promise<void>(() => undefined),
      },
    ]);
    registry.seal(input([{ moduleId: 'acme_metrics', id: 'slow', phase: 'observe', actions: '*', timeoutMs: 5000 }]));

    const excess = 5;
    for (let i = 0; i < CAP + excess; i += 1) registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);

    const droppedLines = () =>
      lines.filter((line) => line.msg === 'command.observe.dropped').map((line) => line.obj['dropped']);

    // First excess drop opens the window immediately; the rest wait (FR-023).
    expect(droppedLines()).toEqual([1]);

    // More drops inside the window must not open a second line.
    registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(droppedLines()).toEqual([1]);

    // Silence — no further drop. Pending count = excess - 1 + 1 = excess.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(droppedLines()).toEqual([1, excess]);
    expect(droppedLines().reduce<number>((sum, n) => sum + Number(n), 0)).toBe(1 + excess);

    // Further silence must not emit again (still at most once per minute).
    await vi.advanceTimersByTimeAsync(60_000);
    expect(droppedLines()).toEqual([1, excess]);
  });

  it('flushes a pending drop count on settled() without waiting out the minute', async () => {
    vi.useFakeTimers();
    const lines: Array<{ msg: string; obj: Record<string, unknown> }> = [];
    const log = {
      info: () => {},
      warn: (obj: object, msg: string) => void lines.push({ msg, obj: obj as Record<string, unknown> }),
      error: () => {},
    };
    const registry = new CommandMiddlewareRegistry({ log, maxObserveInFlight: CAP });
    registry.register('acme_metrics', [
      {
        id: 'slow',
        phase: 'observe',
        observe: () => new Promise<void>(() => undefined),
      },
    ]);
    registry.seal(input([{ moduleId: 'acme_metrics', id: 'slow', phase: 'observe', actions: '*', timeoutMs: 5000 }]));

    for (let i = 0; i < CAP + 3; i += 1) registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(lines.filter((line) => line.msg === 'command.observe.dropped')).toHaveLength(1);

    // Observe budgets must time out before `settled()` can finish; the flush
    // still runs without waiting out the once-per-minute drop window.
    const done = registry.settled();
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    const droppedLines = () =>
      lines.filter((line) => line.msg === 'command.observe.dropped').map((line) => line.obj['dropped']);
    expect(droppedLines()).toEqual([1, 2]);

    // Clearing the armed timer: the minute elapsing must not emit the same count again.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(droppedLines()).toEqual([1, 2]);
  });

  it('never runs more than the cap of a handler that ignores its budget (FR-023)', async () => {
    vi.useFakeTimers();
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    let started = 0;
    const registry = new CommandMiddlewareRegistry({ log, maxObserveInFlight: CAP });
    registry.register('acme_metrics', [
      {
        id: 'dead-sink',
        phase: 'observe',
        observe: () => {
          started += 1;
          return new Promise<void>(() => undefined);
        },
      },
    ]);
    registry.seal(input([{ moduleId: 'acme_metrics', id: 'dead-sink', phase: 'observe', actions: '*', timeoutMs: 1 }]));
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < CAP; i += 1) registry.scheduleObserve(outcome);
      await vi.advanceTimersByTimeAsync(10);
    }
    expect(started).toBe(CAP);
  });

  it('aborts the signal on timeout, and a handler that honours it frees its slot', async () => {
    vi.useFakeTimers();
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    let started = 0;
    let aborted = 0;
    const registry = new CommandMiddlewareRegistry({ log, maxObserveInFlight: CAP });
    registry.register('acme_metrics', [
      {
        id: 'polite',
        phase: 'observe',
        observe: (_outcome, ctx) => {
          started += 1;
          return new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => {
              aborted += 1;
              resolve();
            });
          });
        },
      },
    ]);
    registry.seal(input([{ moduleId: 'acme_metrics', id: 'polite', phase: 'observe', actions: '*', timeoutMs: 1 }]));
    for (let i = 0; i < CAP; i += 1) registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(10);
    expect(aborted).toBe(CAP);
    registry.scheduleObserve(outcome);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(CAP + 1);
  });
});
