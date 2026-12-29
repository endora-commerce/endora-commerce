import type { FastifyInstance, FastifyReply, FastifyRequest, onRequestHookHandler } from 'fastify';
import { ERROR_CODES, requestScopeLanguage } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getResolvedChannel, type RequireCustomerGuard } from '@endora-commerce/platform/kernel';
import type { CommunicationConsentService, ConsentLinkVerdict } from './services/communication-consent-service.js';

/**
 * The communication-consent register's routes
 * (`specs/215-product-reviews/contracts/communication-consents.md` §3): the signed-in customer's own list
 * and withdrawal, and the withdrawal link of an e-mail, which nobody has to sign in for.
 *
 * Granting has no route here: the module that declares a purpose grants through the port, from a route of
 * its own that checks what only it can. Every answer is `private, no-store`.
 */
export interface CommunicationConsentRoutesDeps {
  readonly consents: () => CommunicationConsentService;
  readonly requireCustomer: RequireCustomerGuard;
}

/** What `@fastify/rate-limit` takes. Typed here, so that the plugin is no peer of this package for a type. */
interface RateLimitOptions {
  readonly max: number;
  readonly timeWindow: string;
  readonly keyGenerator: (request: FastifyRequest) => string;
}

/**
 * The ceiling of the link's check, per visitor. `request.ip` is the visitor's address only where the
 * trusted-proxy configuration names the storefront, which calls the link routes for the visitor and forwards
 * the address; without it every visitor shares the storefront's bucket.
 */
export const CONSENT_LINK_RATE_LIMIT: RateLimitOptions = {
  max: 60,
  timeWindow: '10 minutes',
  keyGenerator: (request) => `customer-accounts-consent-links:${request.ip}`,
};

/**
 * The withdrawal's own ceiling, the newsletter unsubscribe's figure (issue #3029). A mail program's one-click
 * unsubscribe (RFC 8058) is POSTed by the mail provider's servers, so many recipients arrive from one
 * address; at the check's ceiling their withdrawals would be refused. The token is sealed, so a higher
 * ceiling does not help anyone guess one.
 */
export const CONSENT_WITHDRAW_RATE_LIMIT: RateLimitOptions = {
  max: 6000,
  timeWindow: '1 minute',
  keyGenerator: (request) => `customer-accounts-consent-withdraw:${request.ip}`,
};

/**
 * A limiter as an `onRequest` hook; the plugin makes a store for each. The host registers the plugin
 * before any module's routes; a server built without it has no limiter to run.
 */
function linkLimiter(app: FastifyInstance, options: RateLimitOptions): onRequestHookHandler[] {
  const { rateLimit } = app as unknown as { rateLimit?: (options: RateLimitOptions) => onRequestHookHandler };
  return rateLimit ? [rateLimit(options)] : [];
}

function privately(reply: FastifyReply): FastifyReply {
  return reply.header('Cache-Control', 'private, no-store');
}

function customerIdOf(request: FastifyRequest): string {
  const actor = request.actor;
  if (actor?.kind !== 'customer') throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign in to see your consents.');
  return actor.customerAccountId;
}

/** One refusal for every link that cannot be used. The log says which kind; the token is in neither. */
function assertUsable(request: FastifyRequest, verdict: ConsentLinkVerdict): void {
  if (verdict === 'usable') return;
  request.log.info({ consentLink: verdict }, 'consent withdrawal link refused');
  throw new HttpError(422, ERROR_CODES.COMMUNICATION_CONSENT_LINK_INVALID, 'This link no longer works.');
}

export async function registerCommunicationConsentRoutes(
  app: FastifyInstance,
  deps: CommunicationConsentRoutesDeps,
): Promise<void> {
  const signedIn = { preHandler: deps.requireCustomer };
  const checkLimiter = linkLimiter(app, CONSENT_LINK_RATE_LIMIT);
  const withdrawLimiter = linkLimiter(app, CONSENT_WITHDRAW_RATE_LIMIT);
  // Open on a store closed to visitors: withdrawing is the recipient's right whether or not they shop there.
  const linkRoute = (limiter: onRequestHookHandler[]) => ({ config: { salesChannelAccess: 'open' as const }, onRequest: [...limiter] });

  app.get('/api/v1/me/communication-consents', signedIn, async (request, reply) => {
    const language = requestScopeLanguage(getResolvedChannel(request), request.headers['accept-language']);
    const data = await deps.consents().listOwn(customerIdOf(request), language);
    return privately(reply).send({ data });
  });

  app.delete<{ Params: { consentId: string } }>(
    '/api/v1/me/communication-consents/:consentId',
    signedIn,
    async (request, reply) => {
      if (!(await deps.consents().withdrawOwn(customerIdOf(request), request.params.consentId))) {
        // The same for another customer's consent as for none.
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Consent not found.');
      }
      return privately(reply).code(204).send();
    },
  );

  app.post('/api/v1/communication-consents/withdraw', linkRoute(withdrawLimiter), async (request, reply) => {
    privately(reply);
    assertUsable(request, await deps.consents().withdrawByLink(request.body));
    return reply.code(204).send();
  });

  app.post('/api/v1/communication-consents/withdraw/check', linkRoute(checkLimiter), async (request, reply) => {
    privately(reply);
    assertUsable(request, await deps.consents().checkLink(request.body));
    return reply.code(204).send();
  });
}
