import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  acceptInvitationByTokenRequestSchema,
  inspectInvitationRequestSchema,
  type InspectInvitationResponse,
  acceptInvitationRequestSchema,
  assignMemberRoleRequestSchema,
  inviteMemberToRoleRequestSchema,
  ERROR_CODES,
  type CustomerAccountReadPort,
  type CustomerAccountRecord,
  type CustomerAccountRoleCommandPort,
  type CustomerRolePort,
  type OrganizationPermissionPort,
  type OrganizationRoleReadPort,
  type OrganizationRoleRef,
  type AcceptInvitationResponse,
  type InviteMemberResponse,
  type OrganizationInvitation as OrganizationInvitationView,
  type OrganizationInvitationListResponse,
  type OrganizationMember,
  type OrganizationMemberListResponse,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { runAsAnonymous } from '@endora-commerce/platform/kernel';
import type { InvitationService } from './services/invitation-service.js';
import type { InvitationCreateLimit } from './services/invitation-create-limit.js';
import type { OrganizationInvitation } from './entities/organization-invitation.entity.js';
import { memberRoleRef, memberSessionRole } from './services/member-role-views.js';
import { requestAccountLanguage } from './services/request-account-language.js';
import { subjectOf } from './routes.roles.js';
import type { MemberRemovedProducer } from './workers/member-removed-worker.js';

/**
 * The storefront member and invitation routes (`contracts/storefront-api.md`
 * §3; `specs/170-organization-roles/` WP-03; FR-005, FR-008, FR-010, FR-010a,
 * FR-065, FR-073).
 *
 * Every route but the invitation accept is the administrator's: managing
 * members and invitations is a **reserved capability**, asked of
 * `organizationPermissionPort.isAdministrator` and refused with the existing
 * `403 FORBIDDEN` — never a permission code, so a custom role holding every
 * code is still refused (data-model §6). The gate is a `preHandler` after
 * `requireCustomer`, so a refused caller is answered before the body is
 * validated. A personal Organization's sole member is its administrator (owner
 * rulings PR-3, PR-10): these routes answer it as any administrator.
 *
 * Request bodies are strict (research R-24): a role is named by its id, and a
 * body still sending the legacy `role` is `400`. Responses name the role as
 * `organizationRole` and never as the legacy enum.
 */

/**
 * Issue #3411 — the invitation inspection's per-visitor ceiling: 60 per 10 minutes, keyed by
 * `request.ip`. That is the visitor's address where the deployment trusts the storefront as a proxy
 * (`TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES`), which forwards it as `x-forwarded-for`, as for
 * the registry lookup. 60 leaves room for colleagues accepting from one office address. A refusal
 * blocks nobody: the storefront then shows the form, and accept decides.
 */
export const INVITATION_INSPECT_ROUTE_RATE_LIMIT = {
  max: 60,
  timeWindow: '10 minutes',
  keyGenerator: (request: FastifyRequest): string => `org-invitation-inspect:${request.ip}`,
};

export interface MembersDeps {
  invitationService: InvitationService;
  roleService: CustomerRolePort;
  /** Queues the e-mail to a removed member (issue #3115). */
  memberRemoved: Pick<MemberRemovedProducer, 'enqueue'>;
  /** `customer_accounts`' own read — the member a role change answers with. */
  customerAccountRead: CustomerAccountReadPort;
  /** The administrator gate and the accepted member's effective permissions; resolved per request. */
  organizationPermissions: () => OrganizationPermissionPort;
  /** The role as a response names it (FR-008). */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
  /**
   * `customer_account.change_role`, as `customer_accounts` publishes it (a
   * Command factory, research R-22), and the bus that runs it (Principle XIII).
   */
  customerAccountRoles: Pick<CustomerAccountRoleCommandPort, 'changeRole'>;
  commandBus: { run<T>(command: Command<T>): Promise<T> };
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
  };
  /** Test probe — returns the latest unconsumed invitation token. */
  exposeTestProbe?: boolean;
  /**
   * Per-server in-memory cache of the most-recently issued raw invitation
   * token. The contract test reads it via `_test/latest-invitation-token`.
   */
  latestInvitationToken?: { value: string | null };
  /**
   * `specs/191-membership-join-requests/` WP-5 — the company's pending join
   * requests routed to its administrators, answered beside the members so the
   * screen shows its *Join requests* tab without a second call. Absent, the
   * field is omitted.
   */
  pendingJoinRequestCount?: (organizationId: string) => Promise<number>;
  /**
   * The storefront invitation limit, counted in Redis so every API process
   * spends one budget per Organization (`invitation-create-limit.ts`).
   */
  invitationCreateLimit: Pick<InvitationCreateLimit, 'take'>;
}

/**
 * The member id is not checked for shape here: a malformed id names no member,
 * so the member Commands answer it with the same `404` as an unknown one (issue
 * #781), where a params schema would answer `400`.
 */
const memberRoleParamSchema = z.object({ id: z.string() });

export async function registerMembersRoutes(app: FastifyInstance, deps: MembersDeps): Promise<void> {
  const { invitationService, roleService, requireCustomer, resolveCustomerContext } = deps;

  const requireOrganizationAdministrator = async (request: FastifyRequest): Promise<void> => {
    if (!(await deps.organizationPermissions().isAdministrator(subjectOf(request, resolveCustomerContext)))) {
      throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'Organization administrator required.');
    }
  };
  const administrator = [requireCustomer, requireOrganizationAdministrator];
  const language = (request: FastifyRequest): Promise<string> => request.responseLanguage();

  const memberView = async (member: CustomerAccountRecord, lang: string): Promise<OrganizationMember> =>
    serializeMember(member, await memberRoleRef(deps.organizationRoles, member, lang));

  app.get(
    '/api/v1/organizations/mine/members',
    { preHandler: administrator },
    async (request): Promise<OrganizationMemberListResponse> => {
      const ctx = resolveCustomerContext(request);
      const lang = await language(request);
      const members = await roleService.listMembers(ctx.organizationId);
      const data = await Promise.all(members.map((member) => memberView(member, lang)));
      return deps.pendingJoinRequestCount
        ? { data, pendingJoinRequestCount: await deps.pendingJoinRequestCount(ctx.organizationId) }
        : { data };
    },
  );

  app.get(
    '/api/v1/organizations/mine/invitations',
    { preHandler: administrator },
    async (request): Promise<OrganizationInvitationListResponse> => {
      const ctx = resolveCustomerContext(request);
      const lang = await language(request);
      const rows = await invitationService.listPending({ organizationId: ctx.organizationId });
      return {
        data: await Promise.all(
          rows.map(async (invitation) =>
            serializeInvitation(invitation, await memberRoleRef(deps.organizationRoles, invitation, lang)),
          ),
        ),
      };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/organizations/mine/invitations/:id',
    { preHandler: administrator },
    async (request, reply) => {
      const ctx = resolveCustomerContext(request);
      await invitationService.revoke(
        { organizationId: ctx.organizationId },
        request.params.id,
      );
      return reply.status(204).send();
    },
  );

  app.post(
    '/api/v1/organizations/mine/invitations',
    { preHandler: administrator, schema: { body: inviteMemberToRoleRequestSchema } },
    async (request, reply): Promise<InviteMemberResponse> => {
      const ctx = resolveCustomerContext(request);
      const body = inviteMemberToRoleRequestSchema.parse(request.body);
      // Counted after the administrator guard and the body schema, so a refused
      // or malformed request spends nothing; the 31st in the window, and any
      // invitation while the count cannot be taken, is `429 RATE_LIMITED`.
      await deps.invitationCreateLimit.take(ctx.organizationId);
      const result = await invitationService.invite(ctx, {
        email: body.email,
        ...(body.roleId ? { roleId: body.roleId } : {}),
      });
      if (deps.latestInvitationToken) {
        deps.latestInvitationToken.value = result.rawToken;
      }
      reply.status(201);
      return {
        data: {
          invitationId: result.invitation.id,
          expiresAt: result.invitation.expiresAt.toISOString(),
        },
      };
    },
  );

  const acceptInvitation = async (
    request: FastifyRequest,
    token: string,
    body: { password: string; firstName: string; lastName: string },
  ): Promise<AcceptInvitationResponse> => {
    const result = await invitationService.acceptByToken(token, {
      password: body.password,
      firstName: body.firstName,
      lastName: body.lastName,
      // Issue #652 (D-292) — the invitee's own language, not the inviter's.
      preferredLanguage: requestAccountLanguage(request.headers['accept-language']),
    });
    const account = result.customerAccount;
    return {
      data: {
        customerAccount: {
          ...serializeMemberFields(account),
          ...(await memberSessionRole(
            deps.organizationRoles,
            deps.organizationPermissions(),
            account,
            await language(request),
          )),
        },
      },
    };
  };

  // The invitation's token travels in the body, so no request log and no proxy
  // in front of the backend records it as part of a URL.
  app.post(
    '/api/v1/organizations/invitations/accept',
    // Feature 154 — reachable whatever the sales-channel access rule decides: an
    // invited person joins before they can sign in.
    { preHandler: runAsAnonymous, schema: { body: acceptInvitationByTokenRequestSchema }, config: { salesChannelAccess: 'open' } },
    async (request): Promise<AcceptInvitationResponse> => {
      const body = acceptInvitationByTokenRequestSchema.parse(request.body);
      return acceptInvitation(request, body.token, body);
    },
  );

  // Issue #3411 — whether a link can still be redeemed, asked before the invitation page shows its
  // form. The same `200 { usable: false }` for a used, expired, revoked or unknown token, and a
  // per-address ceiling, so the route tells nothing that submitting the form would not, and no
  // faster. `rateLimit` is declared as a value: it is an augmentation of `@fastify/rate-limit`,
  // which the host registers and this package does not depend on.
  const inspectConfig = { salesChannelAccess: 'open' as const, rateLimit: INVITATION_INSPECT_ROUTE_RATE_LIMIT };
  app.post(
    '/api/v1/organizations/invitations/inspect',
    { preHandler: runAsAnonymous, schema: { body: inspectInvitationRequestSchema }, config: inspectConfig },
    async (request, reply): Promise<InspectInvitationResponse> => {
      const body = inspectInvitationRequestSchema.parse(request.body);
      // The answer is about one token: no cache on the way keeps it.
      reply.header('cache-control', 'no-store');
      return { data: { usable: await invitationService.isUsable(body.token) } };
    },
  );

  // The path form, kept so a storefront that has not been upgraded yet keeps
  // redeeming invitations. Deprecated in 0.115.0, removable from 0.116.0 on;
  // the request log masks the token segment (`:token` is on the platform's
  // masked-parameter list).
  app.post<{ Params: { token: string } }>(
    '/api/v1/organizations/invitations/:token/accept',
    { preHandler: runAsAnonymous, schema: { body: acceptInvitationRequestSchema }, config: { salesChannelAccess: 'open' } },
    async (request): Promise<AcceptInvitationResponse> => {
      const body = acceptInvitationRequestSchema.parse(request.body);
      return acceptInvitation(request, request.params.token, body);
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/organizations/mine/members/:id',
    { preHandler: administrator },
    async (request, reply) => {
      const ctx = resolveCustomerContext(request);
      const params = memberRoleParamSchema.parse(request.params);
      await roleService.removeMember(ctx.organizationId, params.id);
      // The person is told by e-mail. The removal stands whether or not it can be queued, and does
      // not wait for the queue: while Redis is away its client waits too, and does not fail.
      void deps.memberRemoved
        .enqueue({ customerAccountId: params.id, organizationId: ctx.organizationId })
        .catch((err: unknown) => {
          request.log.error({ err }, '[organizations] the e-mail to a removed member could not be queued');
        });
      return reply.status(204).send();
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/organizations/mine/members/:id/role',
    { preHandler: administrator, schema: { body: assignMemberRoleRequestSchema } },
    async (request): Promise<{ data: OrganizationMember }> => {
      const ctx = resolveCustomerContext(request);
      const params = memberRoleParamSchema.parse(request.params);
      const body = assignMemberRoleRequestSchema.parse(request.body);
      // `customer_account.change_role` refuses a member or a role the
      // Organization does not have with `404` (FR-005) and the last
      // administrator's demotion with `409 CANNOT_DEMOTE_LAST_ADMIN`.
      await deps.commandBus.run(
        deps.customerAccountRoles.changeRole({
          organizationId: ctx.organizationId,
          customerAccountId: params.id,
          roleId: body.roleId,
        }),
      );
      const member = await deps.customerAccountRead.findInOrganization(params.id, ctx.organizationId, {
        activeOnly: true,
      });
      if (!member) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Member not found.');
      return { data: await memberView(member, await language(request)) };
    },
  );

  if (deps.exposeTestProbe && deps.latestInvitationToken) {
    app.get('/api/v1/_test/latest-invitation-token', async () => {
      return { token: deps.latestInvitationToken!.value ?? null };
    });
  }
}

/** The published `organizationInvitationSchema` (issue #599). */
function serializeInvitation(i: OrganizationInvitation, organizationRole: OrganizationRoleRef): OrganizationInvitationView {
  return {
    id: i.id,
    organizationId: i.organizationId,
    email: i.email,
    organizationRole,
    invitedByCustomerAccountId: i.invitedByCustomerAccountId ?? null,
    expiresAt: i.expiresAt.toISOString(),
    createdAt: i.createdAt.toISOString(),
  };
}

function serializeMemberFields(m: CustomerAccountRecord): Omit<OrganizationMember, 'organizationRole'> {
  return {
    id: m.id,
    organizationId: m.organizationId,
    email: m.email,
    firstName: m.firstName,
    lastName: m.lastName,
    emailVerifiedAt: m.emailVerifiedAt?.toISOString() ?? null,
    twoFactorEnabled: m.twoFactorEnabled,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

/** The published `organizationMemberSchema` (issue #599). */
function serializeMember(m: CustomerAccountRecord, organizationRole: OrganizationRoleRef): OrganizationMember {
  return { ...serializeMemberFields(m), organizationRole };
}
