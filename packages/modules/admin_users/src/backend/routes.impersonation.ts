// `reply.setCookie` / `reply.clearCookie` are not on `FastifyReply`: they are a
// declaration-merging augmentation `@fastify/cookie` contributes. Inside
// `backend/src` that augmentation arrived ambiently, through the host's own
// dependency and its `types` graph — so nothing in this module ever named it. A
// package compiles against its own manifest, where an unnamed dependency does
// not exist, and the property simply is not there (TS2339). The import is
// type-only, so it loads the declarations and emits nothing: registering the
// plugin stays the host's job, exactly as before.
import type {} from '@fastify/cookie';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_COOKIE_SAME_SITE,
  ERROR_CODES,
  SESSION_COOKIE_NAME,
  impersonationHandoffExchangeRequestSchema,
  impersonationRequestSchema,
  type ImpersonationEndResponse,
  type ImpersonationHandoffExchangeResponse,
  type OrganizationRoleReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { ImpersonationService } from './services/impersonation-service.js';
import type { ImpersonationHandoffService } from './services/impersonation-handoff.js';
import { currentSalesChannel, runAsAnonymous, type RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Admin impersonation routes (T191).
 *
 * - POST /admin/organizations/:id/impersonate — admin starts impersonation of
 *   a customer in the target Organization. Audit row written BEFORE the
 *   cookie is set (T179). Two cookies are issued: the new b2b_session for
 *   the impersonation, and admin_shadow_session preserving the original
 *   admin session value so end can restore it.
 * - POST /admin/impersonation/end — destroys the impersonation session,
 *   restores the admin session from admin_shadow_session, writes the
 *   impersonation.end audit row.
 *
 * Issue #3912 — the cookies a start sets are the API host's. When the storefront
 * is served from another host it never sees them, so a start also answers
 * `storefrontHandoff`: a single-use link to the start channel's storefront,
 * which redeems it at `POST /api/v1/auth/impersonation/exchange` and sets the
 * same session's cookie on its own host. The end accepts that cookie alone — the
 * storefront has no `admin_shadow_session` — and then ends the session without
 * handing an administrator session back (`restored: false`).
 */

/**
 * The exchange's per-client ceiling, on top of the host's global one — the
 * federated sign-in exchange's (issue #1279), for the same reason: the code is
 * 256 random bits and single-use, so the ceiling bounds load, not guessing.
 */
const IMPERSONATION_HANDOFF_EXCHANGE_RATE_LIMIT = {
  max: 120,
  timeWindow: '1 minute',
  keyGenerator: (request: FastifyRequest): string => `impersonation-handoff-exchange:${request.ip}`,
};

const ADMIN_SHADOW_COOKIE = 'admin_shadow_session';

export interface ImpersonationDeps {
  impersonationService: ImpersonationService;
  /** Issue #3912 — the storefront hand-off of a support session. */
  impersonationHandoff: ImpersonationHandoffService;
  requireAdmin: RequireAdminFactory;
  /**
   * The acting admin's id, resolved from the request the
   * `requireAdmin('customers:impersonate')` guard has already accepted.
   *
   * It used to be read here from `request.testActor`, narrowed through
   * `http/test-actor-carrier` — a file `contracts/host-package.md` §1.4j
   * classifies **A**, because it exists to keep this repository's test-harness
   * Fastify augmentation out of production code and an installed package has no
   * relationship to that harness. Nothing under `src/` writes that field, so the
   * inline check answered `401 Admin session required` to every production
   * request while the guard in front of it was doing the real gating.
   *
   * Both composition roots supply it from `adminContextResolver`, which reads
   * the production actor and throws 401 for a non-admin.
   */
  resolveAdminUserId: (request: FastifyRequest) => string;
  /**
   * `organizations`' role read, for the role the impersonation acts under
   * (`specs/170-organization-roles/` FR-062): the answer names it as
   * `organizationRole`, which replaced the legacy `role`.
   */
  organizationRoles: Pick<OrganizationRoleReadPort, 'roleRef'>;
}

export async function registerImpersonationRoutes(
  app: FastifyInstance,
  deps: ImpersonationDeps,
): Promise<void> {
  const { impersonationService, requireAdmin, resolveAdminUserId } = deps;

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/organizations/:id/impersonate',
    {
      preHandler: requireAdmin('customers:impersonate'),
      schema: { body: impersonationRequestSchema },
    },
    async (request, reply) => {
      const body = impersonationRequestSchema.parse(request.body);
      const adminId = resolveAdminUserId(request);

      const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
      // The admin's own session lives in the dedicated admin cookie; fall back to
      // the legacy customer-cookie name so older sessions / test stubs still work.
      const adminCookie =
        cookies?.[ADMIN_SESSION_COOKIE_NAME] ?? cookies?.[SESSION_COOKIE_NAME] ?? '';
      // For tests, the stub-admin-session cookie isn't a real session value —
      // we treat the entire raw cookie as the shadow regardless. End() will
      // refuse to restore a stub cookie that no longer resolves.

      const result = await impersonationService.start({
        adminUserId: adminId,
        adminSessionCookieValue: adminCookie,
        customerAccountId: body.customerAccountId,
        organizationId: request.params.id,
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
        ...(request.ip ? { ip: request.ip } : {}),
        ...(typeof request.headers['user-agent'] === 'string'
          ? { userAgent: request.headers['user-agent'] }
          : {}),
        requestId: request.id,
      });

      const target = result.impersonatedCustomerAccount;
      const organizationRole = await deps.organizationRoles.roleRef(
        target.organizationId,
        target.organizationRoleId,
        await request.responseLanguage(),
      );
      if (!organizationRole) {
        // The composite foreign key makes this unreachable; refuse rather than
        // answer a session whose role nobody can name.
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization role not found.');
      }

      const storefrontHandoff = await deps.impersonationHandoff.issue({
        adminUserId: adminId,
        customerAccountId: target.id,
        sessionId: result.impersonationSessionId,
        cookieValue: result.impersonationCookieValue,
        salesChannelId: currentSalesChannel()?.id ?? null,
      });

      setSessionCookie(reply, result.impersonationCookieValue, result.impersonationExpiresAt);
      reply.setCookie(ADMIN_SHADOW_COOKIE, result.adminShadowSessionCookieValue, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env['NODE_ENV'] === 'production',
        expires: result.impersonationExpiresAt,
        signed: false,
      });

      return {
        data: {
          impersonationSessionId: result.impersonationSessionId,
          impersonatedCustomerAccount: {
            id: result.impersonatedCustomerAccount.id,
            email: result.impersonatedCustomerAccount.email,
            firstName: result.impersonatedCustomerAccount.firstName,
            lastName: result.impersonatedCustomerAccount.lastName,
            organizationRole,
          },
          storefrontHandoff: {
            url: storefrontHandoff.url,
            expiresAt: storefrontHandoff.expiresAt.toISOString(),
          },
        },
      };
    },
  );

  // No admin guard, declared: the request arrives as the impersonated customer,
  // and the handler authenticates it from the cookies it reads.
  app.post('/api/v1/admin/impersonation/end', { config: { adminGuard: 'none' } }, async (request, reply): Promise<ImpersonationEndResponse> => {
    const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
    const impersonationCookie = cookies?.[SESSION_COOKIE_NAME];
    const shadow = cookies?.[ADMIN_SHADOW_COOKIE];
    if (!impersonationCookie) {
      throw new HttpError(401, ERROR_CODES.UNAUTHORIZED, 'No impersonation session active.');
    }
    const origin = {
      ...(request.ip ? { ip: request.ip } : {}),
      ...(typeof request.headers['user-agent'] === 'string'
        ? { userAgent: request.headers['user-agent'] }
        : {}),
      requestId: request.id,
    };
    if (!shadow) {
      // Issue #3912 — the storefront's end, with its own cookie alone: the
      // session ends and is audited; there is no administrator session here
      // to hand back, and the administrator's own is untouched on the API host.
      await impersonationService.endSession({ impersonationSessionCookieValue: impersonationCookie, ...origin });
      reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
      return { data: { restored: false } };
    }
    const result = await impersonationService.end({
      impersonationSessionCookieValue: impersonationCookie,
      adminShadowCookieValue: shadow,
      ...origin,
    });

    // Restore the admin session into the admin cookie and drop the impersonation
    // session from the customer cookie, so ending impersonation leaves the admin
    // signed in to the Admin UI but no longer acting as the customer.
    setAdminSessionCookie(reply, result.adminSessionCookieValue, result.adminSessionExpiresAt);
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    reply.clearCookie(ADMIN_SHADOW_COOKIE, { path: '/' });
    return { data: { restored: true } };
  });

  // Issue #3912 — the storefront's server-to-server redemption of a start's
  // hand-off code. Unauthenticated by design: the code is the credential, and
  // the storefront calls it before the browser holds any session on its host.
  // Every refusal is `400 IMPERSONATION_HANDOFF_INVALID`; the service logs which
  // check refused, never the code.
  const exchangeConfig = {
    // The channel is checked against the hand-off's own; no customer is signed in yet.
    salesChannelAccess: 'open' as const,
    rateLimit: IMPERSONATION_HANDOFF_EXCHANGE_RATE_LIMIT,
  };
  // The literal is `IMPERSONATION_HANDOFF_EXCHANGE_PATH` (contracts); written out so
  // the route-gate reader can resolve it.
  app.post(
    '/api/v1/auth/impersonation/exchange',
    // The code names the support session, whoever is signed in where the request is made.
    {
      preHandler: runAsAnonymous,
      schema: { body: impersonationHandoffExchangeRequestSchema },
      config: exchangeConfig,
    },
    async (request, reply): Promise<ImpersonationHandoffExchangeResponse> => {
      const body = impersonationHandoffExchangeRequestSchema.parse(request.body);
      const redeemed = await deps.impersonationHandoff.redeem({
        code: body.code,
        salesChannelId: currentSalesChannel()?.id ?? null,
      });
      setSessionCookie(reply, redeemed.cookieValue, redeemed.expiresAt);
      return { data: { redirectPath: '/account' } };
    },
  );
}

/** Set the impersonation (customer-scoped) session in the customer cookie. */
function setSessionCookie(reply: FastifyReply, value: string, expiresAt: Date): void {
  setCookie(reply, SESSION_COOKIE_NAME, value, expiresAt);
}

/** Set the admin session in the dedicated admin cookie. */
function setAdminSessionCookie(reply: FastifyReply, value: string, expiresAt: Date): void {
  setCookie(reply, ADMIN_SESSION_COOKIE_NAME, value, expiresAt, ADMIN_SESSION_COOKIE_SAME_SITE);
}

function setCookie(
  reply: FastifyReply,
  name: string,
  value: string,
  expiresAt: Date,
  sameSite: 'lax' | 'strict' = 'lax',
): void {
  reply.setCookie(name, value, {
    path: '/',
    httpOnly: true,
    sameSite,
    secure: process.env['NODE_ENV'] === 'production',
    expires: expiresAt,
    signed: false,
  });
}
