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
  let caller = 0;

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

  /** Each request comes from an address of its own, so that only the test of the limit meets it. */
  const lookup = (body: Partial<CommunicationConsentProofLookupBody> | Row, cookies = ADMIN, remoteAddress = `10.30.20.${++caller}`) =>
    h.app.inject({ method: 'POST', url: LOOKUP, cookies, payload: { reason: 'complaint', ...body }, remoteAddress });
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
  });

  afterEach(() => {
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

  describe('the search', () => {
    it('finds by the address whatever its case, and by the exact order number; the answer never holds the address', async () => {
      await archived('find.me@example.test', { kind: 'order', id: order.id });
      await archived('someone.else@example.test');
      const byMail = await byAddress(' Find.Me@Example.test ');
      expect(byMail).toMatchObject({ truncated: false, unreadable: 0, withoutAddress: 0 });
      expect(byMail.proofs).toHaveLength(1);
      expect(byMail.proofs[0]).toMatchObject({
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
      const common = { proofIds: [proof!['id']], truncated: false, unreadable: 0 };
      expect(written.map((entry) => entry['state_after'])).toEqual([
        { reason: 'authority_request', searchedBy: 'address', ...common },
        { reason: 'legal_claim', searchedBy: 'order', orderIds: [order.id], ...common },
      ]);
      expect(written[0]!['actor_admin_user_id']).toBe(ADMIN_COOKIES['stub-admin-session']!.adminUserId);
      const text = JSON.stringify(written);
      expect(text).not.toContain('audited@example.test');
      expect(text).not.toContain(order.businessId);
    });

    it('is never cached, and asks for a session, the permission, an address and a known reason', async () => {
      const query = { by: 'address', address: 'a@example.test' };
      expect((await lookup(query)).headers['cache-control']).toBe('private, no-store');
      expect((await lookup(query, {} as typeof ADMIN)).statusCode).toBe(401);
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

    it('is answered at most ten times a minute to one client', async () => {
      const once = () => lookup({ by: 'address', address: 'a@example.test' }, ADMIN, '10.30.21.1');
      for (let i = 0; i < 10; i += 1) expect((await once()).statusCode).toBe(200);
      expect((await once()).statusCode).toBe(429);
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
