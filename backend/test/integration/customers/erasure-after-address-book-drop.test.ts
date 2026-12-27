import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AUDIT_ERASED_MARKER } from '@endora-commerce/contracts';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import type { AnonymizationSweepWorker } from '../../../../packages/modules/customers/src/backend/workers/anonymization-sweep-worker.js';

const DAY_MS = 86_400_000;

/**
 * The sweep's `AnonymizationSweepError`, told by its name: the composed module
 * runs from the package's `dist`, so the class is not the one `src` exports.
 */
function sweepFailures(error: unknown): ReadonlyArray<{ customerAccountId: string; error: unknown }> {
  if (!(error instanceof Error) || error.name !== 'AnonymizationSweepError') throw error;
  return (error as unknown as { failures: ReadonlyArray<{ customerAccountId: string; error: unknown }> }).failures;
}

/**
 * `specs/173-b2c-address-book-merge/` release 2 — erasing a customer still works
 * once `customer_addresses` is dropped, and still covers the Organization's
 * addresses (OD-7, FR-013).
 *
 * Everything is the composed platform's: the customer signs up on the
 * storefront (so the account stands in a real personal Organization), saves
 * addresses through `/organizations/mine/addresses`, an operator deletes the
 * account, and the retention sweep the `customers` composition built runs past
 * the window. The personal Organization's addresses — the live one and the one
 * the customer removed — are blanked and soft-deleted, their audit history is
 * erased, and the account is anonymised, with no table of the retired book
 * left to read.
 */
describe('customers — erasure after the personal address book is dropped (spec 173 release 2)', () => {
  let h: BackendServerHandle;
  let customerId: string;
  let organizationId: string;
  const addressIds: string[] = [];
  /** Entries about the retired book written before 0.110.0: one by the customer, one by an operator. */
  const retiredEntries = { own: randomUUID(), byOperator: randomUUID() };

  const PERSONAL = {
    recipientName: 'Ewa Prywatna R2',
    street: 'ul. Ukryta 173',
    city: 'Gdańsk',
    postalCode: '80-173',
    country: 'PL',
    phone: '+48 600 173 173',
  };

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute<T[]>(query, params);

  function cookieFromResponse(setCookie: string | string[] | undefined): string {
    const raw = Array.isArray(setCookie) ? setCookie.join('\n') : String(setCookie ?? '');
    const m = raw.match(/b2b_session=([^;]+)/);
    if (!m) throw new Error(`no b2b_session cookie in: ${raw}`);
    return decodeURIComponent(m[1]!);
  }

  function composedSweeper(): AnonymizationSweepWorker {
    return (
      h.container.cradle as unknown as {
        customers: { handle(): { anonymizationSweepWorker: AnonymizationSweepWorker } };
      }
    ).customers.handle().anonymizationSweepWorker;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([customersManifest.settings!]);
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/customers.allow_registration_without_organization/value',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { scope: 'all', value: true },
    });
    const reg = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: {
        email: `erasure-r2-${Date.now()}@example.test`,
        password: 'a-very-strong-pass',
        firstName: 'Ewa',
        lastName: 'Prywatna',
        acceptedTermsVersion: 'v1',
      },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    const cookie = cookieFromResponse(reg.headers['set-cookie']);
    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me/customer', cookies: { b2b_session: cookie } });
    const profile = (me.json() as { data: { id: string; organizationId: string } }).data;
    customerId = profile.id;
    organizationId = profile.organizationId;

    for (const kind of ['delivery', 'billing'] as const) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/organizations/mine/addresses',
        cookies: { b2b_session: cookie },
        payload: { ...PERSONAL, kind, isDefault: true },
      });
      expect(res.statusCode, res.body).toBe(201);
      addressIds.push((res.json() as { data: { id: string } }).data.id);
    }
    // One the customer removed before the account went: a soft-deleted row still holding the data.
    const removed = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/organizations/mine/addresses/${addressIds[1]}`,
      cookies: { b2b_session: cookie },
    });
    expect(removed.statusCode, removed.body).toBe(204);

    // What a pre-0.110.0 instance holds about the retired book: entries whose
    // row ids went with the table. One the customer wrote about their own
    // address, one an operator wrote about it, in the shape both wrote then.
    const retiredAddressId = randomUUID();
    await sql(
      `insert into "audit_log_entries" ("id", "acted_at", "action", "object_type", "object_id",
         "state_before", "state_after", "ip_address", "user_agent", "actor_customer_account_id")
       values (?, now(), 'customer_address.update', 'customer_address', ?, null, ?::jsonb, '203.0.113.73', 'Mozilla/5.0 (customer)', ?),
              (?, now(), 'customer_address.create', 'customer_address', ?, null, ?::jsonb, '198.51.100.73', 'Mozilla/5.0 (operator)', null)`,
      [
        retiredEntries.own, retiredAddressId, JSON.stringify({ customerAccountId: customerId, kind: 'delivery' }), customerId,
        retiredEntries.byOperator, retiredAddressId, JSON.stringify({ customerAccountId: customerId, kind: 'billing' }),
      ],
    );

    const del = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/customers/${customerId}`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(del.statusCode, del.body).toBe(200);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('runs on a database without customer_addresses', async () => {
    const [row] = await sql<{ present: boolean }>(`select to_regclass('customer_addresses') is not null as "present"`);
    expect(row!.present).toBe(false);
  });

  it("anonymises the account and blanks and soft-deletes every address of its personal Organization, with their history", async () => {
    // Past the default 365-day window. The work list is the whole database's,
    // so only this subject's outcome is this file's to judge.
    try {
      await composedSweeper().sweep(new Date(Date.now() + 400 * DAY_MS));
    } catch (error) {
      const ours = sweepFailures(error).filter((failure) => failure.customerAccountId === customerId);
      expect(ours.map((failure) => String(failure.error))).toEqual([]);
    }

    const [account] = await sql<{ anonymized: boolean }>(
      `select "anonymized_at" is not null as "anonymized" from "customer_accounts" where "id" = ?`,
      [customerId],
    );
    expect(account!.anonymized).toBe(true);

    const rows = await sql<Record<string, unknown>>(
      `select "id", "organization_id", "recipient_name", "street", "city", "postal_code", "country", "phone",
              "is_default", "deleted_at"
         from "addresses" where "organization_id" = ? order by "id"`,
      [organizationId],
    );
    expect(rows.map((r) => r['id']).sort()).toEqual([...addressIds].sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        recipient_name: '-',
        street: '-',
        city: '-',
        postal_code: '-',
        country: 'PL',
        phone: null,
        is_default: false,
      });
      expect(row['deleted_at']).not.toBeNull();
    }

    // The history written about those addresses holds none of the values any more.
    const history = await sql<{ state_before: unknown; state_after: unknown }>(
      `select "state_before", "state_after" from "audit_log_entries" where "object_type" = 'address' and "object_id" in (?, ?)`,
      addressIds,
    );
    expect(history.length).toBeGreaterThan(0);
    const serialised = JSON.stringify(history);
    for (const value of [PERSONAL.recipientName, PERSONAL.street, PERSONAL.postalCode, PERSONAL.phone]) {
      expect(serialised).not.toContain(value);
    }
  });

  it("erases the IP and user agent of the retired book's entries the customer wrote, and leaves the operator's", async () => {
    const rows = await sql<{ id: string; ip_address: string | null; user_agent: string | null; state_after: unknown }>(
      `select "id", "ip_address", "user_agent", "state_after" from "audit_log_entries" where "id" in (?, ?)`,
      [retiredEntries.own, retiredEntries.byOperator],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(retiredEntries.own)).toMatchObject({
      ip_address: AUDIT_ERASED_MARKER,
      user_agent: AUDIT_ERASED_MARKER,
      state_after: { customerAccountId: customerId, kind: 'delivery' },
    });
    expect(byId.get(retiredEntries.byOperator)).toMatchObject({
      ip_address: '198.51.100.73',
      user_agent: 'Mozilla/5.0 (operator)',
      state_after: { customerAccountId: customerId, kind: 'billing' },
    });
  });

  it('a second sweep finds nothing left for the subject', async () => {
    try {
      await composedSweeper().sweep(new Date(Date.now() + 401 * DAY_MS));
    } catch (error) {
      expect(sweepFailures(error).map((failure) => failure.customerAccountId)).not.toContain(customerId);
    }
  });
});
