/**
 * `./module` — compose **one** module over supplied values, with no server and
 * no database (issue #1072).
 *
 * A module package's own unit test often needs the module's composition and
 * nothing else: resolve a name the module registered over ports the test
 * fakes, or drive a subscription through the bus the module subscribed to.
 * `./server`'s `composeTestServer` boots a whole platform, which is the wrong
 * size for that, so these tests built the composition by hand out of
 * `@endora-commerce/platform/composition` — a host-internal subpath no module
 * may name, which `check:platform-surface` ledgered as the `TEST_KIT_GAP`.
 *
 * This is the published spelling of that composition. It deliberately does not
 * re-export the platform primitives it is built from (`createRootContainer`,
 * `registerValues`, `createModuleContext`, `createModuleRegistrationSink`,
 * `registryCache`): those are `./composition`'s, and re-exporting them would
 * freeze that subpath's internals as this package's published API. What the
 * caller gets is the result — the container, the context, the collected
 * registrations, the bus, a presence switch — behind types this file owns.
 *
 * A module whose subject is which tenant scope a request runs in mounts the
 * platform's real per-request scope hook on its own Fastify app and maps each
 * actor to a context the way a composition root does. `installRequestScope`,
 * `tenantFor` and `systemTenant` are the published spelling of that, as thin
 * wrappers over `registerRequestScopeHook`, `resolveTenantContext` and
 * `systemTenantContext` — the same no-re-export rule applies to those three.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type { TenantContext } from '@endora-commerce/platform/tenancy';
import {
  BuyerSelfServiceCallGrantRegistry,
  BuyerSelfServiceGrantRegistry,
  ErasureGrantRegistry,
  ErasurePassRegistry,
  FormRegistry,
  containerPermissionChecker,
  createModuleContext,
  createModuleRegistrationSink,
  createRootContainer,
  registerRequestScopeHook,
  registerValues,
  registryCache as platformRegistryCache,
  resolveTenantContext,
  systemTenantContext,
  type KernelContainer,
  type ModuleRegistrationSink,
} from '@endora-commerce/platform/composition';

/** The module under test: its manifest id and its `registerModule`. */
export interface ModuleUnderTest {
  /** The manifest id the module is composed under. */
  readonly id: string;
  /** The manifest version; `1.0.0` when the test has no reason to name one. */
  readonly version?: string;
  /** The module's own composition function — `registerModule` from its `./backend`. */
  readonly registerModule: (ctx: ModuleContext) => void;
  /**
   * The module's manifest `buyerSelfServiceActions`
   * (`specs/189-command-middleware/` D-296.14). A module asks for their grants
   * with `ctx.buyerSelfServiceGrant` while it registers, judged at the call, so
   * a module that asks passes its manifest's list. Absent, none.
   */
  readonly buyerSelfServiceActions?: readonly string[];
}

export interface ComposeModuleForTestOptions {
  readonly module: ModuleUnderTest;
  /**
   * Root registrations the module resolves — the ports and kernel services the
   * test fakes, keyed by registration name. Registered before the module runs.
   * `eventBus` is registered as the handle's bus unless this supplies one.
   */
  readonly values?: Readonly<Record<string, unknown>>;
  /**
   * The form registry the module's `ctx.fieldSets` and `ctx.fieldFormats`
   * register into (`specs/193-admin-form-extensions/` D-300.30). Absent, a
   * fresh one, left **unsealed**: sealing judges the whole composition, which
   * one module is not. A test that wants the field-rule check seals it itself.
   */
  readonly formRegistry?: FormRegistry;
  /**
   * The erasure-grant registry the module's `ctx.erasureGrant` asks
   * (`specs/189-command-middleware/` D-296.12). Absent, a fresh one, left
   * **unsealed** for the form registry's reason: the grants it hands out are
   * judged by a seal of the whole composition, and bind on no bus until then.
   */
  readonly erasureGrantRegistry?: ErasureGrantRegistry;
  /**
   * The buyer-self-service grant registry the module's
   * `ctx.buyerSelfServiceGrant` asks (`specs/189-command-middleware/`
   * D-296.14), already sealed. Absent, a fresh one sealed from
   * `module.buyerSelfServiceActions`, each owned by this module — the actions
   * are the manifest's, known before registration, so the ask is judged at
   * the call as in a composed root.
   */
  readonly buyerSelfServiceGrantRegistry?: BuyerSelfServiceGrantRegistry;
  /**
   * The buyer-self-service call grant registry the module's
   * `ctx.buyerSelfServiceCallGrant` and `ctx.buyerSelfServiceCallCheck` ask
   * (`specs/189-command-middleware/` D-296.15), already sealed — from
   * `sealedBuyerSelfServiceCallGrants` on `@endora-commerce/test-kit/command-hooks`.
   * A module that lists `buyerSelfServiceCalls` needs one: the owner of a call
   * is another module, which this helper does not compose. Absent, a fresh one
   * sealed from `module.buyerSelfServiceActions` and no calls, so an owner's
   * check composes and a caller's ask refuses.
   */
  readonly buyerSelfServiceCallGrantRegistry?: BuyerSelfServiceCallGrantRegistry;
}

/**
 * Which modules the platform reads as present, for a test.
 *
 * The module's subscriptions, ports and routes are gated on presence exactly as
 * in a composed platform (Constitution XVII), so a test that drives one sets it
 * here — `setEnabled([id])` for on, `setEnabled([])` for off.
 */
export interface TestModulePresence {
  /** Seed the enabled set: every id listed is installed and active, every other id absent. */
  setEnabled(ids: readonly string[]): void;
  /** Seed every id listed as installed and switched off by the operator, and nothing else as present. */
  setSwitchedOff(ids: readonly string[]): void;
  /** Whether `id` is in the enabled set the last `setEnabled` seeded. */
  isEnabled(id: string): boolean;
}

/** What {@link composeModuleForTest} composed. */
export interface ComposedModule {
  /** The root container, holding the supplied values and the module's registrations. */
  readonly container: KernelContainer;
  /** The context the module's `registerModule` ran against. */
  readonly context: ModuleContext;
  /** What the module contributed beyond the container: plugins, workers, subscriptions, boot hooks. */
  readonly registrations: ModuleRegistrationSink;
  /** The bus the module subscribed to; emit here to drive a subscription. */
  readonly eventBus: EventBus;
  /** The presence switch the module is gated on. */
  readonly registryCache: TestModulePresence;
  /** The form registry the module registered its field sets and formats into, unsealed unless the test sealed it. */
  readonly formRegistry: FormRegistry;
  /** The erasure-grant registry the module asked, unsealed unless the test sealed it. */
  readonly erasureGrantRegistry: ErasureGrantRegistry;
  /** The module's erasure passes (issue #3915); `runWhileOff()` is what the platform does daily for a module that is off. */
  readonly erasurePassRegistry: ErasurePassRegistry;
  /** The sealed buyer-self-service grant registry the module asked; hand it to a bus as `buyerSelfServiceGrants`. */
  readonly buyerSelfServiceGrantRegistry: BuyerSelfServiceGrantRegistry;
  /** The sealed buyer-self-service call grant registry the module asked. */
  readonly buyerSelfServiceCallGrantRegistry: BuyerSelfServiceCallGrantRegistry;
  /**
   * Release what the composition holds: the module's subscriptions are
   * unsubscribed and, when this handle seeded presence, nothing is left
   * enabled — the state the next test's `setEnabled` starts from.
   */
  dispose(): void;
}

const SILENT_LOG = { info: () => {}, warn: () => {}, error: () => {} };

/**
 * Compose one module the way a composition root does — a root container, the
 * supplied values registered on it, the module's `registerModule` run against a
 * fresh context and registration sink — and nothing more.
 */
export function composeModuleForTest(options: ComposeModuleForTestOptions): ComposedModule {
  const { module, values = {} } = options;
  // Both real roots mount one too, so a module that asks for an erasure grant composes here.
  const erasureGrantRegistry = options.erasureGrantRegistry ?? new ErasureGrantRegistry();
  // And the buyer-self-service one, sealed before the module registers, as `composeModules` seals it.
  const buyerSelfServiceGrantRegistry = options.buyerSelfServiceGrantRegistry ?? new BuyerSelfServiceGrantRegistry();
  if (!buyerSelfServiceGrantRegistry.isSealed) {
    buyerSelfServiceGrantRegistry.seal((module.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: module.id, action })));
  }
  // And the call grants, in the same step (189 D-296.15).
  const buyerSelfServiceCallGrantRegistry = options.buyerSelfServiceCallGrantRegistry ?? new BuyerSelfServiceCallGrantRegistry();
  if (!buyerSelfServiceCallGrantRegistry.isSealed) {
    buyerSelfServiceCallGrantRegistry.seal({
      calls: [],
      owners: (module.buyerSelfServiceActions ?? []).map((action) => ({ moduleId: module.id, action })),
    });
  }
  const eventBus = new EventBus();
  const container = createRootContainer();
  // Both real roots mount one, so a module that registers its field set's
  // writers composes here as it does there (D-300.30).
  const formRegistry = options.formRegistry ?? new FormRegistry({ permissionChecker: containerPermissionChecker(container) });
  registerValues(container, { eventBus, ...values });
  const erasurePassRegistry = new ErasurePassRegistry({ container });
  const registrations = createModuleRegistrationSink();
  const context = createModuleContext({
    module: { id: module.id, version: module.version ?? '1.0.0' },
    container,
    eventBus,
    sink: registrations,
    log: SILENT_LOG,
    formRegistry,
    erasureGrantRegistry,
    erasurePassRegistry,
    buyerSelfServiceGrantRegistry,
    buyerSelfServiceCallGrantRegistry,
  });
  module.registerModule(context);

  let seeded = false;
  let enabled = new Set<string>();
  const presence: TestModulePresence = {
    setEnabled(ids) {
      seeded = true;
      enabled = new Set(ids);
      platformRegistryCache.__setEnabledForTesting([...ids]);
    },
    setSwitchedOff(ids) {
      seeded = true;
      enabled = new Set();
      platformRegistryCache.__setEnabledForTesting([...ids], { deactivated: ids });
    },
    isEnabled(id) {
      return enabled.has(id);
    },
  };

  return {
    container,
    context,
    registrations,
    eventBus,
    registryCache: presence,
    formRegistry,
    erasureGrantRegistry,
    erasurePassRegistry,
    buyerSelfServiceGrantRegistry,
    buyerSelfServiceCallGrantRegistry,
    dispose() {
      for (const unsubscribe of registrations.unsubscribes.splice(0)) unsubscribe();
      if (seeded) presence.setEnabled([]);
    },
  };
}

/**
 * The actor a tenant context is derived from — a customer, an admin or an API
 * key, already authenticated. This is the platform derivation's own input
 * shape, named here rather than restated, so the two cannot drift. There is no
 * anonymous kind: anonymous traffic runs in {@link systemTenant}.
 */
export type TestTenantActor = Parameters<typeof resolveTenantContext>[0];

/** An admin's reach — `allowAll`, or the organizations the admin is assigned. */
export type TestAdminScope = NonNullable<Parameters<typeof resolveTenantContext>[1]>;

/**
 * The tenant context the platform derives for `actor` — and, for an admin, for
 * the reach `adminScope` describes. The same pure derivation the platform's
 * actor → context mapping runs per request (Constitution XI).
 */
export function tenantFor(actor: TestTenantActor, adminScope?: TestAdminScope): TenantContext {
  return resolveTenantContext(actor, adminScope);
}

/**
 * The system context: platform-internal work, and the scope a mapping gives a
 * request with no authenticated actor. `reason` is carried on the context, as
 * a composed platform carries it; a test with no reason to name gets `test`.
 */
export function systemTenant(reason = 'test'): TenantContext {
  return systemTenantContext(reason);
}

export interface InstallRequestScopeOptions {
  /**
   * Map the request's already-authenticated actor to its tenant context — run
   * per request, and again when a route gate settles which actor the request
   * runs as. A rejection fails the request rather than running it unscoped.
   */
  readonly buildTenantContext: (request: FastifyRequest) => Promise<TenantContext>;
}

/**
 * Mount the platform's real per-request scope hook on `app`: every request's
 * handler runs inside the context `buildTenantContext` derives for it, exactly
 * as in a composed platform. Register it after whatever authenticates the
 * request and before the routes.
 */
export async function installRequestScope(
  app: FastifyInstance,
  options: InstallRequestScopeOptions,
): Promise<void> {
  await registerRequestScopeHook(app, { buildTenantContext: options.buildTenantContext });
}
