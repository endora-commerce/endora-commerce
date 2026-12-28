import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { customerNewsletterSubscriptionsSchema } from '@endora-commerce/contracts';
import { CustomerAccount, NewsletterSubscriber } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3099 — what the dialog that deletes a customer asks of the newsletter's routes: the
 * subscriptions an account **owns**, never one that nobody owns, and an unsubscribe that still
 * works once the account is deleted and that restoring the account does not undo.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/newsletter/subscribers';

describe('GET /api/v1/admin/newsletter/subscribers?customerAccountId', () => {
  let h: BackendServerHandle;
  const marker = `account-${randomUUID().slice(0, 8)}`;
  let owned: string;
  let ownerless: string;

  const listed = async (query: string): Promise<string[]> => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}?${query}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { items: Array<{ id: string }> } }).data.items.map((item) => item.id);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const account = await em.findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
    const rows = [
      em.create(NewsletterSubscriber, {
        email: `${marker}-owned@example.com`,
        status: 'active',
        customerAccountId: account.id,
        organizationId: account.organizationId,
      } as never),
      em.create(NewsletterSubscriber, { email: `${marker}-ownerless@example.com`, status: 'active' } as never),
    ];
    await em.persist(rows).flush();
    [owned, ownerless] = rows.map((row) => (row as unknown as { id: string }).id) as [string, string];
  });

  afterAll(async () => {
    const connection = h.em().getConnection();
    await connection.execute('update customer_accounts set deleted_at = null where id = ?', [TEST_CUSTOMER_ID]);
    await connection.execute('delete from newsletter_subscribers where email like ?', [`${marker}-%`]);
    await connection.execute('delete from newsletter_suppressions where email like ?', [`${marker}-%`]);
    await teardownBackendServer(h);
  });

  it('answers the subscriptions the account owns and no other', async () => {
    const ids = await listed(`customerAccountId=${TEST_CUSTOMER_ID}`);
    expect(ids).toContain(owned);
    expect(ids).not.toContain(ownerless);
    expect(await listed(`customerAccountId=${randomUUID()}`)).toEqual([]);
    // Without the filter the list is the one it was.
    expect((await listed(`q=${marker}`)).sort()).toEqual([owned, ownerless].sort());
  });

  it("tells the dialog what the account owns and, apart from it, what has only its address", async () => {
    const subscriptions = async (id: string) =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/newsletter/accounts/${id}/subscriptions`, cookies: ADMIN });
    // An account of this test's own: the shared one's address may have a subscriber of another file.
    const em = h.em();
    const shared = await em.findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
    const email = `${marker}-customer@example.com`;
    const account = em.create(CustomerAccount, {
      organizationId: shared.organizationId,
      organizationRoleId: shared.organizationRoleId,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Same',
      lastName: 'Address',
    });
    await em.persist(account).flush();
    const setOwner = (id: string) =>
      h.em().getConnection().execute('update newsletter_subscribers set customer_account_id = ? where id = ?', [id, owned]);
    const read = async (id = account.id) => {
      const res = await subscriptions(id);
      expect(res.statusCode, res.body).toBe(200);
      return customerNewsletterSubscriptionsSchema.parse((res.json() as { data: unknown }).data);
    };
    const setAddress = (from: string, to: string) =>
      h.em().getConnection().execute('update newsletter_subscribers set email = ? where email = ?', [to, from]);
    try {
      await setOwner(account.id);
      const before = await read();
      expect(before.owned.map((item) => item.id)).toEqual([owned]);
      expect(before.sameAddress).toBeNull();

      // Another account has verified the address since: it is no longer this one's to end (issue #3413).
      const holder = em.create(CustomerAccount, {
        organizationId: shared.organizationId,
        organizationRoleId: shared.organizationRoleId,
        email: `${marker}-owned@example.com`,
        emailVerifiedAt: new Date(),
        passwordHash: 'x'.repeat(60),
        firstName: 'New',
        lastName: 'Holder',
      });
      await em.persist(holder).flush();
      expect(await read()).toEqual({ owned: [], sameAddress: null });
      // It is the holder's from that moment, before the subscriber is given to it.
      expect((await read(holder.id)).owned.map((item) => item.id)).toEqual([owned]);
      expect((await read(holder.id)).sameAddress).toBeNull();
      // An account that has not verified the address gets nothing of the owner's.
      await h.em().getConnection().execute('update customer_accounts set email_verified_at = null where id = ?', [holder.id]);
      expect(await read(holder.id)).toEqual({ owned: [], sameAddress: null });
      expect((await read()).owned.map((item) => item.id)).toEqual([owned]);
      await em.remove(holder).flush();

      await setAddress(`${marker}-ownerless@example.com`, email);
      const after = await read();
      expect(after.sameAddress?.id).toBe(ownerless);
      expect(after.owned.map((item) => item.id)).not.toContain(ownerless);
      // What has ended is no question.
      await h.em().getConnection().execute(`update newsletter_subscribers set status = 'unsubscribed' where id in (?, ?)`, [owned, ownerless]);
      const ended = await read();
      expect(ended.sameAddress).toBeNull();
      expect(ended.owned.map((item) => item.id)).not.toContain(owned);
    } finally {
      await h.em().getConnection().execute(`update newsletter_subscribers set status = 'active' where id in (?, ?)`, [owned, ownerless]);
      await setAddress(email, `${marker}-ownerless@example.com`);
      await setOwner(TEST_CUSTOMER_ID);
      await h.em().getConnection().execute('delete from customer_accounts where id = ?', [account.id]);
    }
    expect((await subscriptions(randomUUID())).statusCode).toBe(404);
    expect((await subscriptions('nobody')).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('refuses an id that is none', async () => {
    const res = await h.app.inject({ method: 'GET', url: `${BASE}?customerAccountId=nobody`, cookies: ADMIN });
    expect(res.statusCode).toBe(400);
  });

  it('unsubscribes for an account that is already deleted, and restoring it does not subscribe again', async () => {
    await h
      .em()
      .getConnection()
      .execute('update customer_accounts set deleted_at = now() where id = ?', [TEST_CUSTOMER_ID]);
    expect(await listed(`customerAccountId=${TEST_CUSTOMER_ID}`)).toContain(owned);
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${owned}/unsubscribe`,
      cookies: ADMIN,
      payload: { expectedVersion: 1, reason: 'Customer account deleted' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { status: string } }).data.status).toBe('unsubscribed');

    const restored = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/restore`,
      cookies: ADMIN,
    });
    expect(restored.statusCode, restored.body).toBe(200);
    const after = await h.app.inject({ method: 'GET', url: `${BASE}/${owned}`, cookies: ADMIN });
    expect((after.json() as { data: { status: string } }).data.status).toBe('unsubscribed');
  });
});
