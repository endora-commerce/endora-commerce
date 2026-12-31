import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type {
  AdminAuthenticationThrottlePort,
  CustomerAuthenticationThrottlePort,
  AdminPasswordVerificationPort,
  AdminRolePort,
  AdminUserReadPort,
  AuthSessionPort,
  CustomerAccountReadPort,
  CustomerPasswordStatePort,
  CustomerPasswordVerificationPort,
  CustomerAccountPreferencePort,
  CustomerSignInCompletionPort,
  CustomerSocialLoginPort,
  MfaAdminEnforcementPort,
  MfaDeactivationGuardPort,
  MfaEnrolmentCountPort,
  MfaEnrolmentStatePort,
  MfaLoginPort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  PermissionReadPort,
  SettingNoticeRegistryPort,
  SettingsValueChangedPayload,
  SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import { MFA_SETTING_CODES } from '@endora-commerce/contracts';
import { z } from 'zod';
import type {
  AuditPort,
  SalesChannelAccessPort,
  SalesChannelResolutionPort,
} from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  configuredAdminBaseUrl,
  effectiveState,
  lazyPort,
  deferRequireAdmin,
  parseEncryptionKeyList,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerCustomerErasure } from './customer-erasure.js';
import type { SettingsReader } from './services/mfa-policy-resolver.js';
import {
  OpenIdOAuthProvider,
  readOAuthConfigFromEnv,
  type OAuthProviderPort,
} from './services/oauth-provider-service.js';
import {
  createAccountEmailResolver,
  createAccountPasswordVerifier,
  createOrganizationAdminResolver,
  createOrganizationCustomerIdsResolver,
  createCustomerOrganizationResolver,
} from './services/account-identity.js';
import { MfaEnrolmentCountService } from './services/mfa-enrolment-count.service.js';
import { MfaDeactivationGuardService } from './services/mfa-deactivation-guard.service.js';
import { MfaEnrolmentStateService } from './services/mfa-enrolment-state.service.js';
import { MfaAdminEnforcementService } from './services/mfa-admin-enforcement.service.js';
import { warnOfUnenforceableRoleRequirements } from './services/role-requirement-boot-warning.js';
import { createSocialAccountResolvers } from './services/social-account-resolvers.js';
import type { SocialIdentityDeps } from './services/social-identity-service.js';
import { createCustomerChannelAccess } from './services/customer-channel-access.js';
import {
  createAdminEnforcementSettingNotice,
  createAdminEnforcementSettingValidator,
  reportUnenforceableAdminSetting,
} from './services/admin-enforcement-without-key.js';
import {
  createAdminEnforcementSettingConfirmation,
  createEndSessionsOnAdminEnforcement,
} from './services/admin-enforcement-setting-sessions.js';
import { reportUnusableEnrolments } from './services/unusable-enrolments-boot-report.js';
import {
  createStorefrontEnforcementSettingNotice,
  createStorefrontEnforcementSettingValidator,
  reportUnenforceableCustomerRequirements,
} from './services/customer-enforcement-without-key.js';
import { mfaModule, type MfaModuleHandle } from './plugin.js';
import { MfaEnrolment } from './entities/mfa-enrolment.entity.js';
import { MfaOrganizationPolicy } from './entities/mfa-organization-policy.entity.js';
import { MfaRecoveryCode } from './entities/mfa-recovery-code.entity.js';
import { MfaSocialIdentity } from './entities/mfa-social-identity.entity.js';
import { MfaOrganizationMergeParticipant, type MfaMergeParticipantDeps } from './merge/organization-merge-participant.js';

/**
 * `mfa` — the widest option surface in the wave, and why it is three names
 * rather than fifteen (feature 072, wave 1, T096;
 * `specs/110-instance-repository/` T118c).
 *
 * `MfaModuleOptions` had twenty-four fields. Wave 1 grouped six of them into a
 * single `MfaActorBridge` contribution on the reasoning that they were the
 * *shape a composition gives an actor* and that the two roots genuinely
 * disagreed about it — production reading `request.actor`, the harness
 * `request.testActor`. **T118c re-derived the six and the premise held for none
 * of them.**
 *
 *  - `resolveCustomerActor` was a duplicate spelling of `customerActorResolver`,
 *    byte-identical to the platform's contribution in production and to the
 *    harness's in the harness. One question, two answers, agreeing by hand.
 *  - `resolveAdminActor` was `adminContextResolver` plus a `promoteAdminActor`
 *    call that every one of its call sites had already made: each sits behind
 *    `requireAdmin`, whose `auth` implementation promotes and then refuses a
 *    non-admin, so the bridge re-asked a question its own guard had answered.
 *  - `resolveOrgAdmin` was the actor resolver plus one
 *    `customerAccountReadPort.findById` and a role check.
 *  - `resolveOrganizationCustomerIds`, `resolveAccountEmail` and
 *    `verifyAccountPassword` were four identity ports and nothing else.
 *
 * So the module resolves them itself now: two contributed actor names it reads
 * off the cradle like the eight other modules that read them, and four
 * `lazyPort` reads over `admin_users`' and `customer_accounts`' published
 * contracts — both already in this module's manifest `dependencies`, both
 * `nonDeactivatable`, so no operator loses a control to the edge.
 *
 * **Two of the six were asserted by nothing**, which is what a bridge with an
 * optional half buys: the harness omitted `resolveAccountEmail` and
 * `verifyAccountPassword` and production supplied them, so under test an
 * authenticator entry was labelled with a UUID instead of an e-mail address and
 * the password branch of `reauthenticate` did not exist. Neither difference was
 * reachable by any test in the tree. They are not optional any more — the
 * module always answers — and `backend/test/integration/mfa/account-identity-wiring.test.ts`
 * is where both are now asserted.
 *
 * The remaining three names are genuinely independent:
 *
 *  - `mfaOauthProvider` — absent on a deployment with no social sign-in.
 *  - `mfaSocialAccountResolvers` — the accounts a social sign-in may end in,
 *    by default the ports of `customer_accounts` and `admin_users`.
 *  - `mfaDefaultChannelIdResolver` — defaults to `async () => null`, which is
 *    exactly the `?? null` both roots already spell at the call site.
 *
 * `requireCustomer` is resolved rather than passed, and it is **not** this
 * module's to own: it is `auth`'s customer-side guard, which `auth` provides as
 * a port beside `requireAdmin` since issue #43. Until then each root declared
 * its own — `composition.ts` inline, the harness as `requireTestCustomer()` —
 * and the two disagreed on which request property carried the actor. Unifying
 * them was filed as its own task rather than folded in here, because it touched
 * twenty-seven call sites that have nothing to do with MFA.
 *
 * The base URLs come from the environment, read here rather than threaded from
 * a root — a packaged module reads its own configuration.
 */

/**
 * The origins MFA stamps into the links it sends and the OAuth redirects it
 * builds. Defaults to the environment, because a packaged module reads its own
 * configuration; contributed by a composition that has its own answer.
 */
export interface MfaBaseUrls {
  readonly backend: string | undefined;
  readonly storefront: string | undefined;
  readonly admin: string | undefined;
}

/**
 * The environment's answer to {@link MfaBaseUrls}, which `mfaBaseUrls`
 * defaults to. The admin's address is the platform's input since issue #185
 * and is read through the platform's accessor. A malformed value never gets
 * here (the platform refuses the boot); an unset one is `undefined`, and the
 * plugin's `adminRedirectBase` decides what the redirect is built on.
 */
export function mfaBaseUrlsFromEnvironment(): MfaBaseUrls {
  return {
    backend: process.env['BACKEND_PUBLIC_URL'],
    storefront: process.env['STOREFRONT_BASE_URL'],
    admin: configuredAdminBaseUrl() ?? undefined,
  };
}

export interface MfaCradle {
  readonly emFactory: () => EntityManager;
  readonly redis: Redis;
  readonly auditLogService: AuditPort;
  readonly commandBus: CommandBus;
  readonly authSessionPort: AuthSessionPort;
  readonly settingsReadPort: SettingsReader;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: (request: FastifyRequest) => Promise<void>;
  /**
   * T118c — the two actor names the composition already contributes for every
   * other module that asks who is calling. Declared structurally, as the eight
   * other consumers declare them, so this module names no composition root.
   */
  readonly customerActorResolver: (request: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string | null;
    /** Set while an administrator acts in the customer's session on their behalf. */
    impersonatorAdminUserId?: string | null;
  };
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  readonly mfaOauthProvider: OAuthProviderPort | undefined;
  readonly mfaSocialAccountResolvers: SocialIdentityDeps;
  readonly mfaDefaultChannelIdResolver: () => Promise<string | null>;
  readonly mfaBaseUrls: MfaBaseUrls;
  readonly mfa: { handle: () => MfaModuleHandle; plugin: unknown };
  readonly mfaLoginPort: MfaLoginPort;
  readonly mfaEnrolmentCountPort: MfaEnrolmentCountPort;
  readonly mfaEnrolmentStatePort: MfaEnrolmentStatePort;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({ mfaCustomerErasure: ctx.asFunction(registerCustomerErasure(ctx)).singleton() });

  // `specs/192-organization-merge/` T054 — this module's part of an
  // Organization merge, under the key its manifest declares.
  const mergeDeps = (): MfaMergeParticipantDeps => ctx.cradle<MfaMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'organization-policy',
    new MfaOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );

  ctx.di.register({
    /**
     * Federated sign-in, defaulted to whatever this deployment's environment
     * configures (T143c).
     *
     * It used to default to `undefined` and be contributed by a root, which
     * meant `composition.ts` imported this module's provider class and its env
     * reader to decide, on the module's behalf, whether the module had social
     * sign-in — the shape the composition checklist rules out for a knob the
     * module can read itself. `MFA_OAUTH_*` is this module's configuration and
     * nothing else reads it.
     *
     * The seam it leaves is the one `organizations`' VAT clients left in T138 /
     * T140: production takes the real `openid-client` provider by default, the
     * test harness contributes a deterministic fake over the same name, and
     * neither root names the class. `undefined` still means "no social sign-in
     * on this deployment", which is what an unconfigured environment produces.
     */
    mfaOauthProvider: ctx
      .asFunction((): OAuthProviderPort | undefined => {
        const config = readOAuthConfigFromEnv();
        return config.google || config.microsoft ? new OpenIdOAuthProvider(config) : undefined;
      })
      .singleton(),
    // Issue #3110 — it defaulted to `undefined`, so an instance registered no social sign-in route whatever
    // its environment configured. A composition may still contribute its own.
    mfaSocialAccountResolvers: ctx
      .asFunction(
        (): SocialIdentityDeps =>
          createSocialAccountResolvers(
            lazyPort<CustomerSocialLoginPort>(ctx, 'customerSocialLoginPort'),
            lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
          ),
      )
      .singleton(),
    // `null` means "no system-default sales channel", which is what both roots
    // already fall back to when the resolver finds none.
    mfaDefaultChannelIdResolver: ctx
      .asFunction(() => async (): Promise<string | null> => null)
      .singleton(),
    mfaBaseUrls: ctx
      .asFunction((): MfaBaseUrls => mfaBaseUrlsFromEnvironment())
      .singleton(),

    mfa: ctx
      .asFunction(
        ({ emFactory, redis, auditLogService, commandBus }: MfaCradle) => {
          const secretEncryptionKey = process.env['MFA_SECRET_ENCRYPTION_KEY'];
          const previousSecretEncryptionKeys = parseEncryptionKeyList(
            process.env['MFA_SECRET_ENCRYPTION_KEY_PREVIOUS'],
          );
          const {
            backend: backendBaseUrl,
            storefront: storefrontBaseUrl,
            admin: adminBaseUrl,
          } = ctx.cradle<MfaCradle>().mfaBaseUrls;
          // Every cross-composition input below is read from the cradle at call
          // time. Capturing them would freeze this module's view of the
          // composition at the instant it happens to be constructed, which for
          // a guard means it keeps admitting requests after `auth` goes away.
          const { mfaOauthProvider: oauthProvider, mfaSocialAccountResolvers: socialAccountResolvers } =
            ctx.cradle<MfaCradle>();
          // T118c — the four identity ports the retired bridge's members were
          // built out of. `lazyPort` proxies, never resolved values: a captured
          // gate keeps answering after its owner is switched off, and on an
          // authentication path that is an account reachable without the factor
          // it was supposed to require.
          const customerAccounts = lazyPort<CustomerAccountReadPort>(
            ctx,
            'customerAccountReadPort',
          );
          const adminUsers = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
          // `specs/170-organization-roles/` WP-03 (FR-011) — the policy is the
          // administrator's by role kind, asked of `organizations`' port.
          const resolveOrganizationAdmin = createOrganizationAdminResolver(
            customerAccounts,
            lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
          );
          // Feature 154 — kernel-provided and ungated, like the membership
          // port; a proxy so the singleton holds no captured value.
          const customerChannelAccess = createCustomerChannelAccess(
            customerAccounts,
            lazyPort<SalesChannelAccessPort>(ctx, 'salesChannelAccessPort'),
            lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
          );
          return mfaModule({
            emFactory,
            redis,
            // Deferred rather than destructured: both roots read `mfaLoginPort`
            // to contribute the getter `customer_accounts` needs at login, and
            // that read happens *before* either registers `settingsReadPort`.
            // Taking it as a constructor argument would resolve this module at
            // that moment and fail on a name that does not exist yet.
            settingsService: {
              get: (code, salesChannelId, schema) =>
                ctx.cradle<MfaCradle>().settingsReadPort.get(code, salesChannelId, schema),
            },
            auditLogService,
            commandBus,
            // Issue #222 — `customer_accounts`' published answer to "does this
            // account have a password on record". Resolved lazily like the
            // session port beside it: a captured gate would keep answering
            // after its owner went away, and this one decides whether somebody
            // may remove their last way into their account.
            customerPasswordState: lazyPort<CustomerPasswordStatePort>(
              ctx,
              'customerPasswordStatePort',
            ),
            // Feature 075 Phase C — `auth`'s published session surface, not its
            // `SessionService` class. The two fields the second factor reads
            // (the cookie value and its expiry) travel as plain data; the
            // `Session` entity stays behind the boundary, where its `tokenHash`
            // belongs.
            sessionService: lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            // Issue #349 — the administrator's role, for its two-factor flag.
            // `admin_roles`' published `permissionService`, a proxy like every
            // port here; `admin_roles` is `nonDeactivatable` and in this
            // module's `dependencies`, so no operator loses a control to it.
            readAdminRole: (adminUserId) =>
              lazyPort<PermissionReadPort>(ctx, 'permissionService').resolveRole(adminUserId),
            resolveDefaultChannelId: () => ctx.cradle<MfaCradle>().mfaDefaultChannelIdResolver(),
            ...(secretEncryptionKey === undefined ? {} : { secretEncryptionKey }),
            previousSecretEncryptionKeys,
            ...(backendBaseUrl === undefined ? {} : { backendBaseUrl }),
            ...(storefrontBaseUrl === undefined ? {} : { storefrontBaseUrl }),
            ...(adminBaseUrl === undefined ? {} : { adminBaseUrl }),
            requireCustomer: (request) => ctx.cradle<MfaCradle>().requireCustomer(request),
            requireAdmin: deferRequireAdmin(() => ctx.cradle<MfaCradle>().requireAdmin),
            // T118c — read from the cradle at call time for the reason every
            // other input here is: the composition's answer to "who is asking",
            // not a second copy of it written in this module.
            resolveCustomerActor: (request) =>
              ctx.cradle<MfaCradle>().customerActorResolver(request),
            // `adminContextResolver`, and no `promoteAdminActor` beside it:
            // every call site is behind `requireAdmin`, whose `auth`
            // implementation promotes and then refuses a non-admin, so the
            // promotion has happened before this runs.
            resolveAdminActor: (request) =>
              ctx.cradle<MfaCradle>().adminContextResolver(request),
            resolveOrgAdmin: (request) =>
              resolveOrganizationAdmin(
                ctx.cradle<MfaCradle>().customerActorResolver(request).customerAccountId,
              ),
            resolveOrganizationCustomerIds:
              createOrganizationCustomerIdsResolver(customerAccounts),
            resolveCustomerOrganization: createCustomerOrganizationResolver(customerAccounts),
            resolveAccountEmail: createAccountEmailResolver(customerAccounts, adminUsers),
            verifyAccountPassword: createAccountPasswordVerifier(
              lazyPort<CustomerPasswordVerificationPort>(
                ctx,
                'customerPasswordVerificationPort',
              ),
              lazyPort<AdminPasswordVerificationPort>(ctx, 'adminPasswordVerificationPort'),
            ),
            // `admin_users`' throttle on repeated wrong administrator
            // credentials. A proxy like every port above, and for the same
            // reason: this registration is a singleton.
            adminAuthenticationThrottle: lazyPort<AdminAuthenticationThrottlePort>(
              ctx,
              'adminAuthenticationThrottlePort',
            ),
            // `customer_accounts`' twin, on the same terms.
            customerAuthenticationThrottle: lazyPort<CustomerAuthenticationThrottlePort>(
              ctx,
              'customerAuthenticationThrottlePort',
            ),
            // Spread rather than assigned: `exactOptionalPropertyTypes` makes
            // "absent" and "present as undefined" different types, and these
            // two are genuinely absent on a deployment without social sign-in.
            customerChannelAccess,
            // Issue #368 — `organizations`' post-sign-in step, a proxy like
            // every port here; `organizations` is in this module's
            // `dependencies` and `nonDeactivatable`.
            customerSignInCompletion: lazyPort<CustomerSignInCompletionPort>(
              ctx,
              'customerSignInCompletionPort',
            ),
            // Issue #652 (D-292) — `customer_accounts`' preference port, a proxy
            // like the rest; that module is in this one's `dependencies` and
            // `nonDeactivatable`.
            customerLanguageCapture: lazyPort<CustomerAccountPreferencePort>(
              ctx,
              'customerAccountPreferencePort',
            ),
            // Issue #1279 — the storefront a customer's federated sign-in
            // returns to. Read at call time like every input here; the resolver
            // treats an absent `sales_channels` as "no URL configured".
            readChannelStorefrontUrl: (salesChannelId) =>
              ctx
                .cradle<MfaCradle>()
                .settingsReadPort.get('sales_channels.storefront_url', salesChannelId, z.string()),
            // Feature 167 — the started-on channel, else the system default.
            channelUrlFactsFor: async (salesChannelId) => {
              const resolution = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
              return salesChannelId ? resolution.getById(salesChannelId) : resolution.getSystemDefault();
            },
            ...(oauthProvider === undefined ? {} : { oauthProvider }),
            socialAccountResolvers,
          });
        },
      )
      .singleton(),
  });

  ctx.di.providePort(
    'mfaLoginPort',
    ctx.asFunction(({ mfa }: MfaCradle) => mfa.handle().mfaLoginPort).singleton(),
  );

  /**
   * The live half of the deactivation-confirmation dialog (owner ruling on
   * D-96.5): how many people currently hold a second factor.
   *
   * Gated like every other port, and that is exactly right here — the dialog
   * renders *before* the flip, while this module is still on, so the question
   * is asked through an open gate. `/platform/modules` decides presence before
   * it resolves this and renders "unavailable" rather than blocking the flip if
   * the read fails.
   */
  ctx.di.providePort<MfaEnrolmentCountPort>(
    'mfaEnrolmentCountPort',
    ctx
      .asFunction(({ emFactory }: MfaCradle) => new MfaEnrolmentCountService(emFactory))
      .singleton(),
  );

  /**
   * Whether switching this module off would withdraw a second factor the
   * platform requires of administrators — by the setting or by a role's flag.
   * `/platform/modules` asks before an operator switches `mfa` off and refuses
   * while it is `true`, so the requirement is turned off as its own change
   * first. Read while the module
   * is still on, through an open gate, like the count above.
   */
  ctx.di.providePort<MfaDeactivationGuardPort>(
    'mfaDeactivationGuardPort',
    ctx
      .asFunction(
        () =>
          // Deferred for the reason the module's own settings reader above is.
          new MfaDeactivationGuardService(
            {
              get: (code, salesChannelId, schema) =>
                ctx.cradle<MfaCradle>().settingsReadPort.get(code, salesChannelId, schema),
            },
            // Issue #349 — a role's `requiresTwoFactor` is the requirement's
            // second source.
            lazyPort<AdminRolePort>(ctx, 'adminRolePort'),
          ),
      )
      .singleton(),
  );

  /**
   * Who holds a second factor, for the two identity modules that publish
   * `twoFactorEnabled`.
   *
   * Gated like every other port, and unlike `mfaEnrolmentCountPort` above it is
   * read on ordinary request paths rather than in a dialog that precedes the
   * flip — so both consumers ask `effectiveState.isPresent('mfa')` before they
   * resolve it and report `false` when this module is absent. That is a
   * declared degrade, not a caught gate: with `mfa` off nothing asks for a
   * second factor at sign-in, so no account is protected by one and `false` is
   * the answer rather than a substitute for one.
   */
  ctx.di.providePort<MfaEnrolmentStatePort>(
    'mfaEnrolmentStatePort',
    ctx
      .asFunction(({ emFactory }: MfaCradle) => new MfaEnrolmentStateService(emFactory))
      .singleton(),
  );

  /**
   * Issue #349 — what `admin_users` calls when a role's two-factor requirement
   * starts binding administrators: end the sessions they opened without a
   * factor, preview how many that is, and say whether a requirement set now
   * can be met at all (this composition holds its encryption key).
   *
   * Gated like every other port. `admin_users` decides `mfa`'s presence before
   * it resolves this and declares the edge `degrades-without`: with `mfa`
   * absent the flag cannot be turned on, so there is nothing to end.
   */
  ctx.di.providePort<MfaAdminEnforcementPort>(
    'mfaAdminEnforcementPort',
    ctx
      .asFunction(({ emFactory, auditLogService, mfa }: MfaCradle) => {
        const enrolmentState = new MfaEnrolmentStateService(emFactory);
        return new MfaAdminEnforcementService({
          activeAdminIds: (ids) => enrolmentState.activeSubjectIds('admin', ids),
          sessions: lazyPort<AuthSessionPort>(ctx, 'authSessionPort'),
          invalidatePending: (adminUserId) => mfa.handle().challengeStore.invalidateSubject('admin', adminUserId),
          auditLog: auditLogService,
          canEnforce: mfa.handle().enrolmentService !== null,
        });
      })
      .singleton(),
  );

  /**
   * Issue #349, M5 — with no encryption key nothing can be enrolled, so a role
   * that requires a second factor is not applied (issue #948, owner ruling
   * Q6). Said at every boot, at error level, until it is gone.
   */
  ctx.onBoot(async () => {
    // Off means no second factor is asked for (D-96), so there is nothing to
    // warn about — and a hook must not read through closed gates.
    if (!effectiveState.isPresent('mfa')) return;
    const { emFactory, mfa } = ctx.cradle<MfaCradle>();
    const enrolmentState = new MfaEnrolmentStateService(emFactory);
    const adminUsers = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
    await warnOfUnenforceableRoleRequirements({
      hasEncryptionKey: mfa.handle().enrolmentService !== null,
      listRoles: () => lazyPort<AdminRolePort>(ctx, 'adminRolePort').list(),
      holdersOf: async (roleId) =>
        (await adminUsers.listByRoleId(roleId)).filter((admin) => admin.deletedAt === null).map((admin) => admin.id),
      activeAdminIds: (ids) => enrolmentState.activeSubjectIds('admin', ids),
      error: (fields, message) => ctx.log.error(fields, message),
    });
  });

  /**
   * Issue #930 — `mfa.admin.totp_enforced` cannot be turned on where no second
   * factor can be enrolled, and its read says it is not in force while it is
   * on there; issue #947 — nor can `mfa.storefront.totp_enforced`. **Contribution** hooks and unprobed, in the `cms` / `seo` shape:
   * both registries skip a contributor that is absent, and the platform refuses
   * an absent module's setting writes first.
   */
  ctx.onBoot(() => {
    const canEnrolSecondFactor = () =>
      ctx.cradle<MfaCradle>().mfa.handle().enrolmentService !== null;
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createAdminEnforcementSettingValidator({
        canEnrolSecondFactor,
        readEnforced: () =>
          ctx
            .cradle<MfaCradle>()
            .settingsReadPort.get(MFA_SETTING_CODES.ADMIN_TOTP_ENFORCED, null, z.boolean()),
      }),
    );
    // Issue #947 — `mfa.storefront.totp_enforced` on the same terms, read at
    // each scope the write targets (it is set per sales channel too).
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createStorefrontEnforcementSettingValidator({
        canEnrolSecondFactor,
        readEnforcedAt: storefrontEnforcedAt(ctx),
      }),
    );
    const notices = lazyPort<SettingNoticeRegistryPort>(ctx, 'settingNoticeRegistry');
    notices.register(createAdminEnforcementSettingNotice(canEnrolSecondFactor));
    notices.register(
      createStorefrontEnforcementSettingNotice({
        canEnrolSecondFactor,
        readEnforcedAt: storefrontEnforcedAt(ctx),
        listChannels: () =>
          lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').listAll(),
      }),
    );
    // Issue #349, E-349-1 — what the Settings screen asks before switching it on.
    notices.register(
      createAdminEnforcementSettingConfirmation({
        canEnrolSecondFactor,
        liveAdminIds: liveAdminIds(ctx),
        countUnprotected: unprotectedAdminCount(ctx),
      }),
    );
  });

  /**
   * Issue #349, E-349-1 (owner ruling 2026-11-08) — switching
   * `mfa.admin.totp_enforced` on ends the sessions every administrator without
   * a second factor opened without one, as ticking a role's box does. Heard
   * after `settings`' commit; `ctx.subscribe` stops it while this module is
   * off, and without a key the enforcement port ends nothing.
   */
  ctx.subscribe('settings.value_changed', async (payload) => {
    const { settingsReadPort } = ctx.cradle<MfaCradle>();
    await createEndSessionsOnAdminEnforcement({
      readEnforced: () =>
        settingsReadPort.get(MFA_SETTING_CODES.ADMIN_TOTP_ENFORCED, null, z.boolean()),
      liveAdminIds: liveAdminIds(ctx),
      enforcement: lazyPort<MfaAdminEnforcementPort>(ctx, 'mfaAdminEnforcementPort'),
    })(payload as SettingsValueChangedPayload);
  });

  /**
   * Issue #930 — an instance whose `mfa.admin.totp_enforced` is on with no
   * encryption key is told at every boot, at error level, that the
   * requirement is not applied; issue #947 — likewise for the storefront
   * setting and the organizations' policies.
   * Work, so asked for presence first: off means no second factor at all
   * (D-96), so there is nothing to warn about.
   */
  ctx.onBoot(async () => {
    if (!effectiveState.isPresent('mfa')) return;
    const { mfa, settingsReadPort } = ctx.cradle<MfaCradle>();
    await reportUnenforceableAdminSetting({
      hasEncryptionKey: mfa.handle().enrolmentService !== null,
      readEnforced: () =>
        settingsReadPort.get(MFA_SETTING_CODES.ADMIN_TOTP_ENFORCED, null, z.boolean()),
      error: (fields, message) => ctx.log.error(fields, message),
    });
    // Issue #947 — the customer requirements: the storefront setting and the
    // organizations' policies.
    await reportUnenforceableCustomerRequirements({
      hasEncryptionKey: mfa.handle().enrolmentService !== null,
      listChannels: () => lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').listAll(),
      readEnforcedAt: storefrontEnforcedAt(ctx),
      countEnforcingOrganizations: () =>
        ctx.cradle<MfaCradle>().emFactory().count(MfaOrganizationPolicy, { enforceTotp: true }),
      error: (fields, message) => ctx.log.error(fields, message),
    });
    // Issue #948 — enrolments made with a key that is gone are not checked.
    await reportUnusableEnrolments({
      hasEncryptionKey: mfa.handle().enrolmentService !== null,
      countActiveEnrolments: async () => {
        const counts = await new MfaEnrolmentCountService(ctx.cradle<MfaCradle>().emFactory).countActiveEnrolments();
        return { admin: counts.admins, customer: counts.customers };
      },
      error: (fields, message) => ctx.log.error(fields, message),
    });
  });

  ctx.routes(async (app) => {
    const plugin = ctx.cradle<MfaCradle>().mfa.plugin as (a: typeof app) => Promise<void>;
    await plugin(app);
  });
}

/**
 * How many of these administrators have no active enrolment, read from this
 * module's own table when the Settings screen asks — never at boot, and not
 * through `mfaAdminEnforcementPort`, which a contribution hook must not
 * resolve. The same count the port's `countUnprotected` answers with a key.
 */
function unprotectedAdminCount(ctx: ModuleContext): (ids: readonly string[]) => Promise<number> {
  return async (ids) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return 0;
    const enrolled = new Set(
      await new MfaEnrolmentStateService(ctx.cradle<MfaCradle>().emFactory).activeSubjectIds(
        'admin',
        unique,
      ),
    );
    return unique.filter((id) => !enrolled.has(id)).length;
  };
}

/**
 * `mfa.storefront.totp_enforced` in force at a sales channel (its own row,
 * else platform-wide), or platform-wide for `null` — `settings`' resolution,
 * read when asked.
 */
function storefrontEnforcedAt(ctx: ModuleContext): (salesChannelId: string | null) => Promise<boolean> {
  return (salesChannelId) =>
    ctx
      .cradle<MfaCradle>()
      .settingsReadPort.get(MFA_SETTING_CODES.STOREFRONT_TOTP_ENFORCED, salesChannelId, z.boolean());
}

/**
 * Every administrator account that is not deleted — the people
 * `mfa.admin.totp_enforced` binds. Read through `admin_users`' published port.
 */
function liveAdminIds(ctx: ModuleContext): () => Promise<string[]> {
  return async () =>
    (await lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort').listAll({ activeOnly: true })).map(
      (admin) => admin.id,
    );
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  MfaEnrolment,
  MfaOrganizationPolicy,
  MfaRecoveryCode,
  MfaSocialIdentity,
];
