import { randomBytes, randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommunicationConsentProofRecord } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsentProofArchivePort } from '../../../../packages/modules/customer_accounts/src/ports/index.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3755 — `consentProofArchivePort` over Postgres: the proofs another module hands over are written on
 * its own transaction, once per consent however often or concurrently it asks, and a newsletter consent is
 * kept only with its encrypted address.
 */
const KEY = 'SETTINGS_SECRET_ENCRYPTION_KEY';
const ADDRESS = 'S3755-Subscriber@example.test';

type Row = Record<string, unknown>;

describe('consentProofArchivePort (#3755)', () => {
  let h: BackendServerHandle;
  let port: ConsentProofArchivePort;

  const inScope = <T>(work: () => Promise<T>) => withSystemScope('consent proof archive port test', work);
  const sql = async (query: string, params: unknown[] = []): Promise<Row[]> =>
    inScope(async () => (await h.em().fork().getConnection().execute(query, params)) as Row[]);
  /** The rows as stored, their times read as dates. */
  const proofsOf = async (ids: readonly string[]) =>
    (await sql(`select * from customer_communication_consent_proofs where id = any(?::uuid[]) order by id`, [`{${ids.join(',')}}`])).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([column, value]) => [
          column,
          /(_at|_after)$/.test(column) && typeof value === 'string' ? new Date(value) : value,
        ]),
      ),
    );

  const newsletter = (overrides: Partial<CommunicationConsentProofRecord> = {}): CommunicationConsentProofRecord => ({
    kind: 'newsletter',
    proofId: randomUUID(),
    consentCode: 'marketing_email',
    consentType: 'marketing',
    text: 'S3755 Send me the newsletter.',
    textRich: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'S3755 Send me the newsletter.' }] }] },
    grantedAt: new Date('2026-03-01T10:00:00Z'),
    confirmedAt: new Date('2026-03-01T10:05:00Z'),
    source: 'cms-block',
    language: 'pl-PL',
    salesChannelId: null,
    senderName: null,
    notice: null,
    privacyPolicyUrl: null,
    endedAt: new Date('2026-12-31T09:00:00Z'),
    ending: 'subscriber_deleted',
    lastEmailAt: new Date('2027-02-01T08:00:00Z'),
    address: ADDRESS,
    reference: null,
    ...overrides,
  });
  const account = (overrides: Partial<CommunicationConsentProofRecord> = {}): CommunicationConsentProofRecord => ({
    kind: 'account',
    proofId: randomUUID(),
    consentCode: 'product_reviews.review_requests',
    consentType: null,
    text: 'S3755 Ask me for a review.',
    textRich: null,
    grantedAt: new Date('2026-03-01T10:00:00Z'),
    confirmedAt: null,
    source: 'checkout',
    language: 'en-US',
    salesChannelId: randomUUID(),
    senderName: 'Acme Ltd.',
    notice: 'The controller is Acme Ltd.',
    privacyPolicyUrl: 'https://acme.example.test/privacy',
    endedAt: new Date('2026-12-31T09:00:00Z'),
    ending: 'anonymized',
    lastEmailAt: null,
    address: ADDRESS,
    reference: { kind: 'order', id: randomUUID() },
    ...overrides,
  });

  /** The caller's own transaction, as a newsletter erasure Command runs it. */
  async function inTransaction<T>(work: (em: EntityManager) => Promise<T>): Promise<T> {
    return inScope(() => h.em().fork().transactional(work));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<ConsentProofArchivePort>('consentProofArchivePort');
  }, 120_000);

  beforeEach(() => {
    vi.stubEnv(KEY, randomBytes(32).toString('base64'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await sql(`delete from customer_communication_consent_proofs where text like 'S3755%'`);
    await teardownBackendServer(h);
  });

  it('writes a newsletter proof with all that was shown and the address only encrypted, kept as long as an account’s', async () => {
    const record = newsletter();
    const outcome = await inTransaction((em) => port.archive(em, [record]));
    expect(outcome).toEqual({
      archived: 1,
      alreadyArchived: 0,
      notArchived: 0,
      reason: null,
      proofs: [{ proofId: record.proofId, deleteAfter: new Date('2034-01-01T12:00:00Z') }],
      latestDeleteAfter: new Date('2034-01-01T12:00:00Z'),
    });
    const [proof] = await proofsOf([record.proofId]);
    expect(proof).toMatchObject({
      id: record.proofId,
      kind: 'newsletter',
      purpose_code: 'marketing_email',
      consent_type: 'marketing',
      text: record.text,
      text_rich: record.textRich,
      granted_at: record.grantedAt,
      confirmed_at: record.confirmedAt,
      source: 'cms-block',
      language: 'pl-PL',
      sales_channel_id: null,
      sender_name: null,
      notice: null,
      privacy_policy_url: null,
      ended_at: record.endedAt,
      ending: 'subscriber_deleted',
      last_email_at: record.lastEmailAt,
      provenance_kind: null,
      provenance_id: null,
      // The last e-mail, in 2027, is later than the end: six full years after 2027.
      delete_after: new Date('2034-01-01T12:00:00Z'),
    });
    expect(proof!['address_envelope']).not.toBeNull();
    expect(JSON.stringify(proof).toLowerCase()).not.toContain('s3755-subscriber');
  });

  it('writes in the caller’s transaction: nothing is seen before its commit, and a rollback leaves no proof', async () => {
    const committed = newsletter();
    await inTransaction(async (em) => {
      await port.archive(em, [committed]);
      expect(await proofsOf([committed.proofId])).toEqual([]);
    });
    expect(await proofsOf([committed.proofId])).toHaveLength(1);

    const rolledBack = newsletter();
    await expect(
      inTransaction(async (em) => {
        await port.archive(em, [rolledBack]);
        throw new Error('the erasure failed after the archive');
      }),
    ).rejects.toThrow('the erasure failed after the archive');
    expect(await proofsOf([rolledBack.proofId])).toEqual([]);
  });

  it('archives a consent once, however often it is asked', async () => {
    const record = newsletter();
    await inTransaction((em) => port.archive(em, [record]));
    const [first] = await proofsOf([record.proofId]);
    const other = newsletter({ lastEmailAt: null, endedAt: new Date('2026-06-01T00:00:00Z') });
    const again = await inTransaction((em) =>
      port.archive(em, [{ ...record, ending: 'anonymized', endedAt: new Date('2030-01-01T00:00:00Z') }, other]),
    );
    // The proof archived before answers the date it was stored with, not one computed from this call.
    expect(again).toMatchObject({ archived: 1, alreadyArchived: 1, notArchived: 0, reason: null });
    expect(new Map(again.proofs.map((proof) => [proof.proofId, proof.deleteAfter]))).toEqual(
      new Map([
        [record.proofId, new Date('2034-01-01T12:00:00Z')],
        [other.proofId, new Date('2033-01-01T12:00:00Z')],
      ]),
    );
    expect(again.latestDeleteAfter).toEqual(new Date('2034-01-01T12:00:00Z'));
    expect(await proofsOf([record.proofId])).toEqual([first]);
  });

  it('archives a consent once when two transactions ask at the same time', async () => {
    const record = newsletter();
    const firstEm = h.em().fork();
    const secondEm = h.em().fork();
    await firstEm.begin();
    await secondEm.begin();
    try {
      const first = await inScope(() => port.archive(firstEm, [record]));
      // Held at the row the first has not committed yet.
      const second = inScope(() => port.archive(secondEm, [record]));
      await new Promise((resolve) => setTimeout(resolve, 200));
      await firstEm.commit();
      const answered = await second;
      await secondEm.commit();
      expect(first).toMatchObject({ archived: 1, alreadyArchived: 0 });
      expect(answered).toMatchObject({ archived: 0, alreadyArchived: 1 });
    } finally {
      if (firstEm.isInTransaction()) await firstEm.rollback();
      if (secondEm.isInTransaction()) await secondEm.rollback();
    }
    expect(await proofsOf([record.proofId])).toHaveLength(1);
  });

  it.each([
    ['no key is configured', '', 'no_encryption_key'],
    ['the key cannot be used', 'not-a-key', 'encryption_key_unusable'],
  ] as const)('keeps no newsletter proof when %s, and says so instead of refusing', async (_case, key, reason) => {
    vi.stubEnv(KEY, key);
    expect(port.canArchiveNewsletterProofs()).toBe(false);
    const records = [newsletter(), newsletter()];
    const outcome = await inTransaction((em) => port.archive(em, records));
    expect(outcome).toEqual({ archived: 0, alreadyArchived: 0, notArchived: 2, reason, proofs: [], latestDeleteAfter: null });
    expect(await proofsOf(records.map((record) => record.proofId))).toEqual([]);
  });

  it('refuses a reference to anything but an order, so that no proof names its customer, and writes nothing', async () => {
    const named = newsletter({ reference: { kind: 'customer', id: randomUUID() } as unknown as CommunicationConsentProofRecord['reference'] });
    const fine = newsletter();
    await expect(inTransaction((em) => port.archive(em, [fine, named]))).rejects.toThrow(/order/);
    expect(await proofsOf([fine.proofId, named.proofId])).toEqual([]);
  });

  it('tells whether a newsletter proof can be kept', () => {
    expect(port.canArchiveNewsletterProofs()).toBe(true);
  });

  it('keeps an account’s proof as the anonymisation does: without the address when no key is configured', async () => {
    const keyed = account();
    await inTransaction((em) => port.archive(em, [keyed]));
    vi.stubEnv(KEY, '');
    const unkeyed = account();
    const outcome = await inTransaction((em) => port.archive(em, [unkeyed, newsletter()]));
    expect(outcome).toMatchObject({ archived: 1, alreadyArchived: 0, notArchived: 1, reason: 'no_encryption_key' });
    expect(outcome.proofs.map((proof) => proof.proofId)).toEqual([unkeyed.proofId]);
    const kept = await proofsOf([keyed.proofId, unkeyed.proofId]);
    for (const [record, proof] of [keyed, unkeyed].map((record) => [record, kept.find((row) => row['id'] === record.proofId)!] as const)) {
      expect(proof).toMatchObject({
        kind: 'account',
        purpose_code: record.consentCode,
        consent_type: null,
        text_rich: null,
        confirmed_at: null,
        sales_channel_id: record.salesChannelId,
        sender_name: 'Acme Ltd.',
        notice: 'The controller is Acme Ltd.',
        privacy_policy_url: 'https://acme.example.test/privacy',
        provenance_kind: 'order',
        provenance_id: record.reference!.id,
        ending: 'anonymized',
        delete_after: new Date('2033-01-01T12:00:00Z'),
      });
    }
    expect(kept.find((row) => row['id'] === keyed.proofId)!['address_envelope']).not.toBeNull();
    expect(kept.find((row) => row['id'] === unkeyed.proofId)!['address_envelope']).toBeNull();

    vi.stubEnv(KEY, 'not-a-key');
    await expect(inTransaction((em) => port.archive(em, [account()]))).rejects.toThrow(/SETTINGS_SECRET_ENCRYPTION_KEY/);
  });
});
