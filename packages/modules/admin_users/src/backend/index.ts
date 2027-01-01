import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  CUSTOMER_ACCOUNT_ANONYMIZED_EVENT,
  SalesChannelStorefrontUrlSettingSchema,
  createDegradingAdminProductVisibility,
  isRestrictedAdmin,
  type CustomerAccountAnonymizedEventV1,
} from '@endora-commerce/contracts';
import type {
  AdminAuthenticationThrottlePort,
  AdminProductVisibilityPort,
  AdminPasswordVerificationPort,
  AdminRolePort,
  AdminUserPreferencePort,
  AdminUserReadPort,
  AssetReadPort,
  AuthSessionPort,
  CustomerAccountReadPort,
  ImpersonationPort,
  MfaAdminEnforcementPort,
  MfaEnrolmentStatePort,
  MfaLoginPort,
  OrganizationRoleReadPort,
  PermissionCataloguePort,
  PermissionReadPort,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  lazyPort,
  requireModuleEnabled,
  deferRequireAdmin,
  deferRequireAdminAny,
} from '@endora-commerce/platform/kernel';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type {
  RequireAdminAnyFactory,
  RequireAdminFactory,
  SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { adminModule } from './plugin.js';
import { AdminUser } from './entities/admin-user.entity.js';
import { AdminUserPreference } from './entities/admin-user-preference.entity.js';
import { ImpersonationReason } from './entities/impersonation-reason.entity.js';
import {
  AdminUserReadService,
  createAdminPasswordVerificationPort,
  createAdminUserPreferencePort,
  createImpersonationPort,
} from './services/admin-user-ports.js';
import type { AttemptCounterStore } from './services/authentication-throttle.js';
import type { ImpersonationHandoffStore } from './services/impersonation-handoff.js';
import { describeAdministratorsWithoutRole } from './services/admin-user-service.js';
import { eraseImpersonationReasons } from './services/impersonation-reason-erasure.js';
import type { TwoFactorEnrolmentReader } from './services/two-factor-enrolments.js';

/**
 * `admin_users` — who the admin is, and who is allowed to say so (feature 072,
 * wave 2, T121).
 *
 * Four of its five services came from other modules and are ports now:
 * `sessionService` from `auth`, and `permissionService`,
 * `permissionCatalogueService` and `adminRoleService` from `admin_roles`. The
 * last was optional, with a fallback that built a second `AdminRoleService`
 * inside this module — a shape neither composition ever ran, and one that would
 * have written role changes through a different audit path than the one
 * `/admin-roles` reads.
 *
 * **The MFA port is a `degrades-without` edge this module resolves itself**
 * (D-96). Absent, admin login is password-only, which is a real deployment
 * rather than a broken one; declaring `mfa` in `dependencies` would make the
 * lifecycle refuse to disable MFA while admin login is on, which is backwards —
 * and `mfa` declares *this* module, so the ordinary declaration would close a
 * cycle. The manifest says so in `nonBindingDependencies` instead, and the
 * probe below is what that declaration is held to.
 *
 * It used to be a contribution both roots filled from one getter, which is how
 * a gated port came to be resolved on this module's behalf (composition
 * checklist item 6) — and how the harness came to capture the gate at compose
 * time, so no off-state test could observe `mfa` switched off at all.
 *
 * **`auditActorResolver` is not registered here.** `audit_logs` owns that name and
 * fills it itself, from this module's `adminUserReadPort` (issue #3112).
 */

/** What `admin_users` resolves from the container, and the names it owns. */
export interface AdminUsersCradle {
  readonly emFactory: () => EntityManager;
  /** The host's Redis client, as far as this module uses it. */
  readonly redis: AttemptCounterStore & ImpersonationHandoffStore;
  /** The platform's `STOREFRONT_BASE_URL` (issue #3912 — the support-session hand-off). */
  readonly storefrontBaseUrl: string;
  readonly auditLogService: AuditPort;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireAdminAny: RequireAdminAnyFactory;
  /** Who the acting admin is — production reads `actor`, the harness `testActor`. */
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string };
  readonly authSessionPort: AuthSessionPort;
  readonly permissionService: PermissionReadPort;
  readonly permissionCataloguePort: PermissionCataloguePort;
  readonly adminRolePort: AdminRolePort;
  readonly customerAccountReadPort: CustomerAccountReadPort;
  readonly admin: ReturnType<typeof adminModule>;
  readonly adminUserService: ReturnType<typeof adminModule>['handle']['adminUserService'];
}

export function registerModule(ctx: ModuleContext): void {
  // D-96 — resolved once, called through on every login. The gate `mfa`'s
  // `providePort` put on this name is transient, so the proxy asks about the
  // module's effective state at each call rather than at composition.
  const mfaLoginPort = lazyPort<MfaLoginPort>(ctx, 'mfaLoginPort');

  // The live source of `twoFactorEnabled`, on the same terms as the login port
  // above and for the same reason. This module's own `two_factor_confirmed_at`
  // column has never had a writer, so the field derived from it was a provably
  // constant `false` on `/admin-users`, on `/admin/me` and on the login
  // response the Admin UI seeds its auth context from.
  const mfaEnrolmentStatePort = lazyPort<MfaEnrolmentStatePort>(ctx, 'mfaEnrolmentStatePort');

  // Issue #349 — what a role's two-factor requirement does to sessions already
  // open, on the same terms as the two ports above: presence is decided first,
  // and absent, nothing is resolved.
  const mfaAdminEnforcementPort = lazyPort<MfaAdminEnforcementPort>(ctx, 'mfaAdminEnforcementPort');

  /**
   * The degrade is performed by **not resolving**, exactly as `getMfaLoginPort`
   * below does it — presence is decided first and there is deliberately no
   * `catch` anywhere near the port. An admin list is the wrong place for a 503,
   * and `false` is not a substitute for the answer here: with `mfa` absent no
   * sign-in asks for a second factor, so no account is protected by one. The
   * sentence an operator is shown before the flip is this module's
   * `degrades-without` entry for `mfaEnrolmentStatePort`.
   */
  const twoFactorEnrolments: TwoFactorEnrolmentReader = async (adminUserIds) => {
    if (!effectiveState.isPresent('mfa')) return new Set<string>();
    return new Set(await mfaEnrolmentStatePort.activeSubjectIds('admin', adminUserIds));
  };

  // `specs/202-product-visibility-rules/` (FR-099, FR-102; research R-25 decision 3) — the
  // administrator's product visibility, through the `degrades-without` shell
  // the manifest declares: the presence probe answers first, so with
  // `product_visibility_rules` absent, disabled or switched off nobody is
  // restricted and the port is never resolved. A failure while present is not
  // caught. Read per call: a mapping change applies on the next request.
  const productVisibility = createDegradingAdminProductVisibility({
    isPresent: () => effectiveState.isPresent('product_visibility_rules'),
    port: () => lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort'),
  });

  ctx.di.register({
    admin: ctx
      .asFunction(({ emFactory, redis, auditLogService, storefrontBaseUrl }: AdminUsersCradle) =>
        adminModule({
          emFactory,
          redis,
          // Issue #3912 — the storefront a support session is handed to: the
          // start channel's `sales_channels.storefront_url`, else this. Read at
          // call time; operator configuration only.
          storefrontBaseUrl,
          readChannelStorefrontUrl: (salesChannelId) =>
            lazyPort<SettingsReadPort>(ctx, 'settingsReadPort').get(
              'sales_channels.storefront_url',
              salesChannelId,
              SalesChannelStorefrontUrlSettingSchema,
            ),
          log: ctx.log,
          auditLogService,
          // Read per call: an account's create and update run as Commands, and
          // the bus is the platform's to compose.
          commandBus: { run: (command) => ctx.cradle<AdminUsersCradle>().commandBus.run(command) },
          // Feature 075, Phase C — every collaborator below is another
          // module's published port, resolved lazily by a string literal so
          // the gate answers per call and nothing captures it.
          authSessionPort: lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
          permissionService: lazyPort<PermissionReadPort>(ctx, 'permissionService'),
          permissionCataloguePort: lazyPort<PermissionCataloguePort>(
            ctx,
            'permissionCataloguePort',
          ),
          adminRolePort: lazyPort<AdminRolePort>(ctx, 'adminRolePort'),
          customerAccountReadPort: lazyPort<CustomerAccountReadPort>(
            ctx,
            'customerAccountReadPort',
          ),
          organizationRoleReadPort: lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort'),
          requireAdmin: deferRequireAdmin(() => ctx.cradle<AdminUsersCradle>().requireAdmin),
          requireAdminAny: deferRequireAdminAny(
            () => ctx.cradle<AdminUsersCradle>().requireAdminAny,
          ),
          resolveAdminContext: (req) => ctx.cradle<AdminUsersCradle>().adminContextResolver(req),
          // D-96 — the degrade is performed by **not resolving**. The port's
          // gate throws `ModuleDisabledError` when `mfa` is absent, and there
          // is deliberately no `catch` anywhere near this: a caught gate is a
          // fail-open degrade nobody declared. Deciding presence first is the
          // `auth`/`api_keys` shape, and `AdminAuthService`'s `if (mfaPort)`
          // branch — the password-only fallback of feature 042 FR-033 — is what
          // `undefined` selects.
          getMfaLoginPort: () => (effectiveState.isPresent('mfa') ? mfaLoginPort : undefined),
          getMfaAdminEnforcementPort: () =>
            effectiveState.isPresent('mfa') ? mfaAdminEnforcementPort : undefined,
          // Feature 171 (US6) — the avatar must be a live library asset. With the
          // library absent no avatar can be set, decided before the port is
          // resolved (the `mfa` shape above): a `MODULE_DISABLED` answer.
          assetExists: async (assetId) => {
            requireModuleEnabled('assets_library');
            return (await lazyPort<AssetReadPort>(ctx, 'assetReadPort').findById(assetId, { liveOnly: true })) !== null;
          },
          twoFactorEnrolments,
          // Kernel-owned and lazy for the reason every port above is: this
          // registration is a singleton, and a cradle parameter would resolve
          // the reader once, at composition.
          settingsReadPort: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          productVisibilityRestriction: {
            isRestricted: (adminUserId) => isRestrictedAdmin(productVisibility, adminUserId),
          },
        }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'adminUserService',
    ctx.asFunction(({ admin }: AdminUsersCradle) => admin.handle.adminUserService).singleton(),
  );

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // Seven of the eleven inbound sites read the `AdminUser` **entity** to put a
  // name beside an id, and none of them wants a service: `admin_roles`
  // resolving a user's role, `quote_requests` listing the admins a
  // notification fans out to, `catalog` attributing a bulk operation,
  // `organizations` rendering the sales-rep picker. `adminUserReadPort` is
  // that read.
  //
  // The two adapters narrow the module's services to what one consumer each
  // calls — `_i18n` writes a language preference, `customers` starts and ends
  // an impersonation — and neither hands an entity across.
  // ---------------------------------------------------------------------------

  ctx.di.providePort<AdminUserReadPort>(
    'adminUserReadPort',
    ctx
      .asFunction(
        ({ emFactory }: AdminUsersCradle) =>
          new AdminUserReadService(emFactory, twoFactorEnrolments),
      )
      .singleton(),
  );

  // Feature 080 (T052) — step-up re-verification, for `mfa`. Both composition
  // roots used to read `passwordHash` off this module's entity and compare it
  // with the platform hasher themselves; the column and the comparison are
  // this module's, so the boolean is what crosses.
  ctx.di.providePort<AdminPasswordVerificationPort>(
    'adminPasswordVerificationPort',
    ctx
      .asFunction(({ emFactory, admin }: AdminUsersCradle) =>
        createAdminPasswordVerificationPort(emFactory, admin.handle.authenticationThrottle),
      )
      .singleton(),
  );

  // The throttle on repeated wrong administrator credentials, for `mfa`: a
  // second-factor code is guessed the same way a password is, and it is `mfa`
  // that verifies one. Published from the instance sign-in uses, so there is
  // one set of counters whichever module took the attempt.
  ctx.di.providePort<AdminAuthenticationThrottlePort>(
    'adminAuthenticationThrottlePort',
    ctx
      .asFunction(({ admin }: AdminUsersCradle) => admin.handle.authenticationThrottle)
      .singleton(),
  );

  ctx.di.providePort<AdminUserPreferencePort>(
    'adminUserPreferencePort',
    ctx
      .asFunction(() =>
        createAdminUserPreferencePort(
          () => ctx.cradle<AdminUsersCradle>().adminUserService,
          twoFactorEnrolments,
        ),
      )
      .singleton(),
  );

  ctx.di.providePort<ImpersonationPort>(
    'impersonationPort',
    ctx
      .asFunction(({ admin }: AdminUsersCradle) =>
        createImpersonationPort(
          () => admin.handle.impersonationService,
          () => admin.handle.impersonationHandoff,
        ),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    await ctx.cradle<AdminUsersCradle>().admin.plugin(app);
  });

  /**
   * Issue #470 — `customer_account.anonymized.v1`: the impersonation reasons
   * written about the account are erased within the sweep step that anonymised
   * it (`customer_accounts` dispatches in a bus scope the sweep awaits). They
   * used to sit in the `impersonation.start` audit entry, which the sweep's
   * audit redaction erases; `admin_impersonation_reasons` has to follow it. A
   * failure is the bus's to log and never fails the sweep.
   */
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as CustomerAccountAnonymizedEventV1;
    const { emFactory, auditLogService } = ctx.cradle<AdminUsersCradle>();
    await eraseImpersonationReasons(emFactory, auditLogService, customerAccountId);
  });

  /**
   * Say so at boot when an administrator account holds no role.
   *
   * Such an account is refused — its permission checks and its tenant reach
   * have nothing to be read from — and the surface no longer lets one be
   * created. The accounts that already exist are not repaired here: assigning a
   * role nobody chose would grant access silently. So the state is reported,
   * with how many and how to fix it, every time the instance starts until it
   * is gone.
   */
  ctx.onBoot(async () => {
    const count = await ctx.cradle<AdminUsersCradle>().admin.handle.adminUserService.countWithoutRole();
    const notice = describeAdministratorsWithoutRole(count);
    if (notice !== null) ctx.log.warn({ administratorsWithoutRole: count }, notice);
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table->owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 *
 * The order is the one `db/entities-registry.generated.ts` declared before this
 * module became a package, so the registered set is the same list in the same
 * sequence.
 */
export const entities = [
  AdminUser,
  AdminUserPreference,
  ImpersonationReason,
];
