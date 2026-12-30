import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QuoteRequestHistory, ReassignmentResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { PLATFORM_ADMIN_ROLE_ID } from '../../helpers/seed-admins.js';
import { bindOrganizationToDefaultChannel } from '../../helpers/sales-channel-access.js';
import { withModulesDeactivated } from '../../helpers/modules-deactivated.js';
import { shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * `specs/228-bulk-owner-reassignment/` T017, T019, T022 — what the selection action on quotes does
 * beyond its answer: the bell (FR-030, SC-003), two actions racing over the same quotes (FR-019),
 * and what an assignment must leave alone — the quote's expiry and the customer's history (R-12).
 */
describe('228 — quotes in bulk: bell, race, expiry [integration]', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const QR = '/api/v1/admin/quote-requests';
  const PLATFORM = { b2b_session: 'stub-admin-session' };
  const CUSTOMER = { b2b_session: 'stub-customer-session' };
  const people = { a: '', b: '', c: '' };

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);
  const raise = async (extra: Record<string, unknown> = {}): Promise<string> => {
    const res = await withModulesDeactivated(['product_visibility_rules'], () =>
      h.app.inject({
        method: 'POST',
        url: QR,
        cookies: PLATFORM,
        payload: {
          organizationId: TEST_ORGANIZATION_ID,
          customerAccountId: TEST_CUSTOMER_ID,
          items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
          ...extra,
        },
      }),
    );
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };
  /** `count` quotes held by `holder`, set in the row: how they came to A is not under test. */
  const heldBy = async (holder: string, count: number, extra: Record<string, unknown> = {}): Promise<string[]> => {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) ids.push(await raise(extra));
    await sql(`update "quote_requests" set "assigned_admin_user_id" = ? where "id" in (?)`, [holder, ids]);
    return ids;
  };
  const bulk = async (toAdminUserId: string, ids: readonly string[], expectedAdminUserId: string | null) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${QR}/bulk/assign`,
      cookies: PLATFORM,
      payload: { toAdminUserId, records: ids.map((id) => ({ id, expectedAdminUserId })) },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: ReassignmentResult }).data;
  };
  const bellOf = (adminUserId: string) =>
    sql<{ subject_type: string | null; subject_id: string | null; title: string; body: string | null; link_path: string | null; read_at: Date | null; body_message: { key: string; params?: Record<string, unknown> } | null }>(
      `select "subject_type", "subject_id", "title", "body", "link_path", "read_at", "body_message"
         from "admin_notifications" where "target_admin_user_id" = ? and "kind" = 'quote_requests.bulk_assigned'`,
      [adminUserId],
    );
  const holders = (ids: readonly string[]) =>
    sql<{ id: string; assigned_admin_user_id: string | null }>(
      `select "id", "assigned_admin_user_id" from "quote_requests" where "id" in (?)`,
      [ids],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    await withSystemScope('228: seed the bulk-assign people', async () => {
      const em = h.orm.em.fork();
      const admin = (label: string) =>
        em.create(AdminUser, {
          email: `228-int-${label}-${stamp}@bulk.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: PLATFORM_ADMIN_ROLE_ID,
          firstName: '228',
          lastName: label,
        } as Partial<AdminUser> as AdminUser);
      const created = { a: admin('a'), b: admin('b'), c: admin('c') };
      await em.persist(Object.values(created)).flush();
      for (const [key, person] of Object.entries(created)) people[key as keyof typeof people] = person.id;
    });
    await bindOrganizationToDefaultChannel(h, TEST_ORGANIZATION_ID);
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('tells the recipient and the person replaced once each about 60 quotes, naming none of them', async () => {
    const ids = await heldBy(people.a, 60);

    const result = await bulk(people.b, ids, people.a);

    expect(result.counts.moved).toBe(60);
    // One entry each, about the recipient's own list and a count: no quote is its subject or named in it.
    expect(await bellOf(people.b)).toEqual([
      expect.objectContaining({
        read_at: null,
        subject_type: null,
        subject_id: null,
        title: 'Quote requests were assigned to you',
        body: 'Quote requests: 60',
        body_message: expect.objectContaining({ key: 'notifications.bulk_assigned.recipient.body', params: { quotes: 60 } }),
        link_path: '/quote-requests?scope=mine',
      }),
    ]);
    expect(await bellOf(people.a)).toEqual([
      expect.objectContaining({
        read_at: null,
        subject_type: null,
        subject_id: null,
        title: 'Quote requests were reassigned',
        body: 'Quote requests: 60, now assigned to 228 b',
        body_message: expect.objectContaining({ params: { quotes: 60, recipient: '228 b' } }),
        link_path: null,
      }),
    ]);
    // The actor is told nothing.
    expect(await bellOf(TEST_ADMIN_ID)).toEqual([]);
  }, 120_000);

  it('writes no bell entry while admin_notifications is off, and still moves the quotes', async () => {
    const ids = await heldBy(people.a, 3);
    const before = (await bellOf(people.c)).length;

    const result = await withModulesDeactivated(['admin_notifications'], () => bulk(people.c, ids, people.a));

    expect(result.counts.moved).toBe(3);
    expect((await holders(ids)).every((row) => row.assigned_admin_user_id === people.c)).toBe(true);
    expect(await bellOf(people.c)).toHaveLength(before);
  });

  it('leaves each quote with one of two racing actions, and the other reports it as no longer held', async () => {
    const ids = await heldBy(people.a, 10);

    const [toB, toC] = await Promise.all([bulk(people.b, ids, people.a), bulk(people.c, ids, people.a)]);

    const held = new Map((await holders(ids)).map((row) => [row.id, row.assigned_admin_user_id]));
    for (const id of ids) {
      const winner = held.get(id) === people.b ? toB : toC;
      const loser = winner === toB ? toC : toB;
      expect([people.b, people.c]).toContain(held.get(id));
      expect(winner.records.find((record) => record.id === id)).toEqual({ id, outcome: 'moved' });
      expect(loser.records.find((record) => record.id === id)).toEqual({ id, outcome: 'skipped', reason: 'no_longer_held' });
    }
    const entries = await sql<{ n: string }>(
      `select count(*) as n from "audit_log_entries" where "action" = 'quote_request.assign' and "object_id" in (?)`,
      [ids],
    );
    expect(Number(entries[0]?.n)).toBe(ids.length);
  });

  it('shows one assignment in the admin history and moves neither the expiry of a shared quote nor anything its customer reads', async () => {
    const [id] = await heldBy(people.a, 1, { expiresInDays: 14 });
    const shared = await shareQuoteRequestForTest(h.app, id!);
    expect(shared.expiresAt).not.toBeNull();
    const customerView = async () => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: CUSTOMER });
      expect(res.statusCode, res.body).toBe(200);
      const { version: _version, updatedAt: _updatedAt, ...rest } = (res.json() as { data: Record<string, unknown> }).data;
      return rest;
    };
    const events = () => sql<{ n: string }>(`select count(*) as n from "quote_request_events" where "quote_request_id" = ?`, [id]);
    // The first read marks the revision seen, which changes what the next read compares against.
    await customerView();
    const [beforeEvents, beforeView] = [await events(), await customerView()];

    const result = await bulk(people.b, [id!], people.a);

    expect(result.counts.moved).toBe(1);
    // Asked again, the quote is as asked: unchanged, and no second entry.
    expect((await bulk(people.b, [id!], people.a)).counts.unchanged).toBe(1);
    const history = await h.app.inject({ method: 'GET', url: `${QR}/${id}/history`, cookies: PLATFORM });
    expect(history.statusCode, history.body).toBe(200);
    const assigned = (history.json() as { data: QuoteRequestHistory }).data.entries.filter((entry) => entry.kind === 'assigned');
    expect(assigned).toEqual([
      expect.objectContaining({
        actor: expect.objectContaining({ kind: 'admin', adminUserId: TEST_ADMIN_ID }),
        assignment: {
          from: { adminUserId: people.a, name: '228 a' },
          to: { adminUserId: people.b, name: '228 b' },
          operationId: result.operationId,
        },
      }),
    ]);
    expect(await events()).toEqual(beforeEvents);
    expect(await customerView()).toEqual(beforeView);
    const [row] = await sql<{ expires_at: string | Date }>(`select "expires_at" from "quote_requests" where "id" = ?`, [id]);
    expect(new Date(row!.expires_at).toISOString()).toBe(shared.expiresAt);
  });
});
