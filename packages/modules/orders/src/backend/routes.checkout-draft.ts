import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  CHECKOUT_DRAFT_MAX_BYTES,
  CustomerSessionRequiredError,
  SESSION_COOKIE_NAME,
  checkoutDraftSchema,
} from '@endora-commerce/contracts';
import type { CheckoutDraftOwner, CheckoutDraftStore } from './services/checkout-draft-store.js';

/**
 * The buyer's checkout draft (issue #3642): what they chose at checkout, kept after a refused
 * placement so that "Try again" reopens checkout as they left it.
 *
 *   - GET    /checkout/draft  `{ data: draft | null }`: `null` for none or expired; not consumed
 *   - PUT    /checkout/draft  replaces it, within 32 KiB (413 above), and starts its one-hour TTL
 *   - DELETE /checkout/draft  drops it (204)
 *
 * **Who.** All three need a signed-in buyer (`requireCustomer`), and the draft addressed is always
 * the one of the session the request presents: there is no id to send and none in the URL, so
 * nothing can name another buyer's draft. The Organization comes from the buyer's context, which
 * refuses a buyer without one (Principle XI). Reading, writing and dropping one's own draft need
 * nothing more than the session: it holds only what the buyer themselves submitted.
 *
 * **Presence.** Registered through `ctx.routes`; `orders` is not deactivatable.
 */

const NO_STORE = 'private, no-store';
const PATH = '/api/v1/checkout/draft';

export interface CheckoutDraftRoutesDeps {
  store: CheckoutDraftStore;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
  };
}

export async function registerCheckoutDraftRoutes(
  app: FastifyInstance,
  deps: CheckoutDraftRoutesDeps,
): Promise<void> {
  const { store, requireCustomer, resolveCustomerContext } = deps;

  /** The draft's owner: the guarded buyer, their Organization, and the session they presented. */
  const ownerOf = (request: FastifyRequest): CheckoutDraftOwner => {
    const sessionToken = (request as { cookies?: Record<string, string | undefined> }).cookies?.[SESSION_COOKIE_NAME];
    // `requireCustomer` admits only a session-borne buyer, so this holds whenever it passed.
    if (!sessionToken) throw new CustomerSessionRequiredError();
    const { organizationId, customerAccountId } = resolveCustomerContext(request);
    return { organizationId, customerAccountId, sessionToken };
  };

  app.get(PATH, { preHandler: requireCustomer }, async (request, reply: FastifyReply) => {
    const draft = await store.get(ownerOf(request));
    reply.header('Cache-Control', NO_STORE);
    return { data: draft };
  });

  app.put(
    PATH,
    {
      preHandler: requireCustomer,
      bodyLimit: CHECKOUT_DRAFT_MAX_BYTES,
      schema: { body: checkoutDraftSchema },
    },
    async (request, reply: FastifyReply) => {
      const draft = checkoutDraftSchema.parse(request.body);
      await store.put(ownerOf(request), draft);
      reply.header('Cache-Control', NO_STORE);
      return { data: draft };
    },
  );

  app.delete(PATH, { preHandler: requireCustomer }, async (request, reply: FastifyReply) => {
    await store.delete(ownerOf(request));
    return reply.status(204).send();
  });
}
