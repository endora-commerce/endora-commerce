import { randomUUID } from 'node:crypto';
import type { MikroORM } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

/**
 * The schema of the communication-consent register
 * (`specs/215-product-reviews/contracts/communication-consents.md` §4, T111), read back from the migrated
 * database and by writing rows its constraints have to refuse. Each case writes in a transaction that is
 * rolled back.
 */
describe('customer_communication_consents (contract §4)', () => {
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

  /** Runs `work` with one fresh account, and leaves nothing behind. */
  async function withAccount(work: (insert: Insert, sql: (query: string, params?: unknown[]) => Promise<unknown[]>, accountId: string) => Promise<void>): Promise<void> {
    const em = orm.em.fork();
    await em.begin();
    try {
      const sql = async (query: string, params: unknown[] = []) => (await em.execute(query, params)) as unknown[];
      const organizationId = randomUUID();
      const accountId = randomUUID();
      // The account's own columns are other tests' subject; its foreign keys are not needed here.
      await sql(`set local session_replication_role = replica`);
      await sql(
        `insert into customer_accounts (id, organization_id, organization_role_id, email, first_name, last_name, password_hash, created_at, updated_at)
         values (?, ?, ?, ?, 'A', 'B', 'x', now(), now())`,
        [accountId, organizationId, randomUUID(), `${accountId}@example.test`],
      );
      await sql(`set local session_replication_role = origin`);
      const insert: Insert = async (overrides = {}) => {
        const id = randomUUID();
        const values: Record<string, unknown> = {
          id,
          customer_account_id: accountId,
          purpose_code: 'product_reviews.review_requests',
          granted_at: new Date(),
          source: 'account',
          sales_channel_id: randomUUID(),
          language: 'pl-PL',
          text: 'Agree',
          text_hash: 'a'.repeat(64),
          sender_name: 'Acme Ltd.',
          notice: 'The controller is Acme Ltd.',
          privacy_policy_url: 'https://acme.example.test/privacy',
          ...overrides,
        };
        const names = Object.keys(values);
        await sql(
          `insert into customer_communication_consents (${names.map((name) => `"${name}"`).join(', ')}) values (${names.map(() => '?').join(', ')})`,
          Object.values(values),
        );
        return id;
      };
      await work(insert, sql, accountId);
    } finally {
      await em.rollback();
    }
  }

  it.each([
    ['another source', { source: 'phone' }, 'source_chk'],
    ['another way to withdraw', { withdrawn_at: new Date(), withdrawal_source: 'phone' }, 'withdrawal_source_chk'],
    ['a withdrawal without its source', { withdrawn_at: new Date() }, 'withdrawal_chk'],
    ['a withdrawal source without its time', { withdrawal_source: 'account' }, 'withdrawal_chk'],
    ['a provenance kind without its id', { provenance_kind: 'order' }, 'provenance_chk'],
    ['a provenance id without its kind', { provenance_id: randomUUID() }, 'provenance_chk'],
    ['a text longer than 2 000 characters', { text: 'a'.repeat(2_001) }, 'text_chk'],
    ['a notice longer than 2 000 characters', { notice: 'a'.repeat(2_001) }, 'notice_chk'],
    ['an address longer than 2 000 characters', { privacy_policy_url: 'a'.repeat(2_001) }, 'notice_chk'],
    ['an account that does not exist', { customer_account_id: randomUUID() }, 'account_fkey'],
  ])('refuses %s', async (_name, overrides, constraint) => {
    await withAccount(async (insert) => {
      await expect(insert(overrides)).rejects.toThrow(`customer_communication_consents_${constraint}`);
    });
  });

  it('refuses a second active consent for one account, purpose and sales channel', async () => {
    await withAccount(async (insert) => {
      const salesChannelId = randomUUID();
      await insert({ sales_channel_id: salesChannelId });
      await expect(insert({ sales_channel_id: salesChannelId })).rejects.toThrow('customer_communication_consents_active_uniq');
    });
  });

  it('allows one per purpose and per channel, and a new one after a withdrawal', async () => {
    await withAccount(async (insert, sql, accountId) => {
      const salesChannelId = randomUUID();
      for (const withdrawalSource of ['email_link', 'account', 'sender_changed']) {
        await insert({ sales_channel_id: salesChannelId, withdrawn_at: new Date(), withdrawal_source: withdrawalSource });
      }
      await insert({ sales_channel_id: salesChannelId, provenance_kind: 'order', provenance_id: randomUUID() });
      await insert({ sales_channel_id: salesChannelId, purpose_code: 'crm.follow_up' });
      await insert();
      expect(await sql('select 1 from customer_communication_consents where customer_account_id = ?', [accountId])).toHaveLength(6);
    });
  });

  it('removes an account’s consents with the account', async () => {
    await withAccount(async (insert, sql, accountId) => {
      await insert();
      await sql('delete from customer_accounts where id = ?', [accountId]);
      expect(await sql('select 1 from customer_communication_consents where customer_account_id = ?', [accountId])).toEqual([]);
    });
  });

  it('keeps no table of links: a token is derived, never stored', async () => {
    const tables = (await orm.em.fork().execute(
      `select table_name from information_schema.tables where table_schema = current_schema() and table_name like '%consent%token%'`,
    )) as unknown[];
    expect(tables).toEqual([]);
  });
});
