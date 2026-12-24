import { createHash, randomUUID } from 'node:crypto';
import {
  myCommunicationConsentsResponseSchema,
  type CommunicationConsentPort,
  type CommunicationConsentPurposeRegistryPort,
  type CustomerAccountCommandPort,
} from '@endora-commerce/contracts';
import { createCursorSeal, resolveTenantContext } from '@endora-commerce/platform/composition';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { symbols as pinoSymbols } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { OTHER_TEST_CUSTOMER_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/contracts/communication-consents.md` §3 (T114, T122): the customer's own
 * list and withdrawal, and the anonymous withdrawal link, over the composed server and Postgres. The
 * purpose belongs to a module this suite can switch off; the register names no module.
 */
const PURPOSE = 'newsletter.contract_probe';
const CONTRIBUTOR = 'newsletter';
const TEXT = 'SENTINEL consent wording';
const TEXT_HASH = createHash('sha256').update(TEXT, 'utf8').digest('hex');
const LINK_PURPOSE = 'customer_accounts.consent-withdrawal.v1';
const LIST = '/api/v1/me/communication-consents';
const WITHDRAW = '/api/v1/communication-consents/withdraw';
const CHECK = `${WITHDRAW}/check`;
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const OTHER = { b2b_session: 'stub-customer-session-other-org' };
/** The storefront server, as the trusted-proxy configuration names it. */
const STOREFRONT_PEER = '10.215.0.1';

interface ConsentRow extends Record<string, unknown> {
  id: string;
  withdrawn_at: Date | string | null;
  withdrawal_source: string | null;
}

describe('the communication-consent register over HTTP', () => {
  let h: BackendServerHandle;
  let port: CommunicationConsentPort;
  let channelId: string;
  const resolveText = vi.fn(async () => TEXT);

  const sql = async <T extends Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    withSystemScope('consent contract test: read rows', async () => (await h.em().getConnection().execute(query, params)) as T[]);
  const rowsOf = (accountId = TEST_CUSTOMER_ID) =>
    sql<ConsentRow>(`select * from customer_communication_consents where customer_account_id = ? order by created_at, id`, [accountId]);
  const auditCount = async () =>
    (await sql(`select 1 from audit_log_entries where action like 'communication_consent.%'`)).length;
  const inScope = <T>(work: () => Promise<T>) => withSystemScope('consent contract test', work);
  const grant = (customerAccountId = TEST_CUSTOMER_ID) =>
    inScope(() =>
      port.grant({ customerAccountId, purposeCode: PURPOSE, source: 'account', language: 'en-US', salesChannelId: channelId, textHash: TEXT_HASH }),
    );
  const tokenOf = async (customerAccountId = TEST_CUSTOMER_ID): Promise<string> => {
    const link = await inScope(() => port.withdrawalToken(customerAccountId, PURPOSE));
    if (!link) throw new Error('no active consent');
    return link.token;
  };
  const list = (cookies: Record<string, string> = CUSTOMER) => h.app.inject({ method: 'GET', url: LIST, cookies });
  const remove = (code = PURPOSE, cookies: Record<string, string> = CUSTOMER) =>
    h.app.inject({ method: 'DELETE', url: `${LIST}/${code}`, cookies });
  const post = (url: string, payload: unknown, cookies: Record<string, string> = {}) =>
    h.app.inject({ method: 'POST', url, payload: payload as object, cookies });
  const consentsOf = (res: { json(): unknown }) => myCommunicationConsentsResponseSchema.parse(res.json()).data;

  beforeAll(async () => {
    const previous = process.env['TRUSTED_PROXY_ADDRESSES'];
    process.env['TRUSTED_PROXY_ADDRESSES'] = STOREFRONT_PEER;
    try {
      h = await setupBackendServer();
    } finally {
      if (previous === undefined) delete process.env['TRUSTED_PROXY_ADDRESSES'];
      else process.env['TRUSTED_PROXY_ADDRESSES'] = previous;
    }
    await seedOtherTestCustomer(h.em().fork());
    port = h.container.resolve<CommunicationConsentPort>('communicationConsentPort');
    h.container.resolve<CommunicationConsentPurposeRegistryPort>('communicationConsentPurposeRegistry').register({
      code: PURPOSE,
      contributorModuleId: CONTRIBUTOR,
      resolveText,
      labelMessage: { scope: CONTRIBUTOR, key: 'module.name' },
    });
    channelId = (await sql<{ id: string }>(`select id from sales_channels limit 1`))[0]?.id ?? randomUUID();
  }, 120_000);

  afterEach(async () => {
    await sql(`delete from customer_communication_consents`);
    await sql(`delete from audit_log_entries where action like 'communication_consent.%'`);
    resolveText.mockClear();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('the signed-in customer', () => {
    it('is asked for: both routes answer 401 without a session', async () => {
      expect((await list({})).statusCode).toBe(401);
      expect((await remove(PURPOSE, {})).statusCode).toBe(401);
    });

    it('sees only their own active consents, with the stored text', async () => {
      await grant();
      const res = await list();
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const mine = consentsOf(res);
      expect(mine.offered).toBe(true);
      expect(mine.consents).toEqual([
        { purposeCode: PURPOSE, label: 'Newsletter', grantedAt: expect.any(String) as string, source: 'account', text: TEXT },
      ]);
      expect(consentsOf(await list(OTHER)).consents).toEqual([]);
    });

    it('withdraws their own, once; a code with nothing active answers the same', async () => {
      await grant();
      await grant(OTHER_TEST_CUSTOMER_ID);
      expect((await remove()).statusCode).toBe(204);
      expect(await rowsOf()).toMatchObject([{ withdrawal_source: 'account' }]);
      expect((await rowsOf(OTHER_TEST_CUSTOMER_ID))[0]?.withdrawn_at).toBeNull();
      expect(await auditCount()).toBe(3);
      expect((await remove()).statusCode).toBe(204);
      expect((await remove('no-such-purpose')).statusCode).toBe(204);
      expect(await auditCount()).toBe(3);
      expect(consentsOf(await list()).consents).toEqual([]);
    });
  });

  it('two grants at once make one consent', async () => {
    const states = await Promise.all([grant(), grant(), grant()]);
    expect(await rowsOf()).toHaveLength(1);
    expect(new Set(states.map((state) => state.grantedAt?.getTime())).size).toBe(1);
    expect(await auditCount()).toBe(1);
  });

  it('is not given for a customer by an administrator signed in as them, who may still withdraw it', async () => {
    const onBehalf = <T>(work: () => Promise<T>): Promise<T> =>
      runWithTenantContext(
        resolveTenantContext({
          kind: 'customer',
          customerAccountId: TEST_CUSTOMER_ID,
          organizationId: TEST_ORGANIZATION_ID,
          impersonatorAdminUserId: randomUUID(),
        }),
        work,
      );
    const input = {
      customerAccountId: TEST_CUSTOMER_ID,
      purposeCode: PURPOSE,
      source: 'account' as const,
      language: 'en-US',
      salesChannelId: channelId,
      textHash: TEXT_HASH,
    };
    await expect(onBehalf(() => port.grant(input))).rejects.toMatchObject({
      statusCode: 403,
      code: 'COMMUNICATION_CONSENT_ON_BEHALF_REFUSED',
    });
    expect(await rowsOf()).toEqual([]);
    await grant();
    await onBehalf(() => port.withdraw(TEST_CUSTOMER_ID, PURPOSE, 'account'));
    expect((await rowsOf())[0]?.withdrawal_source).toBe('account');
  });

  describe('while the module that declared the purpose is off', () => {
    it('the consent is listed with its text and no label, and both ways to withdraw work', async () => {
      await grant();
      await grant(OTHER_TEST_CUSTOMER_ID);
      const token = await tokenOf(OTHER_TEST_CUSTOMER_ID);
      resolveText.mockClear();
      await withModuleOff(CONTRIBUTOR, 'deactivated', async () => {
        const mine = consentsOf(await list());
        expect(mine.consents).toMatchObject([{ purposeCode: PURPOSE, label: null, text: TEXT }]);
        // Another installed module asks for a consent of its own, so the page is offered until that one is off too.
        await withModuleOff('product_reviews', 'deactivated', async () => {
          expect(consentsOf(await list()).offered).toBe(false);
        });
        expect((await remove()).statusCode).toBe(204);
        expect((await post(WITHDRAW, { token })).statusCode).toBe(204);
      });
      expect((await rowsOf())[0]?.withdrawal_source).toBe('account');
      expect((await rowsOf(OTHER_TEST_CUSTOMER_ID))[0]?.withdrawal_source).toBe('email_link');
      expect(resolveText).not.toHaveBeenCalled();
    });
  });

  describe('the link of an e-mail', () => {
    it('withdraws the consent it was sent for, and answers the same again without writing', async () => {
      await grant();
      const token = await tokenOf();
      expect(await tokenOf()).toBe(token);
      const first = await post(WITHDRAW, { token });
      expect(first.statusCode, first.body).toBe(204);
      expect(first.headers['cache-control']).toBe('private, no-store');
      const [row] = await rowsOf();
      expect(row?.withdrawal_source).toBe('email_link');
      expect((await post(WITHDRAW, { token })).statusCode).toBe(204);
      expect((await rowsOf())[0]?.withdrawn_at).toEqual(row?.withdrawn_at);
      expect(await auditCount()).toBe(2);
    });

    it('works whoever is signed in: another customer’s session changes nothing', async () => {
      await grant();
      const token = await tokenOf();
      expect((await post(CHECK, { token }, OTHER)).statusCode).toBe(204);
      expect((await post(WITHDRAW, { token }, OTHER)).statusCode).toBe(204);
      expect((await rowsOf())[0]?.withdrawal_source).toBe('email_link');
    });

    it('never touches a consent given later, and does not confirm while that one is active', async () => {
      await grant();
      const old = await tokenOf();
      await remove();
      await grant();
      const entries = await auditCount();
      for (const url of [CHECK, WITHDRAW]) {
        const res = await post(url, { token: old });
        expect(res.statusCode, url).toBe(422);
      }
      expect((await rowsOf()).filter((row) => row.withdrawn_at === null)).toHaveLength(1);
      expect(await auditCount()).toBe(entries);
    });

    it('confirms for a consent that no longer exists: a deleted row, and an anonymised account', async () => {
      const gone = h.container.resolve<{ seal(purpose: string, payload: string): string }>('cursorSeal').seal(LINK_PURPOSE, randomUUID());
      const accountId = randomUUID();
      await sql(
        `insert into customer_accounts (id, organization_id, email, first_name, last_name, password_hash, deleted_at, created_at, updated_at)
         values (?, ?, ?, 'Consent', 'Erased', 'x', null, now(), now())`,
        [accountId, TEST_ORGANIZATION_ID, `consent-${accountId}@example.test`],
      );
      await grant(accountId);
      const erased = await tokenOf(accountId);
      await sql(`update customer_accounts set deleted_at = now() where id = ?`, [accountId]);
      await inScope(() => h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort').anonymize(accountId));
      expect(await rowsOf(accountId)).toEqual([]);
      const entries = await auditCount();
      for (const token of [gone, erased]) {
        expect((await post(CHECK, { token })).statusCode).toBe(204);
        expect((await post(WITHDRAW, { token })).statusCode).toBe(204);
      }
      expect(await auditCount()).toBe(entries);
      await sql(`delete from customer_accounts where id = ?`, [accountId]);
    });

    it('the check answers what the withdrawal would, and writes nothing', async () => {
      await grant();
      const token = await tokenOf();
      const entries = await auditCount();
      expect((await post(CHECK, { token })).statusCode).toBe(204);
      expect((await rowsOf())[0]?.withdrawn_at).toBeNull();
      expect(await auditCount()).toBe(entries);
      expect((await h.app.inject({ method: 'GET', url: `${CHECK}?token=${token}` })).statusCode).toBe(404);
    });

    it('refuses every link that cannot be used in one way, and logs only which way', async () => {
      await grant();
      const superseded = await tokenOf();
      const [row] = await rowsOf();
      await remove();
      await grant();
      const seal = h.container.resolve<{ seal(purpose: string, payload: string): string }>('cursorSeal');
      const consentId = row?.id as string;
      const refused: ReadonlyArray<readonly [string, unknown]> = [
        ['unreadable', {}],
        ['unreadable', { token: 'a'.repeat(513) }],
        ['not_opened', { token: `${superseded.slice(0, -3)}AAA` }],
        ['not_opened', { token: seal.seal('returns.guest-tracking.v1', consentId) }],
        ['not_opened', { token: createCursorSeal('a-session-key-rotated-since-then').seal(LINK_PURPOSE, consentId) }],
        ['superseded', { token: superseded }],
      ];
      const lines: string[] = [];
      const logger = h.app.log as unknown as Record<symbol, { write(chunk: string): void }>;
      const original = logger[pinoSymbols.streamSym];
      const level = h.app.log.level;
      h.app.log.level = 'info';
      logger[pinoSymbols.streamSym] = { write: (chunk) => void lines.push(chunk) };
      const bodies = new Set<string>();
      try {
        for (const url of [CHECK, WITHDRAW]) {
          for (const [kind, payload] of refused) {
            lines.length = 0;
            const res = await post(url, payload);
            expect(res.statusCode, `${url} ${kind}`).toBe(422);
            const { error } = res.json() as { error: Record<string, unknown> };
            expect(error['code']).toBe('COMMUNICATION_CONSENT_LINK_INVALID');
            delete error['requestId'];
            bodies.add(JSON.stringify(error));
            const logged = lines.join('');
            expect(logged).toContain(`"consentLink":"${kind}"`);
            const { token } = payload as { token?: string };
            if (token !== undefined) expect(logged).not.toContain(token);
          }
        }
      } finally {
        h.app.log.level = level;
        logger[pinoSymbols.streamSym] = original as { write(chunk: string): void };
      }
      expect([...bodies]).toHaveLength(1);
    });
  });
});

describe('the withdrawal link’s limit', () => {
  it('counts each visitor behind the storefront on their own, over both routes together', async () => {
    const previous = process.env['TRUSTED_PROXY_ADDRESSES'];
    process.env['TRUSTED_PROXY_ADDRESSES'] = STOREFRONT_PEER;
    let h: BackendServerHandle;
    try {
      h = await setupBackendServer({ enableRateLimit: true });
    } finally {
      if (previous === undefined) delete process.env['TRUSTED_PROXY_ADDRESSES'];
      else process.env['TRUSTED_PROXY_ADDRESSES'] = previous;
    }
    try {
      const token = h.container.resolve<{ seal(purpose: string, payload: string): string }>('cursorSeal').seal(LINK_PURPOSE, randomUUID());
      const from = (visitor: string, url: string) =>
        h.app.inject({ method: 'POST', url, payload: { token }, remoteAddress: STOREFRONT_PEER, headers: { 'x-forwarded-for': visitor } });
      for (let i = 0; i < 60; i += 1) {
        expect((await from('198.51.100.7', i % 2 === 0 ? CHECK : WITHDRAW)).statusCode, String(i)).toBe(204);
      }
      expect((await from('198.51.100.7', CHECK)).statusCode).toBe(429);
      expect((await from('198.51.100.7', WITHDRAW)).statusCode).toBe(429);
      expect((await from('198.51.100.8', CHECK)).statusCode).toBe(204);
      expect((await from('198.51.100.8', WITHDRAW)).statusCode).toBe(204);
    } finally {
      await teardownBackendServer(h);
    }
  }, 120_000);
});
