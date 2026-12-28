import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/173-b2c-address-book-merge/` release 2 — `customer_addresses` is
 * dropped, and the audit entries about its rows stay. A history read of such a
 * row through `GET /api/v1/admin/audit-log` (the viewer's record history,
 * filtered by object type and id) still answers, with every entry, its action
 * and its recorded state; the facets still offer the object type; the
 * dashboard's recent activity still answers.
 *
 * The entries are inserted as the platform wrote them: a pre-0.110.0
 * `customer_address.create` by the customer, and the release-1 job's `merge`
 * and `merge_refused`, with no actor.
 */
describe('customers — audit entries about retired personal-book rows stay readable (spec 173 release 2)', () => {
  let h: BackendServerHandle;
  const rowId = randomUUID();
  const movedTo = randomUUID();
  const accountId = randomUUID();
  const ADMIN = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
    const connection = h.em().fork().getConnection();
    const insert = (action: string, before: unknown, after: unknown, actedAt: string, actor: string | null) =>
      connection.execute(
        `insert into "audit_log_entries"
           ("id", "acted_at", "action", "object_type", "object_id", "state_before", "state_after",
            "actor_customer_account_id")
         values (?, ?, ?, 'customer_address', ?, ?::jsonb, ?::jsonb, ?)`,
        [randomUUID(), actedAt, action, rowId, before === null ? null : JSON.stringify(before), JSON.stringify(after), actor],
      );
    await insert('customer_address.create', null, { customerAccountId: accountId, kind: 'delivery' }, '2026-06-01T10:00:00Z', accountId);
    await insert('customer_address.merge_refused', { kind: 'delivery' }, { mergeRefusal: 'DICTIONARY_ENTRY_INACTIVE' }, '2026-11-05T10:00:00Z', null);
    await insert(
      'customer_address.merge',
      { kind: 'delivery' },
      { mergedIntoAddressId: movedTo, deduplicated: false, wasDefault: true },
      '2026-11-06T10:00:00Z',
      null,
    );
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('the record history of a retired row answers every entry, newest first, with its state', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-log?filter[objectType]=customer_address&filter[objectId]=${rowId}`,
      cookies: ADMIN,
    });
    expect(res.statusCode, res.body).toBe(200);
    const rows = (res.json() as {
      data: Array<{ action: string; objectType: string; stateBefore: unknown; stateAfter: unknown; actorCustomerAccountId: string | null }>;
    }).data;
    expect(rows.map((r) => r.action)).toEqual([
      'customer_address.merge',
      'customer_address.merge_refused',
      'customer_address.create',
    ]);
    expect(rows.every((r) => r.objectType === 'customer_address')).toBe(true);
    expect(rows[0]).toMatchObject({
      stateBefore: { kind: 'delivery' },
      stateAfter: { mergedIntoAddressId: movedTo, deduplicated: false, wasDefault: true },
      actorCustomerAccountId: null,
    });
    expect(rows[2]).toMatchObject({ stateAfter: { customerAccountId: accountId, kind: 'delivery' }, actorCustomerAccountId: accountId });
  });

  it('the facets still offer the object type, and recent activity still answers', async () => {
    const facets = await h.app.inject({ method: 'GET', url: '/api/v1/admin/audit-log/facets', cookies: ADMIN });
    expect(facets.statusCode, facets.body).toBe(200);
    expect((facets.json() as { data: { objectTypes: string[] } }).data.objectTypes).toContain('customer_address');

    const recent = await h.app.inject({ method: 'GET', url: '/api/v1/admin/audit-log/recent-activity', cookies: ADMIN });
    expect(recent.statusCode, recent.body).toBe(200);
  });
});
