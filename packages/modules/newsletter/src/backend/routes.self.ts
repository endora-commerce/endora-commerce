import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { selfSubscribeRequestSchema, selfUnsubscribeRequestSchema } from '@endora-commerce/contracts';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { NewsletterSelfService } from './services/self.service.js';

export interface NewsletterSelfDeps {
  self: NewsletterSelfService;
  requireCustomer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  resolveCustomerAccountId: (req: FastifyRequest) => string;
}

/**
 * Authenticated customer newsletter routes (feature 048, US9). Each endpoint is
 * scoped to the signed-in customer's own subscription; until the account has
 * verified its e-mail address, the answers say nothing about the address.
 */
export async function registerNewsletterSelfRoutes(
  app: FastifyInstance,
  deps: NewsletterSelfDeps,
): Promise<void> {
  const guard = { preHandler: deps.requireCustomer };

  app.get('/api/v1/me/newsletter', guard, async (req, reply) =>
    reply.send({ data: await deps.self.getStatus(deps.resolveCustomerAccountId(req)) }),
  );

  app.post('/api/v1/me/newsletter/subscribe', guard, async (req, reply) => {
    // Feature 196 — held to the required set of the request's resolved channel
    // (the explicit one, else the system default), recorded with source
    // `account` (US6-4).
    const body = selfSubscribeRequestSchema.parse(req.body ?? {});
    const result = await deps.self.subscribe(deps.resolveCustomerAccountId(req), {
      ...(body.tags ? { tags: body.tags } : {}),
      ...(body.customFields ? { customFields: body.customFields } : {}),
      consents: body.consents ?? [],
      language: body.language,
      channelId: getResolvedChannel(req).id,
    });
    return reply.send({ data: result });
  });

  app.post('/api/v1/me/newsletter/unsubscribe', guard, async (req, reply) => {
    const body = selfUnsubscribeRequestSchema.parse(req.body ?? {});
    return reply.send({ data: await deps.self.unsubscribe(deps.resolveCustomerAccountId(req), body) });
  });
}
