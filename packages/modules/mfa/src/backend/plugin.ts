import type { ChannelUrlFacts } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { ADMIN_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from '@endora-commerce/contracts';
import type { MfaSocialProvider, MfaSubjectRef } from '@endora-commerce/contracts';
import type {
  AdminAuthenticationOrigin,
  AdminAuthenticationThrottlePort,
  CustomerAuthenticationThrottlePort,
  AuthSessionPort,
  CustomerPasswordStatePort,
  CustomerAccountPreferencePort,
  CustomerSignInCompletionPort,
  MfaLoginPort,
} from '@endora-commerce/contracts';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ChallengeStore } from './services/challenge-store.js';
import { createFactorWithdrawal } from './services/factor-withdrawal.js';
import {
  MfaPolicyResolver,
  type AdminRoleReader,
  type SettingsReader,
} from './services/mfa-policy-resolver.js';
import { MfaLoginService } from './services/mfa-login-service.js';
import { createSecondFactorVerifier } from './services/second-factor-verifier.js';
import { MfaEnrolmentService } from './services/mfa-enrolment-service.js';
import { MfaOrgPolicyService } from './services/mfa-org-policy-service.js';
import {
  SocialIdentityService,
  type SocialIdentityDeps,
} from './services/social-identity-service.js';
import { SocialLinkService } from './services/social-link-service.js';
import type { CustomerChannelAccess } from './services/customer-channel-access.js';
import type { OAuthProviderPort } from './services/oauth-provider-service.js';
import { SecretCipher } from './services/secret-cipher.js';
import { createStorefrontOriginResolver } from './services/storefront-origin.js';
import { registerMfaPublicRoutes } from './routes.public.js';
import { registerMfaSelfServiceRoutes, registerMfaSocialLinkTicketRoute } from './routes.self-service.js';
import { registerMfaAdminOrgPolicyRoutes, registerMfaAdminRoutes } from './routes.admin.js';
import { registerMfaOrgRoutes } from './routes.org.js';
import { registerMfaOAuthRoutes } from './routes.oauth.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * The attach function this module hands its composition root.
 *
 * Typed on `fastify`'s own `FastifyInstance` rather than on the platform's
 * `ModulePlugin`, which `contracts/host-package.md` §1.4g classifies **A**: the
 * host does not publish it, so a packaged module cannot name it. The
 * already-packaged `quote_requests` types its attach function the same way.
 */
type ModuleAttach = (app: FastifyInstance) => Promise<void>;

/**
 * MFA module composition root (feature 042).
 *
 * Owns 2FA enrolment, recovery codes, federated sign-in (later stories),
 * policy resolution, and admin reset (later stories). Sibling services are
 * injected so the module never imports another module's internals
 * (Constitution Principle I). Exposes its `MfaLoginPort` via the handle for
 * the per-surface login services.
 *
 * Enrolment requires `secretEncryptionKey`; when it is absent the module still
 * composes and `beginLogin` works (password-only), but the enrolment + verify
 * routes are not registered. The organization-policy writes are (issue #947),
 * and refuse requiring a second factor.
 */
export interface MfaModuleOptions {
  emFactory: () => EntityManager;
  redis: Redis;
  settingsService: SettingsReader;
  auditLogService: AuditPort;
  /** Constitution XIII — the unlink is a security-relevant, audited write. */
  commandBus: CommandBus;
  /**
   * Issue #222 — whether a customer account has a password on record, which is
   * what decides whether its last federated identity may be severed. Mandatory:
   * a composition without it would have to guess, and the two guesses are "lock
   * the holder out" and "refuse forever".
   */
  customerPasswordState: CustomerPasswordStatePort;
  sessionService: AuthSessionPort;
  /**
   * Issue #349 — an administrator's role, from `admin_roles`' published
   * `permissionService`. Its `requiresTwoFactor` is a second source of the
   * administrator requirement, beside `mfa.admin.totp_enforced`. Required: a
   * composition without it would have to guess, and guessing "not required"
   * is the defect the issue was filed about.
   */
  readAdminRole: AdminRoleReader;
  /** Resolves the system-default sales-channel id for global setting reads. */
  resolveDefaultChannelId?: () => Promise<string | null>;
  /** base64 32-byte AES key for TOTP secrets at rest. */
  secretEncryptionKey?: string | undefined;
  /**
   * `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`: keys a stored TOTP secret may still
   * be under after the key has been changed. New secrets use the current key.
   */
  previousSecretEncryptionKeys?: readonly string[] | undefined;
  /** Storefront customer guard + actor resolver (for self-service routes). */
  requireCustomer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  resolveCustomerActor: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string | null;
    /** Set while an administrator acts in the customer's session on their behalf. */
    impersonatorAdminUserId?: string | null;
  };
  /** Admin guard factory + actor resolver (admin self-service US2 + reset US6). */
  requireAdmin?: RequireAdminFactory;
  resolveAdminActor: (req: FastifyRequest) => { adminUserId: string };
  /** Lists an organization's customer-account ids (US6 bulk reset). */
  resolveOrganizationCustomerIds: (organizationId: string) => Promise<string[]>;
  /**
   * The Organization of a buyer addressed by id, read under the request's
   * tenant context; `null` when the account does not resolve (US6 reset).
   */
  resolveCustomerOrganization: (
    customerAccountId: string,
  ) => Promise<{ organizationId: string | null } | null>;
  /** Resolves an org-admin customer's org + asserts the role (US3 storefront). */
  resolveOrgAdmin: (
    req: FastifyRequest,
  ) => Promise<{ organizationId: string; actor: string }>;
  /** Federated sign-in (US4/US5) — provider port + account resolvers + URLs. */
  oauthProvider?: OAuthProviderPort;
  socialAccountResolvers?: SocialIdentityDeps;
  backendBaseUrl?: string;
  storefrontBaseUrl?: string;
  /**
   * Issue #1279 — a sales channel's `sales_channels.storefront_url`, or `null`
   * when it names none; the customer federated sign-in returns to that
   * storefront, else to `storefrontBaseUrl`. Absent: `storefrontBaseUrl` always.
   */
  readChannelStorefrontUrl?: (salesChannelId: string) => Promise<string | null>;
  adminBaseUrl?: string;
  /**
   * `specs/110-instance-repository/` T118c — required, where both were optional
   * while a composition root supplied them. `mfa` resolves each from the owning
   * identity module's published port now, so there is no composition that has
   * one and not the other, and the optionality was a live divergence rather
   * than a capability: the harness omitted both and no test could see it.
   */
  resolveAccountEmail: (
    subjectType: 'customer' | 'admin',
    subjectId: string,
  ) => Promise<string | null>;
  verifyAccountPassword: (
    subjectType: 'customer' | 'admin',
    subjectId: string,
    password: string,
    context?: AdminAuthenticationOrigin,
  ) => Promise<boolean>;
  /**
   * `admin_users`' throttle on repeated wrong administrator credentials. Every
   * administrator second-factor check in this module runs inside it. Required:
   * a composition without it would verify codes with no limit across
   * challenges, and nothing would report the gap.
   */
  adminAuthenticationThrottle: AdminAuthenticationThrottlePort;
  /**
   * `customer_accounts`' throttle on repeated wrong customer credentials. Every
   * customer second-factor check in this module runs inside it. Required for
   * the reason the administrator one is.
   */
  customerAuthenticationThrottle: CustomerAuthenticationThrottlePort;
  /**
   * Feature 154 — the sales-channel access rule, asked by every route here
   * that completes a customer sign-in. Required for the reason the throttles
   * are: a composition without it would issue sessions the rule refuses.
   */
  customerChannelAccess: CustomerChannelAccess;
  /**
   * Issue #368 — `organizations`' post-sign-in step, run by the customer
   * routes here that establish the session (second-step verify, enforced
   * enrolment and — issues #1188, #1279 — the federated exchange), so those sign-ins
   * carry the signed-out basket over.
   */
  customerSignInCompletion: CustomerSignInCompletionPort;
  /** Feature 167 — the channel's URL-language facts for the storefront pages sign-in returns to. */
  channelUrlFactsFor?: (salesChannelId: string | null) => Promise<ChannelUrlFacts | null>;
  /** Issue #652 (D-292) — the preferred-language capture at a federated sign-in. */
  customerLanguageCapture?: Pick<CustomerAccountPreferencePort, 'captureIfUnset'>;
}

export interface MfaModuleHandle {
  mfaLoginPort: MfaLoginPort;
  challengeStore: ChallengeStore;
  policyResolver: MfaPolicyResolver;
  enrolmentService: MfaEnrolmentService | null;
}

/**
 * The base the admin-surface sign-in redirects are built on.
 *
 * The configured admin address when there is one. Without it, the development
 * address `http://localhost:3002` — but only outside production (architect
 * ruling on #1078): a production redirect to localhost sends an administrator
 * to their own machine. In production the base is empty, so the redirect is a
 * path on the host that served the callback (`/#mfa-challenge=…`, `/login?…`)
 * and names no absolute admin address at all, as every other caller omits an
 * admin link when the platform has none.
 */
export function adminRedirectBase(
  configured: string | undefined,
  nodeEnv: string | undefined = process.env['NODE_ENV'],
): string {
  if (configured !== undefined) return configured;
  return nodeEnv === 'production' ? '' : 'http://localhost:3002';
}

export function mfaModule(options: MfaModuleOptions): {
  plugin: ModuleAttach;
  handle: () => MfaModuleHandle;
} {
  const challengeStore = new ChallengeStore(options.redis);
  const cipher = options.secretEncryptionKey
    ? new SecretCipher(options.secretEncryptionKey, options.previousSecretEncryptionKeys ?? [])
    : null;
  const policyResolver = new MfaPolicyResolver(
    options.settingsService,
    options.emFactory,
    options.readAdminRole,
    options.resolveDefaultChannelId ?? (async () => null),
    // Issue #930 — no cipher, no enrolment route: see the resolver.
    cipher !== null,
  );

  const enrolmentService = cipher
    ? new MfaEnrolmentService(options.emFactory, cipher, options.auditLogService)
    : null;

  const verifySecondFactor = enrolmentService
    ? createSecondFactorVerifier(
        (subject, code) => enrolmentService.verifySecondFactor(subject, code),
        options.adminAuthenticationThrottle,
        options.customerAuthenticationThrottle,
      )
    : undefined;

  const loginService = new MfaLoginService(
    options.emFactory,
    challengeStore,
    policyResolver,
    verifySecondFactor,
  );
  // Issue #947 — without a cipher, requiring a second factor is refused.
  const orgPolicyService = new MfaOrgPolicyService(
    options.emFactory,
    options.commandBus,
    cipher !== null,
  );
  // Deliberately not behind the `oauthProvider` check below: the links an
  // account already holds stay listable and severable after an operator turns
  // a provider off, which is precisely when somebody goes looking for them.
  const socialLinkService = new SocialLinkService(
    options.emFactory,
    options.commandBus,
    options.customerPasswordState,
  );

  const withdrawFactorGrants = createFactorWithdrawal(options.sessionService, challengeStore);

  // How the customer signs in is the account holder's to change, never a
  // session an administrator opened on their behalf.
  const isCustomerSessionOnBehalf = (req: FastifyRequest): boolean =>
    (options.resolveCustomerActor(req).impersonatorAdminUserId ?? null) !== null;

  const plugin: ModuleAttach = async (app) => {
    // Organization enforcement (US3), storefront and Admin UI. Served with or
    // without an encryption key (issue #947): without one, a policy set before
    // the key went must stay liftable, and `orgPolicyService` refuses
    // requiring one.
    await registerMfaOrgRoutes(app, {
      orgPolicyService,
      requireCustomer: options.requireCustomer,
      resolveOrgAdmin: options.resolveOrgAdmin,
      isOnBehalf: isCustomerSessionOnBehalf,
    });
    if (options.requireAdmin) {
      await registerMfaAdminOrgPolicyRoutes(app, {
        orgPolicyService,
        requireAdmin: options.requireAdmin,
        resolveAdminActor: options.resolveAdminActor,
      });
    }
    // enrolment disabled without an encryption key
    if (!enrolmentService || !verifySecondFactor) return;
    await registerMfaPublicRoutes(app, {
      loginService,
      sessionService: options.sessionService,
      challengeStore,
      enrolmentService,
      auditLogService: options.auditLogService,
      adminAuthenticationThrottle: options.adminAuthenticationThrottle,
      customerAuthenticationThrottle: options.customerAuthenticationThrottle,
      customerChannelAccess: options.customerChannelAccess,
      customerSignInCompletion: options.customerSignInCompletion,
    });
    // Storefront customer self-service (US1).
    await registerMfaSelfServiceRoutes(app, {
      pathPrefix: '/api/v1/account/mfa',
      subjectType: 'customer',
      auditObjectType: 'customer_account',
      sessionCookieName: SESSION_COOKIE_NAME,
      withdrawFactorGrants,
      requireGuard: options.requireCustomer,
      resolveSubjectId: (req) => options.resolveCustomerActor(req).customerAccountId,
      resolveOrganizationId: (req) => options.resolveCustomerActor(req).organizationId,
      isOnBehalf: isCustomerSessionOnBehalf,
      emFactory: options.emFactory,
      enrolmentService,
      verifySecondFactor,
      policyResolver,
      socialLinkService,
      auditLogService: options.auditLogService,
      resolveAccountEmail: options.resolveAccountEmail,
      verifyAccountPassword: options.verifyAccountPassword,
    });
    // Federated sign-in (US4 customer / US5 admin).
    if (options.oauthProvider && options.socialAccountResolvers) {
      // A provider is linked through the federated sign-in, so the ticket that
      // starts one is served only where that is configured.
      await registerMfaSocialLinkTicketRoute(app, {
        requireGuard: options.requireCustomer,
        resolveSubjectId: (req) => options.resolveCustomerActor(req).customerAccountId,
        isOnBehalf: isCustomerSessionOnBehalf,
        socialLinkService,
        verifySecondFactor,
        verifyAccountPassword: options.verifyAccountPassword,
        issueLinkTicket: (subject: MfaSubjectRef, provider: MfaSocialProvider) =>
          challengeStore.issueLinkTicket({ subjectType: 'customer', subjectId: subject.subjectId, provider }),
      });
      const storefrontBaseUrl = options.storefrontBaseUrl ?? 'http://localhost:3000';
      const socialIdentityService = new SocialIdentityService(
        options.emFactory,
        options.socialAccountResolvers,
        options.auditLogService,
        options.customerChannelAccess,
      );
      await registerMfaOAuthRoutes(app, {
        oauthProvider: options.oauthProvider,
        challengeStore,
        policyResolver,
        socialIdentityService,
        loginService,
        sessionService: options.sessionService,
        backendBaseUrl: options.backendBaseUrl ?? 'http://localhost:8080',
        storefrontBaseUrl,
        storefrontOriginFor: createStorefrontOriginResolver(
          options.readChannelStorefrontUrl ?? (async () => null),
          storefrontBaseUrl,
        ),
        adminBaseUrl: adminRedirectBase(options.adminBaseUrl),
        customerChannelAccess: options.customerChannelAccess,
        customerSignInCompletion: options.customerSignInCompletion,
        ...(options.channelUrlFactsFor ? { channelUrlFactsFor: options.channelUrlFactsFor } : {}),
        ...(options.customerLanguageCapture ? { customerLanguageCapture: options.customerLanguageCapture } : {}),
        socialLinkService,
        customerSessionOf: (req) => {
          // No customer session is not an error here: the exchange is called
          // for sign-ins too, and refuses a link hand-off without one. The
          // resolver answers a request without one with a 401 it throws.
          let actor: ReturnType<MfaModuleOptions['resolveCustomerActor']>;
          try {
            actor = options.resolveCustomerActor(req);
          } catch {
            return null;
          }
          return {
            customerAccountId: actor.customerAccountId,
            onBehalf: (actor.impersonatorAdminUserId ?? null) !== null,
          };
        },
      });
    }
    // Admin user self-service (US2) + admin reset (US6).
    const { requireAdmin, resolveAdminActor } = options;
    if (requireAdmin) {
      await registerMfaSelfServiceRoutes(app, {
        pathPrefix: '/api/v1/admin/account/mfa',
        subjectType: 'admin',
        auditObjectType: 'admin_user',
        sessionCookieName: ADMIN_SESSION_COOKIE_NAME,
        withdrawFactorGrants,
        requireGuard: requireAdmin(),
        resolveSubjectId: (req) => resolveAdminActor(req).adminUserId,
        emFactory: options.emFactory,
        enrolmentService,
        verifySecondFactor,
        policyResolver,
        socialLinkService,
        auditLogService: options.auditLogService,
        resolveAccountEmail: options.resolveAccountEmail,
        verifyAccountPassword: options.verifyAccountPassword,
      });
      await registerMfaAdminRoutes(app, {
        enrolmentService,
        auditLogService: options.auditLogService,
        requireAdmin,
        resolveAdminActor,
        withdrawFactorGrants,
        resolveOrganizationCustomerIds: options.resolveOrganizationCustomerIds,
        resolveCustomerOrganization: options.resolveCustomerOrganization,
      });
    }
  };

  return {
    plugin,
    handle: () => ({
      mfaLoginPort: loginService,
      challengeStore,
      policyResolver,
      enrolmentService,
    }),
  };
}
