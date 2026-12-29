import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  isUuidShape,
  mfaResetBulkRequestSchema,
  mfaOrgPolicyRequestSchema,
  type OrganizationDetailsPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { orgInScope } from '@endora-commerce/platform/tenancy';
import type { MfaEnrolmentService } from './services/mfa-enrolment-service.js';
import type { MfaOrgPolicyService } from './services/mfa-org-policy-service.js';
import type { FactorWithdrawal } from './services/factor-withdrawal.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Admin MFA management endpoints (feature 042). 2FA reset is a Platform-Admin
 * capability (`mfa:reset`, US6); per-organization enforcement is `mfa:manage`
 * (US3) and is registered by `registerMfaAdminOrgPolicyRoutes`. Every
 * mutation runs as a Command, which records its audit entry (issue #2474).
 */
export interface MfaAdminDeps {
  enrolmentService: MfaEnrolmentService;
  requireAdmin: RequireAdminFactory;
  /** Ends every session and pending login of an account whose factor was reset. */
  withdrawFactorGrants: FactorWithdrawal;
  /** Lists the customer-account ids belonging to an organization (US6 bulk). */
  resolveOrganizationCustomerIds: (organizationId: string) => Promise<string[]>;
  /**
   * The Organization of a buyer addressed by id, read under the request's
   * tenant context; `null` when the account does not resolve.
   */
  resolveCustomerOrganization: (
    customerAccountId: string,
  ) => Promise<{ organizationId: string | null } | null>;
}

export async function registerMfaAdminRoutes(
  app: FastifyInstance,
  deps: MfaAdminDeps,
): Promise<void> {
  const { enrolmentService, requireAdmin } = deps;

  /**
   * Whether the acting administrator reaches this buyer: the account resolves
   * through the tenant-scoped read, and its Organization is in the
   * administrator's reach — the same reach the organization policy route
   * below checks. An administrator limited to their own organizations
   * (`sales_representative`) resets a second factor only there.
   */
  async function customerInReach(customerId: string): Promise<boolean> {
    if (!isUuidShape(customerId)) return false;
    const account = await deps.resolveCustomerOrganization(customerId);
    if (!account) return false;
    return orgInScope(account.organizationId ?? '');
  }

  // Single-account reset (FR-025).
  app.post<{ Params: { customerId: string } }>(
    '/api/v1/admin/customers/:customerId/mfa/reset',
    { preHandler: requireAdmin('mfa:reset') },
    async (request) => {
      const { customerId } = request.params;
      // Asked before anything is removed. 404 rather than 403: the id addresses
      // the account, so a buyer out of reach is answered exactly as one that
      // does not exist, and their enrolment is left as it was.
      if (!(await customerInReach(customerId))) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
      }
      // The `mfa.reset` Command records its entry, `{ affected }`, whether or
      // not anything was removed.
      const affected = await enrolmentService.reset({
        subjectType: 'customer',
        subjectId: customerId,
      });
      // A reset is somebody else's decision about the account: no session of
      // it is kept. One that removed nothing ends nothing.
      if (affected) {
        await deps.withdrawFactorGrants({ subjectType: 'customer', subjectId: customerId });
      }
      return { data: { affected } };
    },
  );

  // Bulk reset by explicit ids or by organization (FR-026/028).
  app.post(
    '/api/v1/admin/mfa/reset-bulk',
    { preHandler: requireAdmin('mfa:reset'), schema: { body: mfaResetBulkRequestSchema } },
    async (request) => {
      const body = mfaResetBulkRequestSchema.parse(request.body);
      // An organization out of the administrator's reach is answered as the
      // policy route below answers it: 404, before anything is removed.
      if ('organizationId' in body && !(await orgInScope(body.organizationId))) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const customerIds =
        'customerIds' in body
          ? body.customerIds
          : await deps.resolveOrganizationCustomerIds(body.organizationId);

      // A buyer out of reach is skipped, and counted as a buyer with nothing
      // to reset is: the summary does not tell the two apart.
      const inReach: string[] = [];
      for (const customerId of customerIds) {
        if (await customerInReach(customerId)) inReach.push(customerId);
      }
      const requested = customerIds.length;
      // One `mfa.reset_bulk` Command: an `mfa.reset` entry per account it
      // reset, and the summary, committed together.
      const reset = await enrolmentService.resetCustomers(inReach, {
        requested,
        objectId: 'organizationId' in body ? body.organizationId : 'selection',
      });
      // After the commit: a reset ends the account's sessions and pending logins.
      for (const customerId of reset) {
        await deps.withdrawFactorGrants({ subjectType: 'customer', subjectId: customerId });
      }
      const affected = reset.length;
      return { data: { requested, affected, skipped: requested - affected } };
    },
  );
}

export interface MfaAdminOrgPolicyDeps {
  orgPolicyService: MfaOrgPolicyService;
  /** `organizations`' published read: whether the organization the path names exists. */
  organizations: Pick<OrganizationDetailsPort, 'countByIds'>;
  requireAdmin: RequireAdminFactory;
  resolveAdminActor: (req: FastifyRequest) => { adminUserId: string };
}

/**
 * Per-organization enforcement (FR-014, US3), on its own because it is served
 * with or without an encryption key (issue #947): without one, lifting a policy
 * set before the key went has to stay possible, and requiring one is refused by
 * `MfaOrgPolicyService`. The reset routes above need the key.
 */
export async function registerMfaAdminOrgPolicyRoutes(
  app: FastifyInstance,
  deps: MfaAdminOrgPolicyDeps,
): Promise<void> {
  const { requireAdmin, resolveAdminActor } = deps;
  app.post<{ Params: { organizationId: string } }>(
    '/api/v1/admin/organizations/:organizationId/mfa-policy',
    { preHandler: requireAdmin('mfa:manage'), schema: { body: mfaOrgPolicyRequestSchema } },
    async (request) => {
      const body = mfaOrgPolicyRequestSchema.parse(request.body);
      const { organizationId } = request.params;
      // D-260/B — the organization id arrives from the caller and selects whose
      // 2FA enforcement is written, so no column filter reaches it:
      // `MfaOrganizationPolicy` is `@GlobalEntity()` and correctly so (D-259
      // category 2 — the row *is* the per-organization rule, keyed by an id it
      // does not own). A `sales_representative` holding `mfa:manage` therefore
      // forced and lifted TOTP for an organization it was never assigned;
      // measured at 200 on both.
      //
      // 404 rather than 403 because the id **addresses the resource** — it is
      // the path parameter and the row's own key — which is FR-008's
      // indistinguishable answer, modelled on `credit_limits/routes.ts:135-141`.
      // This is not the `mode: 'all'` arm of D-260's criterion: that arm is for
      // a write that changes the *actor's* own authority, and this one changes
      // an organization's login policy while leaving `allowedOrganizationIds`
      // untouched. A scoped admin keeps the capability for its own assignments.
      // An organization that does not exist answers the same.
      if (
        !isUuidShape(organizationId) ||
        !(await orgInScope(organizationId)) ||
        (await deps.organizations.countByIds([organizationId])) === 0
      ) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
      }
      const actor = resolveAdminActor(request).adminUserId;
      const res = await deps.orgPolicyService.setEnforcement(organizationId, body.enforceTotp, actor);
      return { data: res };
    },
  );
}
