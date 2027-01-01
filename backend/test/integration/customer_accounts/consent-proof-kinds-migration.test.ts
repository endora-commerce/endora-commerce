import { randomUUID } from 'node:crypto';
import type { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * Issue #3755 — the proof archive after `Migration20261231T162507CustomerAccountsConsentProofKinds`, read
 * back from the migrated database by writing rows its constraints have to take or refuse. Each case writes
 * in a transaction that is rolled back.
 */
describe('customer_communication_consent_proofs with two kinds (#3755)', () => {
  let db: TestDb;
  let orm: MikroORM;

  beforeAll(async () => {
    db = await setupTestDb();
    orm = db.orm;
  });

  afterAll(async () => {
    await db.close();
  });

  type Insert = (overrides?: Record<string, unknown>) => Promise<string>;

  const ACCOUNT_PROOF = (): Record<string, unknown> => ({
    purpose_code: 'product_reviews.review_requests',
    sales_channel_id: randomUUID(),
    granted_at: new Date(),
    source: 'checkout',
    language: 'en-US',
    sender_name: 'Acme Ltd.',
    text: 'Agree',
    notice: 'The controller is Acme Ltd.',
    privacy_policy_url: 'https://acme.example.test/privacy',
    ended_at: new Date(),
    ending: 'anonymized',
    archived_at: new Date(),
    delete_after: new Date(),
  });
  const NEWSLETTER_PROOF = (): Record<string, unknown> => ({
    kind: 'newsletter',
    purpose_code: 'marketing_email',
    consent_type: 'marketing',
    sales_channel_id: null,
    granted_at: new Date(),
    confirmed_at: new Date(),
    source: 'cms-block',
    language: 'pl-PL',
    sender_name: null,
    text: 'Agree',
    text_rich: JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }),
    notice: null,
    privacy_policy_url: null,
    ended_at: new Date(),
    ending: 'subscriber_deleted',
    address_envelope: JSON.stringify({ v: 2 }),
    archived_at: new Date(),
    delete_after: new Date(),
  });

  async function rolledBack(work: (insert: Insert, sql: (query: string, params?: unknown[]) => Promise<unknown[]>) => Promise<void>): Promise<void> {
    const em = orm.em.fork();
    await em.begin();
    try {
      const sql = async (query: string, params: unknown[] = []) => (await em.execute(query, params)) as unknown[];
      const insert: Insert = async (values = {}) => {
        const id = randomUUID();
        const row = { id, ...values };
        const names = Object.keys(row);
        await sql(
          `insert into customer_communication_consent_proofs (${names.map((name) => `"${name}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`,
          Object.values(row),
        );
        return id;
      };
      await work(insert, sql);
    } finally {
      await em.rollback();
    }
  }

  it('keeps a proof written as before as an account’s', async () => {
    await rolledBack(async (insert, sql) => {
      const id = await insert(ACCOUNT_PROOF());
      expect(await sql('select kind, consent_type, text_rich, confirmed_at from customer_communication_consent_proofs where id = ?', [id])).toEqual([
        { kind: 'account', consent_type: null, text_rich: null, confirmed_at: null },
      ]);
    });
  });

  it('takes a newsletter proof without a sales channel, a sender, a notice or a policy link, and with its own source and ending', async () => {
    await rolledBack(async (insert) => {
      await insert(NEWSLETTER_PROOF());
      for (const ending of ['unsubscribed', 'anonymized']) await insert({ ...NEWSLETTER_PROOF(), ending });
      for (const source of ['storefront', 'registration', 'account', 'admin', 'api']) await insert({ ...NEWSLETTER_PROOF(), source });
    });
  });

  it.each([
    ['an account’s proof without its sender', { ...ACCOUNT_PROOF(), sender_name: null }, 'kind_chk'],
    ['an account’s proof without its sales channel', { ...ACCOUNT_PROOF(), sales_channel_id: null }, 'kind_chk'],
    ['an account’s proof without its notice', { ...ACCOUNT_PROOF(), notice: null }, 'kind_chk'],
    ['an account’s proof without its policy link', { ...ACCOUNT_PROOF(), privacy_policy_url: null }, 'kind_chk'],
    ['an account’s proof with a newsletter type', { ...ACCOUNT_PROOF(), consent_type: 'marketing' }, 'kind_chk'],
    ['a newsletter proof without its address', { ...NEWSLETTER_PROOF(), address_envelope: null }, 'kind_chk'],
    ['a newsletter proof without its type', { ...NEWSLETTER_PROOF(), consent_type: null }, 'kind_chk'],
    ['another kind', { ...NEWSLETTER_PROOF(), kind: 'sms' }, 'kind_chk'],
    ['another source', { ...NEWSLETTER_PROOF(), source: 'phone' }, 'source_chk'],
    ['another ending', { ...NEWSLETTER_PROOF(), ending: 'forgotten' }, 'ending_chk'],
  ])('refuses %s', async (_name, values, constraint) => {
    await rolledBack(async (insert) => {
      await expect(insert(values)).rejects.toThrow(`customer_communication_consent_proofs_${constraint}`);
    });
  });
});
