import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Address } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — a buyer's address book writes, `POST`, `PATCH` and `DELETE`
 * `/api/v1/organizations/mine/addresses`, are the `address.create`,
 * `address.update` and `address.delete` Commands (Constitution XIII). Over
 * HTTP: each write leaves exactly one audit-log entry, naming the buyer who made
 * it, with no IP address or user agent (a customer-caused entry, audit-state.md
 * §7) and names only — never a value or the Organization. A refused write
 * records nothing.
 *
 * What the entries say did not change with the conversion, so this file is a
 * regression guard: it held before it, and it holds the Command Bus's entry to
 * the same shape.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const URL = '/api/v1/organizations/mine/addresses';

describe('Organization address writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own addresses only. Nothing shared is wiped: every assertion
  // below reads audit entries by the id of an address this test created.
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (created.length > 0) await h.em().fork().nativeDelete(Address, { id: { $in: created } });
    await teardownBackendServer(h);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType: 'address', objectId });
  }

  it('a create, an update and a delete each record one entry naming the buyer, names only', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: CUSTOMER,
      payload: {
        kind: 'delivery',
        recipientName: 'C2474-NAME',
        street: 'C2474-STREET',
        city: 'C2474-CITY',
        postalCode: 'C2474-PC',
        country: 'PL',
        phone: '+48247424742',
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    created.push(id);

    const updated = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${id}`,
      cookies: CUSTOMER,
      payload: { street: 'C2474-STREET-2', phone: '+48247424743' },
    });
    expect(updated.statusCode, updated.body).toBe(200);

    const removed = await h.app.inject({ method: 'DELETE', url: `${URL}/${id}`, cookies: CUSTOMER });
    expect(removed.statusCode, removed.body).toBe(204);

    const rows = await entries(id);
    expect(rows.map((r) => r.action).sort()).toEqual(['address.create', 'address.delete', 'address.update']);
    for (const row of rows) {
      expect(row.actorCustomerAccountId).toBe(TEST_CUSTOMER_ID);
      expect(row.actorAdminUserId ?? null).toBeNull();
      expect(row.impersonatedCustomerAccountId ?? null).toBeNull();
      expect(row.ipAddress ?? null).toBeNull();
      expect(row.userAgent ?? null).toBeNull();
    }
    // A NULL state column is loaded as `undefined`, so a missing state is read as `null`.
    const byAction = (action: string) => {
      const row = rows.find((r) => r.action === action);
      return { stateBefore: row?.stateBefore ?? null, stateAfter: row?.stateAfter ?? null };
    };
    expect(byAction('address.create')).toEqual({
      stateBefore: null,
      stateAfter: {
        kind: 'delivery',
        changedFields: ['city', 'country', 'phone', 'postalCode', 'recipientName', 'street'],
      },
    });
    expect(byAction('address.update')).toEqual({
      stateBefore: null,
      stateAfter: { kind: 'delivery', changedFields: ['phone', 'street'] },
    });
    expect(byAction('address.delete')).toEqual({ stateBefore: { kind: 'delivery' }, stateAfter: null });
    const recorded = JSON.stringify(rows.map((r) => [r.stateBefore, r.stateAfter]));
    for (const sentinel of ['C2474', '247424742', '247424743', TEST_ORGANIZATION_ID]) {
      expect(recorded, sentinel).not.toContain(sentinel);
    }
    const stored = await h.em().fork().findOneOrFail(Address, { id });
    expect(stored.deletedAt).toBeInstanceOf(Date);
  });

  it('removes the phone number when it is sent as null (#1294)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: CUSTOMER,
      payload: { kind: 'delivery', recipientName: 'A', street: 'B', city: 'C', postalCode: 'D', country: 'PL', phone: '+48247424744' },
    });
    const { id } = (res.json() as { data: { id: string } }).data;
    created.push(id);
    const cleared = await h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, cookies: CUSTOMER, payload: { phone: null } });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((cleared.json() as { data: { phone: string | null } }).data.phone).toBeNull();
  });

  it('updating or deleting an address that does not exist answers 404 and records nothing', async () => {
    const id = '00000000-0000-4000-8000-00000c247402';
    const updated = await h.app.inject({ method: 'PATCH', url: `${URL}/${id}`, cookies: CUSTOMER, payload: { city: 'X' } });
    expect(updated.statusCode).toBe(404);
    const removed = await h.app.inject({ method: 'DELETE', url: `${URL}/${id}`, cookies: CUSTOMER });
    expect(removed.statusCode).toBe(404);
    expect(await entries(id)).toEqual([]);
  });
});
