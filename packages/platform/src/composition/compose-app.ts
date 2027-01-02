/**
 * `composeApp` — the production half of what `composeTestServer` already is
 * (`specs/110-instance-repository/` T118; `contracts/instance-repository.md`
 * R1.4 and R2.4).
 *
 * ## What "the platform's" means here, precisely
 *
 * Everything in a deployment's composition that is true of **any** Endora
 * platform and mentions no module: refuse a boot with no public origin, open the
 * ORM, build the container, register the ORM-derived names and the host values,
 * construct the audit writer, the event bus, the command bus and the two Redis
 * clients, load presence from the database, compose the settings and
 * sales-channel kernels, run `composeModules` once, open the contribution window
 * once, install the request-scope hook, reconcile the settings manifests, run
 * the boot phase once, assemble the error envelope, and give back a handle that
 * can take all of it down again.
 *
 * Everything else — which modules, which ORM configuration, which manifests,
 * which contributions, which actor a request carries — is the caller's, and
 * reaches this function either as {@link AppComposition} or as one of the hooks
 * below.
 *
 * ## The contribution wiring is the point, and it is a callback
 *
 * R1.4 puts *the contribution wiring* in this package; it does **not** put the
 * 61 values `backend/src/composition.ts` contributes here. 41 of them carry a
 * module's type or a value built out of a module's services, which D-52/D-53
 * refuses from inside this package — so what moves is the *slot*, and the values
 * arrive through {@link ComposeAppOptions.contribute}. Twenty do move, and every
 * one of them is a kernel sub-kernel's object, a host value or an environment
 * read; they are contributed **before** the caller's callback, so a deployment
 * can still overwrite one.
 *
 * That is what makes R2.4 true the day this lands rather than after a sweep: an
 * instance supplies no callback, so no file in a client's tree contributes over
 * a name a module defaults, while this repository's `composition.ts` keeps its
 * own as the **reference deployment's** — which is what it is, and not an
 * instance.
 *
 * ## The one ordering rule, and why it is a shape rather than a comment
 *
 * `composeModules` runs once and `runBootHooks` runs once, immediately before
 * this function returns, so a boot hook may resolve anything. A contribution
 * over a name a module defaults goes in the single slot between them — earlier
 * and the module's own registration overwrites it, later and a boot hook has
 * already read the default (D-45). That slot is
 * {@link ComposeAppOptions.contribute}, and both edges are enforced by the
 * platform rather than remembered: the early one because `ComposedModules` does
 * not exist until every module has registered, the late one because `contribute`
 * throws `ContributionWindowClosedError` once `runBootHooks` has started
 * (issue #52).
 *
 * ## Why no module may name this file
 *
 * It is on `./composition`, the host-internal subpath D-160.14 rules: declared
 * by the `exports` map, carried by no published barrel, and answered for a
 * module's reach with `host-internal-subpath`.
 */

import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import { Redis } from 'ioredis';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type {
  Actor,
  AdminI18nTranslatePort,
  AdminUserReadPort,
  DeploymentDivergenceDeclaration,
  FormLayoutOverrideSource,
  ModuleSettingsManifest,
  SettingsManifestCollectionPort,
} from '@endora-commerce/contracts';

import { CommandBus } from '../commands/index.js';
import { CommandHookRegistry } from '../commands/hooks/registry.js';
import { CommandMiddlewareRegistry } from '../commands/middleware/registry.js';
import { ErasureGrantRegistry } from '../commands/erasure-grant.js';
import { erasurePassDeclarationsFrom } from '../kernel/erasure-pass.js';
import { BuyerSelfServiceGrantRegistry } from '../commands/buyer-self-service-grant.js';
import { createCommandOutboxWake } from '../commands/outbox/wake.js';
import { configuredEntitiesFrom } from '../db/configured-entities.js';
import { discoverConfiguredMigrations } from '../db/configured-migrations.js';
import { mikroOrmConfigFrom } from '../db/mikro-orm.config.js';
import { createOrmBootstrap } from '../db/orm.js';
import { EventBus } from '../events/bus.js';
import { HttpError, type ErrorEnvelopeOptions } from '../http/error-envelope.js';
import { healthRoutePlugin } from '../http/health.js';
import { ApiInterceptorRegistry } from '../http/interceptors/index.js';
import type { ModulePlugin } from '../http/server.js';
import { StorefrontRevalidator } from '../http/storefront-revalidator.js';
import { AuditLogService } from '../kernel/audit/audit-log-service.js';
import { AuditRedactionService } from '../kernel/audit/audit-redaction-service.js';
import {
  attachEscapeHatchAuditWriter,
  type EscapeHatchAuditWriter,
} from '../kernel/audit/escape-hatch-audit-writer.js';
import { composeModules } from '../kernel/compose.js';
import {
  createRootContainer,
  registerOrm,
  registerValues,
  type KernelContainer,
} from '../kernel/container.js';
import { composeErrorEnvelopeOptions } from '../kernel/i18n/error-envelope-options.js';
import {
  buildErrorTranslationTargets,
  describeErrorCodeCollisions,
} from '../kernel/i18n/error-translation.js';
import { effectiveState } from '../kernel/lifecycle/effective-state.js';
import { publishStateChanged, registryCache } from '../kernel/lifecycle/registry-cache.js';
import { requiredModulesFrom } from '../kernel/lifecycle/required-modules.js';
import {
  commandMiddlewareFrom,
  hookableActionsFrom,
  moduleDependencyClosureFrom,
  buyerSelfServiceActionsFrom,
  keepNetworkDetailsObjectTypesFrom,
  buyerSelfServiceCallsFrom,
} from '../kernel/lifecycle/command-hook-inputs.js';
import { platformLogger } from '../kernel/logging.js';
import { parseEncryptionKeyList } from '../kernel/crypto/encryption-key-ring.js';
import { RecordMergeRegistry } from '../kernel/merge/registry.js';
import { mergeDeclarationsFrom } from '../kernel/merge/declarations.js';
import { createRecordMergeRuntime } from '../kernel/merge/runtime.js';
import {
  activeSchemaExtensionContext,
  activeSchemaExtensions,
  recordedSchemaExtensions,
} from '../kernel/schema-extensions/registry.js';
import { createSchemaExtensionReads } from '../kernel/schema-extensions/reads.js';
import { containerPermissionChecker } from '../kernel/forms/permissions.js';
import { verifySchemaExtensions } from '../db/schema-extension-verifier.js';
import { verifyEntityExtensions } from '../db/entity-extension-verifier.js';
import { activeEntityExtensionContext } from '../kernel/entity-extensions/context.js';
import { createEntityExtensionReads } from '../kernel/entity-extensions/reads.js';
import {
  EntityExtensionLoaderRegistry,
  entityExtensionDeclarationsFrom,
  entityExtensionPermissionsFrom,
} from '../kernel/entity-extensions/registry.js';
import { createRegistrationOwnership } from '../kernel/module-context.js';
import { FormRegistry } from '../kernel/forms/registry.js';
import { formDeclarationsFrom } from '../kernel/forms/inputs.js';
import { PolicyRegistry, policyContributionsFrom, policyPointsFrom } from '../kernel/policies/registry.js';
import {
  assertPublicApiBaseUrlConfigured,
  resolvePublicApiBaseUrl,
} from '../kernel/public-api-base-url.js';
import { assertAdminBaseUrlWellFormed } from '../kernel/admin-base-url.js';
import { assertProductionSecrets } from '../kernel/production-secrets.js';
import { tenantContextMappingFor } from '../kernel/actor-tenant-context.js';
import { registerRequestScopeHook } from '../kernel/request-scope-hook.js';
import {
  composeSalesChannelsKernel,
  type SalesChannelsKernel,
} from '../kernel/sales-channels/compose.js';
import { DefaultChannelReconciler } from '../kernel/sales-channels/default-channel-reconciler.js';
import { enterSystemScope } from '../kernel/scope.js';
import { composeSettingsKernel, type SettingsKernel } from '../kernel/settings/compose.js';
import { ManifestReconciler } from '../kernel/settings/manifest-reconciler.js';
import { backfillPlaintextSecrets } from '../kernel/settings/plaintext-secret-backfill.js';
import {
  buildStaticRegistry,
  deploymentShippedEntries,
  loadModulePresence,
  manifest as lifecycleManifest,
  registerModule as registerLifecycleModule,
  resolveManifestEntries,
  type RegisteredManifestEntry,
} from '../lifecycle/index.js';
import { lifecycleModuleFromStaticEntries } from '../lifecycle/plugin.js';
import { overlayModulesFor } from '../overlay/overlay-runtime.js';
import {
  discoverPackageModuleManifests,
  installedPackageModuleIdClaims,
  loadPackageModuleEntries,
} from '../packages/package-runtime.js';
import { nodeModulesRootsFor } from '../packages/installed-packages.js';
import { createCursorSeal } from './cursor-seal.js';
import { newsletterTokenSecretFrom } from './newsletter-token-secret.js';
import { processRunsWorkersFor } from './process-runs-workers.js';
import { createCompositionDispose, workerDrainPlugin } from './shutdown.js';
import { forkScopedEm } from '../tenancy/scoped-em.js';
import type { TenantContext } from '../tenancy/tenant-context.js';

/** One composed module, named through `composeModules`' own signature. */
type ModuleEntry = Parameters<typeof composeModules>[0][number];

/** `composeModules`' return, named through its signature, for the same reason. */
type ComposedModules = ReturnType<typeof composeModules>;

/**
 * How a composition opens and closes its ORM.
 *
 * A pair rather than an instance, for the reason the application's own
 * `initOrm`/`closeOrm` are a pair: the ORM configuration captures
 * `DATABASE_URL` at import, so *when* it is opened is part of what the caller
 * decides.
 */
export interface AppOrmLifecycle {
  open(): Promise<MikroORM>;
  close(): Promise<void>;
}

/**
 * What only this build knows about itself.
 *
 * Every member is optional, and the default is the same call with the
 * **compiled-in half empty** — which is exactly an instance: it ships no
 * generated manifest index, no committed entity registry and no committed
 * migration registry, so its modules, its entities and its migrations are the
 * packages it installed and nothing else (R1.2, D-119/D-155).
 *
 * A member is therefore never a second derivation of an answer the platform
 * already has. `resolveManifestEntries`, `configuredEntitiesFrom` and
 * `discoverConfiguredMigrations` are the same functions the application's own
 * bindings call; what an application supplies is their `core*` argument.
 */
export interface AppComposition {
  /**
   * The module entries to compose — this repository's `MODULES` plus its
   * overlay modules plus its discovered packages, or an instance's own set.
   *
   * A composition lacking a module that declares `activation.nonDeactivatable`
   * is refused by `composeModules` before the first module registers (issue
   * #258), and nothing here adds a second check or swallows the refusal.
   */
  readonly modules?: readonly ModuleEntry[];
  /** An opener and a closer, per {@link AppOrmLifecycle}. */
  readonly orm?: AppOrmLifecycle;
  /**
   * The instance-resolved manifest set: core, this deployment's overlay
   * modules, and every installed module package.
   *
   * It is what the required-module set, the presence load, the error-code
   * routing and the settings reconcile are all derived from — four derivations
   * from one input, on every composition, so a caller that withdraws a module
   * changes all four in the same run and there is no list anywhere (D-100).
   */
  readonly manifests?: readonly RegisteredManifestEntry[];
}

/**
 * The actor id an audit record carries when its writer could not name an admin
 * (T118b).
 *
 * Three modules' audit contexts owe a non-null `actorAdminUserId` and are
 * reached only behind an admin gate, so this is unreachable by design. It is a
 * sentinel rather than a throw because the alternative is failing the write the
 * record exists to describe, and it was the literal all three spelled inline
 * before the nine moved here.
 */
const NON_ADMIN_AUDIT_ACTOR = '00000000-0000-0000-0000-000000000000';

/**
 * The cookie an anonymous shopper's cart is keyed by.
 *
 * Spelled here because `cartActorResolver` reads it and `@endora-commerce/contracts`
 * publishes no constant for it — unlike the two session cookies, which it does.
 * `carts` owns the name and sets it; `organizations` clears it on sign-out.
 * Deliberately not "fixed" by publishing a fourth cookie constant in the same
 * change: that is a contract addition with three other call sites to convert,
 * and this move is not the place to decide it.
 */
const ANONYMOUS_CART_COOKIE = 'b2b_cart_anon';

/** What every hook is handed once the modules have registered. */
export interface ComposedAppContext {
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
  /** The manifest set this composition was built from, resolved once. */
  readonly resolvedModules: readonly RegisteredManifestEntry[];
  /** The contribution window itself — `composed.contribute({ … })`. */
  readonly composed: ComposedModules;
}

export interface ComposeAppOptions {
  /**
   * The absolute path of the directory that holds `apps/`.
   *
   * **A composition input, not a container contribution** (T114a,
   * `contracts/application-root-supplier.md` R1.1). The proof is an ordering
   * rather than a preference: the overlay entries it locates are spread into
   * the module list `composeModules` receives, so a value deciding which
   * modules exist cannot arrive through D-45's window, which opens on that
   * call's return value.
   *
   * **It is required, and that is the point.** In this repository the answer is
   * `overlay-roots.ts`' one expression and it would be easy to default to; in an
   * instance the platform came out of `node_modules` and any default it could
   * compute names a directory holding no `apps/` at all — silently, because an
   * absent declaration and an empty one are deliberately the same answer.
   */
  readonly deploymentRoot: string;
  /**
   * The directory that holds `apps/` **as written**, when {@link deploymentRoot} holds it
   * compiled (`specs/190-overlay-full-modules/` FR-015 – FR-016, #1848).
   *
   * An instance's compiled entry points pass `backend/dist` as the deployment root and the
   * instance root here; every overlay unit is then judged against its source before
   * anything is imported, and a stale, unbuilt or orphaned one refuses the boot
   * (`OverlayBuildError`). Absent, nothing is compared and one line says so. Equal to
   * {@link deploymentRoot} — a run from sources — there is nothing to compare.
   */
  readonly deploymentSourceRoot?: string;
  /** What only this build knows — see {@link AppComposition}. */
  readonly composition?: AppComposition;
  /**
   * Host values **no module defaults** — a deployment flag, a resolver only a
   * composition can write. Registered before the modules do, where a value
   * comes into existence, because there is nothing to overwrite and therefore
   * no contribution window (AGENTS.md § Composition item 8).
   *
   * The platform registers its own here too: `redis`, `redisSubscriber`,
   * `eventBus`, `commandBus`, `auditLogService`, `apiInterceptors`,
   * `resolvedModuleRegistry` and the deployment dials derived from
   * `BACKEND_ROLE`. A caller's entry of the same name wins.
   */
  readonly values?: Readonly<Record<string, unknown>>;
  /**
   * The contribution window (D-45, issue #52) — the one slot where a value a
   * module defaults may be overwritten.
   *
   * It runs **after** the platform's own twenty contributions, so a deployment
   * that wants a different answer for one of them says so here.
   */
  readonly contribute?: (ctx: ComposedAppContext) => void | Promise<void>;
  /**
   * Route plugins mounted after every module's own, after the modules' root
   * plugins, and **before** the request-scope hook.
   */
  readonly plugins?: readonly ModulePlugin[];
  /**
   * Route plugins mounted **after** the request-scope hook.
   *
   * The scope sits in the middle of the chain rather than at its end, so there
   * are two sides to it and a caller needs both. The platform's own
   * sales-channel resolver is the first entry on this side, because it writes
   * the resolved channel into the open request scope.
   *
   * Both arrays are read after the contribution window closes, so a caller may
   * push into either from inside {@link contribute}, where the value a plugin
   * needs finally exists.
   */
  readonly scopedPlugins?: readonly ModulePlugin[];
  /**
   * Replace the actor → `TenantContext` mapping for a request (Principle XI).
   *
   * **Omit it.** The platform installs `registerRequestScopeHook` either way,
   * and the mapping it runs with by default is the one every composition
   * should have: a customer is confined to its organization (widened to the
   * subtree only for a roll-up account), an admin to the reach its role
   * resolves to, a bound API key to its binding, and system scope is kept for
   * a request that identifies nobody. It is built from the ports the composed
   * modules register and fails closed where one is missing — see
   * `../kernel/actor-tenant-context.ts`.
   *
   * A deployment that supplies its own is still held to one rule: a mapping
   * that hands an identified actor a context wider than that kind of actor may
   * hold — a customer or a bound API key anything that crosses every
   * organization, an admin a system context — is refused, and the request
   * fails.
   */
  readonly buildTenantContext?: (request: FastifyRequest) => Promise<TenantContext>;
  /**
   * The wrapping order this deployment declares for a name more than one of its
   * overlay modules decorates (feature 107, FR-040/FR-041).
   *
   * The deployment's own fact, read from its `divergence.ts` and handed over.
   * Forwarded to `composeModules` unchanged and **checked, never applied**.
   */
  readonly decorationOrder?: Readonly<Record<string, readonly string[]>> | undefined;
  /**
   * The order this deployment declares for command-hook modules no manifest
   * dependency ranks (`specs/176-command-hooks-outbox/` FR-014), read from the
   * same `divergence.ts` as `decorationOrder` and forwarded to `composeModules`,
   * which seals the command-hook registry against it.
   */
  readonly commandHookOrder?: Readonly<Record<string, readonly string[]>> | undefined;
  /**
   * The order this deployment declares for `admit` command middleware from
   * modules no manifest dependency ranks (`specs/189-command-middleware/`
   * FR-031), read from the same `divergence.ts` as `commandHookOrder` and
   * forwarded to `composeModules`, which seals the middleware registry against it.
   */
  readonly commandMiddlewareOrder?: readonly string[] | undefined;
  /**
   * Which installed packages may override which field sets
   * (`specs/193-admin-form-extensions/` FR-051, D-300.2), read from the same
   * `divergence.ts` and forwarded to `composeModules`, which seals the form
   * registry against it.
   */
  readonly formOverrideGrants?: DeploymentDivergenceDeclaration['formOverrideGrants'];
  /**
   * The tie-break within one origin tier for a `chain` policy point, and the
   * installed packages admitted to a policy point (`specs/188-policy-points/`
   * FR-006, FR-023, D-295 item 5), read from the same `divergence.ts` and
   * forwarded to `composeModules`, which seals the policy registry against them.
   */
  readonly policyOrder?: DeploymentDivergenceDeclaration['policyOrder'];
  readonly policyParticipantGrants?: DeploymentDivergenceDeclaration['policyParticipantGrants'];
  /**
   * The modules this deployment declares it omits (D-101), from the same
   * declaration `decorationOrder` comes from.
   *
   * Supplied rather than read here: which deployment this process runs as is a
   * fact about the process, and the file that locates the declaration is the
   * application's (D115-3).
   */
  readonly declaredOmissions?: readonly string[];
}

export interface ComposeAppHandle {
  orm: MikroORM;
  redis: Redis;
  modules: ModulePlugin[];
  errorEnvelope: ErrorEnvelopeOptions;
  /** Feature 054 — the Command Bus, exposed so migrated module wiring can consume it. */
  commandBus: CommandBus;
  /**
   * The persistent escape-hatch audit sink (owner decision of 2026-10-03,
   * Principle XI): every `withSystemScope` / `withOrgScope` /
   * `enterSystemScope` from the moment the ORM is open is written to
   * `audit_log_entries`. Exposed so a caller can `flush()` before reading the
   * trail; `dispose()` flushes and detaches it.
   */
  escapeHatchAudit: EscapeHatchAuditWriter;
  /**
   * Feature 060 — the API interceptor registry. An entry point passes it to
   * `buildServer({ apiInterceptors })`; modules receive it at registration.
   */
  apiInterceptors: ApiInterceptorRegistry;
  /**
   * Feature 080 (T042b, D-157.12 item 1) — the composed kernel container.
   *
   * Passing it is mandatory rather than convenient for anything that opens a
   * scope over this composition: `composeApp` deliberately does **not** call
   * `setRootContainer` (see the reason at the container's construction below),
   * so an `enterSystemScope` with no `container` branches off a process-wide
   * root that has nothing registered.
   */
  container: KernelContainer;
  /**
   * Feature 080 (T042b, D-157.12 item 2) — a post-registration `ModuleContext`
   * for one composed module, forwarded from `ComposedModules.contextFor`.
   */
  contextFor: ComposedModules['contextFor'];
  /**
   * The instance-resolved manifest set this composition was actually built
   * from: core, this deployment's overlay modules and every installed package.
   */
  resolvedModules: readonly RegisteredManifestEntry[];
  /**
   * Drains the workers and the event bus, disposes the container, then closes the Redis and ORM
   * connections; call from a SIGTERM handler. Idempotent — a second call while
   * the first runs waits for the same shutdown.
   */
  dispose: () => Promise<void>;
}

/**
 * The container reads this function makes, declared as **what it calls**.
 *
 * A composition resolves a **container name**, and a name is a string. Where the
 * owner registers that name as a `providePort` over a published shape, the read
 * names that shape — which is the one the provider is already checked against —
 * and never the provider's own class, because D-52/D-53 refuses a type reach
 * into a module from inside this package.
 *
 * These are narrow on purpose. Widening one to the module's whole service would
 * restate a declaration this function is not the author of.
 */
interface PlatformContainerReads {
  /** Owner: `_i18n`. The error envelope's translation step (D-127). */
  readonly adminI18nService: AdminI18nTranslatePort;
  /** Owner: `admin_users`. The envelope's admin-language lookup. */
  readonly adminUserReadPort: AdminUserReadPort;
  /** Owner: `sales_channels`. The code⇄id lookup's reverse direction. */
  readonly salesChannelsService: {
    list(options: Record<string, unknown>): Promise<{
      items: Array<{ id: string; code: string }>;
    }>;
  };
  /** Owner: `settings`. The boot reconcile's manifest collection (T046). */
  readonly settingsManifestCollectionPort: SettingsManifestCollectionPort;
}

/**
 * The default {@link AppComposition} — the compiled-in half empty.
 *
 * An instance ships no generated manifest index and no committed registry, so
 * its modules are its overlay modules plus the packages it installed, its
 * entities are those packages' entities, and its migrations are those packages'
 * migrations. Each is the same platform function the application's own binding
 * calls, with `core` empty, so there is no second derivation of any of them.
 *
 * **Exported for its own test and named by no barrel.** Every other seam that
 * could reach it needs a PostgreSQL, a Redis and an installed module set —
 * `composeApp` opens all three before it composes anything — while the property
 * this function has to hold is decided entirely by what it reads off disk: the
 * modules it composes and the manifests it resolves must be one set.
 * `default-composition-overlay.test.ts` is that assertion and it runs against a
 * fixture deployment root with no service behind it. `./composition` does not
 * carry the name, so nothing outside this package can call it.
 */
export async function defaultComposition(
  deploymentRoot: string,
  env: NodeJS.ProcessEnv,
  deploymentSourceRoot?: string,
): Promise<Required<AppComposition>> {
  // Both overlay seams off one reader, over one id set
  // (`specs/124-instance-customisation-gap/` FR-001, FR-002). The registration
  // half used to be composed here while the manifest half was passed
  // `async () => []` four lines below, so an instance's overlay module reached
  // the container, the permission gate and the presence projection and never
  // `lifecycleManifestRegistry`: the boot reconcile accounted for one module
  // fewer than the presence projection enumerated, which is A4's own
  // arithmetic, and no operator could switch the module off because there was
  // no manifest to gate it against (Principle XVII).
  const overlayModules = overlayModulesFor(
    { deploymentRoot, deploymentSourceRoot },
    env,
    () => installedPackageModuleIdClaims(nodeModulesRootsFor(env)),
    { info: (line) => platformLogger().info({}, line) },
  );
  const overlay = await overlayModules.entries();
  const packages = await loadPackageModuleEntries(env);
  const manifests = await resolveManifestEntries({
    core: [],
    overlay: () => overlayModules.manifests(),
    packages: () => discoverPackageModuleManifests(env),
  });
  // The deployment root reaches the schema readers too (`specs/190-overlay-full-modules/`
  // FR-035), so the ORM this composition opens maps the overlay modules' entities and
  // knows the order their migrations were applied in.
  const bootstrap = createOrmBootstrap(async () => {
    const [entities, migrations] = await Promise.all([
      configuredEntitiesFrom({ coreEntities: [], env, deploymentRoot }),
      discoverConfiguredMigrations({ coreEntries: [], manifests: [] }, env, deploymentRoot),
    ]);
    return mikroOrmConfigFrom({ entities, migrations });
  });
  return {
    // `_lifecycle` first, and it is the platform's own rather than the
    // instance's (`specs/110-instance-repository/` T141). Its sources are in
    // this package, so the only tree that could compose it is one carrying a
    // generated composition — and an instance carries none, which is what left
    // every instance refusing its own boot with `not-shipped: _lifecycle`,
    // needed by five modules of the default set. `resolveManifestEntries`
    // supplies the manifest half from the same declaration; this is the
    // registration half, which cannot go there because `ModuleEntry` is this
    // directory's and `lifecycle/` may not name it.
    //
    // Nothing is contributed here when the caller supplied its own
    // `composition.modules`: this whole function is the fallback, so a host with
    // a generated composition of its own is untouched.
    modules: [
      { id: lifecycleManifest.id, version: lifecycleManifest.version, registerModule: registerLifecycleModule },
      ...overlay,
      ...packages,
    ],
    manifests,
    orm: { open: bootstrap.initOrm, close: bootstrap.closeOrm },
  };
}

/**
 * Every environment value below is read as `process.env['NAME']` at its own
 * site, and never through a local alias.
 *
 * That is a rule about `check:env-inputs`, not about style: its walk reconciles
 * `ENVIRONMENT_INPUTS` against the `process.env` reads it can **see**, and an
 * alias hides every read behind it. Measured on the first draft of this file,
 * which bound `const env = process.env` once: the check's site count fell from
 * 67 to 58 and `REDIS_URL` and `REVALIDATE_SECRET` were reported as
 * `unread-input` — an operator asked for two values that appeared to change
 * nothing, on the merge request that made them load-bearing for every
 * deployment at once.
 */
export async function composeApp(options: ComposeAppOptions): Promise<ComposeAppHandle> {
  const { deploymentRoot } = options;

  // Issue #218 — before anything is opened, refuse a production boot with no
  // public origin. `PUBLIC_API_BASE_URL` is what every payment-gateway callback
  // URL, public product-feed URL and newsletter confirmation link is built on,
  // and its old `http://localhost:3001` default produced a wrong-but-plausible
  // URL nothing logged and nothing refused. Every deployment entry point goes
  // through this function, so one line covers all of them — and an application's
  // `index.ts` turns a throw from here into a "this is almost always a
  // configuration problem" message plus `exit(1)`.
  assertPublicApiBaseUrlConfigured();

  // Issue #185 — the admin's address is optional, but one that is set and
  // malformed refuses the boot in every environment (architect ruling on
  // #1078): it would leave every link into the admin broken or missing.
  assertAdminBaseUrlWellFormed();

  // Resolved once, and only for the members the caller did not supply: the
  // default builds an ORM bootstrap and scans `node_modules`, and doing that
  // beside a caller that already handed over both would be two answers to one
  // question.
  const supplied = options.composition ?? {};
  const fallback =
    supplied.modules !== undefined && supplied.manifests !== undefined && supplied.orm !== undefined
      ? undefined
      : await defaultComposition(deploymentRoot, process.env, options.deploymentSourceRoot);
  const moduleEntries = supplied.modules ?? fallback?.modules ?? [];
  const resolvedRegistry = supplied.manifests ?? fallback?.manifests ?? [];
  const ormLifecycle = supplied.orm ?? (fallback?.orm as AppOrmLifecycle);

  // Before the database is opened, refuse a production boot on a key this
  // instance signs or encrypts with that is a placeholder, shorter than 32
  // bytes, or — the session and newsletter keys — not set at all. The inputs
  // are the platform's declaration and every shipped module's manifest `env`
  // (`../kernel/production-secrets.ts`); outside production nothing is checked.
  assertProductionSecrets(
    process.env,
    resolvedRegistry.flatMap((entry) => entry.manifest.env ?? []),
  );

  const orm = await ormLifecycle.open();
  // `specs/178-extensible-columns/` FR-026 — the declared extension columns are
  // held to the database before anything is composed over it: a column dropped
  // by hand, or lost to an upgrade, fails the boot naming the module, the key,
  // the column, the host and its owner's last executed migration. Read-only,
  // and with no declaration it issues no statement at all.
  await verifySchemaExtensions(
    (sql, params = []) =>
      orm.em.getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>,
    activeSchemaExtensionContext(),
    (message) => platformLogger().warn({}, message),
  );
  // `specs/187-side-table-extensions/` FR-022, FR-023 — and the declared side
  // tables, read-only, in one catalog query: a cascade dropped by hand, or a
  // side table lost to an upgrade, fails the boot naming the module and the
  // table; an undeclared one a composed module maps is refused (OR-8, from
  // 0.114.0), and an unowned one is a `warn`.
  await verifyEntityExtensions(
    (sql, params = []) =>
      orm.em.getConnection().execute(sql, params, 'all') as Promise<Record<string, unknown>[]>,
    activeEntityExtensionContext(),
    (message) => platformLogger().warn({}, message),
  );
  // Feature 050 — the single EM-injection seam. `forkScopedEm` is a bare
  // `orm.em.fork()`: it stamps NOTHING, because the tenant filters read the
  // ambient TenantContext from AsyncLocalStorage **when the query is built**
  // (`tenancy/filters.ts`), not when the manager is forked. That is what makes
  // the EntityManager stateless with respect to tenancy, and it is the property
  // the whole request seam rests on.
  const em = (): EntityManager => forkScopedEm(orm);

  // Feature 072 — the kernel container. Modules composed through
  // `composeModules` register into it; the deployment values assembled below
  // are handed to that call and register nothing themselves.
  //
  // It is deliberately **not** installed as the process root
  // (`setRootContainer`). Doing so makes every `enterPlatformScope` branch a
  // child off this graph, and a scope is what lives in an `AsyncLocalStorage`
  // store — so every retained store starts pinning a whole composed
  // application. Phase 4 measured the cost: the suite died with `JavaScript
  // heap out of memory` at file 78 of 930 with the root installed.
  const container = createRootContainer();
  registerOrm(container, orm);
  // One ledger for the whole boot, so two modules composed in different
  // `composeModules` calls still collide loudly on a shared registration name.
  const registrationOwnership = createRegistrationOwnership();

  const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
  // Principle X deployment dial. BACKEND_ROLE controls whether this process
  // runs queue consumers (workers):
  //   - unset / 'all'    → API + co-located workers (default single-VPS)
  //   - 'api'            → HTTP only; workers run in a separate `pnpm worker`
  //   - 'worker'         → workers only (set by `worker.ts`; no HTTP listen)
  const runWorkers = processRunsWorkersFor(process.env['BACKEND_ROLE']);
  // Feature 018 — separate ioredis client for the module-state pub/sub
  // channel. ioredis multiplexes commands and subscriptions on different
  // sockets, so we keep them on different clients to avoid the "subscribed
  // mode" command restriction on the main client.
  const redisSubscriber = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: false,
  });

  const auditLogService = new AuditLogService(em);

  // Cross-organisation access is audited in the database, in every deployment
  // (owner decision of 2026-10-03). Attached here — the first line with an
  // EntityManager, before the presence load below enters the first system
  // scope — and in `composeApp` rather than in an application root, because
  // this function is the composition an instance shares with this repository:
  // a server, a worker and every composing CLI command all come through it.
  // The writer keeps the stderr line, aggregates per flush window and writes on
  // a fork of its own; the reasoning is at the top of its file.
  const escapeHatchAudit = attachEscapeHatchAuditWriter({ em });
  // Issue #120 — the boot is one access, not one per step: every `boot: …`
  // widening from here to the end of `runBootHooks()` folds into a single
  // `boot: process start` row that keeps the per-(module, reason) counts.
  // Anything else recorded meanwhile is written as before; the writer's header
  // carries the rule.
  escapeHatchAudit.beginBoot();

  // Feature 090 Phase 2 — which bundle holds which error code's sentence,
  // derived from the manifests this deployment resolved rather than from a table
  // (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md` §4).
  // Activation is deliberately not consulted: a code owned by a switchable
  // module is raised by other modules too, so a switched-off `carts` must not
  // cost `orders` its checkout sentence.
  //
  // Reported here rather than at the injection site because a collision is a
  // fact about the composition and an operator has to be able to read it before
  // the first request that renders wrong — and it is `warn` rather than a
  // refusal: §3.3's severity gradient reserves a refused boot for the
  // irreversible, and the blast radius of a contested code is one sentence.
  const errorTranslation = buildErrorTranslationTargets(resolvedRegistry);
  if (errorTranslation.collisions.length > 0) {
    platformLogger().warn(
      { collisions: errorTranslation.collisions.length },
      'error codes are claimed by more than one module and therefore route to none of ' +
        `them:\n${describeErrorCodeCollisions(errorTranslation.collisions)}`,
    );
  }

  // Feature 072 (D-38) — module presence is a **composition input**, so it is
  // loaded here: before the first module registers, and therefore before any
  // boot hook, plugin body or worker registration asks for it. It used to be
  // warmed inside `_lifecycle`'s plugin body, which runs in `buildServer` —
  // after all of them — and the platform stopped booting the moment a boot hook
  // resolved a gated port, because the cache still answered "not installed" for
  // everything.
  //
  // Awaited and fatal, and that costs nothing new: opening the ORM above
  // already makes a reachable PostgreSQL a boot precondition. Arming the Redis
  // pub/sub side is separate (`registryCache.watch()`, from `_lifecycle`'s
  // plugin) and must never fail a boot — a lost notification channel means
  // stale, not off.
  await enterSystemScope(
    'boot: load module presence',
    // The **entries**, not their manifests: `loadModulePresence` narrows the
    // first-boot insert to what this build ships (D-157.6(b)), and `filePath` is
    // what says which entry that is.
    async () =>
      loadModulePresence({
        em,
        entries: resolvedRegistry,
        declaredOmissions: options.declaredOmissions ?? [],
      }),
    { entryPoint: 'boot' },
  );

  const eventBus = new EventBus();

  // Feature 054 (Principle XIII) — the Command Bus: the single, guaranteed audit
  // writer for sensitive writes. It forks the scoped EM, runs the write + one
  // audit insert co-transactionally, and dispatches the domain event on commit.
  // No `getRequestMeta`: the bus reads the request in flight from the ambient
  // platform scope by default, so an entry carries the same IP, user agent and
  // request id a direct `auditLogService.record` call takes (issue #997).
  //
  // `specs/176-command-hooks-outbox/` P2 — the command-hook registry, shared by
  // the bus (which runs the hooks) and every module context (which registers
  // them); `composeModules` seals it below. Presence is the live effective
  // state, asked per Command, so a switched-off hook module stops running on
  // the next write without a restart.
  const commandHookRegistry = new CommandHookRegistry({
    isPresent: (moduleId) => effectiveState.isPresent(moduleId),
  });
  // P3 — the outbox drain's post-commit wake-up, on this process's Redis
  // connection. Every process gets one, an API-only process included: the
  // process that commits is the one that knows rows were written, and the
  // drain itself runs wherever `_lifecycle` finds `processRunsWorkers`.
  const commandOutboxWake = createCommandOutboxWake(redis);
  // `specs/189-command-middleware/` P1 — the command-middleware registry, shared
  // the same way: the bus asks it on every Command, every module context
  // registers into it, `composeModules` seals it below. Presence is the live
  // effective state, asked per call (FR-033), and its failures are logged on
  // the platform logger, which `buildServer` binds to the application's own.
  const commandMiddlewareRegistry = new CommandMiddlewareRegistry({
    isPresent: (moduleId) => effectiveState.isPresent(moduleId),
    log: platformLogger(),
  });
  // `specs/189-command-middleware/` D-296.12 — the erasure-grant registry,
  // shared the same way: the bus binds every erasure Command's grant against
  // it, every module context asks it, `composeModules` seals it below from the
  // declared erasures.
  const erasureGrantRegistry = new ErasureGrantRegistry();
  // `specs/189-command-middleware/` D-296.14 — the buyer-self-service grant
  // registry, shared the same way: `composeModules` seals it from the
  // manifests' `buyerSelfServiceActions` before the first module registers.
  const buyerSelfServiceGrantRegistry = new BuyerSelfServiceGrantRegistry();
  // `specs/187-side-table-extensions/` B1 — the side-table loader registry,
  // judged against every composed manifest's `extends` (L1) as each module
  // registers, sealed by `composeModules` below; `entityExtensionReads` reads it.
  // 193 FR-015 — and against the ORM's column declarations, so a module cannot
  // serve one host's `extensions.<moduleId>` from both (L4). The reader refuses
  // before the ORM configuration recorded them (D-300.23). Issue #2078 — and,
  // at seal, every admin-read `readPermission` against the manifests' codes.
  const entityExtensionLoaderRegistry = new EntityExtensionLoaderRegistry({
    declarations: entityExtensionDeclarationsFrom(resolvedRegistry.map((entry) => entry.manifest)),
    columnExtensions: recordedSchemaExtensions,
    // D-300.69 — L6's column half reads through the same refusing reader: this
    // root configures its ORM before it composes.
    columnReadPermissions: recordedSchemaExtensions,
    permissions: entityExtensionPermissionsFrom(resolvedRegistry.map((entry) => entry.manifest)),
  });
  // `specs/193-admin-form-extensions/` WP-B — the form registry: every module
  // context registers its field sets' writers and its formats into it,
  // `composeModules` seals it after the hook registry and attaches it there as
  // the field-rule check source, and `_lifecycle` serves the effective forms
  // from it. Presence is the live effective state, asked per call; the
  // operator layer is `custom_fields`' port, read only when it is registered.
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
  // `specs/188-policy-points/` WP-A — the policy registry every module's
  // `ctx.policyPoint` and `ctx.policyParticipants` register into, sealed by
  // `composeModules` after the form registry; `_lifecycle` serves its plan.
  // Presence is the live effective state, asked per evaluation.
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
    // Issue #2574 — the object types whose entries keep their network columns
    // in a request that identifies nobody, from the composed manifests.
    keepNetworkDetailsObjectTypes: keepNetworkDetailsObjectTypesFrom(resolvedRegistry.map((entry) => entry.manifest)),
  });

  // `specs/192-organization-merge/` — the record merge: the registry every
  // module's `ctx.merge` registers into (sealed by `composeModules` below), and
  // the runtime around it — the service hosts call, the runner, its queue on
  // this process's Redis, and the frozen set the tenant seams read. Presence is
  // the live effective state, asked per step, so a switched-off participant is
  // deferred and caught up without a restart (D-299).
  const recordMergeRegistry = new RecordMergeRegistry({
    warn: (message) => platformLogger().warn({}, message),
  });
  const recordMergeRuntime = createRecordMergeRuntime({
    orm,
    emFactory: em,
    registry: recordMergeRegistry,
    isPresent: (moduleId) => effectiveState.isPresent(moduleId),
    onPresenceInstalled: (listener) => registryCache.onPresenceInstalled(listener),
    redis,
    log: platformLogger(),
  });

  // Feature 060 — API interceptor registry. Modules register pre/post
  // interceptors against endpoints owned by other modules; execution is
  // lifecycle-gated per interceptor via the enabled-set cache predicate.
  const apiInterceptors = new ApiInterceptorRegistry({
    isModuleEnabled: (moduleId) => registryCache.isEnabled(moduleId),
  });

  // Feature 072 — the **host values** a composition owns outright. No module
  // registers a default for any of them, so they have no contribution window
  // (D-45's one-slot rule is about overwriting a module's default) and are
  // registered where the value comes into existence rather than after
  // `composeModules`. Everything a module does default is contributed below,
  // between that call and `runBootHooks()`.
  registerValues(container, {
    redis,
    // Feature 072 (T125) — the interceptor registry, so `_lifecycle` can serve
    // the read-only diagnostics screen over it.
    apiInterceptors,
    // Whether this process runs queue consumers: the one module-agnostic
    // answer, read by every module that starts one — at construction and from
    // its `ctx.onBoot` reconcile — so no module reads `BACKEND_ROLE` itself and
    // no module needs a flag of its own here
    // (`specs/134-paid-module-extraction/` research D16, contract W1.1). The six
    // values named after paid modules that stood beside it were removed in
    // T124, and `product_feeds`' own worker flag with them once that module
    // read this instead. Its two values below are D16 §6's free-side
    // remainder, not a pattern to follow.
    processRunsWorkers: runWorkers,
    productFeedsPublicBaseUrl: resolvePublicApiBaseUrl(),
    productFeedsTokenEncryptionKey: process.env['SETTINGS_SECRET_ENCRYPTION_KEY'],
    // The key newsletter confirmation and unsubscribe links are signed with
    // (`specs/117-instance-bring-up/` Phase 6, T6-B1).
    //
    // A **value** rather than a read inside the module, because
    // `NEWSLETTER_TOKEN_SECRET` is declared in this package's own environment
    // declaration. It is a module-named value in a composition root, which
    // `specs/134-paid-module-extraction/` research D16 §2(d) names as the target
    // to converge away from — the module registering it itself, with a default
    // computed from platform-published inputs — and D16 §6 records as a free-side
    // question rather than that feature's. It is not a precedent: the six
    // module-named values that once stood beside it were removed (T124).
    //
    // The fallback chain is the declaration's own sentence: absent outside
    // production, *"newsletter links are signed with the session key instead"* —
    // and an empty value is absent (`./newsletter-token-secret.ts`). In
    // production there is no fallback: the boot refuses an unset key above. The **third** fallback
    // the reference deployment carried — a literal `'newsletter-dev-secret'` —
    // is deliberately not reproduced. It is a shipped default signing key,
    // nothing declares it, and a deployment that reached it signed every
    // confirmation link with a secret that is in this repository.
    newsletterTokenSecret: newsletterTokenSecretFrom(
      process.env['NEWSLETTER_TOKEN_SECRET'],
      process.env['SESSION_COOKIE_SECRET'],
      process.env['NODE_ENV'] === 'production',
    ),
    // Issue #497 — what a listing seals a cursor with when its next position
    // may name a row the client must not learn about (the catalogue's price
    // walk). A platform value rather than a module's: the key is derived from
    // the session key every instance already has, so no module reads it and no
    // operator provisions a new one. Keyed lazily — see `./cursor-seal.ts`.
    cursorSeal: createCursorSeal(process.env['SESSION_COOKIE_SECRET'] ?? ''),
    // The one connection ioredis has put into subscriber mode. Shared, because
    // a subscriber connection cannot serve commands: a per-module one would
    // cost a socket per module and buy nothing.
    redisSubscriber,
    // Modules announce on it; `ctx.subscribe` receives on it. A module that
    // publishes needs it as a registration, not just as a composer option.
    eventBus,
    // The audited write path (Principle XIII). A converted module resolves it
    // like any other platform service.
    commandBus,
    // 176 P2 — so `_lifecycle` can serve the read-only execution plan over it.
    commandHookRegistry,
    // 193 WP-B — so `_lifecycle` can serve the effective forms from it.
    formRegistry,
    // 188 WP-A — so `_lifecycle` can serve the policy-point plan from it.
    policyRegistry,
    // `specs/192-organization-merge/` — what a merge host's Commands call, and the
    // runtime `_lifecycle` starts the runner from.
    recordMergeService: recordMergeRuntime.service,
    recordMergeRuntime,
    // The resolved registry — core manifests plus this deployment's overlay
    // modules plus every installed package. `admin_roles` builds the permission
    // catalogue from it and cannot see it itself: which modules a deployment
    // ships is a composition input, not something a module decides.
    resolvedModuleRegistry: resolvedRegistry,
    auditLogService,
    // Issue #844 — the one non-append write on the audit table, platform-owned
    // beside its writer; the customers retention sweep is its caller.
    auditRedactionService: new AuditRedactionService(em, auditLogService),
    // `specs/178-extensible-columns/` FR-051 — extension attributes on the
    // admin reads of an extensible host, over the declarations this platform's
    // ORM registered and the effective module state.
    schemaExtensionReads: createSchemaExtensionReads({
      declarations: activeSchemaExtensions,
      state: effectiveState,
      // `specs/193-admin-form-extensions/` FR-015 — and the side-table loaders
      // that opt into admin reads.
      loaders: entityExtensionLoaderRegistry,
      // Issue #2078 — a module's `readPermission` asked of this composition's
      // `admin_roles`, which a request's platform scope cannot resolve.
      permissionChecker: containerPermissionChecker(container),
    }),
    // `specs/187-side-table-extensions/` FR-054 — side-table values on the
    // extensible hosts' read ports, over the loaders the modules registered and
    // the effective module state.
    entityExtensionReads: createEntityExtensionReads({
      registry: entityExtensionLoaderRegistry,
      state: effectiveState,
    }),
    storefrontBaseUrl: process.env['STOREFRONT_BASE_URL'] ?? 'http://localhost:3000',
    // No verification-token probe outside a harness.
    organizationsExposeTestProbe: false,
    ...options.values,
  });

  /**
   * The container reads this function makes, against
   * {@link PlatformContainerReads}.
   *
   * A function rather than a captured object, for the reason every accessor in
   * a composition root is one: a gated name resolves per call, so a switched-off
   * owner answers at the call site instead of through a handle this composition
   * is holding.
   */
  const reads = (): PlatformContainerReads => container.cradle as never;

  // Where this call sits no longer decides whether a cache is fresh, and that
  // is the point of D-93. Channel *resolution* is kernel infrastructure for the
  // reason T110 gave: every channel-scoped read depends on it (Principle XII),
  // so it must keep working whether or not an operator wants the administration
  // screens. The module owns the admin CRUD service and its routes.
  const salesChannels = composeSalesChannelsKernel({
    emFactory: em,
    eventBus,
    redis,
    redisSubscriber,
    auditLogService,
    // A governor of a switched-off module governs nothing (FR-073).
    isModulePresent: (moduleId) => effectiveState.isPresent(moduleId),
  });

  // Feature 005 / `specs/117-instance-bring-up/` — and the invariant is this
  // root's because the middleware above is.
  //
  // `registerSalesChannelResolverMiddleware` installs a **global `onRequest`
  // hook** that falls back to `resolver.getSystemDefault()` for every
  // `/api/v1/*` path except `/api/v1/_health`, and that call throws
  // `NoSystemDefaultChannel` — an `HttpError(500, INTERNAL)`, which the error
  // envelope answers *without logging*. So a composition that mounts the
  // resolver and does not guarantee the flagged row serves `500 INTERNAL` to
  // every request and writes nothing about any of them.
  //
  // It stood in the reference deployment's contribution callback until
  // 2026-09-13, which made it a step only a root that *supplies* one performed.
  // An instance supplies none (`contracts/instance-repository.md` R2.4), so
  // every scaffolded instance answered 500 on `/api/v1/_openapi.json` — a route
  // that touches no module and no database — from its first served request.
  // `harness-parity.test.ts` could not see it: production and the harness both
  // ran the reconciler, and the root that did not is the one this repository
  // never composes.
  //
  // **Before `composeModules`**, for the reason the reference deployment's own
  // comment gave: a module registration or an `ctx.onBoot` hook may read the
  // system default (`inventory`'s warehouse/channel pairing,
  // `mfaDefaultChannelIdResolver`), and none of them may observe the registry
  // mid-repair.
  //
  // Feature 072 (T036) — boot reconcilers establish their own scope. This one
  // ran with no ambient tenant context for a long time and survived only
  // because the rows it touches carry no automatic filter; that was an accident
  // of entity classification, not a guarantee.
  const defaultChannelReconciliation = await enterSystemScope(
    'boot: reconcile the default sales channel',
    () => new DefaultChannelReconciler(em, auditLogService).run(),
    { entryPoint: 'boot' },
  );
  if (defaultChannelReconciliation.action === 'warning' && defaultChannelReconciliation.warning) {
    platformLogger().warn(
      { action: defaultChannelReconciliation.action },
      defaultChannelReconciliation.warning,
    );
  }
  // Feature 072 (T118) — the universal settings *reader* is kernel
  // infrastructure: almost every module calls `SettingsService.get`, so it
  // cannot be gated on whether an operator wants the settings screens.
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

  // Secret settings (e.g. prompt_actions API keys) are AES-256-GCM encrypted at
  // rest with SETTINGS_SECRET_ENCRYPTION_KEY. The key is read from the
  // environment once at boot, so a value added to `.env` only takes effect
  // after a restart. Warn loudly here so a missing key is obvious instead of
  // surfacing only as a 500 when an operator tries to save a secret.
  if (!process.env['SETTINGS_SECRET_ENCRYPTION_KEY']) {
    // Boot-time logging path; the Fastify logger is not yet available here.
    console.warn(
      '[settings] SETTINGS_SECRET_ENCRYPTION_KEY is not set — secret settings ' +
        '(e.g. prompt_actions API keys) cannot be saved. Set a base64 32-byte key ' +
        '(openssl rand -base64 32) in the deployment environment and restart the backend.',
    );
  }

  // Feature 072 — the module list, composed in one pass (D-45). Registration
  // resolves nothing, so this call has no opinion about the order the caller
  // assembled; the boot hooks it collects run once, at the bottom of this
  // function, after every contribution below.
  const composedModules = composeModules(moduleEntries, {
    container,
    eventBus,
    // Issue #269 — composition runs before `buildServer`, so there is no
    // `app.log` yet. This is late-bound rather than a snapshot: `buildServer`
    // attaches the application's own pino instance the moment it exists.
    log: platformLogger(),
    interceptorRegistry: apiInterceptors,
    ownership: registrationOwnership,
    // Issue #258 — the modules this deployment is required to have, derived
    // from the manifest set it resolved above rather than written down (D-100).
    requiredModules: requiredModulesFrom(resolvedRegistry.map((entry) => entry.manifest)),
    // Feature 107 (FR-040/FR-041) — **checked, never applied.** The composer
    // emits in its own order and drains decorations once; this asserts that the
    // resulting order was the intended one and refuses when the two disagree.
    decorationOrder: options.decorationOrder,
    // `specs/176-command-hooks-outbox/` P2 — sealed at the end of this call,
    // against data derived from the same manifest set as `requiredModules`.
    commandHookRegistry,
    commandHooks: {
      hookableActions: hookableActionsFrom(resolvedRegistry.map((entry) => entry.manifest)),
      moduleDependencies: moduleDependencyClosureFrom(resolvedRegistry.map((entry) => entry.manifest)),
      // 193 D-300.10, #2027 — the actions whose Commands may declare buyerSelfService.
      buyerSelfServiceActions: buyerSelfServiceActionsFrom(resolvedRegistry.map((entry) => entry.manifest)),
      // 189 D-296.15 — the owner actions each module claims through the owner's
      // port; `composeModules` seals the caller grants from them.
      buyerSelfServiceCalls: buyerSelfServiceCallsFrom(resolvedRegistry.map((entry) => entry.manifest)),
      commandHookOrder: options.commandHookOrder,
    },
    // `specs/192-organization-merge/` — sealed at the end of the call, against
    // the same manifest set.
    mergeRegistry: recordMergeRegistry,
    mergeDeclarations: mergeDeclarationsFrom(resolvedRegistry.map((entry) => entry.manifest)),
    // 189 P1 — sealed after the hook registry, against the same manifest set;
    // the composer adds each entry's origin.
    commandMiddlewareRegistry,
    commandMiddleware: {
      declarations: commandMiddlewareFrom(resolvedRegistry.map((entry) => entry.manifest)),
      moduleDependencies: moduleDependencyClosureFrom(resolvedRegistry.map((entry) => entry.manifest)),
      commandMiddlewareOrder: options.commandMiddlewareOrder,
    },
    // 189 D-296.14 — sealed before the first module registers, from
    // `commandHooks.buyerSelfServiceActions`.
    buyerSelfServiceGrantRegistry,
    // 189 D-296.12 — sealed after the form registry, from its erasures, and
    // before the middleware registry, which reads them back.
    erasureGrantRegistry,
    // 187 B1 — sealed after the middleware registry.
    entityExtensionLoaderRegistry,
    // Issue #3915 — sealed after the grants, against the same manifest set.
    erasurePasses: erasurePassDeclarationsFrom(resolvedRegistry.map((entry) => entry.manifest)),
    // 193 WP-B — sealed after the loader registry, against the same manifest
    // set and the deployment's grants.
    formRegistry,
    forms: formDeclarationsFrom(resolvedRegistry.map((entry) => entry.manifest), options.formOverrideGrants),
    // 188 WP-A — sealed after the form registry, against the same manifest set
    // and the deployment's tie-break and grants; the composer adds the origins.
    policyRegistry,
    policies: {
      policyPoints: policyPointsFrom(resolvedRegistry.map((entry) => entry.manifest)),
      policyContributions: policyContributionsFrom(resolvedRegistry.map((entry) => entry.manifest)),
      moduleDependencies: moduleDependencyClosureFrom(resolvedRegistry.map((entry) => entry.manifest)),
      policyOrder: options.policyOrder,
      policyParticipantGrants: options.policyParticipantGrants,
    },
  });

  // The frozen and archived sets, before the first request can ask them, and
  // their refresh on the merge channel (R-6). Never fatal: a set that failed
  // to load is retried by the periodic reload.
  await enterSystemScope('boot: load record merges', () => recordMergeRuntime.loadFreeze(), { entryPoint: 'boot' });
  await recordMergeRuntime.watch(redisSubscriber);

  const composedContext: ComposedAppContext = {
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
    resolvedModules: resolvedRegistry,
    composed: composedModules,
  };

  // --- the platform's own contributions ------------------------------------
  //
  // The twenty of `composition.ts`' sixty-one whose value expression names no
  // module: a sub-kernel's object, a host value or an environment read. They
  // are contributed here rather than by a caller because a deployment that had
  // to write them would be writing the platform's own wiring — R1.4 — and an
  // instance that forgot one would compose a platform missing a name eleven
  // modules resolve.
  //
  // They go **before** `options.contribute`, so a deployment that genuinely
  // wants a different answer for one of them can still say so.

  // Feature 072 (T110) — the channel-resolution names. The kernel itself is
  // composed above `composeModules`, for the subscriber ordering; what belongs
  // here is the registration, in the one contribution slot.
  composedModules.contribute({
    salesChannelsCache: salesChannels.cache,
    // Feature 120 (FR-015) — the channel-bridge contribution registry. Each
    // module owning a channel-scoped entity type resolves this name from its
    // own boot hook and declares the one bridge table its migrations create;
    // the platform holds no map of the nine. A member nothing registered
    // refuses at the membership call instead of reaching a relation an
    // instance that omits that module does not have.
    salesChannelBridgeRegistry: salesChannels.bridgeRegistry,
    // The membership-governor contribution point (R-10): a register-only facade, so no module can
    // reach `seal`, `tokenModule` or `governing` through the cradle (TM-10); sealed after boot.
    salesChannelMembershipGovernors: salesChannels.membershipGovernors.registrationPort(),
    // The admission checks (issue #3268), contributed and sealed the same way.
    salesChannelMembershipAdmissionChecks: salesChannels.membershipAdmission.registrationPort(),
    // The kernel-reserved membership port. `payment_methods` and
    // `delivery_methods` resolve it to auto-bind a new method to the system
    // default channel; both read it when their routes register.
    salesChannelMembershipPort: salesChannels.membershipService,
    // The channel resolver itself. `inventory` has resolved this name since
    // T129 and neither root registered it, so the channel-scoped storefront
    // stock read threw `AwilixResolutionError` on its first call.
    salesChannelResolutionPort: salesChannels.resolver,
    // Feature 154 — the sales-channel access rule, for the paths that decide
    // it before a request exists for the session in question (sign-in, second
    // factor, federated callback) and for the storefront's access read.
    salesChannelAccessPort: salesChannels.accessPolicy,
    // Feature 154 — the per-Organization permitted-channel cache, which
    // `sales_channels` drops when a channel delete rebinds or drops assignments.
    salesChannelAccessCache: salesChannels.accessCache,
    /**
     * The channel a **channel-scoped** settings read resolves against outside a
     * request (worker, boot hook, CLI): the deployment's system-default sales
     * channel.
     *
     * D-48 removed the `?? null` — the resolver cannot fail to find a default,
     * so this cannot answer "none". The return type stays `string | null`
     * because the *seam* still admits one: a composition may register a
     * resolver of its own that has no channel to offer.
     */
    settingsChannelResolver: async (): Promise<string | null> =>
      (await salesChannels.resolver.getSystemDefault()).id,
    // Feature 072 (wave 2) — the sales-channel code⇄id lookup
    // `google_analytics` resolves. `idByCode` is the kernel resolver's;
    // `codeById` reads the module's own gated `salesChannelsService` port by
    // container name, against the one method it calls.
    salesChannelCodeIdPort: {
      idByCode: async (code: string) => (await salesChannels.resolver.getByCode(code))?.id ?? null,
      codeById: async (id: string) => {
        const { items } = await reads().salesChannelsService.list({});
        return items.find((c) => c.id === id)?.code ?? null;
      },
    },
    // Feature 042 / D-96 — the default channel an MFA challenge is scoped to.
    mfaDefaultChannelIdResolver: async () =>
      (await salesChannels.resolver.getSystemDefault()).id,
  });

  // Feature 072 (T118) — the settings names. The kernel itself is composed
  // above `composeModules`, for the subscriber ordering; what belongs here is
  // the registration, in the one contribution slot.
  composedModules.contribute({
    // The kernel's `SettingsService` already implements the read port.
    settingsReadPort: settings.settingsService,
    // The same cache, seen from the writing side (issue #45). The `settings`
    // module owns the one write seam, so it is the one place that can drop the
    // cache *as part of* the write instead of announcing the write and hoping a
    // subscriber gets there first.
    settingsCache: settings.cache,
    settingsSecretEncryptionKey: process.env['SETTINGS_SECRET_ENCRYPTION_KEY'],
    // Feature 073 — the effective-state reader. Registered here rather than
    // imported inside the module so the dependency direction stays declared in
    // a composition: `_lifecycle` reads this module's `Setting` rows, and this
    // module reads nothing of `_lifecycle`'s.
    settingsModulePresence: {
      presenceOf: (moduleId: string) => effectiveState.presenceOf(moduleId),
      activationControlOwner: (code: string) => effectiveState.activationControlOwner(code),
    },
    // US2 — the delete-integrity guard reaches settings only through this port
    // (Principle I): `SettingsService.listReferencesToConfiguration`.
    credentialsSettingsPort: settings.settingsService,
  });

  // The lazily built manifest registry the contribution below hands `_i18n`.
  let manifestRegistry: ReturnType<typeof buildStaticRegistry> | undefined;

  // Feature 018 — the lifecycle assembly: the orchestrator that answers
  // `GET /api/v1/admin/modules`, and the plugin that arms the
  // `b2b:module:state-changed` subscriber.
  //
  // It is built **here**, for every composition, because nothing in it names a
  // module: an ORM, two Redis clients, the audit log and the resolved manifest
  // set. It used to be the reference deployment's contribution, and an instance
  // contributes nothing (R2.4) — so every scaffolded instance served no module
  // list (`/platform/modules` answered `NOT_FOUND`, which is the screen
  // Principle XVII's operator switch lives on) and armed no subscriber, which
  // left a running API or worker process holding the presence it booted with
  // until it restarted, whatever `module:disable` or another process's
  // activation write had done since. The harness is unaffected: it composes by
  // hand, calls none of this, and keeps `_lifecycle`'s own `undefined` default.
  //
  // No `migrationOwnership`, deliberately. What this orchestrator serves is
  // `status()`; installing, uninstalling, enabling and disabling at deployment
  // level stay CLI-only, and the `module:*` commands build their own. Without
  // the field a hard uninstall is refused naming it, which is the right answer
  // for a path no route reaches.
  const lifecycle = lifecycleModuleFromStaticEntries(
    { orm, redis, redisSubscriber, emFactory: em, auditLog: auditLogService },
    resolvedRegistry,
  );
  composedModules.contribute({
    // The contribution `_lifecycle` mounts its module list on. Absent, the list
    // is not served — which is the harness's composition and no deployment's.
    lifecycleOrchestrator: lifecycle.handle.orchestrator,
    // Principle X — whether this process runs each module's queue consumers.
    // Only the *flag* was ever a deployment decision; the workers themselves
    // are their modules' own (T143a).
    webhooksRunWorkers: runWorkers,
    pwaRunWorkers: runWorkers,
    catalogRunBulkOperationWorker: runWorkers,
    searchRunWorkers: runWorkers,
    // Feature 072 (T127) — whether a wall-clock status sweeper runs.
    priceListsEnableStatusSweeper: true,
    // Feature 072 (wave 2) — the connection a module may build a BullMQ
    // producer queue on. Deliberately a different name from `redis`: "no queue
    // in this composition" is a statement a composition should be able to make
    // rather than something inferred from a missing option.
    moduleQueueRedis: redis,
    // Blog ships no storefront ports today — the factory defaulted this to `{}`
    // and no composition ever passed one.
    blogStorefrontDeps: undefined,
    // Issue #225 — the reading and its generation, contributed as one value.
    // The palette memoises what the reading produced, so a composition that
    // handed over the reading alone would hand over a cache nothing can drop.
    modulePresenceProbe: {
      // Issue #187 — the platform axis, which the palette used to read by
      // joining `module_registrations` itself. `?? false` where the operator
      // axis defaults `true`, and the asymmetry is the tri-state rather than an
      // oversight.
      isPlatformAvailable: (moduleId: string): boolean =>
        effectiveState.presence(moduleId)?.platformAvailable ?? false,
      isActivated: (moduleId: string): boolean =>
        effectiveState.presence(moduleId)?.operatorActivated ?? true,
      version: (): number => effectiveState.presenceVersion(),
    },
    // The accessor `_i18n` walks to reconcile every module's translation
    // bundles (`specs/110-instance-repository/` T141). It is a **default**:
    // both roots in this repository contribute their own below, through
    // `options.contribute`, and an instance contributes nothing at all — R2.4 —
    // so before this it resolved to nothing and the boot died inside `_i18n`'s
    // reconcile with `Could not resolve 'lifecycleManifestRegistry'`.
    //
    // Built lazily and once: a composition that never reads the name pays for
    // no registry, and `buildStaticRegistry` refuses a duplicate module id,
    // which the resolved set cannot hold.
    lifecycleManifestRegistry: (): ReturnType<typeof buildStaticRegistry> =>
      (manifestRegistry ??= buildStaticRegistry(resolvedRegistry)),
    // Feature 072 (T125) — how a committed activation flip propagates: the
    // writing process refreshes itself rather than waiting on its own pub/sub
    // round trip, so the very next request it serves sees the new state.
    lifecycleActivationPropagation: {
      commandBus,
      propagation: {
        refreshLocalState: () => registryCache.refreshFromDb(em),
        publishStateChanged: (payload: Parameters<typeof publishStateChanged>[1]) =>
          publishStateChanged(redis, payload),
        revalidateStorefront: (tags: string[]) =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }).revalidate(tags),
      },
    },
  });

  // --- the actor-shaped ten (T118b, completed by feature 117's Phase 6) -----
  //
  // Nine names that answer one question — *who is asking?* — off `request.actor`
  // and nothing else. They stayed in `backend/src/composition.ts` through T118
  // for a single reason: the `declare module 'fastify'` block that puts `actor`
  // on `FastifyRequest` was `auth`'s, so a platform file reading it would have
  // been a platform file depending on a module (D-52/D-53). T118b moved that
  // declaration to `../http/request-actor.ts` and the shape to
  // `@endora-commerce/contracts`, and the nine came with it. Their value
  // expressions name no module, which is T118's criterion unchanged.
  //
  // **The tenth arrived with `specs/117-instance-bring-up/` Phase 6** and is
  // `customerOrganizationIdResolver`, below. T118b left it in the deployment's
  // `values` saying it stayed because it reads `request.actor` — the very thing
  // T118b moved — so the reason expired in the commit that wrote it, and four
  // modules went on reading a name only two compositions in the world supplied.
  //
  // `ordersAdminScopeResolver` was called the tenth and is not on this list at
  // all: its body decides on `admin_roles.code === 'sales_representative'` over
  // a row it reads from `admin_users`, which is a module's business rule over a
  // module's table. That is a correct reason not to put it here, and the home
  // it points at is `orders`, which registers it since the same phase.
  //
  // **Where a widening appears below it is that site's own.** `request.actor` is
  // decorated by `auth`'s `onRequest` hook; the three audit-context resolvers
  // are called from surfaces a composition can mount without one, and answering
  // the nil-UUID sentinel is what they already did. The five that throw already
  // threw.
  composedModules.contribute({
    // Feature 072 (T143a) — how this platform resolves the acting admin for a
    // module that takes one as an option. `credentials` is the original
    // consumer; the shape is `{ adminUserId }` and the refusal is a 401.
    adminContextResolver: (request: FastifyRequest): { adminUserId: string } => {
      if (request.actor.kind !== 'admin') {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Admin session required.');
      }
      return { adminUserId: request.actor.adminUserId };
    },
    // Feature 072 (wave 2) — how this platform names the acting admin on an
    // audit record: the admin's id, or `null` for a non-admin caller. Six
    // modules each declared an identically-shaped `resolveAuditContext` option
    // and both roots spelled the same closure once per module.
    adminAuditActorResolver: (request: FastifyRequest) => ({
      actorAdminUserId: request.actor.kind === 'admin' ? request.actor.adminUserId : null,
    }),
    // Feature 072 (T127) — `price_lists`' audit context. Unlike
    // `adminAuditActorResolver` this one owes a non-null id, so a caller the
    // admin gate should already have refused falls back to the nil UUID rather
    // than to `null`.
    priceListsAdminAuditContext: (request: FastifyRequest) => {
      const actor = request.actor as Actor | undefined;
      if (actor?.kind !== 'admin') {
        return { actorAdminUserId: NON_ADMIN_AUDIT_ACTOR };
      }
      return { actorAdminUserId: actor.adminUserId };
    },
    // Feature 072 (T142) — `catalog`'s audit context. Same sentinel, plus the
    // impersonation field that module's record carries.
    catalogAdminAuditContext: (request: FastifyRequest) => {
      const actor = request.actor as Actor | undefined;
      if (actor?.kind !== 'admin') {
        // Auditing an anonymous mutation shouldn't happen — the admin gate
        // refuses these — but if it ever does, fall back to a sentinel.
        return { actorAdminUserId: NON_ADMIN_AUDIT_ACTOR };
      }
      return {
        actorAdminUserId: actor.adminUserId,
        impersonatedCustomerAccountId: null,
      };
    },
    /**
     * Feature 072 (wave 2) — how this platform resolves the calling customer,
     * for the five modules that take one as an option.
     *
     * **The refusal below asserts an invariant; it does not describe a business
     * state** (D-178). It was a 422 `organization_required`, introduced by
     * feature 026 US2 for accounts that were allowed to have no Organization.
     * Every transacting customer has one — `customer_accounts.organization_id`
     * is `NOT NULL` and an individual is backed by a personal organisation — so
     * a caller reaching this branch is a broken invariant, and a 422 telling a
     * buyer to attach an Organization they have no way to attach is a lie with
     * a remedy attached.
     *
     * The guard is **kept** rather than deleted: `Actor`'s `organizationId` is
     * `string | null` at this seam and the consumers' input type is
     * `organizationId: string`, so removing the check would push `undefined`
     * through silently. Routes that work *without* an Organization
     * (cart-add, browsing, profile-read) take `cartActorResolver` or read
     * `request.actor` themselves.
     */
    customerContextResolver: (
      request: FastifyRequest,
    ): {
      customerAccountId: string;
      organizationId: string;
      /** The member's organization role, when the auth hook knows it (feature 170, R-15). */
      organizationRoleId: string | null;
      impersonatorAdminUserId?: string | null;
    } => {
      if (request.actor.kind !== 'customer') {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Customer session required.');
      }
      if (!request.actor.organizationId) {
        throw new HttpError(
          500,
          ERROR_CODES.INTERNAL,
          'Invariant violated: a customer account has no Organization (Principle XI).',
          { code: 'customer_account_organization_missing' },
        );
      }
      return {
        customerAccountId: request.actor.customerAccountId,
        organizationId: request.actor.organizationId,
        organizationRoleId: request.actor.organizationRoleId ?? null,
        impersonatorAdminUserId: request.actor.impersonatorAdminUserId ?? null,
      };
    },
    // Feature 072 (wave 3) — how this platform names the calling customer as an
    // id. Unlike `customerContextResolver` it does not require an Organization:
    // it asserts a customer session and nothing more. The four payment gateways
    // each declared an identically-shaped `resolveCustomerAccountId` option.
    customerAccountIdResolver: (request: FastifyRequest): string => {
      if (request.actor.kind !== 'customer') {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Customer session required.');
      }
      return request.actor.customerAccountId;
    },
    // Feature 072 — `carts`' actor, which is the one that answers for an
    // anonymous shopper too: a signed-in customer, else the anonymous cart
    // cookie, else nothing at all. The empty answer is a cart the caller may
    // still create.
    cartActorResolver: (request: FastifyRequest) => {
      if (request.actor.kind === 'customer') {
        return {
          customer: {
            customerAccountId: request.actor.customerAccountId,
            organizationId: request.actor.organizationId,
            organizationRoleId: request.actor.organizationRoleId ?? null,
          },
        };
      }
      const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
      const anon = cookies?.[ANONYMOUS_CART_COOKIE];
      if (anon) return { anonymousToken: anon };
      return {};
    },
    // Feature 072 (T138) — the actor half of what used to be
    // `buildOrgAllowListResolver`: who is asking, as a bare Organization id.
    //
    // **The tenth actor-shaped name, and it arrived three features late**
    // (`specs/117-instance-bring-up/` Phase 6). It was a `values` entry of
    // `backend/src/composition.ts`, and the comment beside it said why: *"it
    // reads `request.actor`, which is `auth`'s `declare module 'fastify'`
    // block — T118b's subject"*. T118b is the merge request that moved the
    // augmentation to `../http/request-actor.ts` and brought the nine above
    // with it; this one was left behind and its stated blocker expired in the
    // same commit. Its value expression names no module, which is T118's
    // criterion unchanged.
    //
    // Four modules read it — `delivery_methods`, `inventory`, `orders` and
    // `payment_methods` — and nothing defaulted it, so a composition that was
    // not `backend/src/composition.ts` did not have it. That is not an
    // override a client declines; it is a name a scaffolded instance cannot
    // resolve, met as a 500 on the first restriction check rather than at boot.
    //
    // **Soft by contract, and the softness is the reason it is its own name.**
    // It answers `null` for anonymous traffic *and* for a Customer with no
    // Organization, where `customerContextResolver` above throws. It is read on
    // restriction checks, and catching that throw to mean "unrestricted" is how
    // a fail-closed gate becomes fail-open. Do not merge the two.
    customerOrganizationIdResolver: (request: FastifyRequest): string | null => {
      const actor = request.actor as Actor | undefined;
      return actor?.kind === 'customer' ? (actor.organizationId ?? null) : null;
    },
    // Feature 072 (T140) — `customers`' own view of the calling customer:
    // the account and its Organization, the second nullable. It is not
    // `customerContextResolver` — self-service profile reads work for an
    // account with no Organization, which is why this one does not assert one.
    customerActorResolver: (request: FastifyRequest) => {
      if (request.actor.kind !== 'customer') {
        throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Customer session required.');
      }
      return {
        customerAccountId: request.actor.customerAccountId,
        organizationId: request.actor.organizationId ?? null,
        organizationRoleId: request.actor.organizationRoleId ?? null,
        // The administrator who opened this session on the customer's behalf,
        // or `null` for the customer's own session: what a change only the
        // account holder may make is refused on.
        impersonatorAdminUserId: request.actor.impersonatorAdminUserId ?? null,
      };
    },
  });

  // The caller's own, in the same window and after the platform's.
  await options.contribute?.(composedContext);

  // The request's tenant context, derived from the authenticated actor
  // (Principle XI). With nothing supplied it is the platform's own mapping over
  // what this composition registered — a customer confined to its organization,
  // an admin to the reach its role resolves to, a bound API key to its binding —
  // and never a context wider than the request's actor may hold. A supplied
  // mapping passes through the same refusal. See
  // `../kernel/actor-tenant-context.ts`.
  const buildTenantContext = tenantContextMappingFor(container, options.buildTenantContext, {
    // Boot-time logging path; the Fastify logger is not yet available here.
    warn: (message) => console.warn(message),
  });

  // Assembled here rather than above the contribution window, and that is a
  // guarantee rather than a placement: a caller adds to `options.plugins` or
  // `options.scopedPlugins` from inside `contribute`, where the value a plugin
  // needs finally exists.
  const modules: ModulePlugin[] = [
    // D-229 — the liveness and readiness probe, which is the platform's own
    // surface and not a module's. It is first so that a reader looking for the
    // one route an orchestrator polls finds it without reading the composer,
    // and the position claims nothing about hooks: Fastify assembles a route's
    // hook chain when the application is readied rather than when the route is
    // registered (D-45), so the request-scope and sales-channel hooks below
    // still see it — and both already exempt this path by name.
    //
    // It goes through `modules` rather than through `buildServer` because the
    // probes close over `orm` and `redis`, which exist here and not there, and
    // every composition root already passes `composition.modules` — including
    // the one `endora new instance` writes. Nothing was asked of a root.
    healthRoutePlugin({ orm, redis }),
    // Issue #2408 — `app.close()` drains every worker the modules attached,
    // before any module's `onClose` hook closes a producer queue those jobs
    // enqueue into, and while the container still resolves.
    workerDrainPlugin(() => composedModules.workers()),
    // Feature 072 — every module's route contribution, in the composer's order.
    //
    // They sit ahead of the root plugins, and that is not an ordering claim:
    // `buildServer` calls each of these with the root instance, so an
    // `onRequest` hook any of them adds is a root hook, and Fastify assembles a
    // route's hook chain when the application is readied rather than when the
    // route is registered (D-45).
    ...composedModules.sink.plugins,
    // Feature 072 (T078) — the auth plugin is `auth`'s own contribution,
    // collected by `ctx.rootPlugin` because it decorates `request.actor` for
    // the whole application rather than contributing routes.
    async (app) => {
      for (const plugin of composedModules.sink.rootPlugins) await plugin(app);
    },
    ...(options.plugins ?? []),
    // Feature 050 / 072 (T027) — establish the ambient TenantContext for every
    // request from the already-authenticated actor (never from request
    // inputs), and open the request's resolution scope. One hook factory,
    // shared with the test kit, so the two cannot drift.
    async (app) => {
      await registerRequestScopeHook(app, { buildTenantContext });
    },
    // Feature 005 — the sales-channel resolver middleware writes the resolved
    // channel into the open request scope, so it mounts after the hook.
    salesChannels.plugin,
    // The boot half of the lifecycle assembly above: arming the pub/sub
    // subscriber that keeps the loaded presence fresh. It registers no route —
    // those are `_lifecycle`'s own, through `ctx.ungatedRoutes` — and it can
    // never fail a boot: a lost channel means stale, and the cache then
    // re-reads PostgreSQL on a timer.
    lifecycle.plugin,
    ...(options.scopedPlugins ?? []),
  ];

  // Feature 004 / T024 — boot-time manifest reconciliation. Walks every
  // module's settings manifest and inserts any missing groups/settings
  // idempotently before the HTTP layer starts serving requests. NEVER deletes
  // (R-1); destructive uninstall is CLI-only.
  //
  // Feature 080 (T046) — the population is `deploymentShippedEntries`, the same
  // core-plus-overlay split D-157.6(b) ruled for the first-boot presence
  // insert. A **package** is excluded for a reason of its own rather than for
  // symmetry: since D-157.6(b) `install` is its only author, and reconciling a
  // stranger's manifest here would let a `SettingCodeConflict` in something an
  // operator merely `pnpm add`ed abort this boot.
  const settingsManifests: ModuleSettingsManifest[] = reads()
    .settingsManifestCollectionPort.collect(deploymentShippedEntries(resolvedRegistry));
  //
  // Issue #700 — the reconciler gets the key and the cache, so a `string` →
  // `secret` upgrade encrypts the values it reclassifies in the same flush and
  // drops what a process cached while they were plaintext.
  const settingsSecretKey = process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] || undefined;
  const reconciler = new ManifestReconciler(em(), {
    secretEncryptionKey: settingsSecretKey,
    cache: settings.cache,
  });
  const reconciliation = await enterSystemScope(
    'boot: reconcile module settings manifests',
    () => reconciler.apply(settingsManifests),
    { entryPoint: 'boot' },
  );
  // Issue #700 — and a database that took such an upgrade *before* the
  // reconciler encrypted anything (#333's S3/GCS credentials) still stores the
  // plaintext. Every boot encrypts any non-envelope value of a `secret` setting,
  // packaged modules' included; an envelope is never touched, so the step is
  // idempotent. Without a key it only warns, naming each code.
  await enterSystemScope(
    'boot: encrypt plaintext secret settings',
    () =>
      backfillPlaintextSecrets(em(), {
        secretEncryptionKey: settingsSecretKey,
        cache: settings.cache,
      }),
    { entryPoint: 'boot' },
  );
  for (const perModule of reconciliation.perModule) {
    if (perModule.orphanSettings.length > 0 || perModule.orphanGroups.length > 0) {
      // Boot-time logging path; the Fastify logger is not yet available here.
      console.warn(
        `[settings] orphan rows for module "${perModule.moduleCode}": ` +
          `${perModule.orphanSettings.length} settings, ${perModule.orphanGroups.length} groups`,
      );
    }
    eventBus.emit('settings.module_reconciled', {
      eventId: `settings.module_reconciled:${perModule.moduleCode}:${Date.now()}`,
      occurredAt: new Date().toISOString(),
      moduleCode: perModule.moduleCode,
      addedCount: perModule.addedGroups + perModule.addedSettings,
      updatedCount: perModule.updatedGroups + perModule.updatedSettings,
      orphanCount: perModule.orphanGroups.length + perModule.orphanSettings.length,
    } as never);
  }

  // The explicit boot phase (FR-021), run **once**, after every registration
  // and every contribution above and before an entry point calls `buildServer`
  // (D-45). That is what makes the rule statable in one sentence: a boot hook
  // may resolve anything, and a contribution goes between `composeModules` and
  // this line.
  //
  // Why one phase rather than several: a contribution registered *after* a boot
  // hook has already run is invisible to that hook, which reads the owning
  // module's default instead and reports nothing — no error, no warning, a
  // value that is simply the wrong one.
  //
  // Issue #52 — and this line is what closes the slot: every `contribute(…)`
  // below it throws `ContributionWindowClosedError` naming the rule, rather
  // than landing somewhere no hook will read.
  await composedModules.runBootHooks();
  // Membership governors register from boot hooks only.
  salesChannels.membershipGovernors.seal();
  salesChannels.membershipAdmission.seal();
  // The bracket opened beside the writer closes here: what a plugin body,
  // a worker or a request widens from now on is not the process start.
  escapeHatchAudit.endBoot();

  return {
    orm,
    redis,
    modules,
    commandBus,
    escapeHatchAudit,
    apiInterceptors,
    container,
    // Bound to the composed object rather than re-implemented: a second way to
    // build a module's context is a second answer about what that module
    // resolves (T042b).
    contextFor: (moduleId) => composedModules.contextFor(moduleId),
    resolvedModules: resolvedRegistry,
    // The assembly is one function's, and what a composition supplies is the
    // three things only a composition holds: its own resolved routing table and
    // the two gated ports the envelope's callbacks read. The twenty lines that
    // used to stand in each root stood character-for-character in both, which
    // is the drift `harness-parity.test.ts` exists for and which issue #234
    // already paid for once.
    errorEnvelope: composeErrorEnvelopeOptions({
      errorTranslationTargets: errorTranslation.targets,
      adminUserReadPort: () => reads().adminUserReadPort,
      translate: () => reads().adminI18nService,
      moduleManifests: resolvedRegistry,
    }),
    // Issue #2408 — the shutdown order (`./shutdown.ts`). Every worker a module
    // attached through `ctx.worker` is drained first, while the container
    // still resolves: awilix 14 refuses uncached resolutions during disposal,
    // so a job left to drain inside a container disposer could not reach a
    // port. `app.close()` has normally drained them already (the `preClose`
    // plugin in `modules`); this second drain covers a composition that never
    // built a server. Then the event bus stops starting dispatches and waits,
    // bounded, for the handlers already running (issue #2500) — they resolve
    // through the container too. Then the modules' event-bus subscriptions go, then the
    // container — whose disposers close what they own and must not resolve —
    // and all of it *before* the Redis sockets go. Idempotent: two shutdown
    // signals share one sequence.
    dispose: createCompositionDispose({
      workers: () => composedModules.workers(),
      eventBus,
      unsubscribes: composedModules.sink.unsubscribes,
      container,
      afterContainer: async () => {
        // After the container and before the ORM closes, so the last records
        // are written rather than printed as unpersisted.
        await escapeHatchAudit.detach();
        // The wake-up's producer queue shares `redis`; close it first.
        await commandOutboxWake.close();
        await recordMergeRuntime.close();
        redis.disconnect();
        redisSubscriber.disconnect();
        await ormLifecycle.close();
      },
    }),
  };
}
