import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import { ERROR_CODES, registerOrganizationResponseSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';

/**
 * `POST /api/v1/organizations/register` answers every tax ID the same way: one
 * status, one body and one set of headers, whether the tax ID is free, belongs
 * to a company the store lets the registrant ask to join, or belongs to one it
 * does not. What happened is told to the submitted address by e-mail:
 *
 * - a free tax ID — the company is registered, and the address is asked to
 *   verify itself (`email_verification`);
 * - a taken tax ID the store lets registrants join — the address is asked to
 *   confirm the request (`organization_join_request_email_confirmation`);
 * - a taken tax ID it does not — the address is told the tax ID already has a
 *   business account (`organization_registration_tax_id_registered`), and
 *   nothing is written.
 */

const POLICY = 'organizations.registration.conflict_policy';
const REGISTER = '/api/v1/organizations/register';
const RECEIVED = { data: { outcome: 'registration_received' } };

/** Headers whose value differs per request whatever the answer. */
const PER_REQUEST_HEADERS = new Set(['x-request-id', 'date']);

function stableHeaders(res: LightMyRequestResponse): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(res.headers)
      .filter(([name]) => !PER_REQUEST_HEADERS.has(name.toLowerCase()))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

describe('POST /api/v1/organizations/register — one reply for every tax ID', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  const stamp = Date.now().toString().slice(-8);
  let seq = 0;
  const actor = { actorAdminUserId: null };
  const sql = <T extends object[] = object[]>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(query, params) as Promise<T>;

  async function setPolicy(value: 'refuse' | 'join_request'): Promise<void> {
    await h.settings.adminService.setValueForAllChannels(POLICY, value, null, actor);
  }

  function body(taxId: string) {
    const n = seq++;
    return {
      organization: {
        name: `Uniform Reply ${stamp} ${n}`,
        taxId,
        registeredAddress: { street: 'ul. Jednakowa 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
      },
      firstUser: {
        email: `uniform-${stamp}-${n}@example.test`,
        password: 'a-very-strong-password-uniform!',
        firstName: 'Ola',
        lastName: 'Jednakowa',
      },
      acceptedTermsVersion: '1.0.0',
    };
  }

  const freeTaxId = () => `PL${uniqueNip()}`;
  const register = (payload: object) => h.app.inject({ method: 'POST', url: REGISTER, payload });
  const company = () => seedAdHocOrganization(h.em().fork(), `Uniform Existing ${stamp} ${seq++}`);
  const mailTo = (to: string) => mailer.sent.filter((m) => m.to === to);
  const accountsWith = async (email: string) =>
    (await sql<Array<{ n: string }>>(`select count(*)::text as "n" from "customer_accounts" where "email" = ?`, [email]))[0]!.n;

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer });
  });

  afterAll(async () => {
    await setPolicy('refuse');
    await teardownBackendServer(h);
  });

  describe('a request with a value that is not valid', () => {
    const invalid: Array<[string, (payload: ReturnType<typeof body>) => object, number]> = [
      [
        'a tax ID with a wrong check digit',
        (p) => ({ ...p, organization: { ...p.organization, taxId: 'PL0000000001' } }),
        422,
      ],
      [
        'a custom field of the organization that is not open for input',
        (p) => ({ ...p, organization: { ...p.organization, customFieldValues: { not_a_field: 'x' } } }),
        422,
      ],
      [
        'a custom field of the first user that is not open for input',
        (p) => ({ ...p, firstUser: { ...p.firstUser, customFieldValues: { not_a_field: 'x' } } }),
        422,
      ],
      [
        'a country that does not exist',
        (p) => ({
          ...p,
          organization: { ...p.organization, registeredAddress: { ...p.organization.registeredAddress, country: 'XX' } },
        }),
        409,
      ],
      ['a password that is too short', (p) => ({ ...p, firstUser: { ...p.firstUser, password: 'short' } }), 400],
      ['a missing company name', (p) => ({ ...p, organization: { ...p.organization, name: '' } }), 400],
    ];

    it.each(invalid)('is refused alike for a taken and a free e-mail address: %s', async (_what, spoil, status) => {
      const holder = body(freeTaxId());
      expect((await register(holder)).statusCode).toBe(202);
      const payload = body(freeTaxId());
      const send = (email: string) =>
        h.app.inject({
          method: 'POST',
          url: REGISTER,
          headers: { 'x-request-id': 'register-invalid' },
          payload: spoil({ ...payload, firstUser: { ...payload.firstUser, email } }),
        });

      const free = await send(payload.firstUser.email);
      const taken = await send(holder.firstUser.email);

      expect(free.statusCode, free.body).toBe(status);
      expect(taken.statusCode, taken.body).toBe(status);
      expect(taken.body).toBe(free.body);
      expect(stableHeaders(taken)).toEqual(stableHeaders(free));
      expect(await accountsWith(payload.firstUser.email)).toBe('0');
    });
  });

  describe('when the store does not let registrants join an existing company', () => {
    beforeAll(async () => setPolicy('refuse'));

    it('answers a free and a taken tax ID with the same status, body and headers', async () => {
      const existing = await company();
      const fresh = await register(body(freeTaxId()));
      const taken = await register(body(existing.taxId!));

      expect(fresh.statusCode, fresh.body).toBe(202);
      expect(taken.statusCode, taken.body).toBe(202);
      expect(fresh.json()).toEqual(RECEIVED);
      expect(taken.json()).toEqual(RECEIVED);
      expect(registerOrganizationResponseSchema.parse(taken.json().data)).toEqual(RECEIVED.data);
      expect(stableHeaders(taken)).toEqual(stableHeaders(fresh));
    });

    it('tells a free tax ID by the verification e-mail, and creates the company', async () => {
      const payload = body(freeTaxId());
      mailer.sent.length = 0;

      expect((await register(payload)).statusCode).toBe(202);

      const sent = mailTo(payload.firstUser.email);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.messageId).toMatch(/^email_verification:/);
      const [row] = await sql<Array<{ n: string }>>(`select count(*)::text as "n" from "organizations" where "tax_id" = ?`, [
        payload.organization.taxId,
      ]);
      expect(row!.n).toBe('1');
    });

    it('tells a taken tax ID by e-mail that it already has a business account, and writes nothing', async () => {
      const existing = await company();
      const payload = body(existing.taxId!);
      mailer.sent.length = 0;

      expect((await register(payload)).statusCode).toBe(202);

      const sent = mailTo(payload.firstUser.email);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.messageId).toMatch(/^organization_registration_tax_id_registered:/);
      expect(await accountsWith(payload.firstUser.email)).toBe('0');
    });

    it('answers an e-mail already registered with the same 409 whatever the tax ID', async () => {
      const first = body(freeTaxId());
      expect((await register(first)).statusCode).toBe(202);
      const existing = await company();

      const againFree = await register({ ...body(freeTaxId()), firstUser: first.firstUser });
      const againTaken = await register({ ...body(existing.taxId!), firstUser: first.firstUser });

      for (const res of [againFree, againTaken]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(res.json()).toMatchObject({ error: { code: ERROR_CODES.EMAIL_ALREADY_REGISTERED } });
      }
    });
  });

  describe('when the store lets registrants ask to join an existing company', () => {
    beforeAll(async () => setPolicy('join_request'));
    afterAll(async () => setPolicy('refuse'));

    it('answers a free and a taken tax ID with the same status, body and headers', async () => {
      const existing = await company();
      const fresh = await register(body(freeTaxId()));
      const taken = await register(body(existing.taxId!));

      expect(fresh.statusCode, fresh.body).toBe(202);
      expect(taken.statusCode, taken.body).toBe(202);
      expect(taken.json()).toEqual(fresh.json());
      expect(taken.json()).toEqual(RECEIVED);
      expect(stableHeaders(taken)).toEqual(stableHeaders(fresh));
    });

    it('tells a taken tax ID by the join-request confirmation e-mail', async () => {
      const existing = await company();
      const payload = body(existing.taxId!);
      mailer.sent.length = 0;

      expect((await register(payload)).statusCode).toBe(202);

      const sent = mailTo(payload.firstUser.email);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.messageId).toMatch(/^organization_join_request_email_confirmation:/);
      expect(await accountsWith(payload.firstUser.email)).toBe('1');
    });
  });
});
