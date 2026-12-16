import type {} from '@fastify/cookie';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  mfaActivateRequestSchema,
  mfaDisableRequestSchema,
  mfaRegenerateRequestSchema,
  mfaSocialLinkTicketRequestSchema,
  mfaSocialUnlinkParamsSchema,
} from '@endora-commerce/contracts';
import type {
  AdminAuthenticationOrigin,
  MfaLoginContext,
  MfaSocialLinkTicketResponse,
  MfaSocialProvider,
  MfaSubjectRef,
} from '@endora-commerce/contracts';
import { readKnownDevice } from './known-device-cookie.js';
import { HttpError } from '@endora-commerce/platform/http';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import { recordAuditFromContext } from '@endora-commerce/platform/commands';
import type { MfaEnrolmentService } from './services/mfa-enrolment-service.js';
import type { SecondFactorVerifier } from './services/second-factor-verifier.js';
import type { MfaPolicyResolver } from './services/mfa-policy-resolver.js';
import type { SocialLinkService } from './services/social-link-service.js';
import type { FactorWithdrawal } from './services/factor-withdrawal.js';
import { FactorRemovalGuard } from './services/factor-removal-guard.js';
import { refuseOnBehalf } from './services/on-behalf-refusal.js';

/**
 * Surface-agnostic self-service 2FA endpoints (feature 042). Mounted twice by
 * the plugin: once for storefront customers (`/api/v1/account/mfa/*`, US1) and
 * once for admin users (`/api/v1/admin/account/mfa/*`, US2). The only
 * differences are the path prefix, the auth guard, how the subject id is
 * resolved, and the audit `objectType`.
 */
export interface MfaSelfServiceOptions {
  pathPrefix: string;
  subjectType: 'customer' | 'admin';
  auditObjectType: 'customer_account' | 'admin_user';
  requireGuard: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  resolveSubjectId: (req: FastifyRequest) => string;
  resolveOrganizationId?: (req: FastifyRequest) => string | null;
  /**
   * Whether the request comes from a session an administrator opened on the
   * account holder's behalf. Every write below is refused there with
   * `403 IMPERSONATION_NOT_PERMITTED`: how an account signs in is its holder's
   * to change. Absent (the Admin UI mount), no request is.
   */
  isOnBehalf?: (req: FastifyRequest) => boolean;
  /** Where the history entries of the writes below are recorded, with the acting user. */
  emFactory: () => EntityManager;
  enrolmentService: MfaEnrolmentService;
  /**
   * The check behind every code these routes take as proof — an
   * administrator's goes through the account's authentication throttle.
   */
  verifySecondFactor: SecondFactorVerifier;
  policyResolver: MfaPolicyResolver;
  socialLinkService: SocialLinkService;
  auditLogService: AuditPort;
  /** The cookie this surface's sessions travel in. */
  sessionCookieName: string;
  /** Ends the subject's other sessions and pending logins once a factor is removed. */
  withdrawFactorGrants: FactorWithdrawal;
  /**
   * `specs/110-instance-repository/` T118c — required, both of them. `mfa`
   * resolves each from its owner's published port rather than taking whatever a
   * composition root happened to contribute, and while they were optional the
   * two roots disagreed: production answered both, the test harness neither.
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
}

export async function registerMfaSelfServiceRoutes(
  app: FastifyInstance,
  opts: MfaSelfServiceOptions,
): Promise<void> {
  const {
    pathPrefix,
    subjectType,
    auditObjectType,
    requireGuard,
    resolveSubjectId,
    enrolmentService,
    policyResolver,
    socialLinkService,
    auditLogService,
  } = opts;

  const subjectOf = (req: FastifyRequest): MfaSubjectRef => ({
    subjectType,
    subjectId: resolveSubjectId(req),
  });

  /** The account holder, and nobody acting on their behalf, changes how they sign in. */
  const holderOnly = (req: FastifyRequest): void => refuseOnBehalf(opts.isOnBehalf?.(req) ?? false);

  /**
   * One history entry for a write these routes made, naming the user who acted
   * — derived from the request's tenant context, as every other entry written
   * from a signed-in request is. An administrator's entry keeps the address it
   * came from; a customer's records none (issue #2502).
   */
  const recordHistory = async (req: FastifyRequest, action: string, subject: MfaSubjectRef): Promise<void> => {
    const em = opts.emFactory();
    recordAuditFromContext(auditLogService, em, {
      action,
      objectType: auditObjectType,
      objectId: subject.subjectId,
      ...(subjectType === 'admin' && req.ip ? { ipAddress: req.ip } : {}),
    });
    await em.flush();
  };

  /** The scope every policy read on these routes resolves at: the sign-in decision's. */
  const policyContextOf = (req: FastifyRequest): MfaLoginContext => ({
    salesChannelId: currentSalesChannel()?.id ?? null,
    organizationId: opts.resolveOrganizationId?.(req) ?? null,
  });

  // Issue #935 — the last factor stays while a requirement is in force.
  const factorRemoval = new FactorRemovalGuard(policyResolver, (subject) =>
    enrolmentService.countActiveFactors(subject),
  );

  app.post(`${pathPrefix}/setup`, { preHandler: requireGuard }, async (request) => {
    holderOnly(request);
    const subject = subjectOf(request);
    // FR-001 — enrolment is only permitted when 2FA is enabled for the scope.
    const policy = await policyResolver.resolve(subject, policyContextOf(request));
    if (!policy.totpEnabled) {
      throw new HttpError(403, 'MFA_NOT_ENABLED', 'Two-step verification is not enabled for your account.');
    }
    const label =
      (await opts.resolveAccountEmail(subjectType, subject.subjectId)) ?? subject.subjectId;
    return { data: await enrolmentService.setup(subject, label) };
  });

  app.post(
    `${pathPrefix}/activate`,
    { preHandler: requireGuard, schema: { body: mfaActivateRequestSchema } },
    async (request) => {
      const body = mfaActivateRequestSchema.parse(request.body);
      holderOnly(request);
      const subject = subjectOf(request);
      const res = await asSignedInRefusal(enrolmentService.activate(subject, body.code));
      await recordHistory(request, 'mfa.enabled', subject);
      return { data: res };
    },
  );

  app.post(
    `${pathPrefix}/disable`,
    { preHandler: requireGuard, schema: { body: mfaDisableRequestSchema } },
    async (request) => {
      const body = mfaDisableRequestSchema.parse(request.body);
      holderOnly(request);
      const subject = subjectOf(request);
      // Before the re-authentication, so a refusal spends neither a one-time
      // code nor an attempt of the account's authentication throttle.
      await factorRemoval.assertMayRemove(subject, policyContextOf(request));
      await reauthenticate(opts, subject, body, originOf(request, subjectType));
      const removed = await enrolmentService.disable(subject);
      await recordHistory(request, 'mfa.disabled', subject);
      // The factor is gone; the sessions it protected elsewhere go with it.
      // The one this request was made from stays.
      if (removed) {
        await opts.withdrawFactorGrants(subject, request.cookies?.[opts.sessionCookieName]);
      }
      return { data: { status: 'disabled' } };
    },
  );

  app.post(
    `${pathPrefix}/recovery-codes/regenerate`,
    { preHandler: requireGuard, schema: { body: mfaRegenerateRequestSchema } },
    async (request) => {
      const body = mfaRegenerateRequestSchema.parse(request.body);
      holderOnly(request);
      const subject = subjectOf(request);
      const verified = await opts.verifySecondFactor(subject, body.code, originOf(request, subjectType));
      if (!verified.ok) throw wrongCode();
      const res = await enrolmentService.regenerateRecoveryCodes(subject);
      await recordHistory(request, 'mfa.recovery_codes_regenerated', subject);
      return { data: res };
    },
  );

  app.get(`${pathPrefix}/status`, { preHandler: requireGuard }, async (request) => {
    const subject = subjectOf(request);
    const status = await enrolmentService.status(subject);
    const ctx = policyContextOf(request);
    const policy = await policyResolver.resolve(subject, ctx);
    // The verdict `POST …/disable` enforces, so the screen hides the control
    // and says why instead of discovering the refusal on the click.
    const removal = await factorRemoval.verdict(subject, ctx);
    return {
      data: {
        totpActive: status.totpActive,
        recoveryCodesRemaining: status.recoveryCodesRemaining,
        totpEnabledForScope: policy.totpEnabled,
        totpEnforcedForScope: policy.totpEnforced,
        canDisable: removal.canDisable,
        disableBlockedReason: removal.disableBlockedReason,
        // Issue #194 — the contract has declared this field since feature 042
        // and the handler answered `[]` unconditionally, so the account holder
        // could neither see a linked identity nor reach the route that removes
        // one. The verdict travels with each link, so the surface renders the
        // refusal instead of discovering it on the click.
        socialLinks: await socialLinkService.list(subject),
      },
    };
  });

  /**
   * Sever a federated identity (issue #194). Refused when it is the account's
   * only link — see {@link SocialLinkService} for why that is the rule and what
   * would be needed to relax it.
   */
  app.delete(
    `${pathPrefix}/social-links/:provider`,
    { preHandler: requireGuard, schema: { params: mfaSocialUnlinkParamsSchema } },
    async (request) => {
      const { provider } = mfaSocialUnlinkParamsSchema.parse(request.params);
      holderOnly(request);
      const subject = subjectOf(request);
      await socialLinkService.unlink(subject, provider);
      return { data: { status: 'unlinked' as const, provider } };
    },
  );

}

/**
 * `POST /api/v1/account/mfa/social-links/:provider/link` — begin linking a
 * sign-in provider to the signed-in customer's account. Customer surface only,
 * and registered only where federated sign-in is configured, since the link is
 * completed through it.
 *
 * The account holder confirms they are present — the account password or a
 * current second-factor code, as switching two-step verification off asks — and
 * gets a single-use ticket, which the storefront sends the browser to the
 * customer OAuth `start` with. Refused for a session opened on the holder's
 * behalf, and for a provider the account already holds an identity of, before
 * any check is spent.
 */
export async function registerMfaSocialLinkTicketRoute(
  app: FastifyInstance,
  opts: Pick<
    MfaSelfServiceOptions,
    'requireGuard' | 'resolveSubjectId' | 'isOnBehalf' | 'socialLinkService' | 'verifySecondFactor' | 'verifyAccountPassword'
  > & {
    issueLinkTicket: (subject: MfaSubjectRef, provider: MfaSocialProvider) => Promise<string>;
  },
): Promise<void> {
  app.post(
    '/api/v1/account/mfa/social-links/:provider/link',
    {
      preHandler: opts.requireGuard,
      schema: { params: mfaSocialUnlinkParamsSchema, body: mfaSocialLinkTicketRequestSchema },
    },
    async (request): Promise<MfaSocialLinkTicketResponse> => {
      const { provider } = mfaSocialUnlinkParamsSchema.parse(request.params);
      const body = mfaSocialLinkTicketRequestSchema.parse(request.body);
      refuseOnBehalf(opts.isOnBehalf?.(request) ?? false);
      const subject: MfaSubjectRef = { subjectType: 'customer', subjectId: opts.resolveSubjectId(request) };
      await opts.socialLinkService.assertProviderFree(subject, provider);
      await reauthenticate(opts, subject, body, originOf(request, 'customer'));
      return { data: { ticket: await opts.issueLinkTicket(subject, provider) } };
    },
  );
}

/**
 * Where the request came from, for the account owner's authentication
 * throttle: the verified known-device cookie of this surface.
 */
function originOf(
  request: FastifyRequest,
  subjectType: 'customer' | 'admin',
): AdminAuthenticationOrigin {
  const knownDevice = readKnownDevice(request, subjectType);
  return {
    ...(request.ip ? { ip: request.ip } : {}),
    ...(knownDevice !== undefined ? { knownDevice } : {}),
  };
}

/**
 * Issue #244 — a wrong confirmation on these routes refuses the confirmation,
 * not the session, so it answers `403` with a typed code rather than `401`.
 *
 * Every route here runs behind the account's own session guard: the caller is
 * signed in, and a `401` says otherwise. The Admin UI acts on that — any `401`
 * is an expired session and signs the administrator out — so a typo while
 * confirming 2FA setup, disabling it or regenerating recovery codes ended the
 * session instead of showing the error. #215 answers `403
 * CURRENT_PASSWORD_INVALID` for the same situation on the profile screen.
 *
 * Only here: the same codes answer `401` before a session exists — the login
 * challenge and enrolment during sign-in (`routes.public.ts`) — where it is
 * the right answer.
 */
function wrongCode(): HttpError {
  return new HttpError(403, 'MFA_INVALID_CODE', 'The code is invalid or expired.');
}

/**
 * `MfaEnrolmentService.activate` refuses a wrong code with the `401` the
 * sign-in enrolment answers; on a signed-in route it is {@link wrongCode}.
 */
async function asSignedInRefusal<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 401 && error.code === 'MFA_INVALID_CODE') {
      throw wrongCode();
    }
    throw error;
  }
}

/** Re-auth on self-disable: a current TOTP/recovery code or the password. */
async function reauthenticate(
  opts: Pick<MfaSelfServiceOptions, 'verifySecondFactor' | 'verifyAccountPassword'>,
  subject: MfaSubjectRef,
  body: { code?: string | undefined; password?: string | undefined },
  context: AdminAuthenticationOrigin,
): Promise<void> {
  if (body.code) {
    const verified = await opts.verifySecondFactor(subject, body.code, context);
    if (verified.ok) return;
    throw wrongCode();
  }
  if (body.password) {
    const ok = await opts.verifyAccountPassword(
      subject.subjectType,
      subject.subjectId,
      body.password,
      context,
    );
    if (ok) return;
    // `CURRENT_PASSWORD_INVALID`, not `INVALID_CREDENTIALS`: the latter's
    // sentence is the sign-in form's "invalid email or password", and nobody
    // typed an email here.
    throw new HttpError(403, ERROR_CODES.CURRENT_PASSWORD_INVALID, 'The current password is incorrect.');
  }
  throw new HttpError(400, 'MFA_REAUTH_REQUIRED', 'A current code is required to disable two-step verification.');
}
