// `reply.setCookie` / `reply.clearCookie` are not on `FastifyReply`: they are a
// declaration-merging augmentation `@fastify/cookie` contributes. Inside
// `backend/src` that augmentation arrived ambiently, through the host's own
// dependency and its `types` graph — so nothing in this module ever named it. A
// package compiles against its own manifest, where an unnamed dependency does
// not exist, and the property simply is not there (TS2339). The import is
// type-only, so it loads the declarations and emits nothing: registering the
// plugin stays the host's job, exactly as before.
import type {} from '@fastify/cookie';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  SESSION_COOKIE_NAME,
  customerLoginRequestSchema,
  emailVerificationRequestSchema,
  normalizeEmailAddress,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  registerOrganizationRequestSchema,
  type CartMergeOutcome,
  type RegisterOrganizationRequest,
  type CartMergeOutcomePublic,
  type CustomerAccountRecord,
  type CustomerAuthPort,
  type CustomerSignInCompletion,
  type CustomerSignInCompletionInput,
  type CustomerPasswordResetPort,
  type EmailMailerPort,
  type OrganizationPermissionPort,
  type OrganizationRoleReadPort,
  type CustomerAccount,
  type CustomerSignInResponse,
  type RegisterOrganizationResponse,
} from '@endora-commerce/contracts';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import { HttpError } from '@endora-commerce/platform/http';
import { requestScopeLanguage, storefrontPagePathFor } from '@endora-commerce/contracts';
import type { RegistrationService } from './services/registration-service.js';
import type { EmailVerificationService } from './services/email-verification-service.js';
import { readCustomerKnownDevice, rememberCustomerKnownDevice } from './known-device-cookie.js';
import { buildVerificationEmail } from './email-templates/verification.js';
import {
  JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
  buildJoinRequestConfirmationEmail,
} from './email-templates/join-request-defaults.js';
import type { OrgTemplateEmail } from './services/org-template-email.js';
import { memberSessionRole } from './services/member-role-views.js';
import { requestAccountLanguage } from './services/request-account-language.js';
import type { PasswordResetRequestProducer } from './workers/password-reset-request-worker.js';
import type { PasswordResetThrottleNotices } from './services/password-reset-throttle-notices.js';
import {
  REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE,
  buildTaxIdRegisteredEmail,
} from './email-templates/registration-outcome-defaults.js';

/**
 * Anonymous endpoints: registration, email verification, customer login /
 * logout. These are the entry points for a new buyer's journey.
 */

export interface OrganizationsPublicDeps {
  registrationService: RegistrationService;
  verificationService: EmailVerificationService;
  customerAuthService: CustomerAuthPort;
  passwordResetService: CustomerPasswordResetPort;
  /**
   * Exposes the latest raw verification token for the test-only probe endpoint.
   * Not wired outside of test mode — production keeps this undefined so the
   * route is never registered.
   */
  exposeTestProbe?: boolean;
  /**
   * Transport-facing token cache. When a token is issued by the registration
   * service we stash the raw value here keyed by email; the probe endpoint
   * returns the most recent one. Pure in-memory; cleared on process restart.
   */
  latestTokenByEmail?: Map<string, string>;
  /**
   * Optional post-login hook — the commerce module merges anonymous carts
   * (`b2b_cart_anon`) and the comparisons module adopts the anonymous
   * Comparison (`compare_token`) into the authenticated identity.
   */
  onLogin?: (ctx: {
    customerAccountId: string;
    /** Null for no-org Customer accounts (feature 026 US2). */
    organizationId: string | null;
    anonymousCartToken?: string;
    anonymousCompareToken?: string;
    /** Issue #1188 — the sign-in's channel when its request carries none; absent: the resolved one. */
    salesChannelId?: string;
  }) => Promise<{ cartMerge?: CartMergeOutcome }>;
  /** Dispatches verification email after registration. */
  mailer: EmailMailerPort;
  /** Feature 047 — optional admin-editable template path. */
  templateEmail?: OrgTemplateEmail;
  /** Storefront URL for verify link in the email body. */
  storefrontBaseUrl: string;
  /**
   * Issue #1422 — where a self-service password-reset request is queued for
   * the worker process that looks the address up and sends the link.
   */
  passwordResetRequests: Pick<PasswordResetRequestProducer, 'enqueue' | 'enqueueThrottled'>;
  /**
   * Owner ruling of 2026-12-09 — admits one `throttled` job per address per
   * delay, however many requests the delay refuses.
   */
  passwordResetThrottleNotices: Pick<PasswordResetThrottleNotices, 'claim' | 'release'>;
  /**
   * Issue #1371 — the storefront origin of a sales channel (its
   * `sales_channels.storefront_url`, else {@link storefrontBaseUrl}), without a
   * trailing slash. Absent: {@link storefrontBaseUrl} for every channel.
   */
  storefrontOriginFor?: (salesChannelId: string | null) => Promise<string>;
  /**
   * `specs/170-organization-roles/` WP-03 — the signed-in member's role and
   * effective permissions on the login answer (FR-056, FR-073), in place of
   * the legacy `role`.
   */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  organizationPermissions: () => Pick<OrganizationPermissionPort, 'effective'>;
}

export async function registerOrganizationsPublicRoutes(
  app: FastifyInstance,
  deps: OrganizationsPublicDeps,
): Promise<void> {
  const { registrationService, verificationService, customerAuthService, passwordResetService } =
    deps;
  /** An account as a public answer shows it: its role, not the legacy enum (FR-056, FR-073). */
  const accountView = async (account: CustomerAccountRecord, language: string): Promise<CustomerAccount> => ({
    ...serializeCustomerAccount(account),
    ...(await memberSessionRole(deps.organizationRoles, deps.organizationPermissions(), account, language)),
  });

  app.post(
    '/api/v1/organizations/register',
    // Feature 154 — reachable whatever the sales-channel access rule decides: a
    // business may apply on a store closed to anonymous visitors (feature 154, Q2).
    { schema: { body: registerOrganizationRequestSchema }, config: { salesChannelAccess: 'open' } },
    async (request, reply): Promise<{ data: RegisterOrganizationResponse }> => {
      const body = registerOrganizationRequestSchema.parse(request.body);
      // Feature 154 (D6) — the store registered on becomes the Organization's channel.
      const result = await registrationService.registerOrganization(body, {
        salesChannelId: currentSalesChannel()?.id ?? null,
        // Feature 175 — a refused custom-field value is worded in the buyer's language.
        language: await request.responseLanguage(),
        // Issue #652 (D-292) — the language the first user's account records.
        preferredLanguage: requestAccountLanguage(request.headers['accept-language']),
      });
      // Stash the raw token for the test-only probe so integration tests can
      // complete the verify step without reading the mail.
      if (deps.latestTokenByEmail && result.outcome !== 'tax_id_registered') {
        deps.latestTokenByEmail.set(result.customerAccount.email, result.verificationToken);
        deps.latestTokenByEmail.set('__latest__', result.verificationToken);
      }
      // Feature 167 — under the language prefix of the language the visitor
      // registered in (the request's), else the channel default. Issue #1011 —
      // the channel language the whole `Accept-Language` asks for
      // (`requestScopeLanguage`, as the catalogue resolves it since #397): the tags
      // in descending `q`, each matched against the channel's languages (exactly,
      // then by base language), else the default. It used to be the header's first
      // tag alone. A content language — which storefront page the link opens — so
      // not `request.responseLanguage()`, the language the e-mail is worded in.
      const pagePath = (path: string): string => {
        const channel = currentSalesChannel();
        return storefrontPagePathFor({
          path,
          channel,
          requestedLanguage: channel ? requestScopeLanguage(channel, request.headers['accept-language']) : undefined,
        });
      };

      // What happened is told to the submitted address, never in the reply: a
      // failed send is logged and the reply stays the same.
      try {
        await sendRegistrationOutcome(result, body, pagePath);
      } catch (err) {
        request.log.error({ err, outcome: result.outcome }, 'Failed to send the registration outcome email');
      }
      // One reply for every tax ID: the same status, body and headers whether
      // the company was registered, a join request was created or nothing was.
      reply.status(202);
      return { data: { outcome: 'registration_received' } };
    },
  );

  /**
   * The registration's outcome e-mail, through the admin-editable template
   * when one answers, else the in-code fallback:
   *
   * - `organization_registered` — `email_verification`, the link to verify the
   *   address of the new company's first user;
   * - `join_request_sent` (`specs/191-membership-join-requests/` R-16, R-17) —
   *   the confirmation that submits the request. It carries the raw token, so
   *   it is sent here, after the commit, and never from an outbox row;
   * - `tax_id_registered` — the tax ID already has a business account the
   *   registrant cannot ask to join; nothing was written.
   */
  async function sendRegistrationOutcome(
    result: Awaited<ReturnType<RegistrationService['registerOrganization']>>,
    body: RegisterOrganizationRequest,
    pagePath: (path: string) => string,
  ): Promise<void> {
    if (result.outcome === 'tax_id_registered') {
      const message = buildTaxIdRegisteredEmail({
        messageKey: randomUUID(),
        recipientEmail: result.email,
        requestedName: result.requestedName,
        taxId: result.taxId,
      });
      const sentViaTemplate = deps.templateEmail
        ? await deps.templateEmail.trySend({
            code: REGISTRATION_TAX_ID_REGISTERED_EMAIL_CODE,
            to: result.email,
            messageId: message.messageId,
            variables: { requestedName: result.requestedName, taxId: result.taxId },
            meta: message.meta,
          })
        : false;
      if (!sentViaTemplate) await deps.mailer.send(message);
      return;
    }

    if (result.outcome === 'join_request_sent') {
      const message = buildJoinRequestConfirmationEmail({
        customerAccountId: result.customerAccount.id,
        rawToken: result.verificationToken,
        recipientEmail: result.customerAccount.email,
        requestedName: body.organization.name,
        taxId: body.organization.taxId,
        storefrontBaseUrl: deps.storefrontBaseUrl,
        pagePath,
      });
      const confirmUrl = (message.meta as { confirmUrl?: string } | undefined)?.confirmUrl ?? '';
      const sentViaTemplate = deps.templateEmail
        ? await deps.templateEmail.trySend({
            code: JOIN_REQUEST_EMAIL_CONFIRMATION_CODE,
            to: result.customerAccount.email,
            messageId: message.messageId,
            variables: { requestedName: body.organization.name, taxId: body.organization.taxId, confirmUrl },
            meta: message.meta,
          })
        : false;
      if (!sentViaTemplate) await deps.mailer.send(message);
      return;
    }

    const message = buildVerificationEmail({
      customerAccountId: result.customerAccount.id,
      rawToken: result.verificationToken,
      recipientEmail: result.customerAccount.email,
      organizationName: result.organization.name,
      storefrontBaseUrl: deps.storefrontBaseUrl,
      pagePath,
    });
    const verifyUrl = (message.meta as { verifyUrl?: string } | undefined)?.verifyUrl ?? '';
    const sentViaTemplate = deps.templateEmail
      ? await deps.templateEmail.trySend({
          code: 'email_verification',
          to: result.customerAccount.email,
          messageId: message.messageId,
          variables: { organizationName: result.organization.name, verifyUrl },
          meta: message.meta,
        })
      : false;
    if (!sentViaTemplate) await deps.mailer.send(message);
  }

  app.post(
    '/api/v1/auth/email-verification/verify',
    // Feature 154 — reachable whatever the sales-channel access rule decides.
    { schema: { body: emailVerificationRequestSchema }, config: { salesChannelAccess: 'open' } },
    async (request) => {
      const body = emailVerificationRequestSchema.parse(request.body);
      const result = await verificationService.verify(body.token);
      return {
        data: {
          organizationId: result.organizationId,
          customerAccountId: result.customerAccountId,
          verifiedAt: result.verifiedAt.toISOString(),
        },
      };
    },
  );

  app.post(
    '/api/v1/auth/customer/login',
    // Feature 154 — reachable whatever the sales-channel access rule decides:
    // signing in is how a visitor of a closed store gets in.
    { schema: { body: customerLoginRequestSchema }, config: { salesChannelAccess: 'open' } },
    async (request, reply): Promise<CustomerSignInResponse> => {
      const body = customerLoginRequestSchema.parse(request.body);
      const channelId = currentSalesChannel()?.id ?? null;
      // The storefront forwards the browser's known-device cookie with the
      // sign-in, so a shopper's own device keeps its own attempt budget.
      const knownDevice = readCustomerKnownDevice(request);
      const result = await customerAuthService.login({
        email: body.email,
        password: body.password,
        salesChannelId: channelId,
        // Issue #652 (D-292) — stored only on an account that has none yet.
        language: requestAccountLanguage(request.headers['accept-language']),
        ...(knownDevice !== undefined ? { knownDevice } : {}),
        ...(request.ip ? { ip: request.ip } : {}),
        ...(typeof request.headers['user-agent'] === 'string'
          ? { userAgent: request.headers['user-agent'] }
          : {}),
      });
      // Feature 042 — two-step login. The MFA cases carry no session cookie;
      // the client completes the second step at the MFA verify endpoint.
      if (result.status === 'mfaRequired') {
        return { data: { status: 'mfaRequired', challengeId: result.challengeId } };
      }
      if (result.status === 'mfaSetupRequired') {
        return { data: { status: 'mfaSetupRequired', setupTicket: result.setupTicket } };
      }
      setSessionCookie(reply, result.sessionCookieValue, result.sessionExpiresAt);
      rememberCustomerKnownDevice(reply, result.knownDevice ?? null);
      // Issue #368 — the step every route that establishes a customer session
      // runs; `mfa`'s second-step routes reach the same function through
      // `customerSignInCompletionPort`.
      const completion = await completeCustomerSignIn(deps.onLogin, {
        customerAccountId: result.customerAccount.id,
        organizationId: result.customerAccount.organizationId ?? null,
        cookies: (request as { cookies?: Record<string, string | undefined> }).cookies ?? {},
        log: request.log,
      });
      if (completion.clearAnonymousCartCookie) {
        reply.clearCookie('b2b_cart_anon', { path: '/' });
      }
      return {
        data: {
          status: 'authenticated',
          customerAccount: await accountView(result.customerAccount, await request.responseLanguage()),
          ...(completion.cartMerge ? { cartMerge: completion.cartMerge } : {}),
        },
      };
    },
  );

  /**
   * The `customer_password_reset` e-mail (issue #1371), on the request's sales
   * channel: the link opens that channel's storefront under the prefix of the
   * channel language the request resolved to (`requestScopeLanguage`, as the
   * verification link above), and the message is written in that language — so
   * the message and the page it opens agree. The account's preferred language
   * is issue #652's PR B.
   *
   * Everything the request knows is read here, **before** the reply, and for
   * every request alike: it becomes the queued job (issue #1422), and the send
   * runs in the worker process, which has no request. Nothing here depends on
   * whether an account has the address.
   */
  const passwordResetScope = async (
    request: FastifyRequest,
  ): Promise<{ channel: ReturnType<typeof currentSalesChannel>; language: string | null; origin: string }> => {
    const channel = currentSalesChannel();
    const language = channel ? requestScopeLanguage(channel, request.headers['accept-language']) : null;
    const fallbackOrigin = deps.storefrontBaseUrl.replace(/\/+$/, '');
    let origin = fallbackOrigin;
    if (deps.storefrontOriginFor) {
      try {
        origin = await deps.storefrontOriginFor(channel?.id ?? null);
      } catch (err) {
        // A failed read must not change the answer, which would enumerate.
        request.log.error({ err }, '[organizations] the storefront URL of the channel could not be read');
      }
    }
    return { channel, language, origin };
  };

  /**
   * Owner ruling of 2026-12-09 — a request the throttle refused queues a
   * `throttled` job, so the worker process can write the
   * `customer_account.authentication_throttled` audit entry when an account has
   * the address. Done for every address alike and reading no account; the claim
   * admits one job per address per delay, so a stream of refused requests does
   * not grow the queue. Not awaited, like the request job: the refusal never
   * waits for the queue. The throttle's own log line is written either way. A
   * claim whose job could not be queued is given back, so the next refusal of
   * the delay queues it.
   */
  const queueThrottledNotice = (request: FastifyRequest, email: string, refusal: HttpError): void => {
    const normalizedEmail = normalizeEmailAddress(email);
    const details = refusal.details as { retryAfterSeconds?: unknown } | undefined;
    const retryAfterSeconds =
      typeof details?.retryAfterSeconds === 'number' && details.retryAfterSeconds > 0 ? details.retryAfterSeconds : 1;
    const log = request.log;
    const notices = deps.passwordResetThrottleNotices;
    const enqueueClaimed = async (): Promise<boolean> => {
      try {
        return await deps.passwordResetRequests.enqueueThrottled({ normalizedEmail, retryAfterSeconds });
      } catch (err) {
        await notices.release(normalizedEmail).catch((releaseErr: unknown) => {
          log.error({ err: releaseErr }, '[organizations] the claim of a refused password-reset request could not be given back');
        });
        throw err;
      }
    };
    void notices
      .claim(normalizedEmail, retryAfterSeconds)
      .then((first) => (first ? enqueueClaimed() : true))
      .then((queued) => {
        if (!queued) {
          log.warn('[organizations] no queue is composed; the refused password-reset request was not queued');
        }
      })
      .catch((err: unknown) => {
        log.error({ err }, '[organizations] the refused password-reset request could not be queued');
      });
  };

  app.post(
    '/api/v1/auth/password-reset/request',
    // Feature 154 — reachable whatever the sales-channel access rule decides.
    { schema: { body: passwordResetRequestSchema }, config: { salesChannelAccess: 'open' } },
    async (request, reply) => {
      const body = passwordResetRequestSchema.parse(request.body);
      // Counted per address in the customer authentication throttle; 429
      // `CUSTOMER_AUTHENTICATION_THROTTLED` once the address has asked too
      // often, whether or not an account has it. The port folds the address
      // and reads no account.
      const knownDevice = readCustomerKnownDevice(request);
      try {
        await passwordResetService.countResetRequest(
          body.email,
          knownDevice !== undefined ? { knownDevice } : {},
        );
      } catch (err) {
        if (isResetThrottled(err)) queueThrottledNotice(request, body.email, err);
        throw err;
      }
      // Issue #1422 — the same job for every address, and nothing else done
      // here: the worker process looks the address up, mints the token and
      // sends the link, so a known and an unknown address cost this request
      // the same. The job holds the request, never a token or a link.
      const scope = await passwordResetScope(request);
      const job = {
        normalizedEmail: normalizeEmailAddress(body.email),
        salesChannelId: scope.channel?.id ?? null,
        language: scope.language,
        origin: scope.origin,
      };
      const log = request.log;
      // Not awaited, as the send was not (architect ruling on PR #1418): the
      // reply never waits for the queue's connection. A failure is logged.
      void deps.passwordResetRequests
        .enqueue(job)
        .then((queued) => {
          if (!queued) {
            log.warn('[organizations] no queue is composed; the password-reset request was not queued');
          }
        })
        .catch((err: unknown) => {
          log.error({ err }, '[organizations] the password-reset request could not be queued');
        });
      reply.status(202).send();
      return reply;
    },
  );

  app.post(
    '/api/v1/auth/password-reset/confirm',
    // Feature 154 — reachable whatever the sales-channel access rule decides.
    { schema: { body: passwordResetConfirmSchema }, config: { salesChannelAccess: 'open' } },
    async (request, reply) => {
      const body = passwordResetConfirmSchema.parse(request.body);
      await passwordResetService.confirmReset(body.token, body.newPassword);
      return reply.status(200).send({ data: { ok: true } });
    },
  );

  // Feature 154 — reachable whatever the sales-channel access rule decides:
  // a customer may always sign out, on any store (FR-011).
  app.post(
    '/api/v1/auth/customer/logout',
    { config: { salesChannelAccess: 'open' } },
    async (request, reply) => {
      const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
      const raw = cookies?.[SESSION_COOKIE_NAME];
      // Ends the session the cookie's token proves and no other. A cookie
      // whose token does not match ends nothing and is answered as an absent
      // one is.
      if (raw) await customerAuthService.logoutByCookie(raw);
      reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      return reply.status(204).send();
    },
  );

  // Test-only probe for the register→verify integration test.
  if (deps.exposeTestProbe && deps.latestTokenByEmail) {
    app.get('/api/v1/_test/latest-verification-token', async () => {
      const token = deps.latestTokenByEmail!.get('__latest__');
      if (!token) return { token: null };
      return { token };
    });
  }
}

function setSessionCookie(reply: FastifyReply, value: string, expiresAt: Date): void {
  reply.setCookie(SESSION_COOKIE_NAME, value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    expires: expiresAt,
    signed: false,
  });
}

/** The merge outcomes after which the guest basket still exists, so its cookie is kept. */
/**
 * What a completed customer sign-in does beyond issuing the session (issue
 * #368): hand the anonymous basket and comparison the request carried to the
 * post-sign-in hook — the composition's `organizationsLoginHook`, where
 * `carts` merges the basket (feature 027 R-09 / feature 037) and `comparisons`
 * adopts the comparison — and say what the response does with the basket's
 * cookie. The password sign-in calls it directly; a route that establishes the
 * session itself calls it through `customerSignInCompletionPort`.
 *
 * The hook is best-effort: a thrown error MUST NOT break the sign-in (037
 * FR-007/FR-008), so it is logged and answered as "nothing merged".
 *
 * The cookie is cleared when the source token has been consumed (adopted /
 * merged) or pointed at an empty basket (noop_empty). A failure and
 * noop_no_anon both leave it alone — failure so the buyer can retry on the next
 * sign-in, noop_no_anon because there was nothing to clear in the first place
 * (spec R-06). So does skipped_permission (`specs/170-organization-roles/`
 * owner ruling PR-12, FR-030a): the member's role lacks `carts.create`, the
 * guest basket was left unmerged and unchanged, and its cookie still points at
 * it.
 */
export async function completeCustomerSignIn(
  onLogin: OrganizationsPublicDeps['onLogin'],
  input: {
    customerAccountId: string;
    organizationId: string | null;
    cookies: Readonly<Record<string, string | undefined>>;
    log: CustomerSignInCompletionInput['log'];
    /** Issue #1188 — see {@link CustomerSignInCompletionInput.salesChannelId}. */
    salesChannelId?: string | null;
  },
): Promise<CustomerSignInCompletion> {
  if (!onLogin) return { cartMerge: null, clearAnonymousCartCookie: false };
  const anon = input.cookies['b2b_cart_anon'];
  const compareAnon = input.cookies['compare_token'];
  let cartMerge: CartMergeOutcome | undefined;
  try {
    const hookResult = await onLogin({
      customerAccountId: input.customerAccountId,
      organizationId: input.organizationId,
      ...(anon ? { anonymousCartToken: anon } : {}),
      ...(compareAnon ? { anonymousCompareToken: compareAnon } : {}),
      ...(input.salesChannelId ? { salesChannelId: input.salesChannelId } : {}),
    });
    cartMerge = hookResult.cartMerge;
  } catch (err) {
    input.log.error(
      {
        err,
        customerAccountId: input.customerAccountId,
        hadAnonToken: Boolean(anon),
      },
      'cart_merge_on_login_failed',
    );
  }
  if (!cartMerge) return { cartMerge: null, clearAnonymousCartCookie: false };
  return {
    cartMerge: narrowCartMergeForHttp(cartMerge),
    clearAnonymousCartCookie: !ANON_CART_COOKIE_KEPT.has(cartMerge.outcome),
  };
}

const ANON_CART_COOKIE_KEPT: ReadonlySet<CartMergeOutcome['outcome']> = new Set(['noop_no_anon', 'skipped_permission']);

/** `customerAccountSchema` without the session's role fields, which `accountView` adds (issue #599). */
function serializeCustomerAccount(c: CustomerAccountRecord): Omit<CustomerAccount, 'organizationRole' | 'permissions'> {
  return {
    id: c.id,
    organizationId: c.organizationId ?? null,
    email: c.email,
    firstName: c.firstName,
    lastName: c.lastName,
    emailVerifiedAt: c.emailVerifiedAt?.toISOString() ?? null,
    // The record already answers this; the entity carried the secret's
    // confirmation timestamp and every caller derived the same boolean from it.
    twoFactorEnabled: c.twoFactorEnabled,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/**
 * Collapse the internal `CartMergeOutcome` (with the two `noop_*` variants
 * and the line-count diagnostics) into the storefront-facing shape that
 * exposes only `outcome ∈ {adopted, merged, noop}` and the destination
 * cart id. See specs/037-cart-merge-on-login/contracts/cart-merge.md § 1.
 */
function narrowCartMergeForHttp(internal: CartMergeOutcome): CartMergeOutcomePublic {
  // `skipped_permission` (owner ruling PR-12, `specs/170-organization-roles/`)
  // changed nothing the buyer sees in their own basket, so it is a `noop` here.
  const outcome =
    internal.outcome === 'noop_empty' ||
    internal.outcome === 'noop_no_anon' ||
    internal.outcome === 'skipped_permission'
      ? 'noop'
      : internal.outcome;
  return { outcome, destinationCartId: internal.destinationCartId };
}

function isResetThrottled(err: unknown): err is HttpError {
  return err instanceof HttpError && err.code === ERROR_CODES.CUSTOMER_AUTHENTICATION_THROTTLED;
}
