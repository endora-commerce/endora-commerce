// `reply.setCookie` is not on `FastifyReply`: it is a declaration-merging
// augmentation `@fastify/cookie` contributes. Inside `backend/src` that
// augmentation arrived ambiently, through the host's own dependency and its
// `types` graph — so nothing in this module ever named it. A package compiles
// against its own manifest, where an unnamed dependency does not exist, and the
// property simply is not there (TS2339). The import is type-only, so it loads
// the declarations and emits nothing: registering the plugin stays the host's
// job, exactly as before.
import type {} from '@fastify/cookie';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  type PersonalOrganizationReadPort,
  SESSION_COOKIE_NAME,
  customerRegisterRequestSchema,
  requestScopeLanguage,
  type CustomerEmailVerificationPort,
  type CustomerRegistrationOptionsResponse,
  type CustomerSignInCompletionPort,
} from '@endora-commerce/contracts';
import { currentSalesChannel, runAsAnonymous } from '@endora-commerce/platform/kernel';
import type { CustomerRegistrationService } from './services/customer-registration-service.js';

/**
 * Public standalone-registration routes (feature 040, US1 / FR-002): the
 * registration itself, gated inside the service by the
 * `customers.allow_registration_without_organization` setting, and the read
 * of that gate the storefront renders from (issue #756).
 */
export interface CustomersRegisterDeps {
  registrationService: CustomerRegistrationService;
  /** Issue #905 — whether the shop has a private customer, for what is shown to consumers only. */
  personalOrganizations: PersonalOrganizationReadPort;
  /** What a completed sign-in does with the guest basket and comparison: a registration signs in (issue #3096). */
  signInCompletion: CustomerSignInCompletionPort;
  /** Asks the new account to prove its address (issue #3174). */
  emailVerification: CustomerEmailVerificationPort;
}

/** The signed-out basket's cookie, as `carts` sets it and the storefront forwards it. */
const ANON_CART_COOKIE_NAME = 'b2b_cart_anon';

function setSessionCookie(
  reply: FastifyReply,
  value: string,
  expiresAt: Date,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, value, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env['NODE_ENV'] === 'production',
    expires: expiresAt,
    signed: false,
  });
}

export async function registerCustomersRegisterRoutes(
  app: FastifyInstance,
  deps: CustomersRegisterDeps,
): Promise<void> {
  /**
   * Issue #756 — whether the storefront may offer individual registration,
   * read before `/register-customer` renders its form. Public, like the
   * registration it describes, and the same answer that route applies. Not
   * cached: an operator switching the setting off should not leave the form
   * on offer for another minute only to refuse it on submit.
   */
  app.get('/api/v1/storefront/settings/customer-registration', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    const body: CustomerRegistrationOptionsResponse = {
      data: {
        allowRegistrationWithoutOrganization: await deps.registrationService.allowsStandalone(),
        personalAccountExists: await deps.personalOrganizations.anyExists(),
      },
    };
    return body;
  });

  app.post(
    '/api/v1/customers/register',
    { preHandler: runAsAnonymous, schema: { body: customerRegisterRequestSchema } },
    async (request, reply) => {
      const body = customerRegisterRequestSchema.parse(request.body);
      // Issue #652 (D-292) — the language the new account records, and the one
      // it is written to in: the request's first tag resolved against its channel.
      const language = registeringLanguage(request.headers['accept-language']);
      const result = await deps.registrationService.registerStandalone({
        email: body.email,
        password: body.password,
        firstName: body.firstName,
        lastName: body.lastName,
        preferredLanguage: language,
        ip: request.ip,
        ...(typeof request.headers['user-agent'] === 'string'
          ? { userAgent: request.headers['user-agent'] }
          : {}),
      });
      // Not awaited: the account exists whatever becomes of the message, which
      // the account page can send again.
      void deps.emailVerification
        .request({
          customerAccountId: result.customerAccount.id,
          salesChannelId: currentSalesChannel()?.id ?? null,
          language,
        })
        .catch((err: unknown) => {
          request.log.error({ err }, '[customers] the e-mail verification of a new account could not be asked for');
        });
      setSessionCookie(reply, result.sessionCookieValue, result.sessionExpiresAt);
      // Never throws for a step that failed, so the account and its session stand.
      const { basketMerge, clearAnonymousCartCookie } = await deps.signInCompletion.complete({
        customerAccountId: result.customerAccount.id,
        cookies: request.cookies ?? {},
        salesChannelId: null,
        log: request.log,
      });
      if (clearAnonymousCartCookie) reply.clearCookie(ANON_CART_COOKIE_NAME, { path: '/' });
      reply.code(201);
      return {
        data: {
          customerAccount: {
            id: result.customerAccount.id,
            email: result.customerAccount.email,
            firstName: result.customerAccount.firstName,
            lastName: result.customerAccount.lastName,
            organizationId: result.customerAccount.organizationId ?? null,
          },
          ...(basketMerge ? { basketMerge } : {}),
        },
      };
    },
  );
}

/** `requestScopeLanguage(requestChannel, Accept-Language)`; `null` with no channel. */
function registeringLanguage(acceptLanguage: string | readonly string[] | undefined): string | null {
  const channel = currentSalesChannel();
  return channel ? requestScopeLanguage(channel, acceptLanguage) : null;
}
