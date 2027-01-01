import { z } from 'zod';
import { adminPreferencesSchema } from './admin-preferences.js';
import { isoDateTimeSchema, uuidSchema } from './common.js';
import { organizationRoleRefSchema } from './organization-roles.js';

/**
 * Admin module contracts (US4) — AdminUser, AdminRole, Impersonation,
 * AuditLogEntry. Source of truth per Principle V.
 *
 * Permission strings are screaming-snake or `module:action` (e.g.
 * `catalog:write`, `orders:read`, `customers:impersonate`). The matrix is
 * stored on AdminRole as a JSONB array.
 */

export const adminUserSchema = z.object({
  id: uuidSchema,
  email: z.string().email(),
  firstName: z.string(),
  lastName: z.string(),
  adminRoleId: uuidSchema.nullable(),
  twoFactorEnabled: z.boolean(),
  status: z.enum(['active', 'inactive']),
  lastLoginAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  /**
   * Feature 019 — the administrator's Admin UI language, `null` when none is
   * saved (the UI then opens in its default). Answered by every admin-user read
   * since 019 and declared here only by issue #599; optional for a client that
   * predates it.
   */
  preferredLanguage: z.string().nullable().optional(),
  /** Feature 171 (US6) — the author avatar, a library asset. Optional for clients that predate it. */
  avatarAssetId: uuidSchema.nullable().optional(),
  /** Feature 171 (US6) — the author biography per language. */
  bio: z.record(z.string(), z.string()).nullable().optional(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

/**
 * Feature 171 (US6) — an administrator's public author profile: the avatar (one
 * library asset, the same in every language) and the biography per language, each
 * at most {@link ADMIN_USER_BIO_MAX_LENGTH} characters. `null` clears either.
 */
export const ADMIN_USER_BIO_MAX_LENGTH = 2000;
const adminUserAuthorProfileFields = {
  avatarAssetId: uuidSchema.nullable().optional(),
  bio: z.record(z.string().min(2).max(16), z.string().max(ADMIN_USER_BIO_MAX_LENGTH)).nullable().optional(),
};

const REQUIRES_TWO_FACTOR_DESCRIPTION =
  'Whether holders of this role must sign in with a second factor. Read by `mfa` at sign-in: ' +
  'a holder with no enrolled factor is asked to set one up, an enrolled holder is challenged. ' +
  'Has no effect while `mfa` is off (sign-in is then password-only), nor while `mfa` has no ' +
  'encryption key (no second factor is asked for at all; see `twoFactorNotice`), and `mfa` ' +
  'cannot be switched off while any role sets it.';

/**
 * Issue #948 — a role's `requiresTwoFactor` that is set and not in force, as
 * the Settings read's `notice` says it of `mfa.admin.totp_enforced` (issue
 * #930). `code` is the token the Roles screen looks up in `admin_users`'
 * bundle (`roles.twoFactor.notice.<code>`); `message` is the English sentence
 * it falls back to.
 */
export const adminRoleTwoFactorNoticeSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});
export type AdminRoleTwoFactorNotice = z.infer<typeof adminRoleTwoFactorNoticeSchema>;

export const adminRoleSchema = z.object({
  id: uuidSchema,
  code: z.string(),
  name: z.string(),
  permissions: z.array(z.string()),
  requiresTwoFactor: z.boolean().describe(REQUIRES_TWO_FACTOR_DESCRIPTION),
  /**
   * Present only while `requiresTwoFactor` is set and not applied — `mfa` has
   * no encryption key (`code: 'encryption_key_missing'`). Absent otherwise,
   * and absent on a read that does not compute it.
   */
  twoFactorNotice: adminRoleTwoFactorNoticeSchema.optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type AdminRole = z.infer<typeof adminRoleSchema>;

/**
 * `GET /api/v1/admin/me` — the signed-in administrator, as the Admin UI's auth
 * gate reads it. Gated on a session and on no permission code, so everything
 * here is something every administrator is entitled to know about themselves.
 *
 * `idleLogoutMinutes` is the operator's `admin.idle_logout_minutes` setting.
 * It travels here rather than through the settings admin API because that API
 * requires `settings:read`, and an inactivity policy binds an administrator
 * whether or not their role may open the settings screen. `null` means the
 * backend could not resolve a usable value (the setting is not registered, or
 * holds something that is not a positive number); a backend older than this
 * field omits it. In both cases the Admin UI applies its built-in default.
 */
export const adminMeResponseSchema = z.object({
  adminUser: adminUserSchema,
  role: adminRoleSchema.nullable(),
  permissions: z.array(z.string()),
  idleLogoutMinutes: z.number().positive().nullable(),
  /**
   * The signed-in admin's own preferences (feature 164, FR-016). `null` when the
   * server could not read them; the Admin UI then opens with the defaults and
   * saves nothing (FR-018).
   */
  preferences: adminPreferencesSchema.nullable(),
  /**
   * Spec 202 block 9a-3 (FR-102, research R-25 decision 6) — present, and `true`, only when the
   * administrator's role is mapped to a product visibility category or fail-closed while
   * `product_visibility_rules` is present; absent otherwise, so an unrestricted answer is the one it
   * was before the field. It names no category and does not say mapped or fail-closed. The Admin UI
   * disables the actions the server refuses such an administrator (creating an API key, starting an
   * impersonation) — a courtesy: the server refuses them whatever the screen shows. A failure to read
   * it omits it; sign-in never depends on it.
   */
  productVisibilityRestricted: z.literal(true).optional(),
});
export type AdminMeResponse = z.infer<typeof adminMeResponseSchema>;

export const adminLoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

/**
 * `POST /api/v1/auth/admin/login` — the first sign-in step (issue #599). Only
 * `authenticated` sets the session cookie and names the administrator; the
 * other two arms hand the client the opaque ticket its second step takes.
 */
export const adminLoginResponseSchema = z.object({
  data: z.discriminatedUnion('status', [
    z.object({ status: z.literal('authenticated'), adminUser: adminUserSchema }),
    z.object({ status: z.literal('mfaRequired'), challengeId: z.string().min(1) }),
    z.object({ status: z.literal('mfaSetupRequired'), setupTicket: z.string().min(1) }),
  ]),
});
export type AdminLoginResponse = z.infer<typeof adminLoginResponseSchema>;

export const impersonationRequestSchema = z.object({
  customerAccountId: uuidSchema,
  reason: z.string().max(2000).optional(),
});
export type ImpersonationRequest = z.infer<typeof impersonationRequestSchema>;

export const impersonationStartResponseSchema = z.object({
  impersonationSessionId: uuidSchema,
  impersonatedCustomerAccount: z.object({
    id: uuidSchema,
    email: z.string().email(),
    firstName: z.string(),
    lastName: z.string(),
    /**
     * The impersonated member's role — whose permissions the impersonation acts
     * under (spec *Impersonation*); it replaced the legacy `role` (FR-073).
     */
    organizationRole: organizationRoleRefSchema,
  }),
  /**
   * Issue #3912 — where the administrator opens the storefront as the customer:
   * `<storefront origin>/auth/impersonation/complete?code=<code>&customer=<customer
   * account id>` on the
   * storefront of the sales channel the start was made on
   * (`sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`; never anything
   * the request carries). The storefront redeems the code on its own host, so
   * the support session reaches it when the API is served from another host.
   * The code is single-use and expires at `expiresAt`.
   */
  storefrontHandoff: z.object({
    url: z.string().url(),
    expiresAt: isoDateTimeSchema,
  }),
});
export type ImpersonationStartResponse = z.infer<typeof impersonationStartResponseSchema>;

// --- Impersonation hand-off to the storefront (issue #3912) -----------------

/**
 * The storefront route a start's `storefrontHandoff.url` points at. Not
 * language-prefixed. It redeems the code server-to-server through
 * {@link IMPERSONATION_HANDOFF_EXCHANGE_PATH} and sets the support session's
 * cookie on the storefront's own host — the pattern of the federated sign-in
 * (issue #1279), which a cookie on the API host cannot replace.
 */
export const IMPERSONATION_STOREFRONT_COMPLETE_PATH = '/auth/impersonation/complete';

/**
 * The storefront route the support-session banner posts to. It ends the session
 * server-to-server with the storefront's own cookie and drops that cookie.
 */
export const IMPERSONATION_STOREFRONT_END_PATH = '/auth/impersonation/end';

/** The API route the storefront redeems a hand-off code at. */
export const IMPERSONATION_HANDOFF_EXCHANGE_PATH = '/api/v1/auth/impersonation/exchange';

/**
 * Seconds a hand-off code can be redeemed for; it is single-use either way. A
 * person clicks the link, so it is longer than the federated sign-in's sixty.
 */
export const IMPERSONATION_HANDOFF_TTL_SECONDS = 120;

/** `POST /api/v1/auth/impersonation/exchange` body: the code from the landing URL. */
export const impersonationHandoffExchangeRequestSchema = z
  .object({
    /** 32 random bytes, base64url without padding. */
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  })
  .strict();
export type ImpersonationHandoffExchangeRequest = z.infer<typeof impersonationHandoffExchangeRequestSchema>;

/**
 * The exchange's answer. The support session's cookie travels as the
 * response's `Set-Cookie: b2b_session=…`, which the storefront copies onto its
 * own host.
 */
export const impersonationHandoffExchangeResponseSchema = z.object({
  data: z.object({
    /** The storefront page to land on, unprefixed. */
    redirectPath: z.literal('/account'),
  }),
});
export type ImpersonationHandoffExchangeResponse = z.infer<typeof impersonationHandoffExchangeResponseSchema>;

/**
 * `POST /api/v1/admin/impersonation/end` answer. `restored` says whether the
 * administrator's own session was handed back (the request carried
 * `admin_shadow_session`, which only a request on the API host does); the
 * storefront ends a session with its own cookie alone and gets `false`.
 */
export const impersonationEndResponseSchema = z.object({
  data: z.object({ restored: z.boolean() }),
});
export type ImpersonationEndResponse = z.infer<typeof impersonationEndResponseSchema>;

// --- Admin user CRUD --------------------------------------------------------

export const createAdminUserRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12).max(256),
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
  adminRoleId: uuidSchema.nullable().optional(),
});
export type CreateAdminUserRequest = z.infer<typeof createAdminUserRequestSchema>;

export const updateAdminUserRequestSchema = z
  .object({
    firstName: z.string().min(1).max(120).optional(),
    lastName: z.string().min(1).max(120).optional(),
    adminRoleId: uuidSchema.nullable().optional(),
    status: z.enum(['active', 'inactive']).optional(),
    ...adminUserAuthorProfileFields,
  })
  .strict();
export type UpdateAdminUserRequest = z.infer<typeof updateAdminUserRequestSchema>;

/**
 * Self-update payload — every authenticated admin can edit their own
 * first/last name and rotate their password without needing the
 * `admin_users:manage` permission. Role and status are intentionally
 * NOT exposed here, and neither is the e-mail address.
 *
 * `password` is the new password, and it is a credential change: a payload
 * that carries it MUST carry `currentPassword` as well, which the route
 * verifies before it changes anything. A session alone does not prove the
 * caller knows the password — an unattended browser holds one too. A payload
 * without `password` needs no `currentPassword`, and one sent anyway is
 * ignored.
 *
 * `currentPassword` is bounded but otherwise unconstrained: it is compared, not
 * stored, and the password policy it was created under is not this schema's to
 * restate.
 */
export const updateAdminUserSelfRequestSchema = z
  .object({
    firstName: z.string().min(1).max(120).optional(),
    lastName: z.string().min(1).max(120).optional(),
    password: z.string().min(12).max(120).optional(),
    currentPassword: z.string().min(1).max(256).optional(),
    ...adminUserAuthorProfileFields,
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.password !== undefined && body.currentPassword === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['currentPassword'],
        message: 'The current password is required to set a new one.',
      });
    }
  });
export type UpdateAdminUserSelfRequest = z.infer<typeof updateAdminUserSelfRequestSchema>;

/**
 * Peer password reset (issue #252) — one operator sets another operator's
 * password. Deliberately its own payload rather than a `password` field on
 * `updateAdminUserRequestSchema`: setting a password is not an edit to a field
 * alongside a name change. It has its own audit action and its own side effect
 * (every session the target holds is revoked), and a request that renamed and
 * reset in one call would have to answer for both.
 *
 * The bound matches `createAdminUserRequestSchema` — the same password, made
 * by the same operator, on the same account.
 */
export const resetAdminUserPasswordRequestSchema = z
  .object({
    password: z.string().min(12).max(256),
  })
  .strict();
export type ResetAdminUserPasswordRequest = z.infer<typeof resetAdminUserPasswordRequestSchema>;

// --- Admin role CRUD --------------------------------------------------------

export const upsertAdminRoleRequestSchema = z.object({
  code: z.string().min(1).max(64),
  name: z.string().min(1).max(160),
  permissions: z.array(z.string().min(1).max(120)),
  requiresTwoFactor: z
    .boolean()
    .optional()
    .describe(
      `${REQUIRES_TWO_FACTOR_DESCRIPTION} Turning it on is refused with 409 ` +
        '`MFA_REQUIRED_FOR_ROLE_TWO_FACTOR` while `mfa` is off or has no encryption key; ' +
        'turning it off is always allowed.',
    ),
});
export type UpsertAdminRoleRequest = z.infer<typeof upsertAdminRoleRequestSchema>;

/**
 * `PUT /api/v1/admin/admin-roles/:code` — the role as saved, plus how many of
 * its holders were signed out by the save (issue #349).
 *
 * Non-zero only when the save turned `requiresTwoFactor` on: the holders with
 * no enrolled second factor had sessions opened without one, and those end.
 * The acting administrator's own current session is kept.
 */
export const adminRoleWriteResultSchema = adminRoleSchema.extend({
  signedOutAdministrators: z.number().int().nonnegative(),
});
export type AdminRoleWriteResult = z.infer<typeof adminRoleWriteResultSchema>;

/**
 * `GET /api/v1/admin/admin-roles/:code/two-factor-impact` — how many holders of
 * the role have no enrolled second factor, so the editor can say how many will
 * be signed out before it turns the requirement on. `null` while `mfa` is off,
 * when no session would be ended and the requirement cannot be turned on.
 */
export const adminRoleTwoFactorImpactSchema = z.object({
  unprotectedAdministrators: z.number().int().nonnegative().nullable(),
});
export type AdminRoleTwoFactorImpact = z.infer<typeof adminRoleTwoFactorImpactSchema>;

/** Optional per-module permission declaration on `ModuleManifest.permissions`. */
export const modulePermissionDeclarationSchema = z.object({
  code: z.string().min(1).max(120),
  module: z.string().min(1).max(64).optional(),
  label: z.string().min(1).max(160),
  description: z.string().max(500).optional(),
  /**
   * Other codes a role holding this one needs before the surface it opens is
   * whole — D-175, feature 080 T057.
   *
   * **It is advisory and costs nothing at runtime.** No guard reads it, no
   * upsert is refused for a missing requirement, and it does not put the named
   * code's owner in this module's `dependencies`: a lifecycle edge would make
   * the orchestrator refuse to switch that owner off, which is D-173's inverted
   * Principle XVII and the repair to reach for last. What it does is put the
   * sentence an operator needs where the operator can read it — the role editor
   * says *"this role grants `rfqs:handle`, which also needs `price_lists:read`"*
   * with a one-click add.
   *
   * **Do not write a fact the platform already derives here.** The edge this
   * field carries is *"a role holding A but not B gets an incomplete screen"*,
   * and nothing in this repository can decide it: the coupling runs from an
   * admin screen's own fetches to another module's route, and whether the
   * degradation is a defect or an accepted fallback is a judgement. A module
   * enforcing a code another module owns is a **different** fact, it *is*
   * derived — `test/helpers/foreign-gates.ts`, D-173 — and declaring that one
   * here would be two answers to one question waiting to disagree.
   *
   * A code more than one module declares takes the **union** of its declarers'
   * requirements: a shared code opens more than one surface, each with its own
   * needs, and advising more is the direction that cannot strand anybody.
   */
  requires: z.array(z.string().min(1).max(120)).optional(),
  /**
   * Groups of codes of which a role holding this one needs **one** each —
   * issue #3238. `requires` is all-of, so it cannot say that `rfqs:see_all`
   * works beside either `rfqs:read` or `rfqs:handle`; naming one of them there
   * would advise every holder of the other to add a code it does not need.
   *
   * Advisory on the same terms as `requires`. A group with no code held is
   * advised through its **first** code the catalogue offers, so list the
   * smallest grant first. A shared code keeps every declarer's groups.
   */
  requiresAnyOf: z.array(z.array(z.string().min(1).max(120)).min(1)).optional(),
});
export type ModulePermissionDeclaration = z.infer<typeof modulePermissionDeclarationSchema>;

/**
 * Row shape returned by `GET /admin/permissions`.
 *
 * `module` and `owners` are **not the same string**, and the whole of D-175's
 * "make the ownership model visible" is that only the first used to be on the
 * wire. `module` is a display grouping — `_lifecycle` files its codes under
 * `module: 'module_lifecycle'`, which is no module id at all — while `owners`
 * is the presence question: the modules whose effective state decides whether
 * this row is offered. They differ whenever a code is shared, and a reader who
 * takes `module` for the owner gets it wrong in exactly the way D-173 did.
 */
export const permissionCatalogueEntrySchema = z.object({
  code: z.string().min(1).max(120),
  module: z.string().min(1).max(64),
  label: z.string().min(1).max(160),
  /**
   * The modules whose presence keeps this code grantable — a set, because a
   * shared code survives while **any** of its owners is present.
   */
  owners: z.array(z.string().min(1).max(64)).min(1),
  /** {@link modulePermissionDeclarationSchema}'s `requires`, merged. */
  requires: z.array(z.string().min(1).max(120)).optional(),
  /** {@link modulePermissionDeclarationSchema}'s `requiresAnyOf`, every declarer's groups. */
  requiresAnyOf: z.array(z.array(z.string().min(1).max(120)).min(1)).optional(),
});
export type PermissionCatalogueEntry = z.infer<typeof permissionCatalogueEntrySchema>;

/**
 * The codes a role holding `granted` is advised to add — D-175, feature 080
 * T057.
 *
 * **Advisory, and it lives here so that there is one of it.** The role editor
 * renders the shortfall and the permission inventory sweeps the declarations
 * that produce it; D-175's second caution is precisely that the benchmark's
 * per-module tests hand-assemble their own cross-module catalogue, so the answer
 * is computed over the rows the platform already merged and nowhere else.
 *
 * Two narrowings, both of them the fail-safe direction:
 *
 * - a requirement naming a code **not among `catalogue`** is skipped. For the
 *   role editor that is a code with no checkbox — offering one an operator
 *   cannot tick is the single thing the panel must not do — and a requirement
 *   naming a code the *platform* does not know is a defect reported to its
 *   author by the inventory, not to the operator.
 * - a `'*'` role holds everything, so it is advised nothing.
 *
 * A `requiresAnyOf` group is met by any one of its codes; a group with none
 * held is advised through its first code the catalogue offers, and a group
 * offering none is skipped like any other requirement with no row.
 *
 * Nothing here refuses anything: the caller renders a suggestion, and a role
 * saved without it is saved.
 */
export function missingPermissionRequirements(
  granted: Iterable<string>,
  catalogue: readonly PermissionCatalogueEntry[],
): string[] {
  const held = new Set(granted);
  if (held.has('*')) return [];
  const offered = new Set(catalogue.map((row) => row.code));
  const missing = new Set<string>();
  for (const row of catalogue) {
    if (!held.has(row.code)) continue;
    for (const requirement of row.requires ?? []) {
      if (held.has(requirement) || !offered.has(requirement)) continue;
      missing.add(requirement);
    }
    for (const group of row.requiresAnyOf ?? []) {
      if (group.some((code) => held.has(code))) continue;
      const first = group.find((code) => offered.has(code));
      if (first !== undefined) missing.add(first);
    }
  }
  return [...missing].sort();
}

/**
 * Canonical permission catalogue exposed by `GET /admin/permissions`.
 * The matrix UI groups by `module`; the wildcard `*` is intentionally not
 * in the catalogue (it's only granted to the bootstrap "platform_admin").
 */
export const PERMISSION_CATALOGUE = [
  { code: 'catalog:read', module: 'catalog', label: 'View catalog' },
  { code: 'catalog:write', module: 'catalog', label: 'Edit catalog' },
  { code: 'orders:read', module: 'orders', label: 'View orders' },
  { code: 'orders:write', module: 'orders', label: 'Edit orders / change status' },
  { code: 'rfqs:handle', module: 'quote_requests', label: 'Handle quote requests' },
  // Issue #3238 — reads the quote requests the holder may see; every write stays on `rfqs:handle`.
  { code: 'rfqs:read', module: 'quote_requests', label: 'View quote requests' },
  { code: 'customers:read', module: 'customers', label: 'View customers' },
  { code: 'customers:impersonate', module: 'customers', label: 'Impersonate customers' },
  // Shared gate for the API-keys and webhooks admin surfaces. The name predates
  // the removal of the `integrations` module; renaming it would need a data
  // migration on every admin role's permission list.
  { code: 'integrations:manage', module: 'api_keys', label: 'Manage API keys + webhooks' },
  // Feature 072, T017 — the module id is `audit_logs`. It said `audit_log`,
  // which matches no module, so the role matrix grouped this permission under a
  // phantom module. The CODE keeps its historical spelling: it is persisted in
  // every admin role's permission list and renaming it would need a data migration.
  { code: 'audit_log:read', module: 'audit_logs', label: 'View audit log' },
  { code: 'admin_users:manage', module: 'admin_users', label: 'Manage admin users + roles' },
  { code: 'credit_limits:manage', module: 'credit_limits', label: 'Grant + adjust credit limits' },
  { code: 'customers:manage', module: 'customers', label: 'Manage customer organizations' },
  {
    code: 'organizations:rollup',
    module: 'organizations',
    label: 'Act across organization descendants',
  },
  { code: 'blog.read', module: 'blog', label: 'View blog content' },
  { code: 'blog.write', module: 'blog', label: 'Author + publish blog content' },
] as const;

// --- Audit log --------------------------------------------------------------

export const auditLogEntrySchema = z.object({
  id: uuidSchema,
  actorAdminUserId: uuidSchema.nullable(),
  impersonatedCustomerAccountId: uuidSchema.nullable(),
  /**
   * The customer who acted for themselves — a storefront Organization
   * administrator managing roles, invitations or members
   * (`specs/170-organization-roles/` FR-065, R-21; issue #741). `null` for an
   * admin, under impersonation, and for the system. Optional so a payload from
   * a server that predates the column still parses.
   */
  actorCustomerAccountId: uuidSchema.nullable().optional(),
  /**
   * The code of the integration that asked for the write through an aggregate
   * port (`aggregateCommandSourceSchema`; issue #2672) — what tells
   * integrations apart when the actor is the system. Its own field, never a
   * key of `stateAfter`: from 0.116.0 `stateAfter.source` is a field of the
   * record (`product.scoped_values.import` alone keeps the import's code there
   * too, beside its cells), while an entry recorded before may still carry the
   * caller's code there. `null` when no caller named one. Optional so a payload from a
   * server that predates the column still parses.
   */
  callerSource: z.string().nullable().optional(),
  actedAt: isoDateTimeSchema,
  action: z.string(),
  objectType: z.string(),
  objectId: z.string(),
  stateBefore: z.record(z.string(), z.unknown()).nullable(),
  stateAfter: z.record(z.string(), z.unknown()).nullable(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
});
export type AuditLogEntryResponse = z.infer<typeof auditLogEntrySchema>;

/**
 * `GET /api/v1/admin/audit-log/facets` (issue #1555): the actions the log
 * holds and the object types they were recorded for, so the viewer's filters
 * offer them instead of asking for a code. `moduleId` names the bundle that
 * labels an action (`auditLog.<action>`), the same one the list answers per
 * row as `actionModuleId`. Both lists sorted by code.
 */
export const auditLogFacetsSchema = z.object({
  actions: z.array(z.object({ action: z.string(), moduleId: z.string() })),
  objectTypes: z.array(z.string()),
});
export type AuditLogFacetsResponse = z.infer<typeof auditLogFacetsSchema>;
/**
 * @deprecated Use {@link AuditLogEntryResponse}. `@endora-commerce/platform/kernel`
 * publishes `AuditLogEntry` as the MikroORM entity of an `audit_logs` row, a
 * different thing under the same name (issue #84). This alias is removed in the
 * next minor release.
 */
export type AuditLogEntry = AuditLogEntryResponse;
