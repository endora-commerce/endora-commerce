/**
 * `./composition` — the platform's sixth subpath, and the one that is **not**
 * public API (feature 109, T010; ruling **D-160.14**, whose full text and
 * measurements are `specs/080-f4-real-scope/contracts/host-package.md` §2.7).
 *
 * ## What is on it
 *
 * The platform symbols a composition root needs and no published barrel
 * carries. The original set was derived two independent ways that agree — a
 * parse of the five barrels' `ExportDeclaration` nodes, and a `tsc` compile of
 * one-line consumers against the built package's `exports` map. Build the
 * server, open the container, register the ORM, compose the settings and
 * sales-channel kernels, reconcile the manifests and the default channel, prime
 * the registry cache, establish or fork a tenant context, attach the logger —
 * and, since `specs/110-instance-repository/` T118, **perform the composition
 * itself**. **Not one of them is an assertion, a fixture or a matcher**, which
 * is why the subpath is called `composition` and not `testing` (§2.7.4).
 *
 * **How many that is is not written here** (D-100). It read *"the 27"* in three
 * places in this file and in the assertion that checks it, and T118 moved the
 * number twice inside one merge request. `HOST_COMPOSITION_SURFACE` in
 * `test/unit/kernel/published-surface.test.ts` is the attribution table, and
 * the barrel is held to it in both directions.
 *
 * ## The rule it carries: no module may name it, ever
 *
 * Production source or test alike. A module package's server-bound test composes
 * a server through the test kit's `composeTestServer`, never through
 * `composeModules`. That is enforced rather than asserted:
 * `check:platform-surface` gives a declared-but-unpublished subpath a third
 * state and a module's reach into one a finding of its own kind
 * (`host-internal-subpath`), which is §2.7.5(a)'s requirement and the reason
 * this subpath is *not* a sixth `PUBLISHED_SUBPATHS` entry — that list is keyed
 * by target file with no subpath dimension, so an entry there would publish
 * `composeModules` out of `kernel/compose.ts` for a module's *relative* reach
 * too, and change nothing the check prints.
 *
 * ## What it is not
 *
 * It is not a widening of the public surface. §1.3's classification is not
 * re-opened, the five public barrels gain nothing, and no entry is deleted from
 * `published-surface.test.ts`' `NOT_PUBLISHED`. The decisive measurement is that
 * **every one of them has zero module-package consumers**,
 * production or test, so publishing any of them would be publishing supported
 * API on the strength of a *harness's* necessity: D-160.8's failure mode
 * arriving through a door D-160.8 did not think to watch.
 *
 * A symbol **graduates** to a public barrel in the merge request that first
 * gives it a module-package **production** consumer, and leaves this subpath in
 * the same merge request (R3.1a — a symbol is never on both). That is derivable
 * on any day and moving a symbol here to a barrel is not a breaking change, so
 * deferring the judgement costs nothing and buys the only merge request in which
 * *"is this public API?"* is answerable.
 *
 * ## Why it re-exports out of three directories, where a barrel may not
 *
 * `kernel/index.ts` says a barrel carries **its own** directory's symbols and
 * nothing else, because each of the five is a package boundary in waiting
 * (D-160.6). This file is deliberately not one: it is the host's composition
 * surface, spanning `http/`, `kernel/` and `tenancy/` because a composition
 * root does. Splitting the platform would leave it where it is, naming three
 * packages, which is exactly what a composition root does today.
 *
 * The specifier each name is re-exported through is the one
 * `backend/test/helpers/test-server.ts` reached it by, so the ruling's own
 * table and this barrel are read against each other symbol by symbol.
 */

// --- the composition itself ----------------------------------------------
// `specs/110-instance-repository/` T118 (R1.4). Every other name here is a
// piece a composition root uses to build a composition; this one **is** the
// composition — the assembly sequence a deployment used to write out, and the
// single contribution slot it hands its own values through.
//
// `AppComposition` and `AppOrmLifecycle` are deliberately **not** here.
// R3.1a's second direction: a name no consumer outside the platform imports is
// surface parked against a future need. Both are reachable through
// `ComposeAppOptions` for `tsc`, and a caller builds the object literal without
// naming either — measured on the one consumer there is.
export {
  composeApp,
  type ComposeAppHandle,
  type ComposeAppOptions,
  type ComposedAppContext,
} from './compose-app.js';
// Issue #497 — the cursor seal both composition roots register as the
// `cursorSeal` value. A module never builds one: it resolves the value and
// declares the narrow shape it uses in its own cradle, which is why the
// `CursorSeal` type is not here (R3.1a: no consumer outside the platform names it).
export { createCursorSeal } from './cursor-seal.js';

// --- http ---------------------------------------------------------------
// What an entry point does with a refusal: print the sentence, exit 1
// (`overlay/overlay-schema.ts`). Here because the wiring files that call it
// already import this barrel. `refuseOverlaySchema` is the 0.112.0 `migrate`
// wiring's, kept as a deprecated no-op for the upgrade's first run.
export { exitOnRefusal, refuseOverlaySchema } from '../overlay/overlay-schema.js';

export { buildServer, type ModulePlugin } from '../http/server.js';
export { ApiInterceptorRegistry } from '../http/interceptors/index.js';
// `registerErrorEnvelope` attaches the envelope to a Fastify instance the root
// built. `./http` carries `HttpError`, which is what a module raises, and not
// this — a module does not own an app to attach anything to.
export { registerErrorEnvelope } from '../http/error-envelope.js';
// D-229 — the liveness probe is the platform's own surface. It is here and not
// on `./http` for the same reason `registerErrorEnvelope` is: a composition
// root puts it in the `modules` array it hands to `buildServer`, and a module
// has no such array. Both roots call it — `composeApp` and the test kit — so
// the harness composes the route production serves rather than a second
// hand-written copy of it.
// Two names only: `healthRoutePlugin`, which both roots put into their
// `modules` array, and `healthResponseSchema`, which the contract test parses
// the answer with. The probes factory, the registrar and the three types stay
// inside the package — R3.1a refuses a name no consumer outside the platform
// imports, and nothing outside builds a probe of its own.
export { healthResponseSchema, healthRoutePlugin } from '../http/health.js';
// The proxy trust level is a deployment input the root reads off the
// environment and hands to `buildServer`; a module never sees it.
export { parseTrustedProxy, type TrustedProxy } from '../http/trusted-proxy.js';

// --- kernel: the container and the composition pass ----------------------
export {
  createRootContainer,
  registerOrm,
  registerValues,
  type KernelContainer,
} from '../kernel/container.js';
export {
  composeModules,
  ModuleCompositionError,
  type DecorationRecord,
  type ModuleEntry,
} from '../kernel/compose.js';
// The context the host constructs and hands a module, the sink it collects the
// module's registrations in, and the three refusals composition raises at the
// root. `NOT_PUBLISHED` already names the first three *composition*, which is
// this subpath's own word; the decoration errors join them because a decoration
// is asserted by the composer over a registration a module made, so the throw
// lands in the root's stack and never in the module's.
export {
  createModuleContext,
  createModuleRegistrationSink,
  AmbiguousDecorationError,
  ForeignDecorationError,
  PackageDecorationNotOfferedError,
  createRegistrationOwnership,
  type ModuleRegistrationSink,
} from '../kernel/module-context.js';
export { registerRequestScopeHook } from '../kernel/request-scope-hook.js';
export { platformLogger } from '../kernel/logging.js';
// `absolutizePublicUrl` was here — the absolutiser a root applied to a
// configured public base URL — and D-223 removed its last consumer. The
// composition root had two call sites, for the `pwa` asset bridge and the
// transactional-email asset URL; `assets_library` resolves the origin itself
// now and returns absolute URLs, so no application rebases one. `./kernel`
// still carries the factory types and the configuration refusal, which is what
// a module reads.
//
// `AdminActorPromotion` came off for the same reason when T118c drained
// `mfaActorBridge`. The barrel is held to its consumers **both** ways, so a
// name nobody names comes off rather than standing as parked surface; the
// declaration itself is untouched in `../kernel/public-api-base-url.js`, and it
// returns here the day an application needs it again. Neither branch is ever
// wrong alone: one merge request adds a name because a consumer exists, another
// removes the consumer.

// --- kernel: the lifecycle a root primes and reconciles -------------------
export { registryCache, publishStateChanged } from '../kernel/lifecycle/registry-cache.js';
export { activationDeclarationsFrom } from '../kernel/lifecycle/activation-resolver.js';
// Feature 132 — the family derivation, beside the two above and for the same
// reason: a composition root calls it once, before the first module registers.
// `ContestedCapabilityError` is deliberately **not** re-exported here. Nothing
// outside the platform catches it — the refusal is a boot that stops, printed at
// the terminal of whoever assembled the deployment — and this barrel is
// reconciled against its consumers in both directions, so a name nobody imports
// belongs on it no more than a name nobody published.
export { capabilityRegistryFrom } from '../kernel/lifecycle/capability-registry.js';
export { requiredModulesFrom } from '../kernel/lifecycle/required-modules.js';
// `specs/176-command-hooks-outbox/` P2 — the command-hook registry a root builds
// once, hands its `CommandBus` and `composeModules`, and the two derivations it
// seals the registry against. Beside `requiredModulesFrom` for its reason: a
// root derives them from the manifests it resolved, and a module never does —
// it registers through `ctx.commandHooks`.
export { CommandHookRegistry } from '../commands/hooks/registry.js';
export {
  buyerSelfServiceActionsFrom,
  buyerSelfServiceCallsFrom,
  commandMiddlewareFrom,
  hookableActionsFrom,
  keepNetworkDetailsObjectTypesFrom,
  moduleDependencyClosureFrom,
} from '../kernel/lifecycle/command-hook-inputs.js';
// `specs/189-command-middleware/` P1 — the command-middleware registry a root
// builds once and hands its `CommandBus` and `composeModules`, beside the hook
// registry for the hook registry's reason; `commandMiddlewareFrom` (above) is
// the declarations it is sealed against.
export { CommandMiddlewareRegistry } from '../commands/middleware/registry.js';
// `specs/189-command-middleware/` D-296.12 — the erasure-grant registry a root
// builds once and hands its `CommandBus` and `composeModules`, beside the
// middleware registry: the composer seals it from the declared erasures, and the
// bus binds each erasure Command's grant against it.
export { ErasureGrantRegistry } from '../commands/erasure-grant.js';
// Issue #3915 — what `composeModules` judges the erasure passes against, derived
// by a root from its manifests. The registry itself is the composer's; the test
// kit's `composeModuleForTest` builds one for a single module.
export { ErasurePassRegistry, erasurePassDeclarationsFrom } from '../kernel/erasure-pass.js';
// `specs/189-command-middleware/` D-296.14 — the buyer-self-service grant
// registry a root builds once and hands its `CommandBus` and `composeModules`,
// beside the erasure-grant registry: the composer seals it from the manifests'
// `buyerSelfServiceActions`, and the bus binds each claim against it.
export { BuyerSelfServiceGrantRegistry } from '../commands/buyer-self-service-grant.js';
// `specs/189-command-middleware/` D-296.15 — the buyer-self-service call grant
// registry. `composeModules` builds and seals its own from
// `commandHooks.buyerSelfServiceCalls` (`buyerSelfServiceCallsFrom`, above), and
// no bus reads it, so a root never builds one; the test kit's
// `composeModuleForTest` and `sealedBuyerSelfServiceCallGrants` do.
export { BuyerSelfServiceCallGrantRegistry } from '../commands/buyer-self-service-call-grant.js';
// `specs/187-side-table-extensions/` B1 — the side-table loader registry a root
// builds once from its manifests' `extends` and hands `composeModules`, and the
// reads service it registers as `entityExtensionReads` over it. The test kit's
// `composeTestServer` is the consumer outside this package.
export {
  EntityExtensionLoaderRegistry,
  entityExtensionDeclarationsFrom,
  // Issue #2078 — the permission vocabulary a loader's or a column
  // declaration's `readPermission` is judged against at seal.
  entityExtensionPermissionsFrom,
} from '../kernel/entity-extensions/registry.js';
export { createEntityExtensionReads } from '../kernel/entity-extensions/reads.js';
// Issue #2078 — `admin_roles`' checker over a composed container, for the
// schema-extension reads a root builds (`composeTestServer` is the consumer
// outside this package): a request's platform scope cannot resolve it.
export { containerPermissionChecker } from '../kernel/forms/permissions.js';
// `specs/193-admin-form-extensions/` WP-B — the form registry a root builds once
// and hands `composeModules` (which seals it and attaches it to the hook
// registry), and the declarations it is sealed against, derived from the
// manifests beside `hookableActionsFrom`. The test kit's `composeTestServer` is
// the consumer outside this package.
export { FormRegistry } from '../kernel/forms/registry.js';
export { formDeclarationsFrom } from '../kernel/forms/inputs.js';
// `specs/188-policy-points/` WP-A — the policy registry a root builds once and
// hands `composeModules` (which seals it with the origin map it resolves), and
// the two declarations it is sealed against, derived from the manifests beside
// `hookableActionsFrom`. The test kit's `composeTestServer` and its `policies`
// helpers are the consumers outside this package.
export { PolicyRegistry, policyContributionsFrom, policyPointsFrom } from '../kernel/policies/registry.js';
// `specs/176-command-hooks-outbox/` P3 — the outbox's host half. The wake-up
// is what both roots hand their `CommandBus`; the entity class is here for
// `ModuleRegistration`'s reason (the generated entity registry names it, and no
// module may); the store, the drain and one tick are what a test drives
// against Postgres without a worker, which is how the shared test server runs.
// `PermanentOutboxFailure`, the one name a handler author needs, is on
// `./commands`.
export { createCommandOutboxWake } from '../commands/outbox/wake.js';
export { CommandOutboxEntry } from '../commands/outbox/command-outbox-entry.entity.js';
export { PostgresOutboxStore } from '../commands/outbox/store.js';
export { drainCommandOutbox } from '../commands/outbox/drain.js';
export { runCommandOutboxDrainTick } from '../commands/outbox/drain-worker.js';
// `specs/192-organization-merge/` — the record merge's host half: the registry
// a root hands `composeModules`, the declarations it seals against, the runtime
// it builds and registers, the entity classes the generated registry names, and
// the kernel's own (kept) participations the static check reads beside the
// modules' declarations. A module reaches none of these; a host resolves
// `recordMergeService` and a participant registers through `ctx.merge`.
export { RecordMergeRegistry } from '../kernel/merge/registry.js';
export { mergeDeclarationsFrom } from '../kernel/merge/declarations.js';
export { createRecordMergeRuntime, type RecordMergeRuntime } from '../kernel/merge/runtime.js';
export { KERNEL_MERGE_PARTICIPATIONS } from '../kernel/merge/completeness.js';
export { RecordMerge } from '../kernel/merge/record-merge.entity.js';
export { RecordMergeStep } from '../kernel/merge/record-merge-step.entity.js';
export { RecordMergeLock } from '../kernel/merge/record-merge-lock.entity.js';
/** Issue #3966 — how each erasure pass ended; an entity, so that an application's ORM carries its table. */
export { ErasurePassRunRecord } from '../kernel/erasure-pass-run.entity.js';
// `specs/110-instance-repository/` T119c. The platform-availability row itself —
// the entity class `module_registrations` is mapped by. It is here and **not** on
// `./kernel`, and that is `host-package.md` §1.3's **A** classification applied
// rather than revised: **A** means *not public API*, `./composition` is not
// public API, and the registry cache a root primes off these rows is on this
// barrel two lines above. Putting the class on `./kernel` would let every module
// package name the row that records whether its siblings are installed, which is
// the reach §1.3 refused.
//
// It is on a barrel at all because the entity registry a build ships has to name
// it: `db/entities-registry.generated.ts` hands MikroORM this class, and until
// this export existed the generator could name it only by relative path into
// `packages/platform/dist/`, which resolves in this checkout and in no client's.
// One unaddressable class was enough to hold the other five — all on `./kernel`
// already — to the same spelling, so this single export is what let all six
// become bare specifiers and all six shims go.
export { ModuleRegistration } from '../kernel/lifecycle/module-registration.entity.js';
// The `schema_extensions` ledger row (`specs/178-extensible-columns/` FR-022) —
// here for `ModuleRegistration`'s reason: the generated entity registry has to
// name it, and no module may (the ledger is written by the generated migration
// step and the audited drop command only).
export { SchemaExtensionElement } from '../kernel/schema-extensions/schema-extension-element.entity.js';

// --- kernel: the sub-kernels a root composes ------------------------------
export { composeSettingsKernel, type SettingsKernel } from '../kernel/settings/compose.js';
export { ManifestReconciler } from '../kernel/settings/manifest-reconciler.js';
export { backfillPlaintextSecrets } from '../kernel/settings/plaintext-secret-backfill.js';
export {
  composeSalesChannelsKernel,
  type SalesChannelsKernel,
} from '../kernel/sales-channels/compose.js';
export { DefaultChannelReconciler } from '../kernel/sales-channels/default-channel-reconciler.js';
// T118 — `createRequestLanguageResolver` left this barrel with the assembly that
// wrapped it. Both roots constructed it; neither does now, because the whole
// error-envelope assembly is one platform function, and R3.1a's rule cuts both
// ways — a name here with no consumer outside the platform is surface parked
// against a future need, which is what `published-surface.test.ts`' second
// direction refuses. The resolver is still the ladder; it is simply no longer a
// composition root's to construct.
export { composeErrorEnvelopeOptions } from '../kernel/i18n/error-envelope-options.js';
export { AuditLogService } from '../kernel/audit/audit-log-service.js';
export { AuditRedactionService } from '../kernel/audit/audit-redaction-service.js';

// --- tenancy: establishing and forking a context --------------------------
export { forkScopedEm } from '../tenancy/scoped-em.js';
export { resolveTenantContext, systemTenantContext } from '../tenancy/resolve-tenant-context.js';
// The actor → context mapping `composeApp` runs with, for a root that composes
// through the test kit rather than `composeApp` — the backend harness does — so
// that root scopes a request with the platform's mapping and its refusal rather
// than a copy of them (`specs/203-request-scope-anonymous/`). It replaced
// `adminScopeOrUnresolved`, which the harness needed only while it wrote its own
// admin arm.
export { tenantContextMappingFor } from '../kernel/actor-tenant-context.js';
