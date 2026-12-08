// `reply.setCookie` / `reply.clearCookie` are not on `FastifyReply`: they are a
// declaration-merging augmentation `@fastify/cookie` contributes. Inside
// `backend/src` that augmentation arrived ambiently, through the host's own
// dependency and its `types` graph — so nothing in this module ever named it. A
// package compiles against its own manifest, where an unnamed dependency does
// not exist, and the property simply is not there (TS2339). The import is
// type-only, so it loads the declarations and emits nothing: registering the
// plugin stays the host's job, exactly as before.
import type {} from '@fastify/cookie';
import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_COOKIE_SAME_SITE,
  adminLoginRequestSchema,
  type AdminAuthenticationThrottlePort,
  type AdminLoginResponse,
  type AdminUser as AdminUserView,
} from '@endora-commerce/contracts';
import { readKnownDevice, rememberKnownDevice } from './known-device-cookie.js';
import type { AdminAuthService } from './services/admin-auth-service.js';
import type { AdminUser } from './entities/admin-user.entity.js';
import type { TwoFactorEnrolmentReader } from './services/two-factor-enrolments.js';

/**
 * Anonymous admin endpoints — login + logout. The admin surface is otherwise
 * gated by `requireAdmin` in each module's admin routes.
 */
export interface AdminPublicDeps {
  adminAuthService: AdminAuthService;
  /** Mints the known-device cookie value once a sign-in has completed. */
  authenticationThrottle: Pick<AdminAuthenticationThrottlePort, 'issueKnownDevice'>;
  /**
   * `mfa`'s answer to "does this admin hold a second factor". The login
   * response carries `twoFactorEnabled`, and it used to carry
   * `!!a.twoFactorConfirmedAt` — a column nothing writes — so the Admin UI's
   * auth context has always seen `false` for an admin who had just satisfied a
   * TOTP challenge two steps earlier.
   */
  twoFactorEnrolments: TwoFactorEnrolmentReader;
}

export async function registerAdminPublicRoutes(
  app: FastifyInstance,
  deps: AdminPublicDeps,
): Promise<void> {
  const { adminAuthService, authenticationThrottle, twoFactorEnrolments } = deps;

  async function serializeOneAdminUser(user: AdminUser): Promise<AdminUserView> {
    const enrolled = await twoFactorEnrolments([user.id]);
    return serializeAdminUser(user, enrolled.has(user.id));
  }

  app.post(
    '/api/v1/auth/admin/login',
    {
      schema: { body: adminLoginRequestSchema },
      // Feature 154 — reachable whatever the sales-channel access rule decides:
      // an operator signs in anonymously, whatever the default channel's flag.
      config: { salesChannelAccess: 'open' },
    },
    async (request, reply): Promise<AdminLoginResponse> => {
      const body = adminLoginRequestSchema.parse(request.body);
      const knownDevice = readKnownDevice(request);
      const result = await adminAuthService.login({
        email: body.email,
        password: body.password,
        ...(request.ip ? { ip: request.ip } : {}),
        ...(knownDevice !== undefined ? { knownDevice } : {}),
        ...(typeof request.headers['user-agent'] === 'string'
          ? { userAgent: request.headers['user-agent'] }
          : {}),
      });
      // Feature 042 — two-step login (no session cookie until the second step).
      if (result.status === 'mfaRequired') {
        return { data: { status: 'mfaRequired', challengeId: result.challengeId } };
      }
      if (result.status === 'mfaSetupRequired') {
        return { data: { status: 'mfaSetupRequired', setupTicket: result.setupTicket } };
      }
      setSessionCookie(reply, result.sessionCookieValue, result.sessionExpiresAt);
      // Only here, on the one branch where the sign-in is complete. The two
      // branches above still owe a second factor, and no failure path touches
      // the cookie at all — so its presence or absence after a refusal says
      // nothing about whether the account exists.
      rememberKnownDevice(reply, await authenticationThrottle.issueKnownDevice(result.adminUser.id));
      return {
        data: {
          status: 'authenticated',
          adminUser: await serializeOneAdminUser(result.adminUser),
        },
      };
    },
  );

  // Feature 154 — reachable whatever the sales-channel access rule decides.
  app.post('/api/v1/auth/admin/logout', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const cookies = (request as { cookies?: Record<string, string | undefined> }).cookies;
    const raw = cookies?.[ADMIN_SESSION_COOKIE_NAME];
    // Ends the session the cookie's token proves and no other. A cookie whose
    // token does not match ends nothing and is answered as an absent one is.
    if (raw) await adminAuthService.logout(raw);
    reply.clearCookie(ADMIN_SESSION_COOKIE_NAME, { path: '/' });
    return reply.status(204).send();
  });
}

function setSessionCookie(reply: FastifyReply, value: string, expiresAt: Date): void {
  reply.setCookie(ADMIN_SESSION_COOKIE_NAME, value, {
    path: '/',
    httpOnly: true,
    sameSite: ADMIN_SESSION_COOKIE_SAME_SITE,
    secure: process.env['NODE_ENV'] === 'production',
    expires: expiresAt,
    signed: false,
  });
}

/** The published `adminUserSchema` (issue #599). */
function serializeAdminUser(a: AdminUser, twoFactorEnabled: boolean): AdminUserView {
  return {
    id: a.id,
    email: a.email,
    firstName: a.firstName,
    lastName: a.lastName,
    adminRoleId: a.adminRoleId ?? null,
    twoFactorEnabled,
    status: a.status,
    // Feature 019: surface the per-user Admin UI language preference so the
    // SPA's TranslationProvider can seed itself without a separate fetch.
    preferredLanguage: a.preferredLanguage ?? null,
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}
