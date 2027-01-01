import { randomBytes, randomUUID } from 'node:crypto';
import {
  COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS,
  adminCustomerCommunicationConsentsResponseSchema,
  myCommunicationConsentsResponseSchema,
  type CommunicationConsentPort,
  type CommunicationConsentPurposeRegistryPort,
  type CustomerAccountCommandPort,
} from '@endora-commerce/contracts';
import { createCursorSeal, resolveTenantContext } from '@endora-commerce/platform/composition';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { symbols as pinoSymbols } from 'pino';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { CONSENT_SENDER_SETTINGS, TEST_CONSENT_SENDER, clearConsentSender, setConsentSender } from '../../helpers/consent-sender.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import {
  ADMIN_COOKIES,
  OTHER_TEST_CUSTOMER_ID,
  OTHER_TEST_ORGANIZATION_ID,
  TEST_CUSTOMER_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/contracts/communication-consents.md` §3 (T114, T122): the customer's own
 * list and withdrawal, and the anonymous withdrawal link, over the composed server and Postgres. The
 * purpose belongs to a module this suite can switch off; the register names no module.
 */
const PURPOSE = 'newsletter.contract_probe';
const CONTRIBUTOR = 'newsletter';
const wordingOf = (senderName: string) => `SENTINEL consent wording of ${senderName}`;
const TEXT = wordingOf(TEST_CONSENT_SENDER.name);
const ADMIN = { b2b_session: 'stub-admin-session' };
const LINK_PURPOSE = 'customer_accounts.consent-withdrawal.v1';
const LIST = '/api/v1/me/communication-consents';
const WITHDRAW = '/api/v1/communication-consents/withdraw';
const CHECK = `${WITHDRAW}/check`;
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const OTHER = { b2b_session: 'stub-customer-session-other-org' };
/** The storefront server, as the trusted-proxy configuration names it. */
const STOREFRONT_PEER = '10.215.0.1';
const KEY = 'SETTINGS_SECRET_ENCRYPTION_KEY';

interface ConsentRow extends Record<string, unknown> {
  id: string;
  withdrawn_at: Date | string | null;
  withdrawal_source: string | null;
}

describe('the communication-consent register over HTTP', () => {
  let h: BackendServerHandle;
  let port: CommunicationConsentPort;
  let channelId: string;
  let otherChannelId: string;
  let channelCode: string;
  let otherChannelCode: string;
  const resolveText = vi.fn(async ({ senderName }: { senderName: string }) => wordingOf(senderName));

  const sql = async <T extends Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    withSystemScope('consent contract test: read rows', async () => (await h.em().getConnection().execute(query, params)) as T[]);
  const rowsOf = (accountId = TEST_CUSTOMER_ID) =>
    sql<ConsentRow>(`select * from customer_communication_consents where customer_account_id = ? order by created_at, id`, [accountId]);
  const auditCount = async () =>
    (await sql(`select 1 from audit_log_entries where action like 'communication_consent.%'`)).length;
  const inScope = <T>(work: () => Promise<T>) => withSystemScope('consent contract test', work);
  const keyOf = (customerAccountId = TEST_CUSTOMER_ID, salesChannelId = channelId) => ({ customerAccountId, purposeCode: PURPOSE, salesChannelId });
  const shownHash = async (customerAccountId: string, salesChannelId: string) =>
    (await port.state(customerAccountId, PURPOSE, { language: 'en-US', salesChannelId })).wording!.textHash;
  const grant = (customerAccountId = TEST_CUSTOMER_ID, salesChannelId = channelId) =>
    inScope(async () =>
      port.grant({
        ...keyOf(customerAccountId, salesChannelId),
        source: 'account',
        language: 'en-US',
        textHash: await shownHash(customerAccountId, salesChannelId),
      }),
    );
  const tokenOf = async (customerAccountId = TEST_CUSTOMER_ID, salesChannelId = channelId): Promise<string> => {
    const link = await inScope(() => port.withdrawalToken(keyOf(customerAccountId, salesChannelId)));
    if (!link) throw new Error('no active consent');
    return link.token;
  };
  const list = (cookies: Record<string, string> = CUSTOMER) => h.app.inject({ method: 'GET', url: LIST, cookies });
  const remove = (consentId: string, cookies: Record<string, string> = CUSTOMER) =>
    h.app.inject({ method: 'DELETE', url: `${LIST}/${consentId}`, cookies });
  const removeActive = async () => remove((await rowsOf()).find((row) => row.withdrawn_at === null)!.id);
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
    const [first, second] = await sql<{ id: string; code: string }>(`select id, code from sales_channels order by code limit 2`);
    [channelId, channelCode] = [first!.id, first!.code];
    [otherChannelId, otherChannelCode] = [second!.id, second!.code];
  }, 120_000);

  beforeEach(async () => {
    await setConsentSender(h, [channelCode, otherChannelCode]);
  });

  afterEach(async () => {
    await clearConsentSender(h, [channelCode, otherChannelCode]);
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
      expect((await remove(randomUUID(), {})).statusCode).toBe(401);
    });

    it('sees only their own active consents, with the stored text', async () => {
      await grant();
      const res = await list();
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const mine = consentsOf(res);
      expect(mine.offered).toBe(true);
      expect(mine.consents).toEqual([
        { id: (await rowsOf())[0]!.id, shopName: expect.any(String) as string, purposeCode: PURPOSE, label: 'Newsletter', grantedAt: expect.any(String) as string, source: 'account', text: TEXT },
      ]);
      expect(consentsOf(await list(OTHER)).consents).toEqual([]);
    });

    /** Issue #3755 — the account page says how the proof of the consents is kept after a deletion. */
    describe('is told how the proof of the consents is kept', () => {
      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it('for the archive’s period, with the address under a key', async () => {
        vi.stubEnv(KEY, randomBytes(32).toString('base64'));
        expect(consentsOf(await list()).proofKeeping).toEqual({ years: COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS, addressKept: true });
      });

      it('without the address when no key is configured, or the one configured cannot be used', async () => {
        vi.stubEnv(KEY, '');
        expect(consentsOf(await list()).proofKeeping).toEqual({ years: COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS, addressKept: false });
        vi.stubEnv(KEY, 'not-a-key');
        const res = await list();
        expect(res.statusCode, res.body).toBe(200);
        expect(consentsOf(res).proofKeeping).toEqual({ years: COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS, addressKept: false });
      });
    });

    it('withdraws their own, once; another customer’s id is not found, and neither is an unknown one', async () => {
      await grant();
      await grant(OTHER_TEST_CUSTOMER_ID);
      const [mine] = await rowsOf();
      const [theirs] = await rowsOf(OTHER_TEST_CUSTOMER_ID);
      expect((await remove(mine!.id)).statusCode).toBe(204);
      expect(await rowsOf()).toMatchObject([{ withdrawal_source: 'account' }]);
      expect(await auditCount()).toBe(3);
      expect((await remove(mine!.id)).statusCode).toBe(204);
      const refusals = new Set<string>();
      for (const id of [theirs!.id, randomUUID(), 'no-such-consent']) {
        const res = await remove(id);
        expect(res.statusCode, id).toBe(404);
        const { error } = res.json() as { error: Record<string, unknown> };
        delete error['requestId'];
        refusals.add(JSON.stringify(error));
      }
      expect(refusals.size).toBe(1);
      expect((await rowsOf(OTHER_TEST_CUSTOMER_ID))[0]?.withdrawn_at).toBeNull();
      expect(await auditCount()).toBe(3);
      expect(consentsOf(await list()).consents).toEqual([]);
    });
  });

  describe('one consent per sales channel, given to a named sender', () => {
    const activeOn = async (salesChannelId: string) =>
      (await inScope(() => port.activeAmong([TEST_CUSTOMER_ID], PURPOSE, salesChannelId))).size;

    it('holds on its own channel, and its link ends that one alone', async () => {
      await grant();
      expect(await activeOn(channelId)).toBe(1);
      expect(await activeOn(otherChannelId)).toBe(0);
      await grant(TEST_CUSTOMER_ID, otherChannelId);
      const mine = consentsOf(await list()).consents;
      expect(new Set(mine.map(({ id }) => id)).size).toBe(2);
      expect(new Set(mine.map(({ shopName }) => shopName)).size).toBe(2);
      expect((await post(WITHDRAW, { token: await tokenOf() })).statusCode).toBe(204);
      expect(await activeOn(channelId)).toBe(0);
      expect(await activeOn(otherChannelId)).toBe(1);
    });

    it('stores everything that was shown: the text, the notice, the sender and the privacy policy', async () => {
      await grant();
      expect(await rowsOf()).toMatchObject([
        {
          text: TEXT,
          sender_name: TEST_CONSENT_SENDER.name,
          notice: expect.stringContaining(TEST_CONSENT_SENDER.name) as string,
          privacy_policy_url: TEST_CONSENT_SENDER.privacyPolicyUrl,
          last_email_at: null,
        },
      ]);
    });

    it('dates the last e-mail on the consent it went out under, though that one has ended since', async () => {
      await grant();
      const { consentId } = (await inScope(() => port.withdrawalToken(keyOf())))!;
      // While the mail is on its way the customer withdraws, and agrees again.
      expect((await remove(consentId)).statusCode).toBe(204);
      await grant();
      await inScope(() => port.emailSent(consentId));
      const rows = await rowsOf();
      expect(rows.find(({ id }) => id === consentId)!['last_email_at']).not.toBeNull();
      expect(rows.find(({ id }) => id !== consentId)!['last_email_at']).toBeNull();
    });

    it('a grant that meets a withdrawal leaves the withdrawal as it was made', async () => {
      await grant();
      const [former] = await rowsOf();
      await setConsentSender(h, [channelCode], { name: 'Renamed Ltd.' });
      const textHash = await inScope(() => shownHash(TEST_CUSTOMER_ID, channelId));
      let granting: Promise<unknown> | undefined;
      await inScope(() =>
        h.em().fork().transactional(async (em) => {
          await em.execute(`update customer_communication_consents set withdrawn_at = now(), withdrawal_source = 'email_link' where id = ?`, [former!.id]);
          granting = inScope(() => port.grant({ ...keyOf(), source: 'account', language: 'en-US', textHash }));
          granting.catch(() => undefined);
          // Until the grant waits for this row.
          await vi.waitFor(
            async () => {
              const waiting = await sql(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
              expect(waiting).not.toHaveLength(0);
            },
            { timeout: 10_000, interval: 50 },
          );
        }),
      );
      await granting;
      expect(await rowsOf()).toMatchObject([
        { id: former!.id, withdrawal_source: 'email_link' },
        { withdrawn_at: null, sender_name: 'Renamed Ltd.' },
      ]);
    });

    it('a consent from before senders were named never counts, and is still withdrawn', async () => {
      await grant();
      const [old] = await rowsOf();
      await sql(`update customer_communication_consents set sender_name = '', notice = '', privacy_policy_url = '' where id = ?`, [old!.id]);
      const counts = async () => [
        await activeOn(channelId),
        await inScope(() => port.withdrawalToken(keyOf())),
        (await inScope(() => port.state(TEST_CUSTOMER_ID, PURPOSE, { language: 'en-US', salesChannelId: channelId }))).active,
      ];
      expect(await counts()).toEqual([0, null, false]);
      await setConsentSender(h, [channelCode], { name: '' });
      expect(await counts()).toEqual([0, null, false]);
      expect(consentsOf(await list()).consents.map(({ id }) => id)).toEqual([old!.id]);
      expect((await remove(old!.id)).statusCode).toBe(204);
    });

    it.each(['name', 'privacyPolicyUrl'] as const)('is not offered on a channel whose %s is empty', async (missing) => {
      await grant();
      await setConsentSender(h, [channelCode], { [missing]: '' });
      expect(await inScope(() => port.offeredOn(channelId))).toBe(false);
      expect(await inScope(() => port.offeredOn(otherChannelId))).toBe(true);
      expect(await activeOn(channelId)).toBe(0);
      expect((await inScope(() => port.state(TEST_CUSTOMER_ID, PURPOSE, { language: 'en-US', salesChannelId: channelId }))).wording).toBeNull();
      expect(consentsOf(await list()).consents).toHaveLength(1);
    });

    it('a changed legal name writes nothing and stops the consent; the name put back brings it back', async () => {
      await grant();
      const before = await rowsOf();
      await setConsentSender(h, [channelCode], { name: 'Renamed Ltd.' });
      expect(await activeOn(channelId)).toBe(0);
      expect(await rowsOf()).toEqual(before);
      await setConsentSender(h, [channelCode]);
      expect(await activeOn(channelId)).toBe(1);
      await setConsentSender(h, [channelCode], { name: 'Renamed Ltd.' });
      await grant();
      expect(await rowsOf()).toMatchObject([
        { id: before[0]!.id, withdrawal_source: 'sender_changed', text: TEXT },
        { withdrawal_source: null, sender_name: 'Renamed Ltd.' },
      ]);
    });

    it.each([
      [CONSENT_SENDER_SETTINGS.privacyPolicyUrl, 'example.test/privacy'],
      [CONSENT_SENDER_SETTINGS.privacyPolicyUrl, 'javascript:alert(1)'],
      [CONSENT_SENDER_SETTINGS.name, 'a'.repeat(201)],
      [CONSENT_SENDER_SETTINGS.name, 'Two\nlines'],
    ])('refuses %s = %j', async (code, value) => {
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/settings/${code}/value`,
        cookies: ADMIN,
        payload: { scope: 'subset', salesChannelCodes: [channelCode], value },
      });
      expect([400, 422], res.body).toContain(res.statusCode);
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
      textHash: await inScope(() => shownHash(TEST_CUSTOMER_ID, channelId)),
    };
    await expect(onBehalf(() => port.grant(input))).rejects.toMatchObject({
      statusCode: 403,
      code: 'COMMUNICATION_CONSENT_ON_BEHALF_REFUSED',
    });
    expect(await rowsOf()).toEqual([]);
    await grant();
    await onBehalf(() => port.withdraw(keyOf(), 'account'));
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
        expect((await removeActive()).statusCode).toBe(204);
        expect((await post(WITHDRAW, { token })).statusCode).toBe(204);
      });
      expect((await rowsOf())[0]?.withdrawal_source).toBe('account');
      expect((await rowsOf(OTHER_TEST_CUSTOMER_ID))[0]?.withdrawal_source).toBe('email_link');
      expect(resolveText).not.toHaveBeenCalled();
    });
  });

  describe('an administrator reading the customer’s record (issue #2986)', () => {
    const REP_COOKIE = `stub-consent-rep-${randomUUID()}`;
    const OTHER_REP_ID = randomUUID();
    const read = (customerId = TEST_CUSTOMER_ID, cookies: Record<string, string> = ADMIN) =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${customerId}/communication-consents`, cookies });
    const recordsOf = (res: { json(): unknown }) => adminCustomerCommunicationConsentsResponseSchema.parse(res.json()).data;

    beforeAll(async () => {
      await inScope(async () => {
        const em = h.em().fork();
        const role =
          (await em.findOne(AdminRole, { code: 'sales_representative' })) ??
          em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: [] });
        role.permissions = [...new Set([...role.permissions, 'customers:read'])];
        await em.persist(role).flush();
        const rep = em.create(AdminUser, {
          email: `consent-rep-${randomUUID()}@example.test`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: role.id,
          firstName: 'Consent',
          lastName: 'Rep',
        });
        await em.persist(rep).flush();
        // An organization nobody is assigned to is in every representative's reach.
        await em
          .persist([
            em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id }),
            em.create(OrganizationSalesRepAssignment, { organizationId: OTHER_TEST_ORGANIZATION_ID, adminUserId: OTHER_REP_ID }),
          ])
          .flush();
        ADMIN_COOKIES[REP_COOKIE] = { adminUserId: rep.id };
      });
    });

    afterAll(async () => {
      const rep = ADMIN_COOKIES[REP_COOKIE]?.adminUserId;
      delete ADMIN_COOKIES[REP_COOKIE];
      await sql(`delete from organization_sales_rep_assignments where admin_user_id in (?, ?)`, [rep, OTHER_REP_ID]);
    });

    it('sees every consent with all that was shown, the withdrawn one too, and nobody else’s', async () => {
      await grant();
      await removeActive();
      await grant();
      await grant(OTHER_TEST_CUSTOMER_ID);
      const res = await read();
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const records = recordsOf(res);
      expect(records.map(({ withdrawalSource }) => withdrawalSource)).toEqual([null, 'account']);
      for (const record of records) {
        expect(record).toMatchObject({
          purposeCode: PURPOSE,
          label: 'Newsletter',
          source: 'account',
          salesChannelId: channelId,
          shopName: expect.any(String) as string,
          language: 'en-US',
          text: TEXT,
          notice: expect.stringContaining(TEST_CONSENT_SENDER.name) as string,
          senderName: TEST_CONSENT_SENDER.name,
          privacyPolicyUrl: TEST_CONSENT_SENDER.privacyPolicyUrl,
          lastEmailAt: null,
        });
      }
    });

    it('is told how their proof is kept after a deletion, with the address only under a key (issue #3755)', async () => {
      vi.stubEnv(KEY, randomBytes(32).toString('base64'));
      try {
        const kept = adminCustomerCommunicationConsentsResponseSchema.parse((await read()).json()).proofKeeping;
        expect(kept).toEqual({ years: COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS, addressKept: true });
        vi.stubEnv(KEY, '');
        const unkept = adminCustomerCommunicationConsentsResponseSchema.parse((await read()).json()).proofKeeping;
        expect(unkept).toEqual({ years: COMMUNICATION_CONSENT_PROOF_RETENTION_YEARS, addressKept: false });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('sees the stored text without a label while the module that asked is off', async () => {
      await grant();
      await withModuleOff(CONTRIBUTOR, 'deactivated', async () => {
        expect(recordsOf(await read())).toMatchObject([{ purposeCode: PURPOSE, label: null, text: TEXT }]);
      });
    });

    it('limited to some organizations, sees their customers’ consents and is told no other customer exists', async () => {
      await grant();
      await grant(OTHER_TEST_CUSTOMER_ID);
      const cookies = { b2b_admin_session: REP_COOKIE };
      const own = await read(TEST_CUSTOMER_ID, cookies);
      expect(own.statusCode, own.body).toBe(200);
      expect(recordsOf(own)).toHaveLength(1);
      const other = await read(OTHER_TEST_CUSTOMER_ID, cookies);
      const none = await read(randomUUID(), cookies);
      const codeOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;
      expect([other.statusCode, codeOf(other)]).toEqual([404, 'CUSTOMER_NOT_FOUND']);
      expect([none.statusCode, codeOf(none)]).toEqual([404, 'CUSTOMER_NOT_FOUND']);
    });

    it('is refused without a session, and as the customer', async () => {
      expect((await read(TEST_CUSTOMER_ID, {})).statusCode).toBe(401);
      expect([401, 403]).toContain((await read(TEST_CUSTOMER_ID, CUSTOMER)).statusCode);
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
      await removeActive();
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
      await removeActive();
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

describe('the withdrawal link’s limits', () => {
  it('counts each visitor behind the storefront on their own; the check and the withdrawal each have their own bucket', async () => {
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
        expect((await from('198.51.100.7', CHECK)).statusCode, String(i)).toBe(204);
      }
      expect((await from('198.51.100.7', CHECK)).statusCode).toBe(429);
      expect((await from('198.51.100.8', CHECK)).statusCode).toBe(204);
      // Issue #3029 — a mail program's one-click POSTs reach the withdrawal from its provider's few servers,
      // so the same visitor is far from its limit there after the check's is spent.
      for (let i = 0; i < 120; i += 1) {
        expect((await from('198.51.100.7', WITHDRAW)).statusCode, String(i)).toBe(204);
      }
    } finally {
      await teardownBackendServer(h);
    }
  }, 120_000);
});
