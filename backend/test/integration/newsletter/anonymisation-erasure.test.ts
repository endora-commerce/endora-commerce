import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { effectiveState } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithoutTenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  runNewsletterMaintenanceJob,
  type NewsletterMaintenanceJobDeps,
} from '../../../../packages/modules/newsletter/dist/backend/workers/newsletter-maintenance.js';

const AXES: readonly OffStateAxis[] = ['deactivated', 'platform-unavailable'];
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

  const tick = (): Promise<void> => {
    const deps: NewsletterMaintenanceJobDeps = {
      isPresent: () => effectiveState.isPresent('newsletter'),
      erasure: h.container.resolve('newsletterErasureService') as NewsletterMaintenanceJobDeps['erasure'],
      log: { warn: () => undefined },
    };
    return runWithoutTenantContext(() => runNewsletterMaintenanceJob(deps));
  };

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
    expect(audit[0]!.state_after).toEqual({ deletedSubscribers: 1, deletedConsentRecords: 1 });
    expect(JSON.stringify(audit)).not.toContain(doomed.email);
  });

  it('a sign-up made while registering belongs to the account: the delete question finds it, the anonymisation erases it', async () => {
    const email = `registered-${RUN}@newsletter-erasure.test`;
    emails.push(email);
    const allowRegistration = (allowed: boolean) =>
      h.settings.adminService.setValueForAllChannels('customers.allow_registration_without_organization', allowed, null, {
        actorAdminUserId: null,
      });
    await allowRegistration(true);
    const registered = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: { email, password: 'a-long-Password-1', firstName: 'News', lastName: 'Letter', acceptedTermsVersion: 'v1' },
    });
    await allowRegistration(false);
    expect(registered.statusCode, registered.body).toBe(201);
    const accountId = (registered.json() as { data: { customerAccount: { id: string } } }).data.customerAccount.id;
    accounts.push(accountId);
    const signedUp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/newsletter/subscribe',
      cookies: Object.fromEntries(registered.cookies.map((cookie) => [cookie.name, cookie.value])),
      payload: { consents: ['newsletter_marketing'], source: 'registration' },
    });
    expect(signedUp.statusCode, signedUp.body).toBe(200);

    const question = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/newsletter/subscribers?customerAccountId=${accountId}`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    const { items } = (question.json() as { data: { items: Array<{ id: string; email: string }> } }).data;
    expect(items).toEqual([expect.objectContaining({ email })]);

    await softDelete(accountId);
    expect(await sweep()).toBeGreaterThanOrEqual(1);
    expect(await exists(items[0]!.id)).toBe(false);
    expect(await recordCount(items[0]!.id)).toBe(0);
    expect(await suppressed(email)).toBe(true);
  });

  it('keeps the subscriber of an account that is only soft-deleted (restorable)', async () => {
    const pending = await account('pending', false);
    await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [pending.id]);
    const kept = await subscriberOf(pending.id, pending.email);
    await sweep();
    await tick();
    expect(await exists(kept)).toBe(true);
  });

  it.each(AXES)(
    'with the newsletter off (%s) the subscriber stays through the sweep; the first tick after its return erases it',
    async (axis) => {
      const missed = await account(`missed-${axis}`, false);
      const owned = await subscriberOf(missed.id, missed.email);
      await softDelete(missed.id);

      await withModuleOff('newsletter', axis, async () => {
        expect(await sweep()).toBeGreaterThanOrEqual(1);
        await tick();
        expect(await exists(owned)).toBe(true);
      });
      const [anonymised] = await sql<Array<{ anonymized_at: Date | null }>>(
        `select "anonymized_at" from "customer_accounts" where "id" = ?`,
        [missed.id],
      );
      expect(anonymised!.anonymized_at).not.toBeNull();
      expect(await exists(owned)).toBe(true);

      await tick();
      expect(await exists(owned)).toBe(false);
      expect(await recordCount(owned)).toBe(0);
      expect(await suppressed(missed.email)).toBe(true);
    },
  );

  it('reconciles the subscriber of an account that no longer resolves', async () => {
    const vanished = await subscriberOf(randomUUID(), `vanished-${RUN}@newsletter-erasure.test`);
    const live = await account('live', false);
    const liveSubscriber = await subscriberOf(live.id, live.email);

    await tick();

    expect(await exists(vanished)).toBe(false);
    expect(await exists(liveSubscriber)).toBe(true);
  });
});
