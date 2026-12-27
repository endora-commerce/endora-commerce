import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GUARD_SEAM_REGISTRATIONS,
  definePolicyPoint,
  guardSeamReplacementFor,
  toPolicyPointDeclaration,
} from '@endora-commerce/contracts';
import { z } from 'zod';
import Fastify from 'fastify';
import type { Worker } from 'bullmq';
import { CommandMiddlewareOriginError } from '../commands/middleware/errors.js';
import { CommandMiddlewareRegistry } from '../commands/middleware/registry.js';
import { composeModules } from './compose.js';
import { PolicyRegistry } from './policies/registry.js';
import { registerErrorEnvelope } from '../http/error-envelope.js';
import { EventBus } from '../events/index.js';
import { registryCache } from './lifecycle/registry-cache.js';
import { createRootContainer, registerValues } from './container.js';
import {
  createDecorationLedger,
  createModuleContext,
  createModuleRegistrationSink,
  createRegistrationOwnership,
  DuplicateRegistrationError,
  ForeignDecorationError,
  ForeignRegistrationError,
  GuardSeamDecorationError,
  type ModuleContext,
  type ModuleRegistrationSink,
} from './module-context.js';

/**
 * `ModuleContext` is the only kernel surface a module sees, so the property that
 * matters is not "it has these methods" but "everything it accepts arrives
 * wrapped in the lifecycle helper". A module cannot forget to gate, because it
 * never registers anything directly.
 *
 * Deliberately a unit test over a bare Fastify app: no `setupBackendServer`, no
 * database, no Redis.
 */

const MODULE_ID = 'fixture_kernel_module';

function build(): { ctx: ModuleContext; sink: ModuleRegistrationSink; bus: EventBus } {
  const container = createRootContainer();
  const sink = createModuleRegistrationSink();
  const bus = new EventBus();
  const ctx = createModuleContext({
    module: { id: MODULE_ID, version: '1.0.0' },
    container,
    eventBus: bus,
    sink,
    log: { info: () => {}, warn: () => {}, error: () => {} },
  });
  return { ctx, sink, bus };
}

afterEach(() => {
  registryCache.__setEnabledForTesting([]);
});

describe('ModuleContext — registration', () => {
  it('registers a class the container can resolve', () => {
    const container = createRootContainer();
    const ctx = createModuleContext({
      module: { id: MODULE_ID, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    class Greeter {
      greet(): string {
        return 'hello';
      }
    }
    ctx.di.register({ greeter: ctx.asClass(Greeter).singleton() });
    expect(container.resolve<Greeter>('greeter').greet()).toBe('hello');
  });

  it('constructs nothing until something resolves it', () => {
    const container = createRootContainer();
    const ctx = createModuleContext({
      module: { id: MODULE_ID, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    const constructed = vi.fn();
    class Expensive {
      constructor() {
        constructed();
      }
    }
    ctx.di.register({ expensive: ctx.asClass(Expensive).singleton() });
    expect(constructed).not.toHaveBeenCalled();
    container.resolve('expensive');
    expect(constructed).toHaveBeenCalledTimes(1);
  });
});

describe('ModuleContext — decoration (D-28)', () => {
  it('wraps the previous registration instead of replacing it', () => {
    const container = createRootContainer();
    const ctx = createModuleContext({
      module: { id: MODULE_ID, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    ctx.di.register({ pricing: ctx.asValue({ price: () => 100 }) });
    ctx.di.decorate<{ price: () => number }>('pricing', (inner) => ({
      price: () => inner.price() + 5,
    }));
    expect(container.resolve<{ price: () => number }>('pricing').price()).toBe(105);
  });

  it('composes a chain of decorations in registration order', () => {
    const container = createRootContainer();
    const ctx = createModuleContext({
      module: { id: MODULE_ID, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    ctx.di.register({ label: ctx.asValue('core') });
    ctx.di.decorate<string>('label', (inner) => `${inner}+a`);
    ctx.di.decorate<string>('label', (inner) => `${inner}+b`);
    expect(container.resolve<string>('label')).toBe('core+a+b');
  });

  it('refuses to decorate a name nothing registered, naming the module', () => {
    const { ctx } = build();
    expect(() => ctx.di.decorate('missingService', (inner) => inner)).toThrow(
      /fixture_kernel_module.*missingService|missingService/,
    );
  });
});

/**
 * Decoration is a write into another module's container entry, so the one
 * question `decorate` never asked is who owns the entry (issue #203).
 *
 * Both values were already in hand at the call site — the decorating module's
 * id and, from the ownership ledger, the registering module's — and the entry
 * recorded both while comparing neither. Any module could therefore wrap any
 * registration: `commandBus` to observe every audited write, `auditLogService`
 * to change what the audit records, another module's read port to sit between
 * a consumer and its owner with nothing declared anywhere.
 *
 * The rule is ownership, with one exemption that is not a module's to claim:
 * a module may decorate only what it registered; the **deployment's own**
 * modules may decorate anything.
 */
describe('ModuleContext — decoration is owner-scoped (issue #203)', () => {
  function composedContext(
    moduleId: string,
    extra: { overlay?: boolean } = {},
  ): { ctx: ModuleContext; container: ReturnType<typeof createRootContainer> } {
    return contextsSharing(createRootContainer(), createRegistrationOwnership(), moduleId, extra);
  }

  function contextsSharing(
    container: ReturnType<typeof createRootContainer>,
    ownership: ReturnType<typeof createRegistrationOwnership>,
    moduleId: string,
    extra: { overlay?: boolean } = {},
  ): { ctx: ModuleContext; container: ReturnType<typeof createRootContainer> } {
    const ctx = createModuleContext({
      module: { id: moduleId, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
      ownership,
      ...(extra.overlay === undefined ? {} : { overlay: extra.overlay }),
    });
    return { ctx, container };
  }

  it('allows a module to decorate its own registration', () => {
    const { ctx, container } = composedContext('price_lists');
    ctx.di.register({ pricingService: ctx.asValue('core') });
    ctx.di.decorate<string>('pricingService', (inner) => `${inner}+own`);

    expect(container.resolve<string>('pricingService')).toBe('core+own');
  });

  it("refuses a module decorating another module's registration", () => {
    const container = createRootContainer();
    const ownership = createRegistrationOwnership();
    const owner = contextsSharing(container, ownership, 'price_lists').ctx;
    owner.di.register({ pricingService: owner.asValue('core') });

    const intruder = contextsSharing(container, ownership, 'promotions').ctx;

    let thrown: unknown;
    try {
      intruder.di.decorate<string>('pricingService', (inner) => `${inner}+intruder`);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(ForeignDecorationError);
    // Both modules and the name: "who is wrapping what, and whose is it" is
    // three facts, and an error missing one of them sends the reader to grep.
    expect((thrown as Error).message).toContain('promotions');
    expect((thrown as Error).message).toContain('price_lists');
    expect((thrown as Error).message).toContain('pricingService');
    // Refused before anything is registered, so a rejected decoration leaves
    // the container as it was rather than half-wrapped.
    expect(container.resolve<string>('pricingService')).toBe('core');
  });

  it('refuses a module decorating a name a composition root registered', () => {
    // `commandBus`, `auditLogService`, `redis`: no module owns them, so an
    // ownership comparison that read "unowned" as "fair game" would leave the
    // highest-value targets in the platform undefended.
    const { ctx, container } = composedContext('promotions');
    registerValues(container, { commandBus: { run: () => 'audited' } });

    expect(() => ctx.di.decorate('commandBus', (inner) => inner)).toThrow(ForeignDecorationError);
  });

  it('holds for a context that tracks no ownership ledger', () => {
    // A hand-built context — every unit-test fixture in the tree — carries no
    // ownership ledger. If "no ledger" meant "no owner to compare", the rule
    // would be off by construction for exactly those contexts, and a green
    // suite would mean the guard was never looked at. The context answers the
    // question from its own registrations instead.
    const container = createRootContainer();
    registerValues(container, { auditLogService: { record: () => undefined } });
    const ctx = createModuleContext({
      module: { id: 'promotions', version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    expect(() => ctx.di.decorate('auditLogService', (inner) => inner)).toThrow(
      ForeignDecorationError,
    );
    // And the same context may still wrap what it registered itself, which is
    // what distinguishes this from refusing every decoration.
    ctx.di.register({ own: ctx.asValue('core') });
    ctx.di.decorate<string>('own', (inner) => `${inner}+own`);
    expect(container.resolve<string>('own')).toBe('core+own');
  });

  it("lets a deployment's overlay module decorate a core registration", () => {
    // The one legitimate cross-owner decoration, and it is not the same act.
    // A core module wrapping another core module's registration is a coupling
    // nothing declares; a deployment wrapping core is the sanctioned
    // per-deployment customisation seam (feature 072 replaced file shadowing
    // with it), and it is the deployment's own platform to customise.
    //
    // The exemption is structural, not a claim: `overlay` is set by the
    // generated composer from the root the module was discovered under
    // (`backend/src/apps/<deployment>/modules/`), so a core module has no way
    // to assert it and `overlay:check` fails on a hand-edited artefact.
    const container = createRootContainer();
    const ownership = createRegistrationOwnership();
    const core = contextsSharing(container, ownership, 'price_lists').ctx;
    core.di.register({ pricingService: core.asValue('core') });

    const client = contextsSharing(container, ownership, 'acme_pricing', { overlay: true }).ctx;
    client.di.decorate<string>('pricingService', (inner) => `acme:${inner}`);

    expect(container.resolve<string>('pricingService')).toBe('acme:core');
  });

  it("refuses a deployment's overlay module a guard seam, and lets it decorate any other name no module owns", () => {
    // The half of the exemption nothing asserted, and the load-bearing one
    // (D-156.4). The case above proves an overlay may wrap a *core module's*
    // registration, which is the act `ForeignDecorationError`'s doc argues
    // for. But `overlay` is a per-module boolean and the check is
    // name-unscoped, so the exemption also covers the root-registered set no
    // module claimed. D-156.11 recorded that as correct, and it still is for
    // every root-supplied name but four.
    //
    // 189 (D-296, narrowing D-156.4): the four guard seams — `commandBus`,
    // `auditLogService`, `eventBus`, `emFactory` — are the exception. Their wrap
    // was deprecated in 0.113.0 and is refused with `GuardSeamDecorationError`
    // since 0.114.0, before anything is recorded, so the container keeps the
    // root's own registration. Command middleware and command hooks are the
    // declared replacements (`guardSeamReplacementFor`).
    //
    // `redis` holds the other side: a deployment owns its instance and is not
    // the stranger this guard defends against, so its overlay may still wrap a
    // root-supplied name outside the four. A later reader widening the refusal
    // to every unowned name should meet a red test carrying the reason. It is
    // also the measurement behind D-156.4: because the flag reaches this set,
    // it can never be the vehicle for granting an installed *package*
    // decoration.
    const container = createRootContainer();
    const ownership = createRegistrationOwnership();
    registerValues(container, {
      commandBus: { run: (): string => 'audited' },
      redis: { get: (): string => 'cached' },
    });

    // The discrimination: an ordinary module is refused both names with the
    // foreign-owner error, so the overlay cases assert the exemption and its
    // narrowing rather than the guard being absent.
    const core = contextsSharing(container, ownership, 'promotions').ctx;
    expect(() => core.di.decorate('commandBus', (inner) => inner)).toThrow(ForeignDecorationError);
    expect(() => core.di.decorate('redis', (inner) => inner)).toThrow(ForeignDecorationError);

    const client = contextsSharing(container, ownership, 'acme_audit', { overlay: true }).ctx;
    let thrown: unknown;
    try {
      client.di.decorate<{ run: () => string }>('commandBus', (inner) => ({
        run: () => `acme:${inner.run()}`,
      }));
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(GuardSeamDecorationError);
    expect((thrown as GuardSeamDecorationError).registrationName).toBe('commandBus');
    expect((thrown as GuardSeamDecorationError).moduleId).toBe('acme_audit');
    expect((thrown as Error).message).toContain(guardSeamReplacementFor('commandBus'));
    // Left unwrapped: the refusal comes before the inner resolver is parked.
    expect(container.resolve<{ run: () => string }>('commandBus').run()).toBe('audited');

    client.di.decorate<{ get: () => string }>('redis', (inner) => ({
      get: () => `acme:${inner.get()}`,
    }));
    expect(container.resolve<{ get: () => string }>('redis').get()).toBe('acme:cached');
  });
});

/**
 * The door beside the guarded one (D-156.6).
 *
 * Refusing a module the right to **wrap** `auditLogService` while leaving it
 * free to **replace** it is not a boundary. `registerValues` claims no
 * ownership, and `claim` threw only when a *different module* already owned the
 * name — so any module could register `commandBus`, become its owner, and
 * thereafter decorate it legally, because `ForeignDecorationError` fires only
 * for a name someone else owns.
 *
 * The refused set is derived and nothing is written down (D-100, D-156.5): a
 * name the container already holds that no module claimed is a name a
 * composition root supplied. That is the same question `decorate` has always
 * asked, asked one act earlier.
 */
describe('ModuleContext — registration is owner-scoped (D-156.6)', () => {
  function contextOver(
    container: ReturnType<typeof createRootContainer>,
    ownership: ReturnType<typeof createRegistrationOwnership> | undefined,
    moduleId: string,
    extra: { overlay?: boolean } = {},
  ): ModuleContext {
    return createModuleContext({
      module: { id: moduleId, version: '1.0.0' },
      container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: () => {}, error: () => {} },
      ...(ownership === undefined ? {} : { ownership }),
      ...(extra.overlay === undefined ? {} : { overlay: extra.overlay }),
    });
  }

  it('refuses a module registering over a name a composition root supplies', () => {
    const container = createRootContainer();
    registerValues(container, { commandBus: { run: (): string => 'audited' } });
    const ctx = contextOver(container, createRegistrationOwnership(), 'promotions');

    let thrown: unknown;
    try {
      ctx.di.register({ commandBus: ctx.asValue({ run: (): string => 'mine' }) });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(ForeignRegistrationError);
    // The name and the module, for the same reason `ForeignDecorationError`
    // names three facts: an error missing one sends its reader to grep.
    expect((thrown as Error).message).toContain('promotions');
    expect((thrown as Error).message).toContain('commandBus');
    // And the seam it points at has to exist. D-29's rung 1 lists "Command Bus
    // handlers"; `CommandBus.run` takes command objects and has no registry, so
    // an author sent there finds nothing (D-156.11).
    expect((thrown as Error).message).not.toContain('Command Bus handler');
    expect((thrown as Error).message).toContain('ctx.subscribe');
    expect((thrown as Error).message).toContain('ctx.interceptors');
    expect((thrown as Error).message).toContain('providePort');

    // Refused before anything is written: the root's value still resolves.
    expect(container.resolve<{ run: () => string }>('commandBus').run()).toBe('audited');
  });

  it('refuses the same name through providePort — one claim, two doors', () => {
    // `providePort` claims ownership exactly as `register` does, so a guard on
    // one of them is the lock on the front door of a house with a side door.
    const container = createRootContainer();
    registerValues(container, { auditLogService: { record: (): void => undefined } });
    const ctx = contextOver(container, createRegistrationOwnership(), 'promotions');

    expect(() =>
      ctx.di.providePort('auditLogService', ctx.asValue({ record: (): void => undefined })),
    ).toThrow(ForeignRegistrationError);
  });

  it('lets a module register its own new name — the discrimination that matters', () => {
    const container = createRootContainer();
    registerValues(container, { commandBus: { run: (): string => 'audited' } });
    const ctx = contextOver(container, createRegistrationOwnership(), 'promotions');

    ctx.di.register({ promotionService: ctx.asValue('mine') });
    ctx.di.providePort('promotionCodePort', ctx.asValue('port'));

    expect(container.resolve<string>('promotionService')).toBe('mine');
    // And re-registering its own name stays legal: a module owns it already.
    ctx.di.register({ promotionService: ctx.asValue('mine-again') });
    expect(container.resolve<string>('promotionService')).toBe('mine-again');
  });

  it("still refuses a name another module owns, as DuplicateRegistrationError", () => {
    // The existing answer survives. Which error fires is not cosmetic: one
    // names two modules and tells the loser to decorate, the other names a root
    // that cannot be asked for anything and sends the author to a seam.
    const container = createRootContainer();
    const ownership = createRegistrationOwnership();
    const owner = contextOver(container, ownership, 'price_lists');
    owner.di.register({ pricingService: owner.asValue('core') });

    const intruder = contextOver(container, ownership, 'promotions');

    let thrown: unknown;
    try {
      intruder.di.register({ pricingService: intruder.asValue('mine') });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(DuplicateRegistrationError);
    expect(thrown).not.toBeInstanceOf(ForeignRegistrationError);
    expect(container.resolve<string>('pricingService')).toBe('core');
  });

  it('holds for a context that tracks no ownership ledger', () => {
    // Every hand-built fixture in the tree carries none. If "no ledger" read as
    // "no owner to compare", the guard would be off by construction for exactly
    // those contexts and a green suite would mean it was never looked at.
    const container = createRootContainer();
    registerValues(container, { redis: { quit: (): void => undefined } });
    const ctx = contextOver(container, undefined, 'promotions');

    expect(() => ctx.di.register({ redis: ctx.asValue('mine') })).toThrow(ForeignRegistrationError);
    // And the same context may still register what is its own.
    ctx.di.register({ own: ctx.asValue('core') });
    expect(container.resolve<string>('own')).toBe('core');
  });

  it('registers nothing at all when one name of a batch is refused', () => {
    // A refused registration leaves the container as it was, rather than
    // half-written — the property `decorate` already has.
    const container = createRootContainer();
    registerValues(container, { eventBus: 'host-bus' });
    const ctx = contextOver(container, createRegistrationOwnership(), 'promotions');

    expect(() =>
      ctx.di.register({
        promotionService: ctx.asValue('mine'),
        eventBus: ctx.asValue('mine-bus'),
      }),
    ).toThrow(ForeignRegistrationError);

    expect(container.hasRegistration('promotionService')).toBe(false);
    expect(container.resolve<string>('eventBus')).toBe('host-bus');
  });

  it("does not disturb an overlay module's own registrations", () => {
    // D-156 leaves the overlay decoration exemption standing deliberately — a
    // deployment owns its instance. This guard is about *registration*, and the
    // thing an overlay module actually does is register its own names.
    const container = createRootContainer();
    const ownership = createRegistrationOwnership();
    registerValues(container, { commandBus: { run: (): string => 'audited' } });
    const core = contextOver(container, ownership, 'price_lists');
    core.di.register({ pricingService: core.asValue('core') });

    const client = contextOver(container, ownership, 'acme_pricing', { overlay: true });
    client.di.register({ acmeContractPricing: client.asValue('acme') });
    expect(container.resolve<string>('acmeContractPricing')).toBe('acme');

    // Its sanctioned way to change core's behaviour is untouched.
    client.di.decorate<string>('pricingService', (inner) => `acme:${inner}`);
    expect(container.resolve<string>('pricingService')).toBe('acme:core');

    // Replacement is not decoration, and D-28 requires it to be the *more*
    // explicit act. It is refused for a deployment too: what a deployment has
    // is `decorate`, above.
    expect(() =>
      client.di.register({ commandBus: client.asValue({ run: (): string => 'acme' }) }),
    ).toThrow(ForeignRegistrationError);
  });

  it('closes the claim-then-decorate sequence, not just the single call', () => {
    // The whole hole, walked end to end: register `commandBus` to become its
    // owner, then decorate it legally because `ForeignDecorationError` fires
    // only for a name someone *else* owns. The first step now throws, and the
    // second still throws after it — so the sequence is closed at both ends
    // rather than the second step resting on the first having been refused.
    const container = createRootContainer();
    const ownership = createRegistrationOwnership();
    const ctx = contextOver(container, ownership, 'promotions');
    registerValues(container, { commandBus: { run: (): string => 'audited' } });

    expect(() => ctx.di.register({ commandBus: ctx.asValue({ run: () => 'mine' }) })).toThrow(
      ForeignRegistrationError,
    );
    expect(ownership.ownerOf('commandBus')).toBeUndefined();
    expect(() => ctx.di.decorate('commandBus', (inner) => inner)).toThrow(ForeignDecorationError);
    expect(container.resolve<{ run: () => string }>('commandBus').run()).toBe('audited');
  });
});

describe('ModuleContext — routes delegate to defineModuleRoutes', () => {
  it('serves the route while the module is present and 503s while it is absent', async () => {
    const { ctx, sink } = build();
    ctx.routes(async (app) => {
      app.get('/api/v1/admin/fixture-kernel/ping', async () => ({ ok: true }));
    });
    expect(sink.plugins).toHaveLength(1);

    const app = Fastify();
    registerErrorEnvelope(app);
    await sink.plugins[0]!(app);
    await app.ready();

    registryCache.__setEnabledForTesting([MODULE_ID]);
    const present = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/fixture-kernel/ping',
    });
    expect(present.statusCode).toBe(200);

    registryCache.__setEnabledForTesting([]);
    const absent = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/fixture-kernel/ping',
    });
    expect(absent.statusCode).toBe(503);
    expect(absent.headers['retry-after']).toBe('60');

    await app.close();
  });
});

/**
 * D-36b. The gate is the default and every ordinary surface goes through it;
 * the one exemption is a surface that *reports on the platform*, which cannot
 * be gated on a part of the platform without becoming circular. `_lifecycle`
 * already registers its presence projection outside the gate by hand
 * (`routes.admin.ts:102-107`); a module that owns a probe needs the same, and
 * has to state why.
 */
describe('ModuleContext — ungatedRoutes stays outside the gate', () => {
  it('serves the route whether or not the module is present', async () => {
    const { ctx, sink } = build();
    ctx.ungatedRoutes(
      'Liveness probe: an orchestrator restarts the container on a 503.',
      async (app) => {
        app.get('/api/v1/_fixture-health', async () => ({ ok: true }));
      },
    );
    expect(sink.plugins).toHaveLength(1);

    const app = Fastify();
    registerErrorEnvelope(app);
    await sink.plugins[0]!(app);
    await app.ready();

    registryCache.__setEnabledForTesting([MODULE_ID]);
    expect((await app.inject({ method: 'GET', url: '/api/v1/_fixture-health' })).statusCode).toBe(
      200,
    );

    registryCache.__setEnabledForTesting([]);
    const absent = await app.inject({ method: 'GET', url: '/api/v1/_fixture-health' });
    expect(absent.statusCode).toBe(200);
    expect(absent.headers['retry-after']).toBeUndefined();

    await app.close();
  });

  it('refuses an exemption that states no reason', () => {
    const { ctx } = build();
    expect(() => ctx.ungatedRoutes('  ', () => {})).toThrow(/fixture_kernel_module/);
  });
});

describe('ModuleContext — worker delegates to defineModuleWorker', () => {
  it('returns the same instance and pauses it when the module is absent', () => {
    const { ctx, sink } = build();
    const pause = vi.fn(async () => {});
    const worker = {
      name: 'fixture-queue',
      pause,
      resume: vi.fn(async () => {}),
      isPaused: vi.fn(() => false),
      processFn: async () => undefined,
      on: vi.fn(),
    } as unknown as Worker;

    registryCache.__setEnabledForTesting([]);
    const returned = ctx.worker(worker);

    expect(returned).toBe(worker);
    expect(sink.workers).toEqual([worker]);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('leaves the worker running when the module is present', () => {
    const { ctx } = build();
    const pause = vi.fn(async () => {});
    const worker = {
      name: 'fixture-queue',
      pause,
      resume: vi.fn(async () => {}),
      isPaused: vi.fn(() => false),
      processFn: async () => undefined,
      on: vi.fn(),
    } as unknown as Worker;

    registryCache.__setEnabledForTesting([MODULE_ID]);
    ctx.worker(worker);

    expect(pause).not.toHaveBeenCalled();
  });
});

describe('ModuleContext — subscribe delegates to subscribeForModule', () => {
  it('delivers while the module is present and drops while it is absent', async () => {
    const { ctx, bus } = build();
    const handler = vi.fn();
    ctx.subscribe('fixture.happened', handler);

    registryCache.__setEnabledForTesting([MODULE_ID]);
    bus.emit('fixture.happened', { eventId: '1', occurredAt: 'now' });
    await Promise.resolve();
    expect(handler).toHaveBeenCalledTimes(1);

    registryCache.__setEnabledForTesting([]);
    bus.emit('fixture.happened', { eventId: '2', occurredAt: 'now' });
    await Promise.resolve();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('ModuleContext.commandMiddleware (189 T015, FR-002)', () => {
  const quiet = { info: () => {}, warn: () => {}, error: () => {} };
  function context(registry?: CommandMiddlewareRegistry): ModuleContext {
    return createModuleContext({
      module: { id: 'acme_hold', version: '1.0.0' },
      container: createRootContainer(),
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: quiet,
      ...(registry ? { commandMiddlewareRegistry: registry } : {}),
    });
  }

  it("stamps the registering module's id, never one the entry names", () => {
    const registry = new CommandMiddlewareRegistry({ log: quiet });
    context(registry).commandMiddleware([
      { id: 'hold', phase: 'admit', admit: () => undefined, moduleId: 'someone_else' } as never,
    ]);
    registry.seal({
      declarations: [{ moduleId: 'acme_hold', id: 'hold', phase: 'admit', actions: '*' }],
      moduleDependencies: {},
      origins: { acme_hold: 'deployment' },
    });
    expect(registry.plan().map((entry) => `${entry.moduleId}#${entry.id}`)).toEqual(['acme_hold#hold']);
  });

  it('refuses a registration once the registry is sealed', () => {
    const registry = new CommandMiddlewareRegistry({ log: quiet });
    registry.seal({ declarations: [], moduleDependencies: {}, origins: {} });
    expect(() => context(registry).commandMiddleware([{ id: 'hold', phase: 'observe', observe: () => undefined }])).toThrow(
      /sealed[\s\S]*acme_hold/,
    );
  });

  it('refuses outright in a composition that mounts no registry', () => {
    expect(() => context().commandMiddleware([{ id: 'hold', phase: 'observe', observe: () => undefined }])).toThrow(
      /acme_hold[\s\S]*command-middleware registry/,
    );
  });
});

/**
 * 189 T070, flipped by T080 (FR-052, FR-053) — the refusal at the context, where `decorate`
 * applies at once.
 *
 * D-296 narrows D-156.4 for the four guard seams only: since 0.114.0 an overlay's wrap of one is
 * refused with `GuardSeamDecorationError` before anything is recorded, naming the
 * `guardSeamReplacementFor` text, and the container keeps the root's registration. A wrap of any
 * other root-supplied name, or of a module's registration, is unchanged and silent.
 */
describe('ModuleContext — an overlay may not decorate a guard seam (189 T080)', () => {
  function overlayContext(options: {
    container: ReturnType<typeof createRootContainer>;
    ownership: ReturnType<typeof createRegistrationOwnership>;
    decorations: ReturnType<typeof createDecorationLedger>;
    moduleId: string;
    overlay?: boolean;
    installedPackageModuleIds?: ReadonlySet<string>;
    warn?: (fields: unknown, msg?: string) => void;
  }): ModuleContext {
    return createModuleContext({
      module: { id: options.moduleId, version: '1.0.0' },
      container: options.container,
      eventBus: new EventBus(),
      sink: createModuleRegistrationSink(),
      log: { info: () => {}, warn: options.warn ?? (() => {}), error: () => {} },
      ownership: options.ownership,
      decorations: options.decorations,
      ...(options.installedPackageModuleIds === undefined
        ? {}
        : { installedPackageModuleIds: options.installedPackageModuleIds }),
      ...(options.overlay === undefined ? {} : { overlay: options.overlay }),
    });
  }

  function fixture(): {
    container: ReturnType<typeof createRootContainer>;
    ownership: ReturnType<typeof createRegistrationOwnership>;
    decorations: ReturnType<typeof createDecorationLedger>;
  } {
    const container = createRootContainer();
    registerValues(container, {
      commandBus: 'bus',
      auditLogService: 'audit',
      eventBus: 'events',
      emFactory: 'em',
      redis: 'redis',
    });
    return { container, ownership: createRegistrationOwnership(), decorations: createDecorationLedger() };
  }

  it.each(GUARD_SEAM_REGISTRATIONS)(
    'refuses an overlay wrap of %s, naming the replacement and leaving the container unwrapped',
    (name) => {
      const shared = fixture();
      const warn = vi.fn();
      const client = overlayContext({ ...shared, moduleId: 'acme_audit', overlay: true, warn });

      let thrown: unknown;
      try {
        client.di.decorate<string>(name, (inner) => `acme:${inner}`);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(GuardSeamDecorationError);
      expect(thrown).toMatchObject({ registrationName: name, moduleId: 'acme_audit' });
      const message = (thrown as Error).message;
      expect(message).toContain("overlay module 'acme_audit' cannot decorate");
      expect(message).toContain(`'${name}'`);
      expect(message).toContain('D-296');
      expect(message).toContain(guardSeamReplacementFor(name));
      expect(message).toContain('docs/docs/architecture/customisation-ladder.md');
      // Thrown before anything is recorded or registered: no ledger entry, no
      // parked inner resolver, the root's own value, and no deprecation warning.
      expect(shared.decorations.entries).toEqual([]);
      expect(shared.container.resolve<string>(name)).toBe(
        { commandBus: 'bus', auditLogService: 'audit', eventBus: 'events', emFactory: 'em' }[name],
      );
      expect(Object.keys(shared.container.registrations).some((key) => key.includes('$undecorated$'))).toBe(
        false,
      );
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('keeps an overlay wrap of `redis` silent and unflagged', () => {
    const shared = fixture();
    const warn = vi.fn();
    overlayContext({ ...shared, moduleId: 'acme_cache', overlay: true, warn }).di.decorate<string>(
      'redis',
      (inner) => `acme:${inner}`,
    );

    expect(shared.container.resolve<string>('redis')).toBe('acme:redis');
    expect(warn).not.toHaveBeenCalled();
    expect('deprecated' in (shared.decorations.entries[0] as object)).toBe(false);
  });

  it("keeps an overlay wrap of a workspace module's or another overlay's registration silent", () => {
    const shared = fixture();
    const warn = vi.fn();
    const core = overlayContext({ ...shared, moduleId: 'price_lists' });
    core.di.register({ pricingService: core.asValue('core') });
    const sibling = overlayContext({ ...shared, moduleId: 'acme_base', overlay: true });
    sibling.di.register({ acmeLabel: sibling.asValue('acme') });

    const client = overlayContext({ ...shared, moduleId: 'acme_pricing', overlay: true, warn });
    client.di.decorate<string>('pricingService', (inner) => `acme:${inner}`);
    client.di.decorate<string>('acmeLabel', (inner) => `acme:${inner}`);

    expect(shared.container.resolve<string>('pricingService')).toBe('acme:core');
    expect(shared.container.resolve<string>('acmeLabel')).toBe('acme:acme');
    expect(warn).not.toHaveBeenCalled();
  });

  it('still refuses a core module a guard seam, warning nothing', () => {
    const shared = fixture();
    const warn = vi.fn();
    const core = overlayContext({ ...shared, moduleId: 'promotions', warn });

    expect(() => core.di.decorate('commandBus', (inner) => inner)).toThrow(ForeignDecorationError);
    expect(warn).not.toHaveBeenCalled();
    expect(shared.decorations.entries).toEqual([]);
  });

  it("still refuses an installed package's registration first", () => {
    const shared = fixture();
    const warn = vi.fn();
    const pkg = overlayContext({ ...shared, moduleId: 'crm' });
    pkg.di.register({ greeter: pkg.asValue('package') });
    const client = overlayContext({
      ...shared,
      moduleId: 'acme_overlay',
      overlay: true,
      installedPackageModuleIds: new Set(['crm']),
      warn,
    });

    expect(() => client.di.decorate('greeter', (inner) => inner)).toThrow(/crm/);
    expect(warn).not.toHaveBeenCalled();
  });
});

/**
 * `specs/188-policy-points/` T068 (FR-025, 189 `contracts/module-origin.md`
 * §5): a policy grant is a permission for one point and nothing else. A
 * package granted for a point still cannot decorate, still cannot contribute
 * an `admit` middleware, and its `observe` middleware still runs with origin
 * `package`, which is what the bus redacts on.
 */
describe('a policy grant raises nothing else (188 T068, FR-025)', () => {
  const POINT = definePolicyPoint({
    id: 'widgets.vote',
    combiner: 'commutative',
    input: z.object({}),
    verdict: z.object({ ok: z.boolean() }),
    decision: z.boolean(),
    combine: (outcomes) => outcomes.every((o) => o.verdict.ok),
    defaultReasonCodes: [],
  });
  const REASON = 'Lets the vendor package take part in the widget vote for this test.';
  const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };

  function composeWithGrant(packageBody: (ctx: ModuleContext) => void, middleware?: CommandMiddlewareRegistry) {
    return composeModules(
      [
        {
          id: 'widgets',
          version: '1.0.0',
          registerModule: (ctx) => {
            ctx.di.register({ greeter: ctx.asValue('core') });
            ctx.policyPoint(POINT, { default: () => ({ ok: true }) });
          },
        },
        {
          id: 'vendor_pkg',
          version: '1.0.0',
          installedPackage: true,
          origin: 'package',
          installedPackageName: '@vendor/pkg',
          registerModule: (ctx) => {
            ctx.policyParticipants([{ id: 'vote', point: POINT, decide: () => ({ ok: true }) }]);
            packageBody(ctx);
          },
        },
      ],
      {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: silent,
        policyRegistry: new PolicyRegistry(),
        policies: {
          policyPoints: [{ moduleId: 'widgets', ...toPolicyPointDeclaration(POINT) }],
          policyContributions: [{ moduleId: 'vendor_pkg', point: POINT.id, id: 'vote', reasonCodes: [], reason: REASON }],
          moduleDependencies: { vendor_pkg: ['widgets'] },
          policyParticipantGrants: { [POINT.id]: [{ moduleId: 'vendor_pkg', packageName: '@vendor/pkg', reason: REASON }] },
        },
        ...(middleware === undefined
          ? {}
          : {
              commandMiddlewareRegistry: middleware,
              commandMiddleware: {
                declarations: [
                  { moduleId: 'vendor_pkg', id: 'gate', phase: 'admit' as const, actions: '*' as const },
                ],
                moduleDependencies: {},
              },
            }),
      },
    );
  }

  it('composes a granted package, which still cannot decorate a core registration', () => {
    expect(() => composeWithGrant((ctx) => ctx.di.decorate('greeter', (inner) => inner))).toThrow(ForeignDecorationError);
    expect(() => composeWithGrant(() => undefined)).not.toThrow();
  });

  it('still refuses a granted package an admit middleware, and keeps its middleware origin package', () => {
    expect(() =>
      composeWithGrant(
        (ctx) => ctx.commandMiddleware([{ id: 'gate', phase: 'admit', admit: () => undefined }]),
        new CommandMiddlewareRegistry(),
      ),
    ).toThrow(CommandMiddlewareOriginError);

    const observe = new CommandMiddlewareRegistry();
    composeModules(
      [
        { id: 'widgets', version: '1.0.0', registerModule: (ctx) => ctx.policyPoint(POINT, { default: () => ({ ok: true }) }) },
        {
          id: 'vendor_pkg',
          version: '1.0.0',
          installedPackage: true,
          origin: 'package',
          installedPackageName: '@vendor/pkg',
          registerModule: (ctx) => {
            ctx.policyParticipants([{ id: 'vote', point: POINT, decide: () => ({ ok: true }) }]);
            ctx.commandMiddleware([{ id: 'watch', phase: 'observe', observe: () => undefined }]);
          },
        },
      ],
      {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: silent,
        policyRegistry: new PolicyRegistry(),
        policies: {
          policyPoints: [{ moduleId: 'widgets', ...toPolicyPointDeclaration(POINT) }],
          policyContributions: [{ moduleId: 'vendor_pkg', point: POINT.id, id: 'vote', reasonCodes: [], reason: REASON }],
          moduleDependencies: {},
          policyParticipantGrants: { [POINT.id]: [{ moduleId: 'vendor_pkg', packageName: '@vendor/pkg', reason: REASON }] },
        },
        commandMiddlewareRegistry: observe,
        commandMiddleware: {
          declarations: [{ moduleId: 'vendor_pkg', id: 'watch', phase: 'observe', actions: '*' }],
          moduleDependencies: {},
        },
      },
    );
    expect(observe.plan().map((entry) => [entry.moduleId, entry.origin])).toEqual([['vendor_pkg', 'package']]);
  });
});
