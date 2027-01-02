import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { runErasuresWhileOff } from '../../helpers/erasure-while-off.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import type { NewsletterAccountLinkService } from '../../../../packages/modules/newsletter/dist/backend/services/account-link.service.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';

const YEAR = 365 * 24 * 60 * 60 * 1000;

interface SweepHandle {
  handle(): { anonymizationSweepWorker: { sweep(now?: Date): Promise<number> } };
}

/**
 * `specs/196-newsletter-consents/` T089 (US5-4, FR-029, research R-10) — the
 * subscribers an anonymised customer account owns are erased with their consent
 * records, and the address stays suppressed.
 *
 * The `customers` retention sweep anonymises an account; `customer_accounts`
 * announces it with `customer_account.anonymized.v1` in a bus scope the sweep
 * awaits; `newsletter` erases within that step. While `newsletter` is off its
 * subscriber misses the event, so the daily maintenance tick reconciles: every
 * owning account that is anonymised, or that no longer resolves, loses its
 * subscribers on the first tick after the module is back. A subscriber is
 * matched by owner only: an anonymous one with the same address stays.
 */
describe('newsletter — erasure of an anonymised customer account (FR-029)', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const accounts: string[] = [];
  const emails: string[] = [];
  let organizationId: string;

  const sweep = (): Promise<number> =>
    withSystemScope('newsletter anonymisation test: run the customers retention sweep', () =>
      (h.container.resolve('customers') as SweepHandle).handle().anonymizationSweepWorker.sweep(new Date()),
    );

  /** The platform's daily job, with the newsletter off (issue #3915). */
  const offRun = (): Promise<void> => withModuleOff('newsletter', 'deactivated', () => runErasuresWhileOff(h));

  const sql = async <T>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().getConnection().execute(query, params)) as T;

  /** A customer account, soft-deleted long enough ago for the sweep to anonymise it when `due`. */
  async function account(label: string, due: boolean): Promise<{ id: string; email: string }> {
    const email = `${label}-${RUN}@newsletter-erasure.test`;
    const em = h.em().fork();
    const row = em.create(CustomerAccount, {
      organizationId,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Erasure',
      lastName: label,
      emailVerifiedAt: new Date(),
      deletedAt: due ? new Date(Date.now() - 3 * YEAR) : null,
    } as never);
    await em.persist(row).flush();
    accounts.push(row.id);
    return { id: row.id, email };
  }

  async function softDelete(id: string): Promise<void> {
    await sql(`update "customer_accounts" set "deleted_at" = ? where "id" = ?`, [new Date(Date.now() - 3 * YEAR), id]);
  }

  /** A subscriber with one consent record, owned by `owner` (or nobody). */
  async function subscriberOf(owner: string | null, email: string): Promise<string> {
    emails.push(email);
    const [row] = await sql<Array<{ id: string }>>(
      `insert into newsletter_subscribers (id, email, status, customer_account_id, organization_id, consent_at, created_at, updated_at)
       values (gen_random_uuid(), ?, 'active', ?, ?, now(), now(), now()) returning id`,
      [email, owner, owner === null ? null : organizationId],
    );
    await sql(
      `insert into newsletter_subscriber_consents (id, subscriber_id, code, type, text, language, granted_at, source, created_at)
       select gen_random_uuid(), ?, code, type, texts -> 'en-US', 'en-US', now(), 'account', now()
         from newsletter_consent_definitions where code = 'newsletter_marketing'`,
      [row!.id],
    );
    return row!.id;
  }

  async function exists(subscriberId: string): Promise<boolean> {
    const rows = await sql<Array<{ n: number }>>(`select count(*)::int as n from newsletter_subscribers where id = ?`, [subscriberId]);
    return rows[0]!.n === 1;
  }

  async function recordCount(subscriberId: string): Promise<number> {
    const rows = await sql<Array<{ n: number }>>(
      `select count(*)::int as n from newsletter_subscriber_consents where subscriber_id = ?`,
      [subscriberId],
    );
    return rows[0]!.n;
  }

  async function suppressed(email: string): Promise<boolean> {
    const rows = await sql<Array<{ n: number }>>(`select count(*)::int as n from newsletter_suppressions where email = ?`, [email]);
    return rows[0]!.n === 1;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    organizationId = await seedCrmOrganization(h.em(), `newsletter-erasure-${RUN}`);
  }, 90_000);

  afterAll(async () => {
    if (h) {
      if (emails.length > 0) {
        await sql(`delete from newsletter_subscribers where email = any(?::text[])`, [`{${emails.join(',')}}`]);
        await sql(`delete from newsletter_suppressions where email = any(?::text[])`, [`{${emails.join(',')}}`]);
      }
      if (accounts.length > 0) {
        await sql(`delete from "customer_accounts" where "id" = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  it('gives a subscriber whose address another account has verified since to that account, instead of erasing it', async () => {
    const former = await account('former', true);
    const holder = await account('holder', false);
    const kept = await subscriberOf(former.id, holder.email);
    const own = await subscriberOf(former.id, former.email);

    await sweep();

    expect(await exists(own)).toBe(false);
    expect(await exists(kept)).toBe(true);
    expect(await recordCount(kept)).toBe(1);
    expect(await suppressed(holder.email)).toBe(false);
    const [row] = await sql<Array<{ owner: string }>>(`select customer_account_id as owner from newsletter_subscribers where id = ?`, [kept]);
    expect(row!.owner).toBe(holder.id);
  });

  it('keeps such a subscriber as it is while the newsletter is off, and gives it to the other account once it is on', async () => {
    const former = await account('former-off', true);
    const holder = await account('holder-off', false);
    const kept = await subscriberOf(former.id, holder.email);
    const own = await subscriberOf(former.id, former.email);
    const ownerOf = async (): Promise<string> =>
      (await sql<Array<{ owner: string }>>(`select customer_account_id as owner from newsletter_subscribers where id = ?`, [kept]))[0]!.owner;

    await withModuleOff('newsletter', 'deactivated', async () => {
      await sweep();
      await runErasuresWhileOff(h);
    });
    expect(await exists(own)).toBe(false);
    expect(await ownerOf()).toBe(former.id);
    expect(await recordCount(kept)).toBe(1);

    await withSystemScope('newsletter anonymisation test: the daily check of the links', () =>
      h.container.resolve<NewsletterAccountLinkService>('newsletterAccountLinkService').linkAll(null),
    );
    expect(await ownerOf()).toBe(holder.id);
  });

  it('erases the anonymised account’s subscriber and records in the sweep, keeps the address suppressed; an anonymous one with the same address stays', async () => {
    const doomed = await account('doomed', true);
    const other = await account('other', false);
    const owned = await subscriberOf(doomed.id, doomed.email);
    const anonymous = await subscriberOf(null, `anon-${doomed.email}`);
    const othersSubscriber = await subscriberOf(other.id, other.email);
    // A sign-up that waits for its link holds consent texts and custom fields.
    const waiting = `waiting-${RUN}`;
    await sql(`update newsletter_subscribers set pending_signup = ?::jsonb where id = ?`, [
      JSON.stringify({ id: owned, proposal: { source: 'storefront', grantedAt: new Date().toISOString(), grants: [], tags: [], customFields: { city: waiting } } }),
      owned,
    ]);

    expect(await sweep()).toBeGreaterThanOrEqual(1);

    expect(await exists(owned)).toBe(false);
    expect(await recordCount(owned)).toBe(0);
    const kept = await sql<unknown[]>(`select 1 from newsletter_subscribers where pending_signup::text like ?`, [`%${waiting}%`]);
    expect(kept).toHaveLength(0);
    expect(await suppressed(doomed.email)).toBe(true);
    expect(await exists(anonymous)).toBe(true);
    expect(await exists(othersSubscriber)).toBe(true);

    const audit = await sql<Array<{ state_after: Record<string, unknown> }>>(
      `select state_after from audit_log_entries where action = 'newsletter_subscriber.erase_for_account' and object_id = ?`,
      [doomed.id],
    );
    expect(audit).toHaveLength(1);
    // Issue #3755 — beside what the archive of e-mail consents answered (`consent-proof-erasure.test.ts`).
    expect(audit[0]!.state_after).toMatchObject({ deletedSubscribers: 1, deletedConsentRecords: 1 });
    expect(JSON.stringify(audit)).not.toContain(doomed.email);
  });

  it('keeps the subscriber of an account that is only soft-deleted (restorable)', async () => {
    const pending = await account('pending', false);
    await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [pending.id]);
    const kept = await subscriberOf(pending.id, pending.email);
    await sweep();
    await offRun();
    expect(await exists(kept)).toBe(true);
  });

  it('with the newsletter off the daily job erases the subscriber the event missed, and suppresses the address', async () => {
    const missed = await account('missed', false);
    const owned = await subscriberOf(missed.id, missed.email);
    await softDelete(missed.id);

    await withModuleOff('newsletter', 'deactivated', async () => {
      expect(await sweep()).toBeGreaterThanOrEqual(1);
      expect(await exists(owned)).toBe(true);
      await runErasuresWhileOff(h);
      expect(await exists(owned)).toBe(false);
    });
    expect(await recordCount(owned)).toBe(0);
    expect(await suppressed(missed.email)).toBe(true);
  });

  it('reconciles the subscriber of an account that no longer resolves', async () => {
    const vanished = await subscriberOf(randomUUID(), `vanished-${RUN}@newsletter-erasure.test`);
    const live = await account('live', false);
    const liveSubscriber = await subscriberOf(live.id, live.email);

    await offRun();

    expect(await exists(vanished)).toBe(false);
    expect(await exists(liveSubscriber)).toBe(true);
  });

  it('clears an expired pending proposal through the audited Command while preserving legacy proposals', async () => {
    const now = new Date();
    const exp = Math.floor(now.getTime() / 1000);
    const signupId = randomUUID();
    const expiredEmail = `proposal-expired-${RUN}@newsletter-erasure.test`;
    const legacyEmail = `proposal-legacy-${RUN}@newsletter-erasure.test`;
    emails.push(expiredEmail, legacyEmail);
    const [expired] = await sql<Array<{ id: string }>>(
      `insert into newsletter_subscribers (id, email, status, version, pending_signup, confirmation_sends, created_at, updated_at)
       values (gen_random_uuid(), ?, 'pending', 7, ?::jsonb, '[]'::jsonb, now(), now()) returning id`,
      [expiredEmail, JSON.stringify({ id: signupId, proposal: {
        source: 'storefront', grantedAt: now.toISOString(), grants: [], tags: [], customFields: {}, expiresAt: exp,
      } })],
    );
    const [legacy] = await sql<Array<{ id: string }>>(
      `insert into newsletter_subscribers (id, email, status, version, pending_signup, confirmation_sends, created_at, updated_at)
       values (gen_random_uuid(), ?, 'pending', 4, ?::jsonb, '[]'::jsonb, now(), now()) returning id`,
      [legacyEmail, JSON.stringify({ id: randomUUID(), proposal: {
        source: 'storefront', grantedAt: now.toISOString(), grants: [], tags: [], customFields: {},
      } })],
    );

    const cleanup = h.container.resolve('newsletterConfirmationSendCleanupService') as {
      reconcile(at?: Date): Promise<number>;
    };
    // An older link remains cryptographically valid when a repeated signup used a shorter TTL.
    const oldLink = new NewsletterTokenHelper('test-newsletter-secret').mint('confirm', {
      id: expired!.id, signupId,
    }, 7200);
    await withSystemScope('newsletter integration: confirmation proposal expiry boundary', () => cleanup.reconcile(now));
    const [atBoundary] = await sql<Array<{ pending_signup: { id: string; proposal?: { expiresAt?: number } } | null }>>(
      `select pending_signup from newsletter_subscribers where id = ?`, [expired!.id],
    );
    expect(atBoundary!.pending_signup?.proposal?.expiresAt).toBe(exp);

    const afterExpiry = new Date((exp + 1) * 1000);
    expect(await withSystemScope('newsletter integration: expire confirmation proposal', () => cleanup.reconcile(afterExpiry))).toBe(0);
    const [cleared] = await sql<Array<{
       pending_signup: { id: string; expired?: boolean; proposal?: unknown } | null;
      version: number;
      status: string;
    }>>(`select pending_signup, version, status from newsletter_subscribers where id = ?`, [expired!.id]);
    expect(cleared).toEqual({ pending_signup: { id: signupId, expired: true }, version: 7, status: 'pending' });
    expect(new NewsletterTokenHelper('test-newsletter-secret').verify(oldLink, 'confirm')).toEqual({ id: expired!.id, signupId });
    const link = await h.app.inject({ method: 'GET', url: `/api/v1/newsletter/confirm?token=${encodeURIComponent(oldLink)}` });
    expect(link.statusCode).toBe(302);
    expect(link.headers.location).toContain('status=invalid');
    const [stillPending] = await sql<Array<{ status: string; pending_signup: { id: string; expired: boolean } }>>(
      `select status, pending_signup from newsletter_subscribers where id = ?`, [expired!.id],
    );
    expect(stillPending).toEqual({ status: 'pending', pending_signup: { id: signupId, expired: true } });
    expect(await recordCount(expired!.id)).toBe(0);

    const [keptLegacy] = await sql<Array<{ pending_signup: { id: string; proposal: Record<string, unknown> } | null }>>(
      `select pending_signup from newsletter_subscribers where id = ?`, [legacy!.id],
    );
    expect(keptLegacy!.pending_signup?.proposal).not.toHaveProperty('expiresAt');

    const [audit] = await sql<Array<{ action: string; state_after: Record<string, unknown> }>>(
      `select action, state_after from audit_log_entries
        where action = 'newsletter_subscriber.cleanup_confirmation_sends' and object_id = ?`, [expired!.id],
    );
    expect(audit).toMatchObject({
      action: 'newsletter_subscriber.cleanup_confirmation_sends',
      state_after: { changedFields: ['pendingSignup'] },
    });
    await withSystemScope('newsletter integration: idempotent confirmation proposal cleanup', () => cleanup.reconcile(afterExpiry));
    const audits = await sql<Array<{ id: string }>>(
      `select id from audit_log_entries
        where action = 'newsletter_subscriber.cleanup_confirmation_sends' and object_id = ?`, [expired!.id],
    );
    expect(audits).toHaveLength(1);
  });
});
