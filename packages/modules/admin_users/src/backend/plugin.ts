import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminRolePort,
  AuthSessionPort,
  CustomerAccountReadPort,
  MfaAdminEnforcementPort,
  MfaLoginPort,
  OrganizationRoleReadPort,
  PermissionCataloguePort,
  PermissionReadPort,
} from '@endora-commerce/contracts';
import { AdminAuthService } from './services/admin-auth-service.js';
import { AdminUser } from './entities/admin-user.entity.js';
import {
  AuthenticationThrottle,
  type AttemptCounterStore,
  accountWideLimitFromEnvironment,
} from './services/authentication-throttle.js';
import {
  ImpersonationService,
  type AdminProductVisibilityRestriction,
} from './services/impersonation-service.js';
import { AdminUserService } from './services/admin-user-service.js';
import { AdminPreferenceService } from './services/admin-preference-service.js';
import type { AuditPort, PlatformLogger } from '@endora-commerce/platform/kernel';
import { createStorefrontAddressResolver } from '@endora-commerce/platform/kernel';
import {
  ImpersonationHandoffService,
  type ImpersonationHandoffStore,
} from './services/impersonation-handoff.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { registerAdminPublicRoutes } from './routes.public.js';
import { registerImpersonationRoutes } from './routes.impersonation.js';
import { registerAdminUsersAdminRoutes } from './routes.admin.js';
import { registerAdminPreferenceRoutes } from './routes.preferences.js';
import type {
  RequireAdminAnyFactory,
  RequireAdminFactory,
  SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import type { TwoFactorEnrolmentReader } from './services/two-factor-enrolments.js';

/**
 * Every collaborator this module does not own is named by its **container
 * name** and typed by the contract its owner publishes (feature 075, Phase C).
 * The field names are the port names `backend.ts` resolves, so the option
 * object, the `lazyPort` literal and the manifest dependency read as one thing.
 */
export interface AdminModuleOptions {
  emFactory: () => EntityManager;
  /**
   * Where the authentication throttle keeps its counters and — issue #3912 —
   * where a support session's storefront hand-off waits to be redeemed.
   */
  redis: AttemptCounterStore & ImpersonationHandoffStore;
  /**
   * Issue #3912 — `STOREFRONT_BASE_URL`: the storefront a support session is
   * handed to when the start's sales channel names none.
   */
  storefrontBaseUrl?: string;
  /**
   * Issue #3912 — a sales channel's `sales_channels.storefront_url`, or `null`.
   * Operator configuration only. Absent: `storefrontBaseUrl` for every channel.
   */
  readChannelStorefrontUrl?: (salesChannelId: string) => Promise<string | null>;
  /** The module's own logger — a throttle activation is reported on it. */
  log: PlatformLogger;
  /** `auth`'s session surface — mints, loads and destroys the session rows. */
  authSessionPort: AuthSessionPort;
  auditLogService: AuditPort;
  /**
   * What every write to an account runs through — its create, update,
   * password writes and deletion — so each is recorded by the bus
   * (Constitution XIII).
   */
  commandBus: Pick<CommandBus, 'run'>;
  /** `admin_roles` — the effective permission codes of one admin user. */
  permissionService: PermissionReadPort;
  /** `admin_roles` — the codes an operator may actually grant. */
  permissionCataloguePort: PermissionCataloguePort;
  /**
   * Required since feature 072 (T121). It was optional with an in-module
   * fallback that built a second `AdminRoleService`; both compositions passed
   * `admin_roles`' own instance, and the fallback would have written role
   * changes through a different audit path than `/admin-roles` reads.
   */
  adminRolePort: AdminRolePort;
  /** `customer_accounts` — who an impersonation is started against. */
  customerAccountReadPort: CustomerAccountReadPort;
  /** `organizations` — the role an impersonation acts under, named on its answer (`specs/170-organization-roles/`). */
  organizationRoleReadPort: Pick<OrganizationRoleReadPort, 'roleRef'>;
  requireAdmin: RequireAdminFactory;
  /** The any-of gate the administrators list is registered behind (issue #177). */
  requireAdminAny: RequireAdminAnyFactory;
  /** Resolves the current admin's id from `request.actor` (prod) or
   *  `request.testActor` (test harness). Used by `GET /admin/me`. */
  resolveAdminContext: (req: FastifyRequest) => { adminUserId: string };
  /** Feature 042 — lazily resolved MFA login port (absent ⇒ password-only). */
  getMfaLoginPort?: () => MfaLoginPort | undefined;
  /**
   * Issue #349 — lazily resolved `mfa` enforcement port, absent while `mfa`
   * is: ends the sessions a role's two-factor requirement newly binds.
   */
  getMfaAdminEnforcementPort?: () => MfaAdminEnforcementPort | undefined;
  /** Feature 171 (US6) — whether a live library asset has this id (the avatar check). */
  assetExists?: (assetId: string) => Promise<boolean>;
  /**
   * Which admins hold a second factor. Required, not optional: the field it
   * feeds has a value on every response that carries an admin user, and the
   * defect being repaired is exactly what a plausible default produces.
   */
  twoFactorEnrolments: TwoFactorEnrolmentReader;
  /** The kernel's settings reader — the idle-logout policy on `GET /admin/me`. */
  settingsReadPort: SettingsReadPort;
  /**
   * `specs/202-product-visibility-rules/` (FR-099, FR-102) — whether an administrator's product
   * visibility is restricted: such an administrator cannot start an
   * impersonation, and `GET /admin/me` says so. Required.
   */
  productVisibilityRestriction: AdminProductVisibilityRestriction;
}

export interface AdminModuleHandle {
  adminAuthService: AdminAuthService;
  /**
   * The throttle on wrong passwords and wrong second-factor codes. One
   * instance: sign-in uses it directly, it is what
   * `adminAuthenticationThrottlePort` publishes to `mfa`, and `admin_users
   * unlock` clears one account's counters through it.
   */
  authenticationThrottle: AuthenticationThrottle;
  impersonationService: ImpersonationService;
  /** Issue #3912 — the storefront hand-off of a support session. */
  impersonationHandoff: ImpersonationHandoffService;
  permissionService: PermissionReadPort;
  auditLogService: AuditPort;
  /**
   * Exposed for the container, which registers it as `adminUserService`
   * (feature 072, T084).
   */
  adminUserService: AdminUserService;
  /**
   * Feature 164 — the signed-in admin's own Admin UI preferences. On the handle
   * for the composition and its tests to reach; deliberately **not** published
   * as a port, because no other module has a demand for it.
   */
  adminPreferenceService: AdminPreferenceService;
}

/**
 * Admin module composition root. Returns a handle so tests + production
 * boot code can subscribe other modules to AuditPort etc.
 */
export function adminModule(
  options: AdminModuleOptions,
): { plugin: (app: FastifyInstance) => Promise<void>; handle: AdminModuleHandle } {
  const authenticationThrottle = new AuthenticationThrottle({
    redis: options.redis,
    auditLog: options.auditLogService,
    log: options.log,
    // An instance-level opt-out for demo instances, read once here and warned
    // about on every boot it is active.
    accountWideLimit: accountWideLimitFromEnvironment(
      process.env['ADMIN_AUTH_ACCOUNT_WIDE_LIMIT'],
      options.log,
    ),
    // Read only for a known-device value whose signature a route has verified,
    // and when one is minted. An inactive or deleted account answers `null`,
    // which is what stops its devices being known the moment it is deactivated.
    credentialOf: async (adminUserId) => {
      const admin = await options.emFactory().findOne(AdminUser, {
        id: adminUserId,
        deletedAt: null,
      });
      if (!admin || admin.status !== 'active') return null;
      return { adminUserId: admin.id, email: admin.email, passwordHash: admin.passwordHash };
    },
  });
  const adminAuthService = new AdminAuthService(
    options.emFactory,
    options.authSessionPort,
    authenticationThrottle,
    options.getMfaLoginPort,
  );
  const impersonationService = new ImpersonationService(
    options.emFactory,
    options.authSessionPort,
    options.customerAccountReadPort,
    options.auditLogService,
    options.productVisibilityRestriction,
    options.log,
  );
  const impersonationHandoff = new ImpersonationHandoffService({
    store: options.redis,
    storefrontOriginFor: createStorefrontAddressResolver(
      options.readChannelStorefrontUrl ?? (async () => null),
      options.storefrontBaseUrl ?? 'http://localhost:3000',
    ),
    sessions: options.authSessionPort,
    permissions: options.permissionService,
    restriction: options.productVisibilityRestriction,
    log: options.log,
  });
  const adminUserService = new AdminUserService(
    options.emFactory,
    options.adminRolePort,
    options.authSessionPort,
    options.getMfaLoginPort,
    options.assetExists,
    options.getMfaAdminEnforcementPort,
    options.commandBus,
  );
  const adminPreferenceService = new AdminPreferenceService(options.emFactory, options.log);
  const handle: AdminModuleHandle = {
    adminAuthService,
    authenticationThrottle,
    impersonationService,
    impersonationHandoff,
    permissionService: options.permissionService,
    auditLogService: options.auditLogService,
    adminUserService,
    adminPreferenceService,
  };
  return {
    handle,
    plugin: async (app) => {
      await registerAdminPublicRoutes(app, {
        adminAuthService,
        authenticationThrottle,
        twoFactorEnrolments: options.twoFactorEnrolments,
      });
      await registerImpersonationRoutes(app, {
        impersonationService,
        impersonationHandoff,
        requireAdmin: options.requireAdmin,
        // The production actor. This route used to read `request.testActor`
        // and 401 whenever it was absent, which is every production request
        // (feature 080, T051) — the module already had the right resolver in
        // hand for `GET /admin/me`.
        resolveAdminUserId: (req) => options.resolveAdminContext(req).adminUserId,
        organizationRoles: options.organizationRoleReadPort,
      });
      await registerAdminUsersAdminRoutes(app, {
        adminUserService,
        authenticationThrottle,
        adminRolePort: options.adminRolePort,
        permissionCataloguePort: options.permissionCataloguePort,
        permissionService: options.permissionService,
        requireAdmin: options.requireAdmin,
        requireAdminAny: options.requireAdminAny,
        resolveAdminContext: options.resolveAdminContext,
        twoFactorEnrolments: options.twoFactorEnrolments,
        settingsReadPort: options.settingsReadPort,
        adminPreferenceService,
        productVisibilityRestriction: options.productVisibilityRestriction,
        log: options.log,
      });
      await registerAdminPreferenceRoutes(app, {
        adminPreferenceService,
        requireAdmin: options.requireAdmin,
        resolveAdminContext: options.resolveAdminContext,
      });
    },
  };
}
