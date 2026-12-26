import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerCustomersAdminRoutes, type CustomersAdminDeps } from './routes.admin.js';

/**
 * Issue #2474 — `POST /api/v1/admin/customers/:id/password-reset` asks
 * `customer_accounts` for a token by the account's id
 * (`passwordResetService.issueResetTokenForAccount`), which runs the
 * `customer_account.password_reset_requested` Command. The Command Bus writes
 * the one audit entry, so the route writes none by hand — it no longer holds
 * an audit port at all, and does not fall back to the by-address
 * `issueResetToken`.
 *
 * A throttle refusal is the owner's answer and reaches the operator as it did:
 * 429, and no e-mail.
 *
 * The database-backed proof — one entry per request, naming the operator, and
 * the 429 after the customer's reset budget — is
 * `backend/test/contract/customers/admin-password-reset-command.contract.test.ts`.
 */

const ID = '00000000-0000-4000-8000-0000000024c1';
const EMAIL = 'buyer-2474@example.test';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(issue: (id: string) => Promise<{ rawToken: string | null }>) {
  const issueResetTokenForAccount = vi.fn(issue);
  const issueResetToken = vi.fn(async () => ({ rawToken: 'from-the-address' }));
  const send = vi.fn(async () => ({ status: 'sent' as const }));
  app = Fastify();
  // The composition root's Zod compiler is not this test's subject.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) =>
    reply.code(error.statusCode ?? 500).send({ error: { code: error.code } }),
  );
  await registerCustomersAdminRoutes(app, {
    accounts: { findById: async () => ({ id: ID, email: EMAIL }) } as never,
    accountWrites: {} as never,
    organizationRoles: {} as never,
    requireAdmin: () => async () => undefined,
    resolveModerationActor: async () => ({ adminUserId: 'admin-1', isPlatformAdmin: true }),
    moderationService: {} as never,
    queryService: {} as never,
    orgAssignmentService: {} as never,
    organizationAddresses: {} as never,
    addressBookRetirement: {} as never,
    cartQueryService: {} as never,
    orderList: {} as never,
    rfqService: {} as never,
    communicationConsents: {} as never,
    vatValidator: {} as never,
    impersonationService: {} as never,
    deletionService: {} as never,
    presenceService: {} as never,
    passwordResetService: { issueResetTokenForAccount, issueResetToken } as never,
    mailer: { send } as never,
    storefrontAddressFor: async () => 'https://shop.example.test',
    customFieldValues: {} as never,
    emFactory: () => ({}) as never,
    schemaExtensionReads: {} as never,
    customFieldDefinitions: {} as never,
  } satisfies CustomersAdminDeps);
  return { issueResetTokenForAccount, issueResetToken, send };
}

describe('the operator’s password-reset request runs as a Command (#2474)', () => {
  it('asks for a token by the account id, not by the address', async () => {
    const { issueResetTokenForAccount, issueResetToken, send } = await serve(async () => ({
      rawToken: 'raw-token-2474',
    }));

    const res = await app!.inject({ method: 'POST', url: `/api/v1/admin/customers/${ID}/password-reset` });

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ data: { ok: true } });
    expect(issueResetTokenForAccount).toHaveBeenCalledTimes(1);
    expect(issueResetTokenForAccount).toHaveBeenCalledWith(ID);
    expect(issueResetToken).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(send.mock.calls[0])).toContain('raw-token-2474');
  });

  it('answers the throttle refusal with 429 and sends nothing', async () => {
    const refusal = Object.assign(new Error('throttled'), {
      statusCode: 429,
      code: 'CUSTOMER_AUTHENTICATION_THROTTLED',
    });
    const { send } = await serve(async () => {
      throw refusal;
    });

    const res = await app!.inject({ method: 'POST', url: `/api/v1/admin/customers/${ID}/password-reset` });

    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: { code: 'CUSTOMER_AUTHENTICATION_THROTTLED' } });
    expect(send).not.toHaveBeenCalled();
  });
});
