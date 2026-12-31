import { randomBytes, randomUUID } from 'node:crypto';
import {
  communicationConsentProofLookupResponseSchema,
  type CommunicationConsentPort,
  type CommunicationConsentProofLookupBody,
  type CommunicationConsentPurposeRegistryPort,
  type CustomerAccountCommandPort,
  type ModuleCliCommandContext,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearConsentSender, setConsentSender, TEST_CONSENT_SENDER } from '../../helpers/consent-sender.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  AdminRole,
  AdminUser,
  CustomerAccount,
  Order,
  OrganizationSalesRepAssignment,
} from '../../helpers/package-entities.js';
import { seedShippedOrder } from '../../helpers/seed-commerce.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { reencryptSecrets } from '../../../../packages/modules/settings/src/backend/cli/reencrypt-secrets.js';
import type { ConsentProofArchivePort } from '../../../../packages/modules/customer_accounts/src/ports/index.js';

/**
 * The proof archive (issue #3020, `specs/215-product-reviews/contracts/consent-proofs.md`) over the composed
 * server and Postgres: from a consent, through the anonymisation of its account, to the search, the change of
 * the encryption key and the deletion after six years.
 */
const PURPOSE = 'newsletter.proof_probe';
const CONTRIBUTOR = 'newsletter';
/** A text that does not name the sender is not offered. */
const TEXT = `SENTINEL text agreed to, e-mails from ${TEST_CONSENT_SENDER.name}`;
const LOOKUP = '/api/v1/admin/communication-consent-proofs/lookup';
const OPTIONS = '/api/v1/admin/communication-consent-proofs/search-options';
const ADMIN = { b2b_session: 'stub-admin-session' };
const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };
const KEY = 'SETTINGS_SECRET_ENCRYPTION_KEY';
const PREVIOUS = 'SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS';

type Row = Record<string, unknown>;

describe('the proofs of an anonymised customer’s consents', () => {
  let h: BackendServerHandle;
  let consents: CommunicationConsentPort;
  let accounts: CustomerAccountCommandPort;
  let channelId: string;
  let channelCode: string;
  let order: { id: string; businessId: string };
  let searcher: Awaited<ReturnType<typeof newSearcher>>;

  const inScope = <T>(work: () => Promise<T>) => withSystemScope('consent proof contract test', work);
  const sql = async <T extends Row = Row>(query: string, params: unknown[] = []): Promise<T[]> =>
    inScope(async () => (await h.em().getConnection().execute(query, params)) as T[]);
  const proofs = () => sql(`select * from customer_communication_consent_proofs order by ended_at, id`);
  const entries = (action: string) => sql(`select * from audit_log_entries where action = ? order by acted_at, id`, [action]);

  async function customer(email: string): Promise<string> {
    return inScope(async () => {
      const em = h.em().fork();
      const row = em.create(CustomerAccount, {
        organizationId: TEST_ORGANIZATION_ID,
        email,
        passwordHash: 'x'.repeat(60),
        firstName: 'Ada',
        lastName: 'Lovelace',
      } as never);
      await em.persist(row).flush();
      return row.id;
    });
  }
  const keyOf = (customerAccountId: string) => ({ customerAccountId, purposeCode: PURPOSE, salesChannelId: channelId });
  const grant = (customerAccountId: string, provenance?: { kind: string; id: string }) =>
    inScope(async () => {
      const { wording } = await consents.state(customerAccountId, PURPOSE, { language: 'en-US', salesChannelId: channelId });
      return consents.grant({
        ...keyOf(customerAccountId),
        source: 'checkout',
        language: 'en-US',
        textHash: wording!.textHash,
        ...(provenance ? { provenance } : {}),
      });
    });
  const linkOf = async (customerAccountId: string) =>
    (await inScope(() => consents.withdrawalToken(keyOf(customerAccountId))))?.token ?? null;
  /** An earlier name in the account's history (issue #3627), which the anonymisation deletes. */
  const rememberName = (id: string) =>
    sql(`insert into customer_account_value_changes (customer_account_id, before, after) values (?, '{"firstName":"Augusta"}', '{"firstName":"Ada"}')`, [id]);
  const rememberedNames = (id: string) =>
    sql(`select before->>'firstName' as name from customer_account_value_changes where customer_account_id = ?`, [id]);
  /** As the retention sweep does it, long after the customer was deleted. */
  const anonymize = async (id: string) => {
    await sql(`update customer_accounts set deleted_at = now() where id = ?`, [id]);
    return inScope(() => accounts.anonymize(id));
  };
  /** A customer who agreed, and whose account is anonymised. */
  async function archived(email: string, provenance?: { kind: string; id: string }): Promise<string> {
    const id = await customer(email);
    await grant(id, provenance);
    await anonymize(id);
    return id;
  }

  /** An administrator with full access of the test's own, so that only the test of the limit meets it. */
  async function newSearcher(): Promise<{ id: string; cookies: { b2b_session: string } }> {
    const cookie = `stub-proof-searcher-${randomUUID()}`;
    const id = await inScope(async () => {
      const em = h.em().fork();
      const role =
        (await em.findOne(AdminRole, { code: 'consent_proof_searcher' })) ??
        em.create(AdminRole, { code: 'consent_proof_searcher', name: 'Consent proof searcher', permissions: ['*'] });
      // The user names the role by its id, so the role has to be there first.
      await em.persist(role).flush();
      const admin = em.create(AdminUser, {
        email: `${cookie}@example.test`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: 'Proof',
        lastName: 'Searcher',
      });
      await em.persist(admin).flush();
      return admin.id;
    });
    ADMIN_COOKIES[cookie] = { adminUserId: id };
    return { id, cookies: { b2b_session: cookie } };
  }

  const lookup = (body: Partial<CommunicationConsentProofLookupBody> | Row, cookies: Row = searcher.cookies, remoteAddress = '10.30.20.1') =>
    h.app.inject({ method: 'POST', url: LOOKUP, cookies: cookies as Record<string, string>, payload: { reason: 'complaint', ...body }, remoteAddress });
  const found = async (body: Row) => {
    const res = await lookup(body);
    expect(res.statusCode, res.body).toBe(200);
    return communicationConsentProofLookupResponseSchema.parse(res.json()).data;
  };
  const byAddress = (address: string) => found({ by: 'address', address });
  const codeOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;

  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
    consents = h.container.resolve<CommunicationConsentPort>('communicationConsentPort');
    accounts = h.container.resolve<CustomerAccountCommandPort>('customerAccountCommandPort');
    h.container.resolve<CommunicationConsentPurposeRegistryPort>('communicationConsentPurposeRegistry').register({
      code: PURPOSE,
      contributorModuleId: CONTRIBUTOR,
      resolveText: async () => TEXT,
      labelMessage: { scope: CONTRIBUTOR, key: 'module.name' },
    });
    const [channel] = await sql<{ id: string; code: string }>(`select id, code from sales_channels order by code limit 1`);
    [channelId, channelCode] = [channel!.id, channel!.code];
    await setConsentSender(h, [channelCode]);
    order = await inScope(async () => {
      const em = h.em().fork();
      await seedShippedOrder(em);
      const seeded = await em.findOneOrFail(Order, { placedByCustomerAccountId: TEST_CUSTOMER_ID, status: 'shipment_sent' }, { filters: false });
      return { id: seeded.id, businessId: seeded.businessId };
    });
  }, 120_000);

  beforeEach(async () => {
    await sql(`delete from customer_communication_consent_proofs`);
    await sql(`delete from audit_log_entries where action like 'communication_consent%' or action = 'customer_account.anonymized'`);
    searcher = await newSearcher();
  });

  afterEach(() => {
    delete ADMIN_COOKIES[searcher.cookies.b2b_session];
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await sql(`delete from customer_communication_consent_proofs`);
    await clearConsentSender(h, [channelCode]);
    await teardownBackendServer(h);
  });

  describe('the anonymisation', () => {
    it('keeps each consent with all that was shown, and nothing that says whose it was but the encrypted address', async () => {
      const id = await customer('Archive.Me@example.test');
      await grant(id, { kind: 'order', id: order.id });
      const token = (await linkOf(id))!;
      const post = (url: string) => h.app.inject({ method: 'POST', url, payload: { token } });
      expect((await post('/api/v1/communication-consents/withdraw')).statusCode).toBe(204);
      await grant(id);
      const register = await sql(`select * from customer_communication_consents where customer_account_id = ? order by created_at`, [id]);
      const activeLink = (await linkOf(id))!;
      await rememberName(id);
      await anonymize(id);

      // The values of the account's history go in the same write that archives the consents.
      expect(await rememberedNames(id)).toEqual([]);

      expect(await sql(`select 1 from customer_communication_consents where customer_account_id = ?`, [id])).toEqual([]);
      const [{ anonymized_at: anonymizedAt }] = (await sql(`select anonymized_at from customer_accounts where id = ?`, [id])) as [Row];
      const kept = await proofs();
      expect(kept).toHaveLength(2);
      for (const [index, proof] of kept.entries()) {
        const consent = register[index]!;
        for (const column of ['id', 'purpose_code', 'sales_channel_id', 'granted_at', 'source', 'language', 'sender_name', 'text', 'notice', 'privacy_policy_url', 'provenance_kind', 'provenance_id', 'last_email_at']) {
          expect(proof[column], column).toEqual(consent[column]);
        }
        expect(proof['archived_at']).toEqual(anonymizedAt);
      }
      expect(kept.map((proof) => proof['ending'])).toEqual(['email_link', 'anonymized']);
      expect(kept[0]!['ended_at']).toEqual(register[0]!['withdrawn_at']);
      expect(kept[1]!['ended_at']).toEqual(anonymizedAt);
      expect(kept[1]).toMatchObject({ text: TEXT, sender_name: TEST_CONSENT_SENDER.name });

      const entry = (await entries('customer_account.anonymized'))[0]!;
      expect(entry['state_before']).toMatchObject({ communicationConsentCount: 2, consentProofAddress: 'encrypted' });
      const written = JSON.stringify([kept, entry]).toLowerCase();
      expect(written).not.toContain('archive.me');
      expect(JSON.stringify(kept)).not.toContain(id);

      // Nothing can send from a proof, and no link can change it.
      expect((await inScope(() => consents.activeAmong([id], PURPOSE, channelId))).size).toBe(0);
      expect(await linkOf(id)).toBeNull();
      for (const link of [token, activeLink]) {
        for (const path of ['withdraw', 'withdraw/check']) {
          const res = await h.app.inject({ method: 'POST', url: `/api/v1/communication-consents/${path}`, payload: { token: link } });
          expect(res.statusCode).toBe(204);
        }
      }
      expect(await proofs()).toEqual(kept);
    });

    it('rolls back whole: a proof that cannot be stored leaves the account, its history and its consent as they were', async () => {
      const id = await customer('rollback@example.test');
      await grant(id);
      await rememberName(id);
      // The proof's id is taken, so storing it fails after the scrub.
      await sql(
        `insert into customer_communication_consent_proofs
           (id, purpose_code, sales_channel_id, granted_at, source, language, sender_name, text, notice, privacy_policy_url, ended_at, ending, archived_at, delete_after)
         select id, purpose_code, sales_channel_id, granted_at, source, language, sender_name, text, notice, privacy_policy_url, now(), 'account', now(), now()
           from customer_communication_consents where customer_account_id = ?`,
        [id],
      );
      await expect(anonymize(id)).rejects.toThrow();
      expect(await sql(`select email, anonymized_at from customer_accounts where id = ?`, [id])).toEqual([
        { email: 'rollback@example.test', anonymized_at: null },
      ]);
      expect(await sql(`select withdrawn_at from customer_communication_consents where customer_account_id = ?`, [id])).toEqual([{ withdrawn_at: null }]);
      expect(await rememberedNames(id)).toEqual([{ name: 'Augusta' }]);
    });
  });

  it('an unusable key holds back an account with a consent, and no other', async () => {
    const without = await customer('no.consent@example.test');
    const held = await customer('has.consent@example.test');
    await grant(held);
    vi.stubEnv(KEY, 'not-a-key');
    await anonymize(without);
    await expect(anonymize(held)).rejects.toThrow(/SETTINGS_SECRET_ENCRYPTION_KEY/);
    const emails = await sql(`select email from customer_accounts where id in (?, ?) order by email`, [without, held]);
    expect(emails.map((row) => row['email'])).toEqual([`deleted+${without}@anonymized.invalid`, 'has.consent@example.test']);
  });

  describe('the search', () => {
    it('finds by the address whatever its case, and by the exact order number; the answer never holds the address', async () => {
      await archived('find.me@example.test', { kind: 'order', id: order.id });
      await archived('someone.else@example.test');
      const byMail = await byAddress(' Find.Me@Example.test ');
      expect(byMail).toMatchObject({ truncated: false, unreadable: 0, withoutAddress: 0 });
      expect(byMail.proofs).toHaveLength(1);
      expect(byMail.proofs[0]).toMatchObject({
        kind: 'account',
        consentType: null,
        textRich: null,
        confirmedAt: null,
        purposeCode: PURPOSE,
        text: TEXT,
        senderName: TEST_CONSENT_SENDER.name,
        provenanceKind: 'order',
        provenanceId: order.id,
        ending: 'anonymized',
        addressKept: true,
        shopName: expect.any(String) as string,
        label: 'Newsletter',
      });
      expect(JSON.stringify(byMail).toLowerCase()).not.toContain('find.me');
      expect((await found({ by: 'order', orderNumber: order.businessId.toLowerCase() })).proofs).toEqual(byMail.proofs);
      expect((await found({ by: 'order', orderNumber: order.businessId.slice(0, -1) })).proofs).toEqual([]);
      expect((await byAddress('nobody@example.test')).proofs).toEqual([]);
    });

    it('is recorded with its reason and what it found, and without what was typed', async () => {
      await archived('audited@example.test', { kind: 'order', id: order.id });
      const [proof] = await proofs();
      await lookup({ by: 'address', address: 'audited@example.test', reason: 'authority_request' });
      await lookup({ by: 'order', orderNumber: order.businessId, reason: 'legal_claim' });
      const written = await entries('communication_consent_proof.lookup');
      const common = { proofIds: [proof!['id']], counts: { account: 1, newsletter: 0 }, truncated: false, unreadable: 0 };
      expect(written.map((entry) => entry['state_after'])).toEqual([
        { reason: 'authority_request', searchedBy: 'address', ...common },
        { reason: 'legal_claim', searchedBy: 'order', orderIds: [order.id], ...common },
      ]);
      expect(written[0]!['actor_admin_user_id']).toBe(searcher.id);
      const text = JSON.stringify(written);
      expect(text).not.toContain('audited@example.test');
      expect(text).not.toContain(order.businessId);
    });

    it('finds a newsletter subscriber’s proof by the address beside an account’s, and never by an order (#3755)', async () => {
      await archived('both.kinds@example.test', { kind: 'order', id: order.id });
      const archive = h.container.resolve<ConsentProofArchivePort>('consentProofArchivePort');
      const newsletterProofId = randomUUID();
      const at = new Date();
      const outcome = await inScope(() =>
        h.em().fork().transactional((em) =>
          archive.archive(em, [
            {
              kind: 'newsletter',
              proofId: newsletterProofId,
              consentCode: 'marketing_email',
              consentType: 'marketing',
              text: 'SENTINEL newsletter wording',
              textRich: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SENTINEL newsletter wording' }] }] },
              grantedAt: at,
              confirmedAt: at,
              source: 'cms-block',
              language: 'pl-PL',
              salesChannelId: null,
              senderName: null,
              notice: null,
              privacyPolicyUrl: null,
              endedAt: at,
              ending: 'subscriber_deleted',
              lastEmailAt: null,
              address: 'Both.Kinds@example.test',
              // Even when handed one, a newsletter proof is never found by an order.
              reference: { kind: 'order', id: order.id },
            },
          ]),
        ),
      );
      expect(outcome).toMatchObject({ archived: 1, notArchived: 0 });
      const both = await byAddress('both.kinds@example.test');
      expect(both.proofs.map((proof) => proof.kind).sort()).toEqual(['account', 'newsletter']);
      expect(both.proofs.find((proof) => proof.kind === 'newsletter')).toMatchObject({
        id: newsletterProofId,
        purposeCode: 'marketing_email',
        consentType: 'marketing',
        confirmedAt: at.toISOString(),
        source: 'cms-block',
        senderName: null,
        notice: null,
        privacyPolicyUrl: null,
        label: null,
        addressKept: true,
      });
      expect(JSON.stringify(both).toLowerCase()).not.toContain('both.kinds');
      expect((await found({ by: 'order', orderNumber: order.businessId })).proofs.map((proof) => proof.kind)).toEqual(['account']);
      const [addressEntry, orderEntry] = await entries('communication_consent_proof.lookup');
      expect(addressEntry!['state_after']).toMatchObject({ counts: { account: 1, newsletter: 1 } });
      expect(orderEntry!['state_after']).toMatchObject({ counts: { account: 1, newsletter: 0 } });
    });

    it('is never cached, and asks for a session, the permission, an address and a known reason', async () => {
      const query = { by: 'address', address: 'a@example.test' };
      expect((await lookup(query)).headers['cache-control']).toBe('private, no-store');
      expect((await lookup(query, {})).statusCode).toBe(401);
      expect((await lookup(query, RESTRICTED)).statusCode).toBe(403);
      expect((await h.app.inject({ method: 'GET', url: OPTIONS, cookies: RESTRICTED })).statusCode).toBe(403);
      for (const wrong of [{ ...query, address: 'not an address' }, { ...query, reason: 'curiosity' }, { ...query, reason: undefined }, { by: 'order', orderNumber: ' ' }]) {
        expect((await lookup(wrong)).statusCode).toBe(400);
      }
      expect(await entries('communication_consent_proof.lookup')).toHaveLength(1);
    });

    it('is refused to an administrator who sees only some customers, whatever they are allowed', async () => {
      const cookie = `stub-proof-rep-${randomUUID()}`;
      const repId = await inScope(async () => {
        const em = h.em().fork();
        const role =
          (await em.findOne(AdminRole, { code: 'sales_representative' })) ??
          em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: [] });
        role.permissions = [...new Set([...role.permissions, 'communication_consent_proofs:read'])];
        await em.persist(role).flush();
        const rep = em.create(AdminUser, {
          email: `proof-rep-${randomUUID()}@example.test`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: role.id,
          firstName: 'Proof',
          lastName: 'Rep',
        });
        await em.persist(rep).flush();
        await em.persist(em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id })).flush();
        return rep.id;
      });
      ADMIN_COOKIES[cookie] = { adminUserId: repId };
      try {
        const res = await lookup({ by: 'address', address: 'a@example.test' }, { b2b_session: cookie });
        expect(res.statusCode, res.body).toBe(403);
        expect(codeOf(res)).toBe('COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED');
        const options = await h.app.inject({ method: 'GET', url: OPTIONS, cookies: { b2b_session: cookie } });
        expect(codeOf(options)).toBe('COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED');
        expect(await entries('communication_consent_proof.lookup')).toEqual([]);
      } finally {
        delete ADMIN_COOKIES[cookie];
        await sql(`delete from organization_sales_rep_assignments where admin_user_id = ?`, [repId]);
      }
    });

    it('is answered at most ten times a minute to one administrator, wherever they are', async () => {
      const once = (cookies: Row, from: string) => lookup({ by: 'address', address: 'a@example.test' }, cookies, from);
      for (let i = 0; i < 10; i += 1) expect((await once(searcher.cookies, `10.30.21.${i}`)).statusCode).toBe(200);
      expect((await once(searcher.cookies, '10.30.21.99')).statusCode).toBe(429);
      const other = await newSearcher();
      expect((await once(other.cookies, '10.30.21.99')).statusCode).toBe(200);
      delete ADMIN_COOKIES[other.cookies.b2b_session];
    });

    it('finds the order with exactly the number typed behind more than 500 newer ones that contain it', async () => {
      await archived('old.order@example.test', { kind: 'order', id: order.id });
      await sql(
        `insert into orders
         select (jsonb_populate_record(o, jsonb_build_object(
           'id', gen_random_uuid(), 'business_id', o.business_id || n, 'placed_at', now() + interval '1 day'))).*
         from orders o, generate_series(1000, 1500) n where o.id = ?`,
        [order.id],
      );
      try {
        expect(await found({ by: 'order', orderNumber: order.businessId })).toMatchObject({
          proofs: [{ provenanceId: order.id }],
          truncated: false,
        });
      } finally {
        await sql(`delete from orders where business_id like ? and id <> ?`, [`${order.businessId}%`, order.id]);
      }
    });

    it('says which searches it can answer, and refuses the others', async () => {
      const options = async () => (await h.app.inject({ method: 'GET', url: OPTIONS, cookies: ADMIN })).json() as { data: unknown };
      expect((await options()).data).toEqual({ byAddress: true, byOrder: true });
      await archived('keyed@example.test');
      vi.stubEnv(KEY, '');
      expect((await options()).data).toEqual({ byAddress: false, byOrder: true });
      const noKey = await lookup({ by: 'address', address: 'a@example.test' });
      expect([noKey.statusCode, codeOf(noKey)]).toEqual([422, 'COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE']);
      // An account anonymised meanwhile keeps its proof without the address.
      await archived('unkeyed@example.test', { kind: 'order', id: order.id });
      expect((await found({ by: 'order', orderNumber: order.businessId })).proofs).toMatchObject([{ addressKept: false }]);
      vi.unstubAllEnvs();
      expect(await byAddress('unkeyed@example.test')).toMatchObject({ proofs: [], withoutAddress: 1 });
      await withModuleOff('orders', 'platform-unavailable', async () => {
        expect((await options()).data).toEqual({ byAddress: true, byOrder: false });
        const noOrders = await lookup({ by: 'order', orderNumber: order.businessId });
        expect([noOrders.statusCode, codeOf(noOrders)]).toEqual([422, 'COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE']);
      });
    });
  });

  it('is found after the key is changed, before and after `settings reencrypt-secrets`; an address no key opens is counted', async () => {
    const [oldKey, newKey] = [randomBytes(32).toString('base64'), randomBytes(32).toString('base64')];
    const run = async () => {
      const out: string[] = [];
      const code = await reencryptSecrets({
        ctx: { cradle: () => h.container.cradle } as unknown as ModuleContext,
        argv: [],
        out: (line) => out.push(line),
        err: (line) => out.push(line),
      } satisfies ModuleCliCommandContext<ModuleContext>);
      return { code, text: out.join('\n') };
    };
    vi.stubEnv(KEY, oldKey);
    await archived('rotated@example.test');
    vi.stubEnv(KEY, newKey);
    expect(await byAddress('rotated@example.test')).toMatchObject({ proofs: [], unreadable: 1 });
    const lost = await run();
    expect(lost.code).toBe(1);
    expect(lost.text).toContain(`consent proof ${String((await proofs())[0]!['id'])}`);

    vi.stubEnv(PREVIOUS, oldKey);
    expect((await byAddress('rotated@example.test')).proofs).toHaveLength(1);
    const { text } = await run();
    expect(text).toMatch(/e-mail addresses of consent proofs/);
    expect(text).not.toContain('rotated@example.test');

    vi.stubEnv(PREVIOUS, '');
    expect(await byAddress('rotated@example.test')).toMatchObject({ unreadable: 0, proofs: [{ addressKept: true }] });
  });

  it('is deleted from its day on, not a moment earlier, with one audit entry each', async () => {
    await archived('due@example.test');
    await archived('kept@example.test');
    const [due, kept] = await proofs();
    const now = new Date('2033-01-01T12:00:00Z');
    await sql(`update customer_communication_consent_proofs set delete_after = ? where id = ?`, [now, due!['id']]);
    await sql(`update customer_communication_consent_proofs set delete_after = ? where id = ?`, [new Date(now.getTime() + 1), kept!['id']]);
    const service = h.container.resolve<{ hasDue(at: Date): Promise<boolean>; deleteDue(at: Date): Promise<number> }>('consentProofService');
    expect(await service.hasDue(new Date(now.getTime() - 1))).toBe(false);
    expect(await service.hasDue(now)).toBe(true);
    expect(await inScope(() => service.deleteDue(now))).toBe(1);
    expect((await proofs()).map((proof) => proof['id'])).toEqual([kept!['id']]);
    expect(await entries('communication_consent_proof.expired')).toMatchObject([
      { object_id: due!['id'], state_before: { purposeCode: PURPOSE, deleteAfter: now.toISOString() }, state_after: null },
    ]);
    expect(await inScope(() => service.deleteDue(now))).toBe(0);
  });
});
