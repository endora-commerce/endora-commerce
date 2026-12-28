import type { FastifyContextConfig, FastifyInstance, FastifyRequest } from 'fastify';
import {
  adminRegistryLookupRequestSchema,
  type AdminRegistryLookupResponse,
  type RegistryLookupResult,
} from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { adminActorOf } from './organization-reach.js';
import type { RegistryLookupService } from './registry-lookup/registry-lookup-service.js';

/**
 * *Fetch company data* on the admin *New organization* form: the registration
 * lookup (feature 173) for an operator, by country and tax ID, answered in the
 * form's own field names.
 *
 * - Gated on the create's own code, `customers:manage`: the form is its only
 *   reader (the `sales-channel-options` precedent in `routes.admin.ts`).
 * - Not gated on `organizations.registration.registry_lookup_enabled`: that
 *   switch decides whether anonymous visitors of the storefront may ask the
 *   registries, as the operator's *Validate now* does not read it either.
 * - Shares the lookup's cache and the platform-wide registry budgets, so an
 *   operator's fetches draw on the same daily allowance as the registrations.
 * - The answer carries no `lookupId`: an operator's create persists no
 *   registration snapshot, and the ticket the lookup mints expires unused.
 */

export const ADMIN_REGISTRY_LOOKUP_PATH = '/api/v1/admin/organizations/registry-lookup';

/**
 * Fetches per administrator per ten minutes. Enough to fill in a batch of
 * organizations by hand; a stuck client cannot spend the registries' shared
 * budget on its own.
 */
export const ADMIN_REGISTRY_LOOKUP_RATE_LIMIT = {
  max: 30,
  timeWindow: '10 minutes',
  // After the guard: a refused caller is answered 401/403 and spends nothing.
  hook: 'preHandler' as const,
  keyGenerator: (request: FastifyRequest): string =>
    `admin-org-registry-lookup:${adminActorOf(request)?.adminUserId ?? request.ip}`,
};

export interface AdminRegistryLookupRouteDeps {
  readonly requireAdmin: RequireAdminFactory;
  readonly lookupService: () => Pick<RegistryLookupService, 'lookup'>;
}

/** The lookup's answer in the admin form's shape. */
export function adminRegistryLookupDataOf(result: RegistryLookupResult): AdminRegistryLookupResponse['data'] {
  const company = result.status === 'found' ? result.company : null;
  return {
    status: result.status,
    normalizedTaxId: result.normalizedTaxId,
    country: result.country,
    source: company ? result.source : null,
    company: company
      ? {
          name: company.legalName,
          street: company.registeredAddress.street,
          postalCode: company.registeredAddress.postalCode,
          city: company.registeredAddress.city,
          country: company.registeredAddress.country,
          vatStatus: company.vatStatus,
          activityStatus: company.activityStatus,
        }
      : null,
  };
}

export async function registerAdminRegistryLookupRoutes(
  app: FastifyInstance,
  deps: AdminRegistryLookupRouteDeps,
): Promise<void> {
  // `rateLimit` is an augmentation of `@fastify/rate-limit`, which the host
  // registers and this package's runtime does not depend on (as
  // `routes.registry-lookup.ts`), so it is typed here beside the host's config.
  const config: FastifyContextConfig & { rateLimit: typeof ADMIN_REGISTRY_LOOKUP_RATE_LIMIT } = {
    rateLimit: ADMIN_REGISTRY_LOOKUP_RATE_LIMIT,
  };
  app.post(
    ADMIN_REGISTRY_LOOKUP_PATH,
    {
      preHandler: deps.requireAdmin('customers:manage'),
      schema: { body: adminRegistryLookupRequestSchema },
      config,
    },
    async (request, reply) => {
      const body = adminRegistryLookupRequestSchema.parse(request.body);
      const result = await deps.lookupService().lookup(body);
      reply.header('cache-control', 'no-store');
      const response: AdminRegistryLookupResponse = { data: adminRegistryLookupDataOf(result) };
      return response;
    },
  );
}
