import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  QUOTE_REQUEST_WEBHOOK_EVENT_TYPES,
  RFQ_ASSIGNED_EVENT,
  RFQ_PARTIES_CHANGED_EVENT,
  RfqAssignedEventV1Schema,
  RfqPartiesChangedEventV1Schema,
} from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmAdmin } from '../../helpers/seed-crm.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/209-quote-led-crm/` T039a (A-1, FR-017, FR-019) — `quote_request.change_parties` announces
 * `rfq.parties_changed.v1` and `quote_request.assign` announces `rfq.assigned.v1`: once, after
 * commit, ids only; nothing for a refused write or a no-op; neither is offered to webhooks.
 */
describe('rfq.parties_changed.v1 and rfq.assigned.v1', () => {
  let h: BackendServerHandle;

  function listen(name: string) {
    const seen: Array<{ payload: Record<string, unknown>; committed: unknown }> = [];
    const stop = (h.eventBus as unknown as { on(n: string, fn: (p: unknown) => Promise<void>): () => void }).on(
      name,
      async (payload) => {
        const id = (payload as { rfqId: string }).rfqId;
        // What the handler reads is the committed row.
        const rows = await h
          .em()
          .fork()
          .getConnection()
          .execute(`select "customer_account_id", "assigned_admin_user_id" from "quote_requests" where "id" = ?`, [id]);
        seen.push({ payload: payload as Record<string, unknown>, committed: rows[0] });
      },
    );
    return { seen, stop };
  }

  async function version(id: string): Promise<number> {
    const res = await h.app.inject({ method: 'GET', url: `${QR}/${id}`, cookies: ADMIN });
    return (res.json() as { data: { version: number } }).data.version;
  }

  async function draft(): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function contact(): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `209-party-${randomUUID().slice(0, 8)}@party-events.example`,
      passwordHash: 'x',
      firstName: '209',
      lastName: 'Contact',
    });
    await em.persist(created).flush();
    return created.id;
  }

  const changeParties = async (id: string, payload: Record<string, unknown>, ifMatch?: number) =>
    h.app.inject({
      method: 'PATCH',
      url: `${QR}/${id}/parties`,
      cookies: ADMIN,
      headers: { 'if-match': `"${ifMatch ?? (await version(id))}"` },
      payload,
    });
  const assign = (id: string, adminUserId: string | null) =>
    h.app.inject({ method: 'POST', url: `${QR}/${id}/assign`, cookies: ADMIN, payload: { adminUserId } });

  beforeAll(async () => {
    h = await setupBackendServer();
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('a contact change is announced once, after commit, naming what changed', async () => {
    const id = await draft();
    const next = await contact();
    const { seen, stop } = listen(RFQ_PARTIES_CHANGED_EVENT);
    try {
      const res = await changeParties(id, { customerAccountId: next });
      expect(res.statusCode, res.body).toBe(200);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.committed).toMatchObject({ customer_account_id: next });
      expect(RfqPartiesChangedEventV1Schema.parse(seen[0]!.payload)).toMatchObject({
        rfqId: id,
        organizationId: TEST_ORGANIZATION_ID,
        previousOrganizationId: TEST_ORGANIZATION_ID,
        changed: ['contact'],
      });
    } finally {
      stop();
    }
  });

  it('a no-op party change and a refused one announce nothing', async () => {
    const id = await draft();
    const { seen, stop } = listen(RFQ_PARTIES_CHANGED_EVENT);
    try {
      const same = await changeParties(id, { customerAccountId: TEST_CUSTOMER_ID });
      expect(same.statusCode, same.body).toBe(200);
      const stale = await changeParties(id, { customerAccountId: await contact() }, (await version(id)) + 7);
      expect(stale.statusCode, stale.body).toBe(409);
      expect(seen).toEqual([]);
    } finally {
      stop();
    }
  });

  it('a reassignment is announced; the same assignee again is not', async () => {
    const id = await draft();
    const other = await seedCrmAdmin(h.em(), 'rfq-assign-events', ['rfqs:handle']);
    try {
      expect((await assign(id, TEST_ADMIN_ID)).statusCode).toBe(200);
      const { seen, stop } = listen(RFQ_ASSIGNED_EVENT);
      try {
        const moved = await assign(id, other.adminUserId);
        expect(moved.statusCode, moved.body).toBe(200);
        const again = await assign(id, other.adminUserId);
        expect(again.statusCode, again.body).toBe(200);
        expect(seen).toHaveLength(1);
        expect(seen[0]!.committed).toMatchObject({ assigned_admin_user_id: other.adminUserId });
        expect(RfqAssignedEventV1Schema.parse(seen[0]!.payload)).toMatchObject({
          rfqId: id,
          organizationId: TEST_ORGANIZATION_ID,
          assignedAdminUserId: other.adminUserId,
          previousAdminUserId: TEST_ADMIN_ID,
        });
      } finally {
        stop();
      }
    } finally {
      other.undo();
    }
  });

  it('a refused assignment announces nothing', async () => {
    const id = await draft();
    const { seen, stop } = listen(RFQ_ASSIGNED_EVENT);
    try {
      const res = await assign(id, randomUUID());
      expect(res.statusCode, res.body).toBe(422);
      expect(seen).toEqual([]);
    } finally {
      stop();
    }
  });

  it('neither is offered to webhooks', () => {
    expect(QUOTE_REQUEST_WEBHOOK_EVENT_TYPES as readonly string[]).not.toContain(RFQ_PARTIES_CHANGED_EVENT);
    expect(QUOTE_REQUEST_WEBHOOK_EVENT_TYPES as readonly string[]).not.toContain(RFQ_ASSIGNED_EVENT);
  });
});
