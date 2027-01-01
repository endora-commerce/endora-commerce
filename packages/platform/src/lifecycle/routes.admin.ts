import type { FastifyInstance } from 'fastify';
import {
  ERROR_CODES,
  isUuidShape,
  MFA_SETTING_CODES,
  AdminModulePresenceResponseSchema,
  ModuleActivationRequestSchema,
  ModuleActivationResponseSchema,
  ModuleDeactivationImpactSchema,
  ModuleListQuerySchema,
  ModuleListResponseSchema,
  apiInterceptorListSchema,
  CommandHookPlanResponseSchema,
  PolicyPointPlanResponseSchema,
  type PolicyPointPlanResponse,
  CommandOutboxListQuerySchema,
  CommandOutboxListResponseSchema,
  CommandOutboxRetryParamsSchema,
  CommandOutboxRetryResponseSchema,
  EffectiveFormsResponseSchema,
  FORM_LAYOUT_CHANGED_CHANNEL,
  FormExtensionsResponseSchema,
  type AdminModulePresenceResponse,
  type EffectiveFormsResponse,
  type FormExtensionsResponse,
  type CommandHookPlanResponse,
  type CommandOutboxListResponse,
  type CommandOutboxRetryResponse,
  type ApiInterceptorList,
  type MfaDeactivationGuardPort,
  type MfaEnrolmentCountPort,
  type ModuleActivationResponse,
  type ModuleDeactivationImpact,
  type ModuleListItem,
  type ModuleListResponse,
  type ModulePresence,
  type SurfaceFlags,
} from '@endora-commerce/contracts';
import type { CommandBus } from '../commands/index.js';
import type { ApiInterceptorRegistry } from '../http/interceptors/index.js';
import type { CommandHookRegistry } from '../commands/hooks/registry.js';
import type { FormRegistry } from '../kernel/forms/registry.js';
import type { PolicyRegistry } from '../kernel/policies/registry.js';
import { subscribeWhenReady, type HandshakeAwareSubscriber } from '../kernel/cache/subscribe-when-ready.js';
import { enterSystemScope } from '../kernel/scope.js';
import { listCommandOutbox, makeRetryCommandOutboxCommand } from '../commands/outbox/admin.js';
import type { EntityManager } from '@mikro-orm/postgresql';
import { HttpError } from '../http/error-envelope.js';
import type { ModuleLifecycleOrchestrator } from './services/orchestrator.js';
import { effectiveState, toModulePresenceDto } from '../kernel/lifecycle/effective-state.js';
import { rethrowIfModuleDisabled } from '../kernel/lifecycle/plugin-helpers.js';
import type { ErasurePassRegistry, ErasureStanding } from '../kernel/erasure-pass.js';
import {
  activationBlockers,
  makeSetActivationCommand,
  propagateActivationChange,
  type ActivationPropagation,
} from './commands/activation.commands.js';
import type { RequireAdminFactory } from '../kernel/ports/require-admin.js';
import { localizeModuleListItem, type ModuleBundleTranslate } from './module-text.js';

/**
 * Read-only admin surface for the lifecycle subsystem (feature 018 / E-1).
 *
 * The platform axis stays CLI-only (per `contracts/admin-http.md` E-2
 * deferred): installing, uninstalling, enabling and disabling a module at
 * deployment level is deployment-operator work. The admin app renders an
 * "Installed Modules" panel from this response and surfaces orphan /
 * pending-upgrade flags as warnings.
 *
 * Feature 073 adds the **other** axis — the business operator's activation
 * control — plus the presence projection both frontends resolve their surfaces
 * from. Those two are not the same thing and the API keeps them apart.
 */

/**
 * Wire shape for one module. The conjunction is computed once, in the kernel,
 * because a second surface reports a module's presence too (issue #96).
 */
function toPresenceDto(state: Parameters<typeof toModulePresenceDto>[0]): ModulePresence {
  const presence = toModulePresenceDto(state);
  if (!presence.deactivatable || !state.platformAvailable) return presence;
  const blockedBy = activationBlockers(state.moduleId, !state.operatorActivated);
  return blockedBy.length === 0 ? presence : { ...presence, activationBlockedBy: blockedBy };
}

export interface LifecycleAdminDeps {
  orchestrator: ModuleLifecycleOrchestrator;
  requireAdmin: RequireAdminFactory;
  /**
   * Issue #1809 — each module's own bundle, for its name, description and lock
   * reason in the reader's language. Absent: the manifests' English.
   */
  translate?: ModuleBundleTranslate;
  /** Issue #3966 — how the erasure of each module that registers a pass stands. Absent: the list does not say. */
  erasures?: Pick<ErasurePassRegistry, 'standings'>;
}

/** The item with how its module's erasure stands. One that is not installed is not erased from, so it says nothing. */
function withErasure(item: ModuleListItem, standing: ErasureStanding | undefined): ModuleListItem {
  if (standing === undefined || (item.state !== 'installed' && item.state !== 'disabled')) return item;
  return {
    ...item,
    erasureCompletedAt: standing.completedAt?.toISOString() ?? null,
    ...(standing.failedAt ? { erasureFailedAt: standing.failedAt.toISOString() } : {}),
  };
}

export async function registerLifecycleAdminRoutes(
  app: FastifyInstance,
  deps: LifecycleAdminDeps,
): Promise<void> {
  app.get<{ Querystring: { state?: string; flag?: string } }>(
    '/api/v1/admin/modules',
    {
      preHandler: deps.requireAdmin('platform.modules.read'),
      schema: {
        querystring: ModuleListQuerySchema,
        response: { 200: ModuleListResponseSchema },
      },
    },
    async (request): Promise<ModuleListResponse> => {
      const query = ModuleListQuerySchema.parse(request.query);
      const all = await deps.orchestrator.status();
      let modules = all;
      if (query.state) {
        modules = modules.filter((m) => m.state === query.state);
      }
      if (query.flag) {
        modules = modules.filter((m) => m.flags.includes(query.flag!));
      }
      const language = await request.responseLanguage();
      // The switches are on this screen, so it does not fail over what it only shows.
      const erasures = await deps.erasures?.standings().catch((error: unknown) => {
        request.log.warn({ err: error }, 'modules: how the erasures stand could not be read; the list goes without it');
        return undefined;
      });
      return {
        modules: await Promise.all(
          modules.map((m) => localizeModuleListItem(withErasure(m, erasures?.get(m.id)), language, deps.translate)),
        ),
      };
    },
  );
}

export interface ModulePresenceAdminDeps {
  requireAdmin: RequireAdminFactory;
  /**
   * The write path's collaborators. Omitted in a composition that has no
   * Command Bus — the projection still serves, because rendering a correct
   * navigation must not depend on being able to change it.
   */
  activation?: {
    commandBus: CommandBus;
    propagation: ActivationPropagation;
  };
  /**
   * `mfa`'s live enrolment count, for the deactivation-impact projection.
   * Resolved lazily by `backend.ts`; this surface decides `mfa`'s presence
   * before it calls, and treats a failure as "unavailable".
   */
  mfaEnrolmentCount: MfaEnrolmentCountPort;
  /**
   * `mfa`'s answer to "is a second factor required of administrators right
   * now?" — by the setting or by a role's flag — asked before `mfa` is switched
   * off. Resolved lazily like the count; unlike the count, a failed read
   * refuses the switch-off.
   */
  mfaDeactivationGuard: MfaDeactivationGuardPort;
  /**
   * `specs/209-quote-led-crm/` R-11 — the declared surface flags' global values
   * (`./surface-flags.ts`, which never throws). Omitted in a composition that
   * reads no settings: the payload then carries none, and every surface
   * conditioned on a flag stays hidden.
   */
  surfaceFlags?: () => Promise<SurfaceFlags>;
}

/**
 * Refuse switching `mfa` off while the platform requires administrators to
 * sign in with a second factor.
 *
 * Off means no second factor at all (D-96), so the switch-off would take the
 * administrator requirement with it in one step, as a side effect of a module
 * toggle. The requirement has two sources since issue #349 — the setting
 * `mfa.admin.totp_enforced` and any admin role whose `requiresTwoFactor` is
 * set — and each is turned off first, as its own change; the switch-off then
 * goes through exactly as before. Voluntary enrolments do not block it — the
 * deactivation dialog shows how many there are (D-96.5).
 *
 * The refusal names what to turn off. `details.roleCodes` is the list a client
 * reads; `details.roles` is the same list as text for the sentence, and
 * `details.code` is the token that picks the sentence
 * (`errors.MFA_DEACTIVATION_BLOCKED.<token>`): none when the setting alone
 * requires it, which keeps the sentence it always had.
 *
 * Asked only while `mfa` is present: the port is read through an open gate,
 * and a module that is already off has no requirement left to protect. Only
 * the switch-off is guarded; switching `mfa` back on is never refused here.
 */
export async function assertMfaMayBeSwitchedOff(
  moduleId: string,
  active: boolean,
  guard: MfaDeactivationGuardPort,
): Promise<void> {
  if (moduleId !== 'mfa' || active || !effectiveState.isPresent('mfa')) return;
  const setting = MFA_SETTING_CODES.ADMIN_TOTP_ENFORCED;
  const requirement = await guard.requirement();
  const roleCodes = [...requirement.roleCodes];
  if (!requirement.setting && roleCodes.length === 0) return;
  if (roleCodes.length === 0) {
    throw new HttpError(
      409,
      ERROR_CODES.MFA_DEACTIVATION_BLOCKED,
      'Two-factor authentication cannot be switched off while administrators are required to ' +
        `use it. Turn off "${setting}" first, then switch the module off.`,
      { moduleId, setting, roleCodes },
    );
  }
  const roles = roleCodes.join(', ');
  const turnOff = requirement.setting
    ? `"${setting}" and the two-factor requirement of the roles ${roles}`
    : `the two-factor requirement of the roles ${roles}`;
  throw new HttpError(
    409,
    ERROR_CODES.MFA_DEACTIVATION_BLOCKED,
    'Two-factor authentication cannot be switched off while administrators are required to ' +
      `use it. Turn off ${turnOff} first, then switch the module off.`,
    {
      moduleId,
      setting,
      roleCodes,
      roles,
      code: requirement.setting ? 'setting_and_role_requirement' : 'role_requirement',
    },
  );
}

/**
 * Feature 073 — the presence projection and the activation write.
 *
 * Registered outside `defineModuleRoutes`, and not because this module holds a
 * privilege: gating a surface that reports on module presence on module
 * presence is circular, which is the same argument `ctx.ungatedRoutes` states
 * for the liveness probes (D-36b).
 *
 * The activation write joins them under D-36. It backs the kernel-served
 * `/platform/modules` screen rather than a module's own admin surface, so
 * switching a module off can no longer remove the control that would switch it
 * back on — the circle is gone rather than patched with a flag.
 */
export function registerModulePresenceRoutes(
  app: FastifyInstance,
  deps: ModulePresenceAdminDeps,
): void {
  /**
   * No permission code, deliberately. Every admin needs this to render their
   * own navigation; `platform.modules.read` is a restricted code, and gating
   * presence behind it would leave most admins with an unfiltered sidebar —
   * the exact leak this feature exists to close.
   */
  app.get(
    '/api/v1/admin/module-presence',
    {
      preHandler: deps.requireAdmin(),
      schema: { response: { 200: AdminModulePresenceResponseSchema } },
    },
    async (): Promise<AdminModulePresenceResponse> => ({
      modules: effectiveState.all().map(toPresenceDto),
      degraded: effectiveState.isDegraded(),
      surfaceFlags: deps.surfaceFlags === undefined ? {} : await deps.surfaceFlags(),
    }),
  );

  /**
   * The live half of the deactivation confirmation — the owner's ruling on
   * D-96.5, and the **first live datum** on a screen whose consequence rows are
   * otherwise static facts about the code (one `whenAbsent` sentence per
   * present dependent, from a manifest, computed by
   * `deactivationConsequencesFor`).
   *
   * Read here rather than at flip time on purpose: the dialog renders *before*
   * the operator confirms, while the module is still on, so
   * `mfaEnrolmentCountPort` is asked through an **open** gate. The same
   * question after the flip would be a read of `mfa_enrolments` through a
   * closed one, which is why the "refuse only enrolled subjects" answer was
   * ruled unimplementable (D-96.7). Nothing is cached, denormalised, or
   * expected to survive deactivation.
   *
   * Two failure modes, one policy: **the number never blocks the flip.** If
   * `mfa` is already off there is no dialog and no count; if the read fails,
   * this answers `null` and the dialog renders the rest of the consequences
   * saying the count is unavailable. The presence decision is taken *before*
   * the `try`, so an absent module and a broken query are not one silent
   * `null`, and `rethrowIfModuleDisabled` is the first line of the `catch` so a
   * flip racing this read still fails closed rather than being laundered into
   * "unavailable".
   */
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/modules/:id/deactivation-impact',
    {
      preHandler: deps.requireAdmin('platform.modules.activate'),
      schema: { response: { 200: ModuleDeactivationImpactSchema } },
    },
    async (request): Promise<ModuleDeactivationImpact> => {
      const moduleId = request.params.id;
      // An id neither the registry nor a manifest knows has no deactivation to
      // describe — the activation write's answer for it (issue #793). Unchecked,
      // it reached the response schema, whose module-id pattern turned it into a 500.
      if (!effectiveState.presence(moduleId)) {
        throw new HttpError(
          404,
          ERROR_CODES.MODULE_NOT_FOUND,
          `No module "${moduleId}" is registered on this deployment.`,
        );
      }
      if (moduleId !== 'mfa' || !effectiveState.isPresent('mfa')) {
        return { moduleId, activeSecondFactorUsers: null };
      }
      try {
        return {
          moduleId,
          activeSecondFactorUsers: await deps.mfaEnrolmentCount.countActiveEnrolments(),
        };
      } catch (error) {
        // Narrow tolerance, and the reason is the product's: an operator must
        // be able to switch a module off when a count cannot be produced.
        // Everything else in the dialog is still true without it.
        rethrowIfModuleDisabled(error);
        request.log.warn(
          { err: error, moduleId },
          '[lifecycle] the active-second-factor count could not be read; the deactivation ' +
            'dialog renders without it',
        );
        return { moduleId, activeSecondFactorUsers: null };
      }
    },
  );

  if (!deps.activation) return;
  const { commandBus, propagation } = deps.activation;

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/modules/:id/activation',
    {
      preHandler: deps.requireAdmin('platform.modules.activate'),
      schema: {
        body: ModuleActivationRequestSchema,
        response: { 200: ModuleActivationResponseSchema },
      },
    },
    async (request): Promise<ModuleActivationResponse> => {
      const body = ModuleActivationRequestSchema.parse(request.body);
      const moduleId = request.params.id;
      await assertMfaMayBeSwitchedOff(moduleId, body.active, deps.mfaDeactivationGuard);

      // The Command's factory performs the refusals, so an invalid flip never
      // opens a transaction. `CommandBus.run` resolves the actor from the
      // ambient TenantContext and throws without one, which satisfies FR-007's
      // actor requirement without this handler naming an actor at all.
      const result = await commandBus.run(
        makeSetActivationCommand({ moduleId, active: body.active }),
      );
      await propagateActivationChange(propagation, result);

      const presence = effectiveState.presence(moduleId);
      if (!presence) {
        throw new HttpError(
          500,
          'INTERNAL',
          `Module "${moduleId}" vanished from the presence projection after its activation was written.`,
        );
      }
      return { module: toPresenceDto(presence) };
    },
  );
}

export interface ApiInterceptorAdminDeps {
  registry: ApiInterceptorRegistry;
  requireAdmin: RequireAdminFactory;
}

/**
 * Feature 060 — read-only diagnostics for the API interceptor mechanism.
 * The response IS the execution plan: items sorted by target, then phase
 * (pre before post), then execution order. `moduleEnabled` is resolved live
 * from the enabled-set predicate at request time. Registrations are shipped
 * module code, so there is no write surface (and no Command Bus involvement).
 */
export function registerApiInterceptorAdminRoutes(
  app: FastifyInstance,
  deps: ApiInterceptorAdminDeps,
): void {
  app.get(
    '/api/v1/admin/api-interceptors',
    {
      preHandler: deps.requireAdmin('platform.modules.read'),
      schema: { response: { 200: apiInterceptorListSchema } },
    },
    async (): Promise<ApiInterceptorList> => ({
      items: deps.registry.list().map((item) => ({
        ...item,
        moduleEnabled: deps.registry.isModuleEnabled(item.module),
      })),
    }),
  );
}

export interface CommandHookAdminDeps {
  registry: CommandHookRegistry;
  requireAdmin: RequireAdminFactory;
}

/**
 * `specs/176-command-hooks-outbox/` FR-026 — the read-only execution plan for
 * command hooks, the interceptor screen's sibling: every action a composed
 * module declares hookable, and every registered hook at its position, with
 * `moduleEnabled` read live from the effective state. Hooks are shipped module
 * code, so there is no write surface. Behind `platform.modules.read`, as the
 * interceptor plan is.
 */
export function registerCommandHookAdminRoutes(app: FastifyInstance, deps: CommandHookAdminDeps): void {
  app.get(
    '/api/v1/admin/command-hooks',
    {
      preHandler: deps.requireAdmin('platform.modules.read'),
      schema: { response: { 200: CommandHookPlanResponseSchema } },
    },
    async (): Promise<CommandHookPlanResponse> => deps.registry.plan(),
  );
}

export interface PolicyPointAdminDeps {
  registry: PolicyRegistry;
  requireAdmin: RequireAdminFactory;
}

/**
 * `specs/188-policy-points/` FR-015, FR-026 — the read-only plan of policy
 * points, beside the command-hook plan: every declared point, and every
 * participant at its `chain` position, with `moduleEnabled` read live, its
 * origin, and whether a grant admitted it. Participants are shipped module
 * code, so there is no write surface. Behind `platform.modules.read`.
 */
export function registerPolicyPointAdminRoutes(app: FastifyInstance, deps: PolicyPointAdminDeps): void {
  app.get(
    '/api/v1/admin/policy-points',
    {
      preHandler: deps.requireAdmin('platform.modules.read'),
      schema: { response: { 200: PolicyPointPlanResponseSchema } },
    },
    async (): Promise<PolicyPointPlanResponse> => deps.registry.plan(),
  );
}

export interface EffectiveFormsAdminDeps {
  registry: FormRegistry;
  requireAdmin: RequireAdminFactory;
}

/**
 * `specs/193-admin-form-extensions/` FR-023 — the effective forms: every
 * present form's core fields with what is in force on each, layered core →
 * deployment code → operator. The admin takes every override from here and
 * bundles no second copy.
 *
 * No permission code, on `/api/v1/admin/module-presence`'s terms: every admin
 * renders forms, and the body is the same for all of them — whether a field
 * is read-only for *this* admin's `writePermission` the admin decides from its
 * own session. An `ETag` digests the body, and a matching `If-None-Match`
 * answers `304` with none, so the admin's refetch on every presence refresh
 * costs a header when nothing changed. `Cache-Control: private, no-cache`
 * states that contract to the browser (D-300.21): it may keep the body, must
 * revalidate it against the `ETag` on every fetch, and no shared cache may
 * hold it. The admin kit sends a plain GET and never sets `If-None-Match` or a
 * fetch `cache` mode itself.
 *
 * **The path** is `/api/v1/admin/effective-forms` (D-300.9):
 * `/api/v1/admin/forms` and `/:id` beneath it are the `forms` module's.
 */
export function registerEffectiveFormsRoutes(app: FastifyInstance, deps: EffectiveFormsAdminDeps): void {
  app.get(
    '/api/v1/admin/effective-forms',
    {
      preHandler: deps.requireAdmin(),
      schema: { response: { 200: EffectiveFormsResponseSchema } },
    },
    async (request, reply): Promise<EffectiveFormsResponse | undefined> => {
      const { response, etag } = await deps.registry.effectiveForms();
      void reply.header('etag', etag);
      void reply.header('cache-control', 'private, no-cache');
      const match = request.headers['if-none-match'];
      if (typeof match === 'string' && match.split(',').some((candidate) => candidate.trim() === etag)) {
        // The 200 schema types the reply; a 304 has no body to type.
        void (reply as unknown as { code(statusCode: number): unknown }).code(304);
        return undefined;
      }
      return response;
    },
  );
}

export interface FormExtensionsAdminDeps {
  registry: FormRegistry;
  requireAdmin: RequireAdminFactory;
}

/**
 * `specs/193-admin-form-extensions/` FR-072, D-300.68
 * (`contracts/form-extensions-screen.md` §1) — the read behind
 * `/platform/form-extensions`: every sealed form and what each module declares
 * on it, switched-off modules listed and marked (`moduleEnabled`) rather than
 * dropped. A report, not a rendering source: no form renders from it (FR-023).
 *
 * Behind `platform.modules.read`, as the interceptor and command-hook plans
 * are, because it lists what switched-off modules declare. Every row is shipped
 * code, so there is no write. No memo, `ETag` or cache header: the sealed
 * model is frozen and presence is read live. It never reads the operator
 * layer, and holds no tenant data.
 */
export function registerFormExtensionsAdminRoutes(app: FastifyInstance, deps: FormExtensionsAdminDeps): void {
  app.get(
    '/api/v1/admin/form-extensions',
    {
      preHandler: deps.requireAdmin('platform.modules.read'),
      schema: { response: { 200: FormExtensionsResponseSchema } },
    },
    async (): Promise<FormExtensionsResponse> => deps.registry.formExtensions(),
  );
}

/** The part of an ioredis subscriber {@link watchFormLayoutChanges} uses; `Redis` satisfies it. */
export interface FormLayoutSubscriber extends HandshakeAwareSubscriber {
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

/**
 * `specs/193-admin-form-extensions/` FR-024, FR-097 — every process drops its
 * effective-forms memo when `custom_fields` announces a committed operator
 * layout write. Not fatal: a lost subscription leaves a presentation lag
 * bounded by the memo's TTL, and no rule the server enforces comes from the
 * operator layer.
 */
export async function watchFormLayoutChanges(
  subscriber: FormLayoutSubscriber,
  registry: FormRegistry,
  log?: { warn(object: Record<string, unknown>, message: string): void },
): Promise<void> {
  subscriber.on('message', (channel) => {
    if (channel !== FORM_LAYOUT_CHANGED_CHANNEL) return;
    // A pub/sub callback has no caller to inherit a scope from, so it opens its
    // own — around the callback, not the memo it drops, which a request also
    // reaches. Nothing here reads a tenant-scoped row; the scope is the entry
    // point's, as `registryCache.watch` opens one for its refresh.
    void enterSystemScope('form layout changed', () => registry.bumpLayoutGeneration(), { entryPoint: 'message' }).catch(
      (error: unknown) => log?.warn({ err: error }, '[forms] could not drop the effective-forms memo on b2b:form-layout:changed'),
    );
  });
  try {
    await subscribeWhenReady(subscriber, FORM_LAYOUT_CHANGED_CHANNEL);
  } catch (error) {
    log?.warn({ err: error }, '[forms] could not subscribe to b2b:form-layout:changed; operator layout changes reach this process within the memo TTL');
  }
}

export interface CommandOutboxAdminDeps {
  requireAdmin: RequireAdminFactory;
  commandBus: CommandBus;
  /** A fresh EntityManager for a read; the retry runs on the Command's own. */
  em: () => EntityManager;
}

/**
 * `specs/176-command-hooks-outbox/` FR-040 — the operator surface over
 * `command_outbox`: the rows by status, and the retry of a dead one.
 *
 * The list is behind `platform.command_outbox.read` and never returns a row's
 * `data` (`../commands/outbox/admin.ts`). The retry is behind
 * `platform.command_outbox.manage` and runs as the audited Command
 * `command_outbox.retry` (Principle XIII): `404` for an unknown id,
 * `409 COMMAND_OUTBOX_NOT_DEAD` for a row that is not dead.
 */
export function registerCommandOutboxAdminRoutes(app: FastifyInstance, deps: CommandOutboxAdminDeps): void {
  app.get(
    '/api/v1/admin/command-outbox',
    {
      preHandler: deps.requireAdmin('platform.command_outbox.read'),
      schema: {
        querystring: CommandOutboxListQuerySchema,
        response: { 200: CommandOutboxListResponseSchema },
      },
    },
    async (request): Promise<CommandOutboxListResponse> =>
      listCommandOutbox(deps.em(), CommandOutboxListQuerySchema.parse(request.query)),
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/command-outbox/:id/retry',
    {
      preHandler: deps.requireAdmin('platform.command_outbox.manage'),
      schema: {
        params: CommandOutboxRetryParamsSchema,
        response: { 200: CommandOutboxRetryResponseSchema },
      },
    },
    async (request): Promise<CommandOutboxRetryResponse> => {
      const { id } = CommandOutboxRetryParamsSchema.parse(request.params);
      // A value that is not a uuid names no row: the unknown id's own `404`,
      // before the database sees it (issue #1269).
      if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, `No command outbox row "${id}".`);
      return { item: await deps.commandBus.run(makeRetryCommandOutboxCommand(id)) };
    },
  );
}
