import {
  defineModuleManifest,
  type ModuleCliCommand,
  type ModuleDemoManifest,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The demo data this module owns (feature 113, T222 — contract §1.3).
 *
 * A typed `const` rather than an inline object literal: declared inline the
 * parameter infers from the schema and is `never`, so the author loses
 * `context.ctx: ModuleContext`.
 *
 * Both bodies are reached by a **relative `await import()`** (§1.4), in
 * `cliCommands.run`'s shape and for `cliCommands`' reason: a manifest is loaded
 * by every process that composes the platform and by the check scripts that
 * import the generated index, so a demo body imported at the top of this file
 * would be a service graph pulled into all of them. It needs no `exports`
 * subpath and no `files` entry (§1.5).
 *
 * **Each account is created holding its role**, read by code through
 * `adminRolePort`. An administrator without a role is refused, so the account
 * and its role are written together rather than paired by a later step.
 *
 * The sign-in details come back as `DemoSeedResult.credentials`, so the runner
 * formats them once (§3.7) instead of the seed printing them itself.
 */
const demo: ModuleDemoManifest<ModuleContext> = {
  summary: 'Three administrator accounts to sign in to the Admin UI with.',
  seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
  reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
};

/**
 * Admin Users module — manifest backfill (Module Lifecycle, feature 018).
 *
 * Predates the lifecycle system; this manifest is the static record
 * required so the module participates in the registry. No install /
 * uninstall hook today — the module's schema is owned by earlier
 * platform-wide migrations.
 */
export const manifest = defineModuleManifest({
  id: 'admin_users',
  name: 'Admin users',
  description:
    'Admin user accounts, sessions, and impersonation flows.',
  version: '1.0.0',
  /**
   * What this module needs from the environment. Why it is not a Setting is its
   * entry in `backend/scripts/ledgers/module-environment-inputs/admin_users.ts`.
   */
  env: [
    {
      name: 'ADMIN_AUTH_ACCOUNT_WIDE_LIMIT',
      describes: {
        en: 'Set to `off` only on a demo instance that publishes an administrator password: it switches off the limit on wrong passwords counted for one account across all addresses.',
        pl: 'Ustaw `off` wyłącznie na instancji demonstracyjnej, która publikuje hasło administratora: wyłącza limit błędnych haseł liczony dla jednego konta ze wszystkich adresów.',
      },
      requirement: {
        kind: 'optional',
        without: {
          en: 'The limit is on, which is right for every instance whose administrator passwords are not public: twenty wrong passwords for one account start a delay for every device that has not signed in to it before.',
          pl: 'Limit jest włączony, co jest właściwe dla każdej instancji, której hasła administratorów nie są publiczne: dwadzieścia błędnych haseł dla jednego konta uruchamia opóźnienie dla każdego urządzenia, które wcześniej się na nie nie logowało.',
        },
      },
      secret: false,
      generable: false,
      owner: { kind: 'module', moduleId: 'admin_users' },
      consumers: ['backend'],
      addressOf: null,
    },
  ],
  dependencies: ['admin_roles', 'auth'],
  /**
   * Feature 075, Phase C — impersonation resolves its target through
   * `customerAccountReadPort` instead of querying `customer_accounts`' entity.
   *
   * It is acknowledged rather than declared, because the ordinary declaration
   * closes a cycle `module-graph.test.ts` and the composer generator both refuse:
   * `customer_accounts` → `price_lists` → `catalog` → `admin_users`. The same
   * shape `auth` records against `customer_accounts` and `admin_roles` against
   * this module.
   *
   * The seam fails closed — the port is gated, and an impersonation that cannot
   * identify its target must refuse rather than mint a session against a
   * customer nobody looked up. That is what the edge costs, stated as a
   * behaviour rather than as a claim about which flips are refused: the locked
   * set is re-derived on every run, and a sentence here is a copy nothing
   * refreshes (D-100).
   */
  acknowledgedDependencies: [
    {
      moduleId: 'customer_accounts',
      port: 'customerAccountReadPort',
      reason:
        'Starting an impersonation reads the target customer account — its organisation ' +
        'membership and whether it is still live — and that row belongs to customer_accounts, ' +
        'which reaches this module transitively through price_lists and catalog. Declaring it ' +
        'here closes a cycle. With customer_accounts absent the seam fails closed: an ' +
        'impersonation that cannot identify its target refuses rather than minting a session ' +
        'against a customer nobody looked up.',
    },
    {
      moduleId: 'organizations',
      port: 'organizationRoleReadPort',
      reason:
        'The impersonation start answer names the role the session acts under ' +
        '(`specs/170-organization-roles/` FR-062), and roles belong to organizations, which ' +
        'declares this module — declaring it back closes a cycle. With organizations absent ' +
        'the seam fails closed: the start refuses rather than answer a session whose role ' +
        'nobody can name.',
    },
  ],
  /**
   * D-96 — `mfaLoginPort`, the second factor on admin login.
   *
   * Real to the container, binding on no operator. `mfa` declares this module
   * in its own `dependencies`, so the ordinary declaration closes a cycle; and
   * an acknowledged edge would put admin login among the dependents that refuse
   * the flip, which is the wrong way round — two-factor authentication is a
   * client security policy, not a platform floor, and feature 074 gave the
   * operator a switch for exactly that reason.
   */
  nonBindingDependencies: [
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent: 'every administrator may start an impersonation as today, and /admin/me carries no restriction',
      reason:
        'Spec 202 (FR-099, FR-102; research R-25 decision 3): on the buyer routes an impersonation ' +
        'acts as the customer, with no administrator line check, so `ImpersonationService` refuses ' +
        'to start one for an administrator whose role is mapped to a visibility category or ' +
        'fail-closed, and `GET /admin/me` flags such an administrator for the Admin UI. ' +
        '`product_visibility_rules` reaches this module transitively, so the edge cannot be a ' +
        'dependency. Presence is probed in front of the port (`index.ts`, the shared ' +
        '`createDegradingAdminProductVisibility` shell); absent reads as the system scope, so ' +
        'nobody is refused, and a call made while present is never caught by the refusal.',
    },
    {
      moduleId: 'assets_library',
      name: 'assetReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'An administrator cannot set an author avatar while the library is off; the one already ' +
        'set is kept and comes back with the library. Everything else on the profile still saves.',
      reason:
        'Feature 171 (US6): the avatar must name a live library asset, which only `assets_library` ' +
        'can answer. That module depends on this one (it reads `adminUserReadPort`), so the edge ' +
        'cannot be a dependency without a cycle. The check asks for the module first and answers ' +
        '`MODULE_DISABLED` without resolving the port, so nothing is laundered out of a closed gate.',
    },
    {
      moduleId: 'mfa',
      name: 'mfaLoginPort',
      kind: 'degrades-without',
      whenAbsent:
        'Admin sign-in asks for no second factor, applies no role\'s two-step requirement and ' +
        'offers no Google/Microsoft button. A peer admin can reset any password, so nobody is ' +
        'locked out.',
      reason:
        'AdminAuthService verifies the password first and then asks the second factor what to ' +
        'do. With `mfa` absent it asks nobody: `backend.ts` probes ' +
        '`effectiveState.isPresent("mfa")` and passes `undefined`, which selects the ' +
        'password-only branch feature 042 FR-033 requires and this service has always had. ' +
        'Nothing catches `ModuleDisabledError` — the decision is taken before the port is ' +
        'resolved, so the degrade is declared rather than laundered out of a closed gate. ' +
        'Enrolled secrets, recovery codes and every policy value stay in the database and ' +
        'apply again on the way back, which is what the activation control promises. Admin ' +
        'accounts are never auto-created and always carry a human-chosen password a peer ' +
        'admin can reset, so no admin becomes unreachable while the module is off.',
    },
    {
      moduleId: 'mfa',
      name: 'mfaAdminEnforcementPort',
      kind: 'degrades-without',
      whenAbsent:
        'No session is ended when a role starts requiring two-step verification, and no role ' +
        'can start requiring it; a role that already does applies again when MFA is back.',
      reason:
        'Issue #349: a role\'s `requiresTwoFactor` is enforced by `mfa` at sign-in, and this ' +
        'module hosts the two writes that make it start binding somebody. After either write it ' +
        'asks `mfa` to end the sessions those administrators opened without a second factor, ' +
        'and before turning the flag on it asks whether a factor can be enrolled at all. ' +
        'Non-binding for the reason the login edge is: `mfa` declares this module in its own ' +
        '`dependencies`. `backend.ts` probes `effectiveState.isPresent("mfa")` first and ' +
        'resolves nothing when it is absent, so no `ModuleDisabledError` is caught.',
    },
    {
      moduleId: 'mfa',
      name: 'mfaEnrolmentStatePort',
      kind: 'degrades-without',
      whenAbsent:
        'Reads "no second factor" for every admin on /admin-users, on /admin/me and on the ' +
        'login response. True while MFA is off — admin sign-in asks for none — and not a ' +
        'claim that nobody is enrolled.',
      reason:
        '`twoFactorEnabled` on every response carrying an admin user is the live `mfa` ' +
        'enrolment, read in one batch through `mfaEnrolmentStatePort`. It was ' +
        '`!!u.twoFactorConfirmedAt` until 2026-08-28 — a column on this module\'s own table ' +
        'that has never had a writer — so the screen whose job is to tell an operator who is ' +
        'protected answered "nobody" while people were protected. Non-binding for the reason ' +
        'the login edge beside it is: `mfa` declares this module in its own `dependencies`, ' +
        'so an ordinary declaration closes a cycle, and an acknowledged edge would make a ' +
        'client security policy unswitchable over a column on a list screen. The degrade is ' +
        'taken by **not resolving** — `backend.ts` probes presence first and answers an empty ' +
        'set — so nothing catches `ModuleDisabledError`.',
    },
  ],
  // D-173 — `customers:impersonate` is a **shared** gate, in the shape issue
  // #213 gave `integrations:manage`: it guards this module's
  // `/admin/organizations/:id/impersonate` and `/admin/impersonation/end`
  // endpoints and `customers`' own impersonation start, and the core
  // `PERMISSION_CATALOGUE` row that carries its label names `customers` alone.
  // Declaring it here makes this module a second *owner*, so the presence
  // filter on `/admin-roles` keeps it grantable while either surface is on.
  // Without this line, switching `customers` off would take the code off the
  // role editor while these routes — owned by a module that declares itself
  // non-deactivatable — went on enforcing it: a gate nobody can be granted.
  //
  // The label decides which repair applies: *"Impersonate customers"* reads as
  // a sentence about this module's own screen, so the code is shared rather
  // than replaced by one of this module's own.
  /**
   * This module's first i18n bundle and its first command-palette action —
   * feature 091, Phase 4, batch four.
   *
   * The bundle exists because the sidebar entry moved into this package with
   * the two screens and a nav declaration's `labelKey` is **module-relative**
   * (R8): `appShell.nav.users` was one of `_i18n`'s and is
   * `nav.adminUsers.label` here. It is a **flat** `{"a.b.c": "text"}` map at
   * the **package root**, for the reason `admin_roles`' bundle records.
   *
   * The action pays one of the fifteen entries `specs/deferred-defects.md`
   * still holds under *"Sixteen modules with an admin screen declare no
   * command-palette action"*. `admin_users:manage` is the code every endpoint
   * under `/api/v1/admin/admin-users` enforces — the list also answers
   * `admin_users:read` (issue #177) — which is what
   * `check:action-route-permissions` holds this declaration to.
   *
   * **There is exactly one action and it points at `/admin-users`, not at
   * `/admin-roles`.** This module declares the roles editor's *route* — the
   * screen's API is its own — but the roles *advertisement* is `admin_roles`',
   * which ships the sidebar entry and the palette action for it. See
   * `src/admin/index.ts` for the split and for why it is inert while both
   * modules are locked.
   */
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  actions: [
    {
      id: 'open-admin-users',
      labelKey: 'actions.openAdminUsers.label',
      descriptionKey: 'actions.openAdminUsers.description',
      icon: 'Users',
      targetRoute: '/admin-users',
      requiredPermission: 'admin_users:manage',
      keywords: ['admin', 'users', 'operators', 'staff'],
      keywordsKey: 'actions.openAdminUsers.keywords',
      weight: 200,
    },
  ],
  permissions: [
    { code: 'customers:impersonate', label: 'Impersonate customers' },
    // Issue #177 — listing administrators without managing them. The list
    // behind the shared `AdminUserPicker` answers it beside
    // `admin_users:manage`, so a screen filtering by administrator (the audit
    // log) needs this code rather than the right to manage accounts. Every
    // other admin-users endpoint stays on `admin_users:manage`.
    { code: 'admin_users:read', label: 'View admin users' },
  ],
  // Issue #2574 — an `admin_user` entry written in a request that identifies
  // nobody (an administrator's own sign-in or password-reset paths) keeps the
  // request's IP address and user agent; an administrator is a platform-global
  // principal (`specs/conventions/audit-state.md` §7).
  keepNetworkDetailsObjectTypes: ['admin_user'],
  /**
   * The last three are raised by `AdminUserService`, about this module's own
   * row: `ADMIN_USER_ROLE_REQUIRED` when a create or an edit would leave an
   * account without a role, `ADMIN_USER_OUTRANKS_ACTOR` when an administrator
   * acts on an account whose role holds permissions their own lacks, and
   * `NEW_PASSWORD_UNCHANGED` when an administrator changing their own password
   * supplies the one they already have.
   */
  errorCodes: [
    // Feature 171 (US6) — an author avatar that names no library asset.
    { code: 'ADMIN_USER_AVATAR_NOT_FOUND' },
    { code: 'ADMIN_AUTHENTICATION_THROTTLED' },
    { code: 'ADMIN_AUTHENTICATION_UNAVAILABLE' },
    { code: 'ADMIN_USER_OUTRANKS_ACTOR' },
    { code: 'ADMIN_USER_ROLE_REQUIRED' },
    // Issue #3912 — the storefront's redemption of a support-session hand-off,
    // refused for an unknown, expired, used, wrongly bound or withdrawn code.
    { code: 'IMPERSONATION_HANDOFF_INVALID' },
    // Issue #349 — the role write refuses to make a role require two-step
    // verification where none can be enrolled. Raised while `mfa` may be
    // absent, so this module's bundle translates it; the token says why.
    { code: 'MFA_REQUIRED_FOR_ROLE_TWO_FACTOR', tokens: ['mfa_off', 'encryption_key_missing'] },
    { code: 'NEW_PASSWORD_UNCHANGED' },
  ],
  demo,
  // Feature 072/073 (Constitution XVII) — this module owns the admin login
  // route, the admin session and the impersonation flow. Switched off, nobody
  // can sign in to the Admin UI, including to switch it back on: the one
  // control that would undo the change is behind the door it just locked.
  activation: {
    nonDeactivatable: true,
    reason:
      'Owns admin login, sessions and impersonation; switched off, no operator could sign in ' +
      'to the Admin UI at all — including to switch it back on.',
  },
  /**
   * `specs/192-organization-merge/` T057 — an impersonation reason is a security log entry: in an
   * Organization merge it stays on the archived loser, as recorded (`participant-dispositions.md`
   * §A). A participation of `kept` alone writes nothing, so it has no phase, no step and no
   * participant.
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'impersonation-reasons',
        references: [{ entity: 'ImpersonationReason', property: 'organizationId', disposition: 'kept' }],
      },
    ],
  },
});

/**
 * The operator command this module declares — feature 080, T042b / D-160.9.
 *
 * It was `scripts/create-admin.ts`, whose one `check:module-boundary` key was an
 * `AdminRole` **entity** import: with no container there was nothing to resolve
 * `adminRolePort` from. Composing reaches it, and D-157.5 is why that is safe on
 * a database with no administrator in it — `loadModulePresence` runs before the
 * first module registers and its reconciler is what puts the presence rows
 * there, so a composed bootstrap resolves a working port on a virgin schema.
 */
export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'create',
    summary: 'Create or update an admin user, bootstrapping the platform_admin role.',
    help: `usage: admin_users create --email=<e> --password=<p> --first-name=<f> --last-name=<l>
                          [--role=<code>] [--skip-role-bootstrap]
       admin_users create --email=<e> --password-stdin --first-name=<f> --last-name=<l>

Idempotent: re-running with the same email updates the password and the role
assignment. The first admin created gets the \`platform_admin\` role with the
wildcard \`*\` permission; narrower roles are defined from the Admin UI.

  --password-stdin         read the password from standard input instead of
                           --password=: an argument shows in a process list
                           and in the echo of the script that ran it
  --role=<code>            an existing role code (default: platform_admin)
  --skip-role-bootstrap    do not create platform_admin when it is missing`,
    run: async (context) => (await import('./backend/cli/create-admin.js')).createAdmin(context),
  },
  {
    name: 'unlock',
    summary: 'Clear the authentication throttle for one admin account.',
    help: `usage: admin_users unlock --email=<e>

Sign-in is delayed after repeated wrong passwords or codes. A device the account
has already been used from is not affected by wrong attempts made elsewhere; a
device it has never been used from is, for as long as somebody keeps sending
them. This command forgets every counter of the account, so that the next
attempt from anywhere is admitted. Sign in straight after running it: the device
is then remembered for the account.

It does not change the password, end a session or touch the second factor.`,
    run: async (context) => (await import('./backend/cli/unlock-sign-in.js')).unlockSignIn(context),
  },
];
