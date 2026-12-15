import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerCustomersSelfRoutes, type CustomersSelfDeps } from './routes.self.js';

/**
 * `POST /api/v1/me/customer/change-password` answers a session an
 * administrator opened on the customer's behalf exactly as
 * `POST /api/v1/me/password` does: `403 IMPERSONATION_NOT_PERMITTED`, with the
 * same sentence, before the current password is looked at, so the password
 * stays as it was. The customer's own session still changes it.
 *
 * The database-backed proof, through the real impersonation start, is
 * `backend/test/integration/mfa/impersonated-session-account-settings.test.ts`.
 */

const CUSTOMER = '00000000-0000-4000-8000-00000000c0a1';
const ORGANIZATION = '00000000-0000-4000-8000-00000000c0a2';
const ADMIN = '00000000-0000-4000-8000-00000000c0a3';
const REFUSAL_SENTENCE =
  'Only the account holder can change this. It cannot be changed from a session opened on their behalf.';
const BODY = { currentPassword: 'the-current-password-1', newPassword: 'a-password-chosen-for-them-1' };

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(impersonatorAdminUserId: string | null) {
  const changePassword = vi.fn(async () => undefined);
  app = Fastify();
  // The composition root's Zod compiler is not this test's subject.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.setErrorHandler(
    (error: { statusCode?: number; code?: string; message: string }, _request, reply) =>
      reply.code(error.statusCode ?? 500).send({ error: { code: error.code, message: error.message } }),
  );
  await registerCustomersSelfRoutes(app, {
    accounts: {} as never,
    organizationRoles: {} as never,
    organizationPermissions: {} as never,
    requireCustomer: async () => undefined,
    // The platform's `customerActorResolver` answer: who is asking, and the
    // administrator who opened the session on their behalf, if any.
    resolveCustomerActor: () => ({
      customerAccountId: CUSTOMER,
      organizationId: ORGANIZATION,
      impersonatorAdminUserId,
    }),
    customerAuthService: { changePassword } as never,
    orderList: {} as never,
    rfqService: {} as never,
    customerDefaultsService: {} as never,
    preferences: {} as never,
  } satisfies CustomersSelfDeps);
  return { changePassword };
}

describe('POST /api/v1/me/customer/change-password in a session opened on the customer’s behalf', () => {
  it('is refused with 403 IMPERSONATION_NOT_PERMITTED, and the password is not changed', async () => {
    const { changePassword } = await serve(ADMIN);

    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/me/customer/change-password',
      payload: BODY,
    });

    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toEqual({
      error: { code: 'IMPERSONATION_NOT_PERMITTED', message: REFUSAL_SENTENCE },
    });
    expect(changePassword).not.toHaveBeenCalled();
  });

  it('still changes the password in the customer’s own session', async () => {
    const { changePassword } = await serve(null);

    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/me/customer/change-password',
      payload: BODY,
    });

    expect(res.statusCode, res.body).toBe(204);
    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(changePassword).toHaveBeenCalledWith(
      CUSTOMER,
      BODY.currentPassword,
      BODY.newPassword,
      expect.any(Object),
    );
  });
});
