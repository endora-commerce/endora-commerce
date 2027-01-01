import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the start of an impersonation is an access event: it changes
 * no data beyond the session `auth` mints after the entry commits, and the
 * `admin_impersonation_reasons` row it may write is the entry's own free text,
 * kept out of the log (#470, `audit-state.md` §3 `valueChangeId`). So the
 * entry stays hand-written where the start is decided, and this test pins it
 * exactly as both start routes record it — `admin_users`' Organization route
 * and `customers`' customer route — so the access event's row cannot drift:
 * one entry per start, naming the administrator, the impersonated customer,
 * the request's network details and the shape of the reason.
 */
describe('impersonation.start entry, both start routes (#2474)', () => {
  let h: BackendServerHandle;
  const reasonIds: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (h && reasonIds.length > 0) {
      await withSystemScope('#2474 contract test: clean up its reason rows', () =>
        h
          .em()
          .getConnection()
          .execute(
            `delete from "admin_impersonation_reasons" where "id" in (${reasonIds.map(() => '?').join(', ')})`,
            reasonIds,
          ),
      );
    }
    await teardownBackendServer(h);
  });

  const ROUTES = [
    {
      name: "admin_users' Organization route",
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
      payload: (reason?: string) => ({ customerAccountId: TEST_CUSTOMER_ID, ...(reason ? { reason } : {}) }),
      organizationScoped: true,
    },
    {
      name: "customers' customer route",
      url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/impersonate`,
      payload: (reason?: string) => (reason ? { reason } : {}),
      organizationScoped: false,
    },
  ] as const;

  async function start(route: (typeof ROUTES)[number], reason: string | undefined) {
    const userAgent = `imp-start-2474/${randomUUID()}`;
    const res = await h.app.inject({
      method: 'POST',
      url: route.url,
      payload: route.payload(reason),
      remoteAddress: '203.0.113.74',
      headers: { 'user-agent': userAgent },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const entries = await h.em().fork().find(AuditLogEntry, { userAgent });
    return entries;
  }

  async function reasonRowId(reason: string): Promise<string> {
    const [row] = await withSystemScope('#2474 contract test: find its reason row', () =>
      h
        .em()
        .getConnection()
        .execute<Array<{ id: string }>>(`select "id" from "admin_impersonation_reasons" where "reason" = ?`, [reason]),
    );
    expect(row?.id).toBeDefined();
    reasonIds.push(row!.id);
    return row!.id;
  }

  for (const route of ROUTES) {
    describe(route.name, () => {
      it('records one entry, with a reason: the administrator, the customer, the network details and the reason by id', async () => {
        const reason = `S2474 start reason ${randomUUID().slice(0, 8)}`;
        const entries = await start(route, reason);
        const valueChangeId = await reasonRowId(reason);

        expect(entries).toHaveLength(1);
        const entry = entries[0]!;
        expect({
          action: entry.action,
          objectType: entry.objectType,
          objectId: entry.objectId,
          actorAdminUserId: entry.actorAdminUserId ?? null,
          impersonatedCustomerAccountId: entry.impersonatedCustomerAccountId ?? null,
          actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
          stateBefore: entry.stateBefore ?? null,
          stateAfter: entry.stateAfter ?? null,
          ipAddress: entry.ipAddress ?? null,
        }).toEqual({
          action: 'impersonation.start',
          objectType: 'customer_account',
          objectId: TEST_CUSTOMER_ID,
          actorAdminUserId: TEST_ADMIN_ID,
          impersonatedCustomerAccountId: TEST_CUSTOMER_ID,
          actorCustomerAccountId: null,
          stateBefore: null,
          stateAfter: {
            hasReason: true,
            reasonLength: reason.length,
            organizationScoped: route.organizationScoped,
            valueChangeId,
          },
          ipAddress: '203.0.113.74',
        });
        expect(entry.requestId ?? '').not.toBe('');
      });

      it('records one entry, without a reason: no reason length and no reason row', async () => {
        const entries = await start(route, undefined);

        expect(entries).toHaveLength(1);
        const entry = entries[0]!;
        expect(entry.action).toBe('impersonation.start');
        expect(entry.objectId).toBe(TEST_CUSTOMER_ID);
        expect(entry.actorAdminUserId ?? null).toBe(TEST_ADMIN_ID);
        expect(entry.impersonatedCustomerAccountId ?? null).toBe(TEST_CUSTOMER_ID);
        expect(entry.stateBefore ?? null).toBeNull();
        expect(entry.stateAfter ?? null).toEqual({ hasReason: false, organizationScoped: route.organizationScoped });
        expect(entry.ipAddress ?? null).toBe('203.0.113.74');
      });
    });
  }
});
