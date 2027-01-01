import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE as PURPOSE,
  productReviewRequestConsentGrantSchema,
  requestScopeLanguage,
  type CommunicationConsentPort,
  type CommunicationConsentState,
  type OrderReadPort,
  type ProductReviewRequestConsentState,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getResolvedChannel, type RequireCustomerGuard } from '@endora-commerce/platform/kernel';

/**
 * The signed-in customer's consent to review requests (`specs/215-product-reviews/`
 * contracts/storefront-api.md §2). The consent is stored and withdrawn by `customer_accounts`' register;
 * these routes add what only this module can check: whether the channel sends requests, and whether the
 * order a consent was given with is the caller's. A consent is given to one sales channel, the request's.
 *
 * There is no anonymous withdrawal here: an e-mail's link is the register's own route, which works while
 * this module is off.
 */
export interface RequestConsentRoutesDeps {
  readonly consents: () => Pick<CommunicationConsentPort, 'state' | 'grant' | 'withdraw'>;
  readonly orders: () => Pick<OrderReadPort, 'findByIdForCustomer'>;
  readonly requestsOffered: (salesChannelId: string) => Promise<boolean>;
  readonly requireCustomer: RequireCustomerGuard;
}

const PATH = '/api/v1/me/product-reviews/request-consent';

function callerOf(request: FastifyRequest) {
  const actor = request.actor;
  if (actor?.kind !== 'customer') throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'Sign in to manage review requests.');
  const channel = getResolvedChannel(request);
  return {
    customer: { customerAccountId: actor.customerAccountId, organizationId: actor.organizationId },
    salesChannelId: channel.id,
    language: requestScopeLanguage(channel, request.headers['accept-language']),
  };
}

function answer(reply: FastifyReply, requestsOffered: boolean, state: CommunicationConsentState): FastifyReply {
  const data: ProductReviewRequestConsentState = {
    offered: requestsOffered && state.wording !== null,
    active: state.active,
    grantedAt: state.grantedAt?.toISOString() ?? null,
    source: state.source,
    wording: state.wording,
  };
  return reply.header('Cache-Control', 'private, no-store').send({ data });
}

export async function registerRequestConsentRoutes(app: FastifyInstance, deps: RequestConsentRoutesDeps): Promise<void> {
  const signedIn = { preHandler: deps.requireCustomer };
  /** An account without an organisation has no order. */
  const mayRead = async (orderId: string, { customerAccountId, organizationId }: ReturnType<typeof callerOf>['customer']) =>
    organizationId !== null && (await deps.orders().findByIdForCustomer(orderId, { customerAccountId, organizationId })) !== null;

  app.get(PATH, signedIn, async (request, reply) => {
    const { customer, salesChannelId, language } = callerOf(request);
    const offered = await deps.requestsOffered(salesChannelId);
    return answer(reply, offered, await deps.consents().state(customer.customerAccountId, PURPOSE, { language, salesChannelId }));
  });

  app.post(PATH, signedIn, async (request, reply) => {
    const { customer, salesChannelId, language } = callerOf(request);
    const input = productReviewRequestConsentGrantSchema.parse(request.body ?? {});
    if (!(await deps.requestsOffered(salesChannelId))) {
      throw new HttpError(422, ERROR_CODES.PRODUCT_REVIEW_REQUESTS_NOT_OFFERED, 'This sales channel sends no review requests.');
    }
    const orderId = input.source === 'checkout' ? input.orderId : undefined;
    if (orderId !== undefined && !(await mayRead(orderId, customer))) {
      throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    }
    try {
      const state = await deps.consents().grant({
        customerAccountId: customer.customerAccountId,
        purposeCode: PURPOSE,
        source: input.source,
        language,
        salesChannelId,
        textHash: input.textHash,
        ...(orderId === undefined ? {} : { provenance: { kind: 'order', id: orderId } }),
      });
      return answer(reply, true, state);
    } catch (error) {
      // A customer who ticked the box and got no consent: said by ids and the code, never with the text.
      if (error instanceof HttpError && error.code === ERROR_CODES.COMMUNICATION_CONSENT_TEXT_CHANGED) {
        request.log.info(
          { customerAccountId: customer.customerAccountId, orderId, code: error.code },
          'product_reviews: a consent to review requests was refused',
        );
      }
      throw error;
    }
  });

  app.delete(PATH, signedIn, async (request, reply) => {
    const { customer, salesChannelId, language } = callerOf(request);
    await deps.consents().withdraw({ customerAccountId: customer.customerAccountId, purposeCode: PURPOSE, salesChannelId }, 'account');
    const offered = await deps.requestsOffered(salesChannelId);
    return answer(reply, offered, await deps.consents().state(customer.customerAccountId, PURPOSE, { language, salesChannelId }));
  });
}
