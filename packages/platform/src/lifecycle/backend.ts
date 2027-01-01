import type {
  AdminI18nTranslatePort,
  MfaDeactivationGuardPort,
  MfaEnrolmentCountPort,
  ModuleManifest,
  SurfaceFlagsReadPort,
} from '@endora-commerce/contracts';
import { readSurfaceFlags } from './surface-flags.js';
import { effectiveState } from '../kernel/lifecycle/effective-state.js';
import type { SettingsReadPort } from '../kernel/ports/settings.js';
import type { ModuleContext } from '../kernel/index.js';
import { lazyPort } from '../kernel/index.js';
import type { ApiInterceptorRegistry } from '../http/interceptors/index.js';
import type { FastifyInstance } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import type { CommandHookRegistry } from '../commands/hooks/registry.js';
import type { FormRegistry } from '../kernel/forms/registry.js';
import type { PolicyRegistry } from '../kernel/policies/registry.js';
import type { CommandBus } from '../commands/command-bus.js';
import { startCommandOutboxDrain } from '../commands/outbox/drain-worker.js';
import { PostgresOutboxStore } from '../commands/outbox/store.js';
import type { ErasurePassRegistry } from '../kernel/erasure-pass.js';
import type { RecordMergeRuntime } from '../kernel/merge/runtime.js';
import { startErasureWhileOff } from './erasure-while-off-worker.js';
import { registerApiDescriptionRoutes } from './routes.api-description.js';
import { registerPlatformInfoRoutes } from '../http/platform-info.js';
import type { RequireAdminFactory } from '../kernel/ports/require-admin.js';
import {
  registerApiInterceptorAdminRoutes,
  registerCommandHookAdminRoutes,
  registerPolicyPointAdminRoutes,
  registerCommandOutboxAdminRoutes,
  registerEffectiveFormsRoutes,
  registerFormExtensionsAdminRoutes,
  registerLifecycleAdminRoutes,
  registerModulePresenceRoutes,
  type LifecycleAdminDeps,
  type ModulePresenceAdminDeps,
  watchFormLayoutChanges,
} from './routes.admin.js';
import { registerModulePresenceStorefrontRoutes } from './routes.storefront.js';

/**
 * `_lifecycle` — the module remainder, after the wrappers and the registry
 * became kernel-owned (feature 072, wave 2, T125).
 *
 * What converts is the **route half**: the presence projections, the activation
 * write, the interceptor admin screen and the module list. The orchestrator does
 * not, and the reason is not squeamishness — it is the one collaborator whose
 * absence is a real composition, not a degraded one. The test harness runs no
 * orchestrator on purpose: it never populates `module_registrations`, and a
 * refresh from the database would blank the seeded enabled-set and take every
 * gated route down mid-run. So the orchestrator is a contribution, and the
 * module list mounts only where one exists. `composeApp` makes it for every
 * deployment — the reference one and a scaffolded instance alike — and the
 * harness, which composes by hand, makes none.
 *
 * **Every route here is ungated, and that is the point of the module.** Gating
 * the presence projection on `_lifecycle`'s own presence is the circle D-36 was
 * decided to break: an operator who has switched something off reaches
 * `/platform/modules` to switch it back on, and that screen must answer when
 * the rest of the platform does not. `routes.admin.ts` already said as much in
 * a comment ("registered outside `defineModuleRoutes`"); `ctx.ungatedRoutes`
 * makes it a declaration with a reason attached rather than an omission.
 *
 * Both roots mounted these by hand — production through
 * `lifecycleModuleFromStaticEntries`, the harness through three direct calls
 * with its own propagation shape. That divergence is what this file removes:
 * the routes are registered once, and what differs between compositions is
 * named (`lifecycleActivationPropagation`, `lifecycleOrchestrator`).
 */

/** What `_lifecycle` resolves from the container, and the names it owns. */
export interface LifecycleCradle {
  readonly requireAdmin: RequireAdminFactory;
  readonly apiInterceptors: ApiInterceptorRegistry;
  /**
   * The composition's command-hook registry (176 P2), registered by both roots
   * beside `commandBus`. Read only when the root registered it: a composition
   * that wires no hooks serves no execution plan.
   */
  readonly commandHookRegistry?: CommandHookRegistry;
  /**
   * The composition's form registry (`specs/193-admin-form-extensions/` WP-B),
   * registered by both roots. Read only when the root registered it.
   */
  readonly formRegistry?: FormRegistry;
  /**
   * The composition's policy registry (`specs/188-policy-points/` WP-A),
   * registered by both roots. Read only when the root registered it.
   */
  readonly policyRegistry?: PolicyRegistry;
  /** The subscriber-mode connection every root registers; read only when it is there. */
  readonly redisSubscriber?: Redis;
  /** The Command Bus every root registers; the outbox retry runs through it. */
  readonly commandBus: CommandBus;
  /**
   * How a committed activation flip reaches the rest of the deployment:
   * refreshing local state, publishing to other processes, dropping the
   * storefront's cache. Root-shaped because the harness refreshes through the
   * cache seam rather than the database — see the note above.
   */
  readonly lifecycleActivationPropagation: NonNullable<
    ModulePresenceAdminDeps['activation']
  >;
  /**
   * Contribution point, filled by `composeApp`: absent in a composition that
   * boots no orchestrator — the test harness, and nothing an operator runs — and
   * the module list is then not served. The projections still are — rendering a
   * correct navigation must not depend on being able to install anything.
   */
  readonly lifecycleOrchestrator: LifecycleAdminDeps['orchestrator'] | undefined;
  /** The scoped-EM factory every root registers with the ORM. */
  readonly emFactory: () => EntityManager;
  /** Whether this process runs queue consumers; read only when the root registered it. */
  readonly processRunsWorkers?: boolean;
  /** The connection a consumer is built on; read only when the root registered it. */
  readonly moduleQueueRedis?: Redis | undefined;
  /**
   * The record merge's runtime (`specs/192-organization-merge/`), registered by
   * a root that composes the merge mechanism; read only when it did.
   */
  readonly recordMergeRuntime?: RecordMergeRuntime;
  /** The composition's erasure passes (issue #3915), registered by the composer. */
  readonly erasurePassRegistry: ErasurePassRegistry;
}

/**
 * Start the command outbox drain (`specs/176-command-hooks-outbox/` P3,
 * research R-18) where this process runs workers and the root offers a queue
 * connection and a command-hook registry. `_lifecycle` is the platform's
 * resident, non-deactivatable module, so `ctx.worker` gives the consumer the
 * platform's shutdown and reconcile path without it ever being switched off
 * with a feature. Per-row presence is the **handler's** module's, decided
 * inside the drain.
 *
 * Each value is asked of the container rather than resolved, because the roots
 * differ in what they register: the shared test server registers no queue
 * connection and runs no worker, and a root with no registry has no handler
 * to deliver to.
 */
async function startOutboxDrain(ctx: ModuleContext, app: FastifyInstance): Promise<void> {
  const cradle = ctx.cradle<LifecycleCradle>();
  if (!('commandHookRegistry' in cradle) || !('processRunsWorkers' in cradle) || !('moduleQueueRedis' in cradle)) {
    return;
  }
  await startCommandOutboxDrain({
    processRunsWorkers: cradle.processRunsWorkers === true,
    moduleQueueRedis: cradle.moduleQueueRedis,
    store: new PostgresOutboxStore(cradle.emFactory),
    handlers: cradle.commandHookRegistry as CommandHookRegistry,
    log: ctx.log,
    attach: (worker) => ctx.worker(worker, { logger: app.log }),
    onClose: (close) => {
      app.addHook('onClose', close);
    },
  });
}

/**
 * Start the record-merge runner (`specs/192-organization-merge/` research R-2,
 * R-10) where this process runs workers: the consumer of `platform.record-merge`,
 * the repeatable catch-up and the presence-driven catch-up. `_lifecycle` for
 * the outbox drain's reason — the platform's resident, non-deactivatable
 * module, whose `ctx.worker` gives the consumer the platform's shutdown path.
 * Per-step presence is the participant's own, decided by the runner.
 */
async function startRecordMergeRunner(ctx: ModuleContext, app: FastifyInstance): Promise<void> {
  const cradle = ctx.cradle<LifecycleCradle>();
  if (!('recordMergeRuntime' in cradle) || !('processRunsWorkers' in cradle)) return;
  const runtime = cradle.recordMergeRuntime as RecordMergeRuntime;
  await runtime.startWorker({
    processRunsWorkers: cradle.processRunsWorkers === true,
    attach: (worker) => ctx.worker(worker, { logger: app.log }),
    onClose: (close) => {
      app.addHook('onClose', close);
    },
  });
}

/**
 * Start the daily erasure for modules that are off (issue #3915) where this
 * process runs workers. `_lifecycle` for the outbox drain's reason: it is never
 * off itself, so the clock does not stop with the module it runs for.
 */
async function startErasurePasses(ctx: ModuleContext, app: FastifyInstance): Promise<void> {
  const cradle = ctx.cradle<LifecycleCradle>();
  if (!('processRunsWorkers' in cradle) || !('moduleQueueRedis' in cradle)) return;
  await startErasureWhileOff({
    passes: cradle.erasurePassRegistry,
    processRunsWorkers: cradle.processRunsWorkers === true,
    moduleQueueRedis: cradle.moduleQueueRedis,
    attach: (worker) => ctx.worker(worker, { logger: app.log }),
    onClose: (close) => {
      app.addHook('onClose', close);
    },
  });
}

/**
 * `specs/209-quote-led-crm/` R-11 — the declared surface flags' global values, read per call.
 * Declarations come from the resolved registry, the values through the kernel's settings reader;
 * a failed read is logged with the full error and leaves that flag out (judged by its default, `false`).
 */
function surfaceFlagsReader(
  ctx: ModuleContext,
  log: { error(details: Record<string, unknown>, message: string): void },
): SurfaceFlagsReadPort {
  return {
    read: () => {
      const cradle = ctx.cradle<Record<string, unknown>>();
      return readSurfaceFlags({
        manifests: () =>
          'resolvedModuleRegistry' in cradle
            ? (cradle['resolvedModuleRegistry'] as readonly { readonly manifest: ModuleManifest }[]).map(
                (entry) => entry.manifest,
              )
            : [],
        isPresent: (moduleId) => effectiveState.isPresent(moduleId),
        read: (code, schema) => lazyPort<SettingsReadPort>(ctx, 'settingsReadPort').get(code, null, schema),
        log,
      });
    },
  };
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    // Contribution point, absent by default: no orchestrator, no module list.
    lifecycleOrchestrator: ctx
      .asFunction((): LifecycleCradle['lifecycleOrchestrator'] => undefined)
      .singleton(),
    // R-11 — the surface flags for a server-side reader of `whenSetting` (the command palette).
    // `_lifecycle` is never absent, so this name never gates.
    surfaceFlagsReadPort: ctx.asFunction((): SurfaceFlagsReadPort => surfaceFlagsReader(ctx, ctx.log)).singleton(),
  });

  ctx.ungatedRoutes(
    'The module presence projection and the activation write: an operator reaches ' +
      '/platform/modules precisely when something is switched off, so gating this surface on ' +
      "this module's own presence is the circle D-36 exists to break — including the case " +
      'where the module that is off is this one.',
    async (app) => {
      const cradle = ctx.cradle<LifecycleCradle>();

      registerApiInterceptorAdminRoutes(app, {
        registry: cradle.apiInterceptors,
        requireAdmin: cradle.requireAdmin,
      });

      // `'commandHookRegistry' in cradle` asks the container rather than
      // resolving: a root that wires no hooks registers no registry.
      if ('commandHookRegistry' in cradle) {
        registerCommandHookAdminRoutes(app, {
          registry: cradle.commandHookRegistry as CommandHookRegistry,
          requireAdmin: cradle.requireAdmin,
        });
        // `specs/188-policy-points/` FR-015 — the policy-point plan, beside the
        // hook plan, when the root registered the registry.
        if ('policyRegistry' in cradle) {
          registerPolicyPointAdminRoutes(app, {
            registry: cradle.policyRegistry as PolicyRegistry,
            requireAdmin: cradle.requireAdmin,
          });
        }
        // The outbox is the registry's afterCommit half: a composition that
        // wires no hooks writes no rows, so it serves no operator list either.
        registerCommandOutboxAdminRoutes(app, {
          requireAdmin: cradle.requireAdmin,
          commandBus: cradle.commandBus,
          em: cradle.emFactory,
        });
      }

      registerModulePresenceRoutes(app, {
        requireAdmin: cradle.requireAdmin,
        activation: cradle.lifecycleActivationPropagation,
        // The one live datum on the deactivation-confirmation screen: how many
        // people hold a second factor. `mfa` owns `mfa_enrolments`, so it
        // answers the question rather than this surface querying its table.
        // The route probes `mfa`'s presence before it calls — the count is read
        // while the module is still on, which is what the dialog is for.
        mfaEnrolmentCount: lazyPort<MfaEnrolmentCountPort>(ctx, 'mfaEnrolmentCountPort'),
        // Asked before `mfa` is switched off: a switch-off while administrators
        // are required to use a second factor is refused, so the requirement
        // is turned off as its own change first.
        mfaDeactivationGuard: lazyPort<MfaDeactivationGuardPort>(ctx, 'mfaDeactivationGuardPort'),
        // `specs/209-quote-led-crm/` R-11 — the declared surface flags' global
        // values, read per request so a settings write shows on the next
        // presence refresh. Declarations come from the resolved registry, the
        // values through the kernel's settings reader; a failure is logged and
        // leaves the flag out rather than failing this route.
        // The same reader the palette's `admin_actions` resolves as `surfaceFlagsReadPort`,
        // so the sidebar and the palette cannot disagree about a flag.
        surfaceFlags: () => surfaceFlagsReader(ctx, app.log).read(),
      });

      registerModulePresenceStorefrontRoutes(app);

      const orchestrator = ctx.cradle<LifecycleCradle>().lifecycleOrchestrator;
      if (orchestrator !== undefined) {
        await registerLifecycleAdminRoutes(app, {
          orchestrator,
          requireAdmin: cradle.requireAdmin,
          erasures: ctx.cradle<LifecycleCradle>().erasurePassRegistry,
          // Issue #1809 — each module's name, description and lock reason in the
          // reader's language. `_i18n` is non-deactivatable; a refusal still
          // answers the manifest's English, since this route is ungated.
          translate: (moduleId, key, language) =>
            lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(moduleId, key, language),
        });
      }
    },
  );

  // The command outbox drain's consumer and schedule. Attached where `app.log`
  // exists, as every worker in the tree is — this is where a
  // `BACKEND_ROLE=worker` process reaches too.
  ctx.routes(async (app) => {
    await startOutboxDrain(ctx, app);
    await startRecordMergeRunner(ctx, app);
    await startErasurePasses(ctx, app);
  });

  ctx.ungatedRoutes(
    'The effective admin forms (specs/193-admin-form-extensions/ FR-023): what every present ' +
      "module changes about a core form, read by every admin screen that renders one, on the " +
      "module-presence projection's terms. Gating it on this module would leave every form " +
      'without its overrides exactly when an operator is repairing presence; what each module ' +
      'contributes is already filtered by its own presence.',
    async (app) => {
      const cradle = ctx.cradle<LifecycleCradle>();
      // Asked of the container rather than resolved: a root that composes no
      // form registry serves no effective forms.
      if (!('formRegistry' in cradle)) return;
      const registry = cradle.formRegistry as FormRegistry;
      registerEffectiveFormsRoutes(app, { registry, requireAdmin: cradle.requireAdmin });
      // FR-024 — every process drops its memo on an operator layout write.
      if ('redisSubscriber' in cradle) await watchFormLayoutChanges(cradle.redisSubscriber as Redis, registry, ctx.log);
    },
  );

  ctx.ungatedRoutes(
    'The form-extensions report (specs/193-admin-form-extensions/ FR-072, D-300.68): what every ' +
      'composed module declares about each form, with which of those modules are switched off. ' +
      "It reports on module presence, so gating it on a module's presence is the circle D-36 " +
      'exists to break; who reads it is decided by platform.modules.read.',
    (app) => {
      const cradle = ctx.cradle<LifecycleCradle>();
      // As the effective forms: a root that composes no form registry serves neither.
      if (!('formRegistry' in cradle)) return;
      registerFormExtensionsAdminRoutes(app, { registry: cradle.formRegistry as FormRegistry, requireAdmin: cradle.requireAdmin });
    },
  );

  ctx.ungatedRoutes(
    'Which release this platform is: a fact about the platform itself, read by the admin ' +
      'header on every screen. There is no module whose absence should take it away, and ' +
      'gating it on this one would blank the version exactly when an operator is being asked ' +
      'for it.',
    (app) => {
      registerPlatformInfoRoutes(app, {
        requireAdmin: ctx.cradle<LifecycleCradle>().requireAdmin,
      });
    },
  );

  ctx.ungatedRoutes(
    'The API description: a fact about the platform itself, generated from every route this ' +
      'server registered. No module owns it, and gating it on one would take the description ' +
      'of every other module away with it. Who reads it is decided by its own permission, ' +
      'platform.api_description.read, not by module presence.',
    (app) => {
      registerApiDescriptionRoutes(app, {
        requireAdmin: ctx.cradle<LifecycleCradle>().requireAdmin,
        document: () => app.apiDescription(),
      });
    },
  );
}
