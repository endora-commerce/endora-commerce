import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { mfaOrgPolicyRequestSchema } from '@endora-commerce/contracts';
import type { MfaOrgPolicyService } from './services/mfa-org-policy-service.js';
import { refuseOnBehalf } from './services/on-behalf-refusal.js';

/**
 * Storefront org-admin 2FA enforcement (feature 042, US3, FR-014). A member
 * holding the Organization's *Administrator* role (`specs/170-organization-roles/`
 * FR-011 — a reserved capability, not a permission code) can require 2FA for
 * their own organization's members. The guard + organization id are
 * resolved by an injected port so the module stays decoupled.
 */
export interface MfaOrgRoutesDeps {
  orgPolicyService: MfaOrgPolicyService;
  requireCustomer: (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
  /** Resolves the caller's org and asserts they are an org admin (throws 403). */
  resolveOrgAdmin: (req: FastifyRequest) => Promise<{ organizationId: string; actor: string }>;
  /**
   * Whether the request comes from a session an administrator opened on the
   * customer's behalf. The organization's two-step requirement is refused
   * there: it decides how every member signs in.
   */
  isOnBehalf: (req: FastifyRequest) => boolean;
}

export async function registerMfaOrgRoutes(
  app: FastifyInstance,
  deps: MfaOrgRoutesDeps,
): Promise<void> {
  app.put(
    '/api/v1/account/organization/mfa-policy',
    { preHandler: deps.requireCustomer, schema: { body: mfaOrgPolicyRequestSchema } },
    async (request) => {
      const body = mfaOrgPolicyRequestSchema.parse(request.body);
      refuseOnBehalf(deps.isOnBehalf(request));
      const { organizationId, actor } = await deps.resolveOrgAdmin(request);
      const res = await deps.orgPolicyService.setEnforcement(organizationId, body.enforceTotp, actor);
      return { data: res };
    },
  );
}
