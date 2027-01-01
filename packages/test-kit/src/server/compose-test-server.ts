/**
 * `composeTestServer` — the host-shaped half of `setupBackendServer`, lifted
 * (feature 109, T023).
 *
 * ## What "host-shaped" means, precisely
 *
 * Everything in the harness's composition that is true of **any** Endora
 * platform and mentions no module: open the ORM, build the container, register
 * the ORM-derived names, construct the audit writer, the event bus, the command
 * bus and the two Redis clients, prime the registry cache from the manifests,
 * compose the settings and sales-channel kernels, run `composeModules` once,
 * open the contribution window once, install the request-scope hook, run the
 * boot phase once, build the server, and take all of it down again.
 *
 * Everything else — which modules, which schema, which fixtures, which actor a
 * request carries — is the caller's, and reaches this function either as
 * {@link PlatformComposition} or as one of the hooks below. The hooks are at
 * the four points the boot order makes load-bearing (D-45) and nowhere else:
 * before the modules register, in the contribution window, before the boot
 * phase, and after the server is ready. A fifth hook would be a fifth place for
 * two composition roots to drift.
 *
 * ## The one ordering rule, and why it is a shape rather than a comment
 *
 * `composeModules` runs once and `runBootHooks` runs once, immediately before
 * the app is built, so a boot hook may resolve anything. A contribution over a
 * name a module defaults goes in the single slot between them — earlier and the
 * module's own registration overwrites it, later and a boot hook has already
 * read the default. That slot is {@link ComposeTestServerOptions.contribute},
 * and both edges are enforced by the platform rather than remembered: the early
 * one because `ComposedModules` does not exist until every module has
 * registered, the late one because `contribute` throws once `runBootHooks` has
 * started.
 *
 * ## What it refuses, and with whose words
 *
 * A composition whose `modules` lacks a module declaring
 * `activation.nonDeactivatable` is refused by `composeModules`, before the
 * first module registers, with `RequiredModuleAbsentError` — naming the module,
 * the sentence its own manifest gives and the remedy. This function adds no
 * second check and catches nothing on that path (R2.4): a stranger composing an
 * incomplete set has to get the platform's answer, because the kit's would be a
 * paraphrase that goes stale.
 *
 * What it *does* do on that path is give back the two connections and the ORM
 * it had already opened. That is not a swallow — the refusal is re-thrown
 * unchanged, and unconditionally — it is the difference between a test that
 * reports one refusal and a run that reports it once and then dies of a
 * connection leak.
 */

import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import type { DeploymentDivergenceDeclaration, FormLayoutOverrideSource } from '@endora-commerce/contracts';

import {
  ApiInterceptorRegistry,
  AuditLogService,
  CommandHookRegistry,
  RecordMergeRegistry,
  CommandMiddlewareRegistry,
  ErasureGrantRegistry,
  erasurePassDeclarationsFrom,
  BuyerSelfServiceGrantRegistry,
  createEntityExtensionReads,
  EntityExtensionLoaderRegistry,
  containerPermissionChecker,
  entityExtensionDeclarationsFrom,
  entityExtensionPermissionsFrom,
  FormRegistry,
  formDeclarationsFrom,
  PolicyRegistry,
  policyContributionsFrom,
  policyPointsFrom,
  commandMiddlewareFrom,
  createCommandOutboxWake,
  createRecordMergeRuntime,
  mergeDeclarationsFrom,
  AuditRedactionService,
  activationDeclarationsFrom,
  capabilityRegistryFrom,
  buildServer,
  composeModules,
  composeSalesChannelsKernel,
  composeSettingsKernel,
  createCursorSeal,
  createRegistrationOwnership,
  createRootContainer,
  forkScopedEm,
  healthRoutePlugin,
  hookableActionsFrom,
  buyerSelfServiceActionsFrom,
  keepNetworkDetailsObjectTypesFrom,
  buyerSelfServiceCallsFrom,
  moduleDependencyClosureFrom,
  platformLogger,
  registerOrm,
  registerRequestScopeHook,
  registerValues,
  registryCache,
  requiredModulesFrom,
  systemTenantContext,
  type KernelContainer,
  type ModulePlugin,
  type SalesChannelsKernel,
  type SettingsKernel,
} from '@endora-commerce/platform/composition';
import { CommandBus } from '@endora-commerce/platform/commands';
import {
  activeEntityExtensionContext,
  activeSchemaExtensionContext,
  createSchemaExtensionReads,
  recordedSchemaExtensions,
  schemaExtensionContextRecorded,
  verifyEntityExtensions,
  verifySchemaExtensions,
} from '@endora-commerce/platform/db';
import { EventBus } from '@endora-commerce/platform/events';
import { columnsOfComposedModules } from './composed-column-extensions.js';
import { effectiveState, parseEncryptionKeyList } from '@endora-commerce/platform/kernel';
import type { TenantContext } from '@endora-commerce/platform/tenancy';

import { mergeTestSupportRegistrations } from '../support/index.js';
import type { PlatformComposition } from './composition.js';

/**
 * `buildServer`'s own options, named through its signature.
 *
 * `BuildServerOptions` is on no barrel and this feature widens none (R3.1), so
 * the type is taken from the function that *is* published rather than by
 * publishing a second symbol to spell it. It stays correct by construction: a
 * field added to `buildServer` is a field here in the same compile.
 */
type BuildServerOptions = Parameters<typeof buildServer>[0];

/**
 * `ComposeModules`' return, named through its signature, for the same reason.
 */
type ComposedModules = ReturnType<typeof composeModules>;

/**
 * A subscriber-shaped object that subscribes to nothing.
 *
 * Every composition *asks* for a subscriber, because a module that arms an
 * invalidation channel from `onBoot` resolves one. Production hands it the real
 * client; a test gets this unless it opted into pub/sub, because a live
 * subscription per composition is a leak measured in hundreds of megabytes
 * across a suite — and because a module that never receives an invalidation
 * still behaves correctly, it just falls back to the cache's TTL.
 */
function inertRedisSubscriber(): Redis {
  const inert = {
    subscribe: async () => 0,
    on: () => inert,
    removeAllListeners: () => inert,
    unsubscribe: async () => 0,
    disconnect: () => undefined,
  };
  return inert as unknown as Redis;
}

/** What every hook is handed before the modules have registered. */
export interface TestPlatformContext {
  readonly orm: MikroORM;
  /** A fresh tenant-filtered fork per call — the seam production forks through. */
  readonly em: () => EntityManager;
  readonly container: KernelContainer;
  readonly eventBus: EventBus;
  readonly commandBus: CommandBus;
  readonly auditLogService: AuditLogService;
  readonly apiInterceptors: ApiInterceptorRegistry;
  readonly redis: Redis;
  readonly redisSubscriber: Redis;
  readonly settings: SettingsKernel;
  readonly salesChannels: SalesChannelsKernel;
}

/** What every hook is handed once the modules have registered. */
export interface ComposedPlatformContext extends TestPlatformContext {
  readonly composed: ComposedModules;
}

export interface ComposeTestServerOptions {
  /** The four things only the caller knows. */
  readonly composition: PlatformComposition;
  /**
   * Host values **no module defaults** — a deployment flag, a base URL, a
   * substitute transport. Registered before the modules do, where a value comes
   * into existence, because there is nothing to overwrite and therefore no
   * contribution window (AGENTS.md § Composition item 8).
   *
   * The kit registers the platform's own here too: `redis`, `redisSubscriber`,
   * `eventBus`, `commandBus`, `auditLogService`, `apiInterceptors`,
   * `resolvedModuleRegistry` and `processRunsWorkers` (`false`). A caller's entry of the same name wins, and that
   * is deliberate — the alternative is a caller with no way to substitute a
   * connection.
   */
  readonly values?: Readonly<Record<string, unknown>>;
  /**
   * Truncate, seed, reconcile — whatever this caller's schema needs before the
   * modules register.
   *
   * It runs after the ORM is open and the caches are the caller's to drop, and
   * before `composeModules`, because a module's registration may not observe a
   * half-seeded database.
   */
  readonly prepareDatabase?: (ctx: TestPlatformContext) => Promise<void>;
  /**
   * The contribution window (D-45, issue #52) — the one slot where a value a
   * module defaults may be overwritten.
   */
  readonly contribute?: (ctx: ComposedPlatformContext) => void | Promise<void>;
  /**
   * Route plugins mounted after every module's own, after the modules' root
   * plugins, and **before** the request-scope hook.
   *
   * This is where a harness's synthetic authentication goes: it registers after
   * the platform's own auth plugin so its `onRequest` hook runs second and the
   * synthetic actor wins, through the same decorator — and before the scope
   * hook, which builds its {@link TenantContext} out of the actor that hook
   * resolved.
   */
  readonly plugins?: readonly ModulePlugin[];
  /**
   * Route plugins mounted **after** the request-scope hook.
   *
   * The scope sits in the middle of the chain rather than at its end, so there
   * are two sides to it and a caller needs both. Production's own root has the
   * same shape: `authModulePlugin`, `tenantContextModulePlugin`, then
   * `salesChannels.plugin` — and the sales-channel resolver is exactly why the
   * second slot exists, because it writes the resolved channel into the open
   * request scope and refuses when there is none.
   *
   * Both arrays are read after the contribution window closes, so a caller may
   * push into either from inside `contribute`, where the value a plugin needs
   * finally exists.
   */
  readonly scopedPlugins?: readonly ModulePlugin[];
  /**
   * Establish the ambient `TenantContext` for a request (Principle XI).
   *
   * Omitting it is not "no tenancy": the kit installs the platform's own
   * `registerRequestScopeHook` either way, and the default context is a system
   * one. There is no path through this function that leaves the hook off,
   * because a server composed without it is one under which every tenant-scope
   * test passes for the wrong reason.
   */
  readonly buildTenantContext?: (request: FastifyRequest) => Promise<TenantContext>;
  /**
   * Runs after every contribution and **before** the boot phase — a manifest
   * reconcile, a settings write a boot hook will read.
   */
  readonly beforeBoot?: (ctx: ComposedPlatformContext) => Promise<void>;
  /** Runs after `app.ready()`, with the composed platform and the app. */
  readonly afterReady?: (ctx: ComposedPlatformContext, app: FastifyInstance) => Promise<void>;
  /**
   * Whatever this caller wants on `buildServer` — the error envelope, the
   * OpenAPI metadata, a rate-limit ceiling.
   *
   * `modules` and `apiInterceptors` are the kit's and are ignored here: the
   * first is assembled from the composition plus {@link plugins} plus the
   * request-scope hook, in that order, and the second is the registry every
   * module was handed at registration.
   */
  readonly server?: Omit<Partial<BuildServerOptions>, 'modules' | 'apiInterceptors'>;
  /** Defaults to `REDIS_URL`, or `redis://localhost:6379`. */
  readonly redisUrl?: string;
  /**
   * Register the **real** subscriber client rather than an inert one.
   *
   * Off by default, because one armed subscription per composition is the leak
   * this opt-in was measured into existence to stop. A test that exercises the
   * cross-process invalidation path asks for it.
   */
  readonly exercisePubSub?: boolean;
  /**
   * The wrapping order this instance declares for a name more than one module
   * decorates (feature 107, FR-040/FR-041).
   *
   * A caller's fact and not the kit's: it is read from the deployment's own
   * `divergence.ts` in this repository, and from whatever an instance keeps it
   * in elsewhere. It is forwarded to `composeModules` unchanged and **checked,
   * never applied** — the composer emits in its own topological order and
   * drains decorations once; this declaration asserts that the resulting order
   * was the intended one and `AmbiguousDecorationError` names it when the two
   * disagree.
   *
   * It is an option rather than a fifth `PlatformComposition` member because
   * `PlatformComposition`'s four members are the things a composition cannot be
   * built without (R2.1); an instance that declares no ambiguity resolution
   * composes perfectly well, and every test in this repository's own suite
   * passes an empty one.
   */
  readonly decorationOrder?: Readonly<Record<string, readonly string[]>> | undefined;
  /**
   * The order the deployment declares for command-hook modules no manifest
   * dependency ranks (`specs/176-command-hooks-outbox/` FR-014), forwarded to
   * `composeModules` as `composeApp` forwards it. An option for
   * `decorationOrder`'s reason: a composition that declares none still composes.
   */
  readonly commandHookOrder?: Readonly<Record<string, readonly string[]>> | undefined;
  /**
   * The `admit` command-middleware tie-break the deployment declares
   * (`specs/189-command-middleware/` FR-031), forwarded to `composeModules` as
   * `composeApp` forwards it, for `commandHookOrder`'s reason.
   */
  readonly commandMiddlewareOrder?: readonly string[] | undefined;
  /**
   * The field-set override grants the deployment declares
   * (`specs/193-admin-form-extensions/` FR-051), forwarded to `composeModules`
   * as `composeApp` forwards them, for `commandHookOrder`'s reason.
   */
  readonly formOverrideGrants?: DeploymentDivergenceDeclaration['formOverrideGrants'];
  /**
   * The policy-point tie-break and package grants the deployment declares
   * (`specs/188-policy-points/` FR-006, FR-023), forwarded to `composeModules`
   * as `composeApp` forwards them, for `commandHookOrder`'s reason.
   */
  readonly policyOrder?: DeploymentDivergenceDeclaration['policyOrder'];
  readonly policyParticipantGrants?: DeploymentDivergenceDeclaration['policyParticipantGrants'];
  /**
   * Which module ids presence reports as enabled.
   *
   * Defaults to every module the composition's manifests declare, which is what
   * a test wants: production loads presence from `module_registrations`, and a
   * harness that never boots the orchestrator would otherwise 503 every gated
   * route. An off-state test passes a narrower set.
   */
  readonly enabledModuleIds?: readonly string[];
}

/**
 * A composed platform, and everything the kit itself owns in it.
 *
 * **It names no module**, which is the property Phase 2 is about: the
 * application's own handle carries 29 module-specific fields today, and every
 * one of them is a container resolution its readers can make for themselves.
 * `container.cradle` is how a caller reaches a module's service from here.
 */
export interface TestServerHandle {
  readonly app: FastifyInstance;
  readonly orm: MikroORM;
  readonly em: () => EntityManager;
  readonly container: KernelContainer;
  readonly eventBus: EventBus;
  readonly commandBus: CommandBus;
  readonly auditLogService: AuditLogService;
  readonly apiInterceptors: ApiInterceptorRegistry;
  readonly redis: Redis;
  readonly redisSubscriber: Redis;
  /** Whether the real subscriber client was registered — `teardownTestServer` needs it. */
  readonly pubSubArmed: boolean;
  readonly settings: SettingsKernel;
  readonly salesChannels: SalesChannelsKernel;
  readonly composed: ComposedModules;
  /** The composition's own closer, kept so teardown needs no second reference. */
  readonly closeOrm: () => Promise<void>;
  /** Closes the outbox wake-up's producer queue, if a commit ever built it (176 P3). */
  readonly closeOutboxWake: () => Promise<void>;
}

export async function composeTestServer(
  options: ComposeTestServerOptions,
): Promise<TestServerHandle> {
  const { composition } = options;
  const manifests = composition.manifests.map((entry) => entry.manifest);

  const orm = await composition.orm.open();
  // As `composeApp` does (`specs/178-extensible-columns/` FR-026): the declared
  // extension columns are held to the database before anything composes over
  // it. With no declaration — every composition this kit serves today — it
  // issues no statement.
  await verifySchemaExtensions(
    (sql, params = []) =>
      orm.em.getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>,
    activeSchemaExtensionContext(),
  );
  // And the declared side tables, read-only, as `composeApp` holds them
  // (`specs/187-side-table-extensions/` FR-022): one catalog query.
  await verifyEntityExtensions(
    (sql, params = []) =>
      orm.em.getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>,
    activeEntityExtensionContext(),
  );
  // Mirror the production seam: forks stamp the tenant filter from the ambient
  // `TenantContext`, which the request-scope hook below establishes.
  const em = (): EntityManager => forkScopedEm(orm);

  const redisUrl = options.redisUrl ?? process.env['REDIS_URL'] ?? 'redis://localhost:6379';
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
  // ioredis puts a subscribed client into a mode where it will not accept
  // ordinary commands, so production keeps subscriptions on a second
  // connection. A harness with one client cannot exercise that path at all, and
  // the pub/sub channel is the platform's only cross-process invalidation
  // mechanism — the EventBus is in-process and the caches converge by TTL.
  //
  // **Opened only when it is armed** (issue #199). It used to be opened on
  // every composition while reaching `teardownTestServer` only through
  // `pubSubArmed`, so an unarmed composition — which is nearly every
  // composition in the suite — left a connected ioredis client behind that
  // nothing ever closed. Measured over twelve compose/teardown cycles in one
  // process: `process.getActiveResourcesInfo()` reported one more
  // `TCPSocketWrap` after each, twelve in all, and none after this change.
  // (That call is not the general instrument — it excludes an `unref`ed timer,
  // which is how the companion leak stayed invisible — but a socket is not
  // `unref`ed and it does show one.)
  //
  // An open socket is a libuv handle and therefore a GC root. That is why it is
  // worth repairing, and it is also the honest limit of the claim: measured on
  // a full `test:backend` shard, this one is **not** where the heap went —
  // `ksef`'s undisposed reconcile sweep was, and a run with that repaired and
  // this left alone reads the same live set to 0.8 MB. What this costs is one
  // ioredis client and one connection per composition, which a developer's
  // long-lived local Redis notices long before the heap does.
  // `heap-ceiling.test.ts` now refuses a `TCPWRAP` that survives a cycle.
  //
  // Not opening it is the repair rather than closing it, because a composition
  // that never subscribes has no use for the connection: a resource that is
  // never created cannot be left behind by any path, including the ones that
  // throw before they reach a disconnect.
  const pubSubArmed = options.exercisePubSub === true;
  const realSubscriber = pubSubArmed
    ? new Redis(redisUrl, { maxRetriesPerRequest: null, lazyConnect: false })
    : undefined;
  const redisSubscriber = realSubscriber ?? inertRedisSubscriber();

  // Everything from here is disposable, and a failure between here and the
  // handle has to give it back. The re-throw is unconditional: this catch
  // releases resources and decides nothing.
  let closeOutboxWake = async (): Promise<void> => undefined;
  const release = async (): Promise<void> => {
    await closeOutboxWake();
    redis.disconnect();
    realSubscriber?.disconnect();
    await composition.orm.close();
  };

  try {
    const container = createRootContainer();
    registerOrm(container, orm);
    const registrationOwnership = createRegistrationOwnership();

    const apiInterceptors = new ApiInterceptorRegistry({
      isModuleEnabled: (moduleId) => registryCache.isEnabled(moduleId),
    });
    const auditLogService = new AuditLogService(em);
    const eventBus = new EventBus();
    // `specs/176-command-hooks-outbox/` P2 — as `composeApp` builds it: one
    // registry, shared by the bus and every module context, sealed by
    // `composeModules`, presence asked per Command from the effective state.
    const commandHookRegistry = new CommandHookRegistry({
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
    });
    // P3 — the outbox wake-up, as `composeApp` builds it: on this root's Redis,
    // closed before the connection goes. It enqueues only after a commit that
    // wrote outbox rows, and no worker consumes it here — a test drives the
    // drain itself.
    const commandOutboxWake = createCommandOutboxWake(redis);
    closeOutboxWake = () => commandOutboxWake.close();
    // `specs/189-command-middleware/` FR-041 — as `composeApp` builds it: one
    // registry, shared by the bus and every module context, sealed by
    // `composeModules`, presence asked per call from the effective state, its
    // failures on the platform logger.
    const commandMiddlewareRegistry = new CommandMiddlewareRegistry({
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
      log: platformLogger(),
    });
    // `specs/189-command-middleware/` D-296.12 — as `composeApp` builds it: one
    // registry, shared by the bus and every module context, sealed by
    // `composeModules` from the declared erasures.
    const erasureGrantRegistry = new ErasureGrantRegistry();
    // `specs/189-command-middleware/` D-296.14 — as `composeApp` builds it:
    // sealed by `composeModules` from the manifests' `buyerSelfServiceActions`.
    const buyerSelfServiceGrantRegistry = new BuyerSelfServiceGrantRegistry();
    // `specs/187-side-table-extensions/` B1 — as `composeApp` builds it: judged
    // against the composed manifests' `extends`, sealed by `composeModules`.
    const composedModuleIds = manifests.map((manifest) => manifest.id);
    const entityExtensionLoaderRegistry = new EntityExtensionLoaderRegistry({
      declarations: entityExtensionDeclarationsFrom(manifests),
      // 193 D-300.23 — the reader refuses before the ORM recorded them, as in `composeApp`.
      // Issue #2248 — only the columns of modules this composition composes: the
      // process's ORM may have recorded another deployment's (`columnsOfComposedModules`).
      columnExtensions: columnsOfComposedModules(recordedSchemaExtensions, composedModuleIds),
      // D-300.69 — L6's column half: the ORM this kit is handed is already open, and an
      // ORM records its declarations while it is configured, before it opens. So when
      // nothing is recorded, this process's ORM projects no D2 column and "none" is true.
      columnReadPermissions: schemaExtensionContextRecorded()
        ? columnsOfComposedModules(recordedSchemaExtensions, composedModuleIds)
        : () => [],
      // Issue #2078 — every admin-read `readPermission` is judged at seal, as in `composeApp`.
      permissions: entityExtensionPermissionsFrom(manifests),
    });
    // `specs/193-admin-form-extensions/` WP-B — as `composeApp` builds it: one
    // registry, shared by every module context and `_lifecycle`'s route,
    // sealed by `composeModules` and attached to the hook registry there.
    const formRegistry = new FormRegistry({
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
      presenceVersion: () => effectiveState.presenceVersion(),
      operatorLayer: () =>
        container.hasRegistration('formLayoutOverrideSource')
          ? (container.cradle as unknown as { formLayoutOverrideSource: FormLayoutOverrideSource }).formLayoutOverrideSource
          : undefined,
      // Issue #2103 — every `writePermission`, the field-rule check's and
      // `fieldSlotHook`'s, asked of this composition's `admin_roles`, which a
      // request's platform scope cannot resolve.
      permissionChecker: containerPermissionChecker(container),
      log: platformLogger(),
    });
    // `specs/188-policy-points/` WP-A — as `composeApp` builds it: one registry,
    // shared by every module context and `_lifecycle`'s route, sealed by
    // `composeModules`, presence asked per evaluation from the effective state.
    const policyRegistry = new PolicyRegistry({
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
      log: platformLogger(),
    });
    const commandBus = new CommandBus(orm, auditLogService, eventBus, {
      hooks: commandHookRegistry,
      outboxWake: commandOutboxWake,
      middleware: commandMiddlewareRegistry,
      erasureGrants: erasureGrantRegistry,
      buyerSelfServiceGrants: buyerSelfServiceGrantRegistry,
      // Issue #2574 — as `composeApp` passes it.
      keepNetworkDetailsObjectTypes: keepNetworkDetailsObjectTypesFrom(manifests),
    });

    // `specs/192-organization-merge/` — as `composeApp` builds it. A harness
    // runs no worker, so nothing consumes the queue: a test drives a merge with
    // `recordMergeRuntime.run(mergeId)`, which is what the worker would call.
    const recordMergeRegistry = new RecordMergeRegistry({ warn: (message) => platformLogger().warn({}, message) });
    const recordMergeRuntime = createRecordMergeRuntime({
      orm,
      emFactory: em,
      registry: recordMergeRegistry,
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
      // No Redis on purpose: every test process shares the queues, so a
      // harness enqueues nothing and announces nothing.
      log: platformLogger(),
    });
    const closeRecordMerge = closeOutboxWake;
    closeOutboxWake = async () => {
      await closeRecordMerge();
      await recordMergeRuntime.close();
    };

    const salesChannels = composeSalesChannelsKernel({
      emFactory: em,
      eventBus,
      redis,
      redisSubscriber,
      auditLogService,
      // Spec 202 (R-10) — a governor of a switched-off module governs nothing (FR-073).
      isModulePresent: (moduleId) => effectiveState.isPresent(moduleId),
    });
    const settings = composeSettingsKernel({
      emFactory: em,
      redis,
      ...(process.env['SETTINGS_SECRET_ENCRYPTION_KEY']
        ? { secretEncryptionKey: process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] }
        : {}),
      previousSecretEncryptionKeys: parseEncryptionKeyList(
        process.env['SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS'],
      ),
    });

    const platform: TestPlatformContext = {
      orm,
      em,
      container,
      eventBus,
      commandBus,
      auditLogService,
      apiInterceptors,
      redis,
      redisSubscriber,
      settings,
      salesChannels,
    };

    await options.prepareDatabase?.(platform);

    // Presence is seeded **before** the modules compose, not after: the enabled
    // set is a precondition for every gated resolution, and a converted
    // module's port is resolved as soon as something asks for it. While no
    // module provided a port the late seeding was invisible; the first one that
    // did turned it into `Module 'auth' is currently disabled` on a platform
    // where nothing was disabled.
    registryCache.setActivationDeclarations(activationDeclarationsFrom(manifests));
    // Feature 132 — the derived capability families, from the same manifest list
    // and at the same point the production root installs them
    // (`loadModulePresence`). A harness that seeded presence but not the families
    // would answer an empty family for every key, so a family owner's exclusion
    // interceptor would be registered over nobody and every test of it would be
    // green over a population it never had.
    registryCache.setCapabilityDeclarations(capabilityRegistryFrom(manifests));
    registryCache.__setEnabledForTesting([
      ...(options.enabledModuleIds ?? manifests.map((manifest) => manifest.id)),
    ]);

    // The host values this root owns outright. No module registers a default
    // for any of them, so they have no contribution window and are registered
    // where the value comes into existence.
    registerValues(container, {
      redis,
      redisSubscriber,
      eventBus,
      commandBus,
      // 176 P2 — as `composeApp` registers it, for the execution-plan route.
      commandHookRegistry,
      // 193 WP-B — as `composeApp` registers it, for the effective-forms route.
      formRegistry,
      // 188 WP-A — as `composeApp` registers it, for the policy-point plan route.
      policyRegistry,
      // `specs/192-organization-merge/` — as `composeApp` registers them.
      recordMergeService: recordMergeRuntime.service,
      recordMergeRuntime,
      auditLogService,
      // Issue #844 — as `composeApp` registers it.
      auditRedactionService: new AuditRedactionService(em, auditLogService),
      // `specs/178-extensible-columns/` FR-051 — as `composeApp` registers it, so
      // a host route's `?extensions=` resolves in a test composition too.
      schemaExtensionReads: createSchemaExtensionReads({
        declarations: () => activeSchemaExtensionContext().declarations,
        state: effectiveState,
        // 193 FR-015 — as `composeApp` passes it.
        loaders: entityExtensionLoaderRegistry,
        // Issue #2078 — as `composeApp` passes it.
        permissionChecker: containerPermissionChecker(container),
      }),
      // `specs/187-side-table-extensions/` FR-054 — as `composeApp` registers it.
      entityExtensionReads: createEntityExtensionReads({
        registry: entityExtensionLoaderRegistry,
        state: effectiveState,
      }),
      apiInterceptors,
      resolvedModuleRegistry: composition.manifests,
      // Whether this process runs queue consumers — the platform's one
      // module-agnostic switch (`specs/134-paid-module-extraction/` research
      // D16). A harness runs none: every test process shares the queues.
      processRunsWorkers: false,
      // Issue #497 — the cursor seal production keys with the session key. A
      // harness pins its own, so a cursor issued on one request opens on the next.
      cursorSeal: createCursorSeal('test-kit-cursor-seal'),
      ...options.values,
    });

    const composed = composeModules(composition.modules, {
      container,
      eventBus,
      log: platformLogger(),
      interceptorRegistry: apiInterceptors,
      ownership: registrationOwnership,
      // Issue #258 — derived from the same manifest set presence was seeded
      // from, so a caller that withdraws a required module meets the refusal
      // production would meet, at the point production meets it.
      requiredModules: requiredModulesFrom(manifests),
      // Feature 107 — the caller's declaration, forwarded unchanged. A root
      // that resolves an ambiguity in production and not in its tests composes
      // a different platform on the one axis a deployment can change.
      decorationOrder: options.decorationOrder,
      // 176 P2 — sealed at the end of the call, against the same manifest set.
      commandHookRegistry,
      commandHooks: {
        hookableActions: hookableActionsFrom(manifests),
        moduleDependencies: moduleDependencyClosureFrom(manifests),
        // 193 D-300.10, #2027 — the actions whose Commands may declare buyerSelfService.
        buyerSelfServiceActions: buyerSelfServiceActionsFrom(manifests),
        // 189 D-296.15 — as `composeApp` passes them: the caller grants are sealed from these.
        buyerSelfServiceCalls: buyerSelfServiceCallsFrom(manifests),
        commandHookOrder: options.commandHookOrder,
      },
      // `specs/192-organization-merge/` — sealed at the end of the call, against the same manifest set.
      mergeRegistry: recordMergeRegistry,
      mergeDeclarations: mergeDeclarationsFrom(manifests),
      // 189 P1 — sealed after the hook registry, against the same manifest set.
      commandMiddlewareRegistry,
      commandMiddleware: {
        declarations: commandMiddlewareFrom(manifests),
        moduleDependencies: moduleDependencyClosureFrom(manifests),
        commandMiddlewareOrder: options.commandMiddlewareOrder,
      },
      // 189 D-296.14 — sealed before the first module registers.
      buyerSelfServiceGrantRegistry,
      // 189 D-296.12 — sealed after the form registry, before the middleware registry.
      erasureGrantRegistry,
      // 187 B1 — sealed after the middleware registry.
      entityExtensionLoaderRegistry,
      // Issue #3915 — as `composeApp` passes them.
      erasurePasses: erasurePassDeclarationsFrom(manifests),
      // 193 WP-B — sealed after the loader registry, against the same manifest set.
      formRegistry,
      forms: formDeclarationsFrom(manifests, options.formOverrideGrants),
      // 188 WP-A — sealed after the form registry, against the same manifest set.
      policyRegistry,
      policies: {
        policyPoints: policyPointsFrom(manifests),
        policyContributions: policyContributionsFrom(manifests),
        moduleDependencies: moduleDependencyClosureFrom(manifests),
        policyOrder: options.policyOrder,
        policyParticipantGrants: options.policyParticipantGrants,
      },
    });
    await recordMergeRuntime.loadFreeze();

    const composedContext: ComposedPlatformContext = { ...platform, composed };

    const buildTenantContext =
      options.buildTenantContext ??
      (async (request: FastifyRequest): Promise<TenantContext> =>
        systemTenantContext(`test-kit:${request.method} ${request.url}`));


    // The sub-kernel names this composer composed the sub-kernels **for**,
    // mirroring `compose-app.ts`' own contribution block.
    //
    // **They belong to the composer and not to the caller**, and the reason is
    // measured rather than tidy: this function composes the sales-channel kernel
    // itself — it has to, the subscriber ordering depends on it happening above
    // `composeModules` — so a caller could only re-derive from a `salesChannels`
    // it did not build. It did not, and the four names were absent from every
    // container the kit composed: `inventory`'s channel-scoped stock read,
    // `payment_methods`' and `delivery_methods`' auto-bind and every
    // channel-bridge declaration each failed with `AwilixResolutionError` on
    // their first call, in a composition that had booted cleanly.
    //
    // It stayed invisible in this repository because its reference harness
    // registers all four itself under a comment reading *"mirrors
    // `compose-app.ts`"* — the one caller that would have noticed had already
    // worked around it. An out-of-tree host found them one failed boot at a
    // time. `registerValues` overwrites, and the harness contributes identical
    // values, so that workaround stays correct while it is being removed.
    //
    // First, so a caller that genuinely wants a different answer for one of them
    // can still say so in `options.contribute` — the ordering `compose-app.ts`
    // gives its own twenty for the same reason.
    composed.contribute({
      salesChannelsCache: salesChannels.cache,
      salesChannelBridgeRegistry: salesChannels.bridgeRegistry,
      // The membership-governor contribution point: a register-only facade (TM-10); sealed after boot.
      salesChannelMembershipGovernors: salesChannels.membershipGovernors.registrationPort(),
      // The admission checks (issue #3268), contributed and sealed the same way.
      salesChannelMembershipAdmissionChecks: salesChannels.membershipAdmission.registrationPort(),
      salesChannelMembershipPort: salesChannels.membershipService,
      salesChannelResolutionPort: salesChannels.resolver,
      // The channel a **channel-scoped** settings read resolves against outside
      // a request — worker, boot hook, CLI. D-48: the resolver cannot fail to
      // find a default, so this cannot answer "none"; the return type keeps
      // `null` because the *seam* still admits one.
      settingsChannelResolver: async (): Promise<string | null> =>
        (await salesChannels.resolver.getSystemDefault()).id,
    });

    // The module test-support substitutions, then the caller's own: a test that
    // wants a different stub than its module's default says so at its own call
    // site, which is where the coupling is visible.
    const supportRegistrations = mergeTestSupportRegistrations(composition.testSupport ?? []);
    if (Object.keys(supportRegistrations).length > 0) composed.contribute(supportRegistrations);
    await options.contribute?.(composedContext);
    await options.beforeBoot?.(composedContext);

    // Assembled here rather than above the contribution window, and that is a
    // guarantee rather than a placement: a caller adds to `options.plugins` or
    // `options.scopedPlugins` from inside `contribute`, where the value a plugin
    // needs finally exists. The reference application's harness pushes the
    // sales-channel plugin and a test's `extraModules` exactly there.
    const modules: ModulePlugin[] = [
      // D-229 — the platform's liveness and readiness probe, in the position
      // `composeApp` keeps it in. Not a module any more, and not a copy: the
      // factory is the platform's, so the route this harness serves is the one
      // production serves. `health_checks` existed in production and nowhere
      // else for years because this root and that one wired it separately.
      healthRoutePlugin({ orm, redis }),
      // Every module's route contribution, in the composer's order, ahead of
      // the root plugins for the same reason production keeps them there.
      ...composed.sink.plugins,
      async (app) => {
        for (const plugin of composed.sink.rootPlugins) await plugin(app);
      },
      ...(options.plugins ?? []),
      async (app) => {
        // Principle XI. The same hook factory the production composition root
        // uses — two hand-written copies is how the request seam gets a leak
        // that no test can see, and a composition without it is one under which
        // every tenant-scope assertion passes for the wrong reason.
        await registerRequestScopeHook(app, { buildTenantContext });
      },
      ...(options.scopedPlugins ?? []),
    ];

    // The explicit boot phase, run **once**, after every registration and every
    // contribution and immediately before the app is built — exactly where a
    // production composition root runs it (D-45). A boot hook may therefore
    // resolve anything. It is also what closes the contribution window.
    await composed.runBootHooks();
    // Spec 202 (TM-10) — membership governors register from boot hooks only.
    salesChannels.membershipGovernors.seal();
    salesChannels.membershipAdmission.seal();

    const app = await buildServer({
      sessionCookieSecret: 'test-secret-do-not-use-in-production',
      openApi: { title: 'Endora Commerce API (test)', version: 'test', serverUrl: 'http://localhost' },
      disableRateLimit: true,
      ...options.server,
      modules,
      apiInterceptors,
    });
    await app.ready();
    await options.afterReady?.(composedContext, app);

    return {
      app,
      orm,
      em,
      container,
      eventBus,
      commandBus,
      auditLogService,
      apiInterceptors,
      redis,
      redisSubscriber,
      pubSubArmed,
      settings,
      salesChannels,
      composed,
      closeOrm: () => composition.orm.close(),
      closeOutboxWake,
    };
  } catch (error) {
    await release();
    throw error;
  }
}

/**
 * Take the composed platform down.
 *
 * Every step is here rather than in a caller's own teardown for the reason
 * `check:harness-teardown` refuses a hand-written one: a copy of this sequence
 * is frozen at the moment it was copied, so it cannot learn about the container
 * or the second Redis client, and both leak for the length of the run.
 */
export async function teardownTestServer(handle: TestServerHandle): Promise<void> {
  await handle.app.close();
  // As `composition.dispose()` does: the event handlers a test left running finish while the
  // container still resolves. Without it they fail after the file has ended, and a line they log
  // then ends the whole run with vitest's `EnvironmentTeardownError`.
  await handle.eventBus.drain();
  // Runs every registration's disposer and drops the resolution cache, so a
  // file's composed services do not outlive its server.
  await handle.container.dispose();
  // The outbox wake-up's producer queue shares `redis`; it goes first.
  await handle.closeOutboxWake();
  handle.redis.disconnect();
  // Unsubscribe and drop listeners **before** disconnecting. A subscribed
  // client that is merely disconnected keeps its subscription set, and ioredis
  // re-establishes it on any reconnect.
  handle.redisSubscriber.removeAllListeners('message');
  // Only when something actually subscribed: `unsubscribe()` on a client that
  // never entered subscriber mode rejects asynchronously from ioredis's socket
  // close handler — a rejection no `try` around this call can catch, which
  // surfaces as an unhandled rejection failing otherwise-green runs.
  if (handle.pubSubArmed) {
    try {
      await handle.redisSubscriber.unsubscribe();
    } catch {
      // Already closed — nothing left to unsubscribe from.
    }
  }
  handle.redisSubscriber.disconnect();
  await handle.closeOrm();
}
