import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ADMIN_SESSION_COOKIE_NAME,
  ENCRYPTION_KEY_MISSING,
  createAdminUserRequestSchema,
  resetAdminUserPasswordRequestSchema,
  updateAdminUserRequestSchema,
  updateAdminUserSelfRequestSchema,
  upsertAdminRoleRequestSchema,
  type AdminAuthenticationThrottlePort,
  type AdminRolePort,
  type AdminPreferences,
  type AdminRoleRecord,
  type AdminRoleTwoFactorNotice,
  type AdminUser as AdminUserView,
  type PermissionCataloguePort,
  type PermissionReadPort,
} from '@endora-commerce/contracts';
import { readKnownDevice } from './known-device-cookie.js';
import type { AdminUserService } from './services/admin-user-service.js';
import type { AdminUser } from './entities/admin-user.entity.js';
import type { TwoFactorEnrolmentReader } from './services/two-factor-enrolments.js';
import { roleTwoFactorRefusal, turnsTwoFactorOn } from './services/role-two-factor.js';
import {
  type PlatformLogger,
  type RequireAdminAnyFactory,
  type RequireAdminFactory,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import type { AdminProductVisibilityRestriction } from './services/impersonation-service.js';
import { readIdleLogoutMinutes } from './services/idle-logout-policy.js';
import type { AdminPreferenceService } from './services/admin-preference-service.js';

/**
 * Admin user + role CRUD (T193 / FR-080..FR-083). All gated by
 * `admin_users:manage` — the administrators list also answers
 * `admin_users:read` (issue #177) — and every write is further held to the acting
 * administrator's own permissions: only a holder of the wildcard `*` may grant
 * it, assign a role holding it, or manage an account whose role holds it.
 */

export interface AdminUsersAdminDeps {
  adminUserService: AdminUserService;
  /** The throttle the current-password check on `PATCH /admin/me` runs inside. */
  authenticationThrottle: Pick<AdminAuthenticationThrottlePort, 'verify'>;
  adminRolePort: AdminRolePort;
  permissionCataloguePort: PermissionCataloguePort;
  permissionService: PermissionReadPort;
  requireAdmin: RequireAdminFactory;
  /** The any-of gate — the administrators list answers a read or a manage code. */
  requireAdminAny: RequireAdminAnyFactory;
  /** Resolves the current admin's id — reads `request.actor` in production
   *  and `request.testActor` under the test harness. */
  resolveAdminContext: (req: FastifyRequest) => { adminUserId: string };
  /**
   * `mfa`'s answer to "which of these admins hold a second factor", already
   * narrowed to this module's subject type. `twoFactorEnabled` used to be
   * `!!u.twoFactorConfirmedAt` — a column on this module's own table that has
   * never been written — so the 2FA column on `/admin-users` read `—` for an
   * admin who had enrolled an hour earlier.
   */
  twoFactorEnrolments: TwoFactorEnrolmentReader;
  /**
   * The kernel's settings reader. `GET /admin/me` carries the idle-logout
   * policy from it, so an administrator whose role lacks `settings:read` is
   * held to the configured window too (the settings admin API refuses them).
   */
  settingsReadPort: SettingsReadPort;
  /**
   * Feature 164 — `GET /admin/me` carries the admin's own preferences, so the
   * shell's first paint is already pinned, folded and railed (FR-016).
   */
  adminPreferenceService: AdminPreferenceService;
  /**
   * `specs/202-product-visibility-rules/` (FR-102) — whether the admin's product visibility is
   * restricted; `GET /admin/me` says so, so the Admin UI can disable what the
   * server refuses them.
   */
  productVisibilityRestriction: AdminProductVisibilityRestriction;
  /** The module's logger. */
  log: PlatformLogger;
}

export async function registerAdminUsersAdminRoutes(
  app: FastifyInstance,
  deps: AdminUsersAdminDeps,
): Promise<void> {
  const {
    adminUserService,
    adminRolePort,
    permissionCataloguePort,
    permissionService,
    requireAdmin,
    requireAdminAny,
    resolveAdminContext,
    twoFactorEnrolments,
    settingsReadPort,
    adminPreferenceService,
  } = deps;

  /** One `mfa` read per response, whether the response carries one admin or a page. */
  async function serializeAdminUsers(users: readonly AdminUser[]) {
    if (users.length === 0) return [];
    const enrolled = await twoFactorEnrolments(users.map((u) => u.id));
    return users.map((u) => serializeAdminUser(u, enrolled.has(u.id)));
  }

  async function serializeOneAdminUser(user: AdminUser) {
    return (await serializeAdminUsers([user]))[0]!;
  }

  /**
   * The acting administrator's permissions, which every peer write and every
   * role write is held to: a role, or an account's role, may not hold a code
   * the actor's own role lacks unless the actor holds the wildcard.
   */
  async function actorAuthority(request: FastifyRequest) {
    const { adminUserId } = resolveAdminContext(request);
    return { permissions: await permissionService.listPermissions(adminUserId) };
  }

  // --- Current admin (for the UI auth gate) ---------------------------------
  app.get(
    '/api/v1/admin/me',
    { preHandler: requireAdmin() },
    async (request) => {
      const ctx = resolveAdminContext(request);
      const adminUser = await adminUserService.getById(ctx.adminUserId);
      const permissions = await permissionService.listPermissions(adminUser.id);
      // No `.catch(() => null)` around the port call (feature 075, Phase C,
      // FR-032): it would swallow `ModuleDisabledError` and answer "this admin
      // has no role" for "`admin_roles` is not here", which is the fail-open
      // the gate exists to prevent. Nothing is lost by dropping it —
      // `admin_users_admin_role_fk` is `on delete restrict`
      // (`migrations/20260425T053028_admin_users_init.ts:41`), so a non-null
      // `adminRoleId` always names a live role.
      const role = adminUser.adminRoleId
        ? await adminRolePort.getById(adminUser.adminRoleId)
        : null;
      // A preference is a convenience and never a sign-in dependency (FR-018):
      // a failed read answers `null` — the Admin UI then opens with the
      // defaults and saves nothing — and is logged. The `try` is around this
      // module's own service, not a port, so no `ModuleDisabledError` can be
      // swallowed here.
      let preferences: AdminPreferences | null;
      try {
        preferences = await adminPreferenceService.read(adminUser.id);
      } catch (error) {
        adminPreferenceService.log.warn(
          { err: error, adminUserId: adminUser.id },
          'admin preferences unreadable; serving none',
        );
        preferences = null;
      }
      // `specs/202-product-visibility-rules/` (FR-102; research R-25 decision 6) — a courtesy
      // flag for the Admin UI, present only when the admin is restricted, so
      // an unrestricted answer is the one it was before. Sign-in never depends
      // on `product_visibility_rules`, an optional module that is off by
      // default: a failure of this one read — a `ModuleDisabledError`
      // included — is logged in full and the flag omitted. That fails open
      // only for the flag — the refusals themselves (API key create,
      // impersonation start) never catch, so an admin whose scope cannot be
      // read gets no key and no session. `deps.log` is the module logger,
      // which names the request (`reqId`) on every line.
      let productVisibilityRestricted = false;
      try {
        productVisibilityRestricted = await deps.productVisibilityRestriction.isRestricted(adminUser.id);
      } catch (error) {
        deps.log.error(
          { err: error, adminUserId: adminUser.id },
          'product visibility restriction unreadable; /admin/me served without it',
        );
      }
      return {
        data: {
          adminUser: await serializeOneAdminUser(adminUser),
          role: role ? serializeAdminRole(role) : null,
          permissions,
          idleLogoutMinutes: await readIdleLogoutMinutes(settingsReadPort),
          preferences,
          ...(productVisibilityRestricted ? { productVisibilityRestricted: true as const } : {}),
        },
      };
    },
  );

  // --- Self profile edit ------------------------------------------------------
  // Any authenticated admin can edit their own first/last name and rotate
  // their password without holding `admin_users:manage`. Role + status
  // changes are intentionally NOT exposed here.
  //
  // A new password is only accepted together with the current one. The schema
  // refuses a `password` without `currentPassword`; the service verifies it
  // and refuses before it writes anything, so a refused password change never
  // leaves a renamed account behind.
  //
  // A password change revokes the account's other sessions. The cookie is
  // handed over so the service can tell which session is the caller's and
  // leave that one alone; no new cookie is issued.
  app.patch(
    '/api/v1/admin/me',
    {
      preHandler: requireAdmin(),
      schema: { body: updateAdminUserSelfRequestSchema },
    },
    async (request) => {
      const ctx = resolveAdminContext(request);
      const body = updateAdminUserSelfRequestSchema.parse(request.body);
      const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
      const knownDevice = readKnownDevice(request);
      const user = await adminUserService.updateSelf(
        ctx.adminUserId,
        {
          ...(body.firstName !== undefined ? { firstName: body.firstName } : {}),
          ...(body.lastName !== undefined ? { lastName: body.lastName } : {}),
          ...(body.password !== undefined
            ? { password: body.password, currentPassword: body.currentPassword }
            : {}),
          // Feature 171 (US6) — the author profile.
          ...(body.avatarAssetId !== undefined ? { avatarAssetId: body.avatarAssetId } : {}),
          ...(body.bio !== undefined ? { bio: body.bio } : {}),
        },
        {
          sessionCookieValue: cookies?.[ADMIN_SESSION_COOKIE_NAME],
          throttle: deps.authenticationThrottle,
          origin: {
            ...(request.ip ? { ip: request.ip } : {}),
            ...(knownDevice !== undefined ? { knownDevice } : {}),
          },
        },
      );
      return { data: await serializeOneAdminUser(user) };
    },
  );

  // --- Permissions catalogue -------------------------------------------------
  app.get(
    '/api/v1/admin/permissions',
    { preHandler: requireAdmin('admin_users:manage') },
    async () => ({ data: permissionCataloguePort.listAssignable() }),
  );

  // --- Admin users -----------------------------------------------------------
  // Issue #177 — the list behind the shared `AdminUserPicker` also answers
  // `admin_users:read`, so a screen that filters by administrator (the audit
  // log) does not need the right to manage accounts. Every write below, and
  // the single-account read, stays on `admin_users:manage`.
  app.get(
    '/api/v1/admin/admin-users',
    { preHandler: requireAdminAny(['admin_users:read', 'admin_users:manage']) },
    async (request) => {
      const q = (request.query ?? {}) as Record<string, string | undefined>;
      const search = q['q']?.trim();
      const result = await adminUserService.list({
        ...(search ? { q: search } : {}),
        ...(q['page'] ? { page: Number.parseInt(q['page'], 10) } : {}),
        ...(q['pageSize'] ? { pageSize: Number.parseInt(q['pageSize'], 10) } : {}),
      });
      return {
        data: await serializeAdminUsers(result.items),
        pagination: {
          page: result.page,
          pageSize: result.pageSize,
          total: result.total,
          cursor: null,
          hasMore: (result.page + 1) * result.pageSize < result.total,
          limit: result.items.length,
        },
      };
    },
  );

  app.post(
    '/api/v1/admin/admin-users',
    {
      preHandler: requireAdmin('admin_users:manage'),
      schema: { body: createAdminUserRequestSchema },
    },
    async (request, reply) => {
      const body = createAdminUserRequestSchema.parse(request.body);
      const user = await adminUserService.create(
        {
          email: body.email,
          password: body.password,
          firstName: body.firstName,
          lastName: body.lastName,
          ...(body.adminRoleId !== undefined ? { adminRoleId: body.adminRoleId } : {}),
        },
        await actorAuthority(request),
      );
      reply.status(201);
      return { data: await serializeOneAdminUser(user) };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/admin-users/:id',
    {
      preHandler: requireAdmin('admin_users:manage'),
      schema: { body: updateAdminUserRequestSchema },
    },
    async (request) => {
      const body = updateAdminUserRequestSchema.parse(request.body);
      const user = await adminUserService.update(
        request.params.id,
        {
          ...(body.firstName !== undefined ? { firstName: body.firstName } : {}),
          ...(body.lastName !== undefined ? { lastName: body.lastName } : {}),
          ...(body.adminRoleId !== undefined ? { adminRoleId: body.adminRoleId } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.avatarAssetId !== undefined ? { avatarAssetId: body.avatarAssetId } : {}),
          ...(body.bio !== undefined ? { bio: body.bio } : {}),
        },
        await actorAuthority(request),
        {
          actingAdminUserId: resolveAdminContext(request).adminUserId,
          sessionCookieValue: request.cookies?.[ADMIN_SESSION_COOKIE_NAME],
        },
      );
      return { data: await serializeOneAdminUser(user) };
    },
  );

  // --- Peer password reset (issue #252) ---------------------------------------
  //
  // The capability `admin_users`' manifest has always promised. Gated by
  // `admin_users:manage`, the same code that already gates creating an admin
  // user and assigning it any role — including the role holding `*`. A
  // narrower code would be absent from every role on every deployment that
  // exists today, so shipping one would leave the lockout it closes open until
  // somebody with `*` edited the roles, which is the bootstrap problem again.
  //
  // An operator holding the code may target themselves, and anybody whose role
  // holds nothing the operator's own role lacks. An account whose role holds
  // more — the full-access role above all — is out of reach
  // (`ADMIN_USER_OUTRANKS_ACTOR`, the same ceiling the other peer writes are
  // held to).
  //
  // Own path rather than a `password` field on the PATCH: setting a password
  // has its own audit action and revokes the target's sessions, and a request
  // that renamed and reset in one call would have to answer for both.
  // `/password-reset` is deliberately left free for the e-mail-keyed flow that
  // follows, so the two never collide on one verb — this one **sets** a
  // password, that one will **send** a link, exactly as
  // `POST /api/v1/admin/customers/:id/password-reset` already does.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/admin-users/:id/password',
    {
      preHandler: requireAdmin('admin_users:manage'),
      schema: { body: resetAdminUserPasswordRequestSchema },
    },
    async (request) => {
      const body = resetAdminUserPasswordRequestSchema.parse(request.body);
      const user = await adminUserService.resetPassword(
        request.params.id,
        body.password,
        await actorAuthority(request),
      );
      return { data: await serializeOneAdminUser(user) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/admin-users/:id',
    { preHandler: requireAdmin('admin_users:manage') },
    async (request, reply) => {
      await adminUserService.softDelete(request.params.id, await actorAuthority(request));
      return reply.status(204).send();
    },
  );

  // --- Admin roles -----------------------------------------------------------
  /**
   * Issue #948, owner ruling Q6 — without `mfa`'s encryption key a role's
   * `requiresTwoFactor` is not applied, so the read says so beside a role that
   * sets it, as the Settings read says it of `mfa.admin.totp_enforced`.
   * `undefined` everywhere else, including while `mfa` is off: the Roles
   * screen already says that from module presence.
   */
  const roleTwoFactorNoticeOf = async (): Promise<AdminRoleTwoFactorNotice | undefined> =>
    (await adminUserService.roleTwoFactorUnavailableReason()) === ENCRYPTION_KEY_MISSING
      ? ROLE_TWO_FACTOR_KEYLESS_NOTICE
      : undefined;

  app.get(
    '/api/v1/admin/admin-roles',
    { preHandler: requireAdmin('admin_users:manage') },
    async () => {
      const rows = await adminRolePort.list();
      const notice = await roleTwoFactorNoticeOf();
      return { data: rows.map((row) => serializeAdminRole(row, notice)) };
    },
  );

  /**
   * Issue #349 — how many holders of a role have no enrolled second factor,
   * so the editor can say how many will be signed out before it turns the
   * requirement on. `null` while `mfa` is absent. An unknown code previews
   * nobody, because a role that does not exist yet has no holders.
   */
  app.get<{ Params: { code: string } }>(
    '/api/v1/admin/admin-roles/:code/two-factor-impact',
    { preHandler: requireAdmin('admin_users:manage') },
    async (request) => {
      const role = await adminRolePort.findByCode(request.params.code);
      const unprotectedAdministrators = await adminUserService.countUnprotectedHoldersOfRole(
        role?.id ?? null,
      );
      return { data: { unprotectedAdministrators } };
    },
  );

  app.put<{ Params: { code: string } }>(
    '/api/v1/admin/admin-roles/:code',
    {
      preHandler: requireAdmin('admin_users:manage'),
      schema: { body: upsertAdminRoleRequestSchema },
    },
    async (request) => {
      const body = upsertAdminRoleRequestSchema.parse(request.body);
      // Issue #349 — the flag is enforced by `mfa` at sign-in, so it may only
      // start binding people where `mfa` can meet it. Decided before the write;
      // turning it off is never refused.
      const before = await adminRolePort.findByCode(request.params.code);
      const turningOn = turnsTwoFactorOn(before?.requiresTwoFactor ?? null, body.requiresTwoFactor);
      if (turningOn) {
        const unavailable = await adminUserService.roleTwoFactorUnavailableReason();
        if (unavailable !== null) throw roleTwoFactorRefusal(unavailable);
      }
      // An operator write: held to the actor's own permissions, and refused
      // on a seeded role unless the actor holds the wildcard.
      const role = await adminRolePort.upsertByCode(
        {
          code: request.params.code,
          name: body.name,
          permissions: body.permissions,
          ...(body.requiresTwoFactor !== undefined
            ? { requiresTwoFactor: body.requiresTwoFactor }
            : {}),
        },
        { grantor: await actorAuthority(request) },
      );
      // After the write, so a refused one signs nobody out: the holders who
      // opened their sessions without a second factor lose them now rather
      // than in up to thirty days. The acting administrator keeps this one.
      const signedOutAdministrators =
        turningOn && role.requiresTwoFactor
          ? await adminUserService.endUnprotectedSessionsOfRole(role, {
              actingAdminUserId: resolveAdminContext(request).adminUserId,
              sessionCookieValue: request.cookies?.[ADMIN_SESSION_COOKIE_NAME],
            })
          : 0;
      return {
        data: {
          ...serializeAdminRole(role, await roleTwoFactorNoticeOf()),
          signedOutAdministrators,
        },
      };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/admin-roles/:id',
    { preHandler: requireAdmin('admin_users:manage') },
    async (request, reply) => {
      // An operator deletion: held to the actor's own permissions, as a write
      // of the same role would be.
      await adminRolePort.remove(request.params.id, { grantor: await actorAuthority(request) });
      return reply.status(204).send();
    },
  );
}

/** The published `adminUserSchema` (issue #599). */
function serializeAdminUser(u: AdminUser, twoFactorEnabled: boolean): AdminUserView {
  return {
    id: u.id,
    email: u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    adminRoleId: u.adminRoleId ?? null,
    twoFactorEnabled,
    status: u.status,
    // Feature 019: surface the per-user Admin UI language preference so the
    // SPA's TranslationProvider can seed itself without a separate fetch.
    preferredLanguage: u.preferredLanguage ?? null,
    // Feature 171 (US6) — the public author profile.
    avatarAssetId: u.avatarAssetId ?? null,
    bio: u.bio ?? null,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

/** Issue #948 — the Roles screen translates it from `roles.twoFactor.notice.<code>`. */
const ROLE_TWO_FACTOR_KEYLESS_NOTICE: AdminRoleTwoFactorNotice = {
  code: ENCRYPTION_KEY_MISSING,
  message: 'Not in force: no encryption key (MFA_SECRET_ENCRYPTION_KEY).',
};

/** `notice` is attached only to a role that sets the flag; absent means no key at all. */
function serializeAdminRole(r: AdminRoleRecord, notice?: AdminRoleTwoFactorNotice) {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    permissions: r.permissions,
    requiresTwoFactor: r.requiresTwoFactor,
    ...(notice !== undefined && r.requiresTwoFactor ? { twoFactorNotice: notice } : {}),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}
