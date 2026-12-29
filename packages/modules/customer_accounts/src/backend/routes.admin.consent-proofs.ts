import type { FastifyInstance, FastifyRequest } from 'fastify';
import { communicationConsentProofLookupBodySchema } from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { ConsentProofService } from './services/consent-proof-service.js';

/** Counted per administrator, so it runs after the permission check. A search by address decrypts the whole archive. */
export const CONSENT_PROOF_LOOKUP_RATE_LIMIT = {
  max: 10,
  timeWindow: '1 minute',
  hook: 'preHandler' as const,
  keyGenerator: (request: FastifyRequest): string => {
    const actor = request.actor;
    return `customer-accounts-consent-proofs:${actor?.kind === 'admin' ? actor.adminUserId : request.ip}`;
  },
};

/**
 * The proof archive's two admin routes (`specs/215-product-reviews/contracts/consent-proofs.md` §4),
 * behind a permission no seeded role holds. The address searched for travels in a body, never in an address a
 * log keeps, and no answer holds one.
 */
export async function registerConsentProofAdminRoutes(
  app: FastifyInstance,
  deps: { readonly proofs: () => ConsentProofService; readonly requireAdmin: RequireAdminFactory },
): Promise<void> {
  const { requireAdmin } = deps;

  app.get(
    '/api/v1/admin/communication-consent-proofs/search-options',
    { preHandler: requireAdmin('communication_consent_proofs:read') },
    async (_request, reply) =>
      reply.header('Cache-Control', 'private, no-store').send({ data: deps.proofs().searchOptions() }),
  );

  app.post(
    '/api/v1/admin/communication-consent-proofs/lookup',
    {
      preHandler: requireAdmin('communication_consent_proofs:read'),
      schema: { body: communicationConsentProofLookupBodySchema },
      // The host's limiter reads it. Cast, so that the plugin is no peer of this package for a type.
      config: { rateLimit: CONSENT_PROOF_LOOKUP_RATE_LIMIT } as object,
    },
    async (request, reply) => {
      const query = communicationConsentProofLookupBodySchema.parse(request.body);
      const data = await deps.proofs().lookup(query, await request.responseLanguage());
      return reply.header('Cache-Control', 'private, no-store').send({ data });
    },
  );
}
