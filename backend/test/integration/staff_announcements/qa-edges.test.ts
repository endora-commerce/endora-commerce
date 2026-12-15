import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StaffAnnouncementDetail, StaffAnnouncementReportResponse } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * QA additions for spec 212 checkpoint A — races and edges the author's files
 * leave open: concurrent acknowledge, acknowledge/open racing a withdrawal
 * (FR-017: "stop new reads and acknowledgements"), the FR-014 four-figure rule
 * for an announcement that asks for an acknowledgement when people leave after
 * reading, refusal atomicity, and the title/body limits at the route.
 */

const API = '/api/v1/admin/staff-announcements';
const MINE = '/api/v1/admin/my-announcements';

describe('staff_announcements — QA edges and races', () => {
  let h: BackendServerHandle;

  type Res = { statusCode: number; body: string; json(): unknown };
  const post = (url: string, cookies: Record<string, string>, payload: unknown = {}): Promise<Res> =>
    h.app.inject({ method: 'POST', url, cookies, payload } as never) as unknown as Promise<Res>;
  const sql = <T>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);
  const report = async (id: string, filter = 'all') => {
    const res = await h.app.inject({ method: 'GET', url: `${API}/${id}/report?filter=${filter}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as StaffAnnouncementReportResponse;
  };
  const audits = async (id: string, action: string) =>
    (await h.auditLogService.query({ objectType: 'staff_announcement', objectId: id })).filter(
      (e) => e.action === action,
    ).length;

  const team = async (requiresAcknowledgement: boolean, size = 1) => {
    const role = await makeRole(h, []);
    const people = [];
    for (let i = 0; i < size; i += 1) people.push(await makeAdmin(h, { roleId: role.id }));
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement });
    return { role, people, published };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('two concurrent acknowledgements record one date and one audit entry', async () => {
    const { people, published } = await team(true);
    const [reader] = people as [(typeof people)[0]];
    const [a, b] = await Promise.all([
      post(`${MINE}/${published.id}/acknowledge`, reader.cookies),
      post(`${MINE}/${published.id}/acknowledge`, reader.cookies),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json()).toEqual(b.json());
    expect(await audits(published.id, 'staff_announcement.recipient.acknowledge')).toBe(1);
  });

  it('acknowledge after a real withdrawal is 409 WITHDRAWN even when no acknowledgement was asked for', async () => {
    const { people, published } = await team(false);
    const [reader] = people as [(typeof people)[0]];
    expect((await post(`${API}/${published.id}/withdraw`, ADMIN)).statusCode).toBe(200);
    const res = await post(`${MINE}/${published.id}/acknowledge`, reader.cookies);
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('STAFF_ANNOUNCEMENT_WITHDRAWN');
    const open = await post(`${MINE}/${published.id}/open`, reader.cookies);
    expect(open.statusCode).toBe(404);
  });

  it('FR-017: no read or acknowledgement is recorded after the withdrawal committed, however the calls interleave', async () => {
    const offenders: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const { people, published } = await team(true);
      const [reader] = people as [(typeof people)[0]];
      await Promise.all([
        post(`${MINE}/${published.id}/acknowledge`, reader.cookies),
        post(`${API}/${published.id}/withdraw`, ADMIN),
      ]);
      const [late] = await sql<{ late: boolean }>(
        `select (r.acknowledged_at > a.withdrawn_at or r.first_read_at > a.withdrawn_at) as late
           from staff_announcement_recipients r join staff_announcements a on a.id = r.announcement_id
          where r.announcement_id = ?`,
        [published.id],
      );
      if (late?.late) offenders.push(published.id);
    }
    expect(offenders, 'acknowledged after the withdrawal had committed').toEqual([]);
  });

  // DEFECT (reported, product code untouched): open/acknowledge read the announcement's status
  // without locking it, so a call that queues behind a committing withdrawal's recipient-row
  // writes records a read/acknowledgement AFTER the withdrawal. `it.fails` keeps CI green and
  // flips red when the Commands lock the announcement (as withdraw does) — then drop `.fails`.
  it.fails.each([
    ['acknowledge', 409],
    ['open', 404],
  ] as const)(
    'FR-017 (deterministic interleave): %s that waits behind a committing withdrawal records nothing',
    async (verb, expectedStatus) => {
      const { people, published } = await team(true);
      const [reader] = people as [(typeof people)[0]];
      // The withdraw Command's own writes, held open in a second transaction.
      const tx = h.em().fork();
      await tx.begin();
      await tx.execute(`select id from staff_announcements where id = ? for update`, [published.id]);
      await tx.execute(
        `update staff_announcement_recipients set inactive_at_withdrawal = false where announcement_id = ?`,
        [published.id],
      );
      await tx.execute(`update staff_announcements set status = 'withdrawn', withdrawn_at = now() where id = ?`, [
        published.id,
      ]);
      const pending = post(`${MINE}/${published.id}/${verb}`, reader.cookies);
      await new Promise((resolve) => setTimeout(resolve, 400));
      await tx.commit();
      const res = await pending;
      const [stored] = await sql<{ acknowledged_at: Date | null; first_read_at: Date | null }>(
        `select acknowledged_at, first_read_at from staff_announcement_recipients where announcement_id = ?`,
        [published.id],
      );
      expect(
        { status: res.statusCode, acknowledged: stored?.acknowledged_at ?? null, read: stored?.first_read_at ?? null },
        res.body,
      ).toEqual({ status: expectedStatus, acknowledged: null, read: null });
    },
  );

  it('FR-014 with acknowledgement: deactivated after acknowledging is acknowledged; after only reading, no longer active; the sums hold', async () => {
    const { people, published } = await team(true, 4);
    const [acked, readOnly, untouched, erasedLike] = people as [(typeof people)[0], (typeof people)[0], (typeof people)[0], (typeof people)[0]];
    await post(`${MINE}/${published.id}/acknowledge`, acked.cookies);
    await post(`${MINE}/${published.id}/open`, readOnly.cookies);
    await h.em().nativeUpdate(AdminUser, { id: acked.adminUserId }, { status: 'inactive' } as never);
    await h.em().nativeUpdate(AdminUser, { id: readOnly.adminUserId }, { status: 'inactive' } as never);
    await h.em().nativeUpdate(AdminUser, { id: erasedLike.adminUserId }, { deletedAt: new Date() } as never);

    const all = await report(published.id);
    expect(all.totals).toEqual({ recipients: 4, read: 2, acknowledged: 1, outstanding: 1, noLongerActive: 2 });
    const t = all.totals;
    expect((t.acknowledged ?? 0) + t.outstanding + t.noLongerActive).toBe(t.recipients);
    const stateOf = (id: string) => all.rows.find((r) => r.person?.id === id);
    expect(stateOf(acked.adminUserId)).toMatchObject({ state: 'acknowledged', noLongerActive: false });
    expect(stateOf(readOnly.adminUserId)).toMatchObject({ state: 'read_not_acknowledged', noLongerActive: true });
    expect(stateOf(untouched.adminUserId)).toMatchObject({ state: 'not_read', noLongerActive: false });
    expect((await report(published.id, 'outstanding')).rows.map((r) => r.person?.id)).toEqual([untouched.adminUserId]);
  });

  it('a withdrawn report with acknowledgement stays frozen when a recipient who had not acted is deactivated afterwards', async () => {
    const { people, published } = await team(true, 2);
    const [acked, idle] = people as [(typeof people)[0], (typeof people)[0]];
    await post(`${MINE}/${published.id}/acknowledge`, acked.cookies);
    expect((await post(`${API}/${published.id}/withdraw`, ADMIN)).statusCode).toBe(200);
    const before = await report(published.id);
    await h.em().nativeUpdate(AdminUser, { id: idle.adminUserId }, { status: 'inactive' } as never);
    await h.em().nativeUpdate(AdminUser, { id: acked.adminUserId }, { deletedAt: new Date() } as never);
    const after = await report(published.id);
    expect(after.totals).toEqual(before.totals);
    expect(after.totals).toEqual({ recipients: 2, read: 1, acknowledged: 1, outstanding: 1, noLongerActive: 0 });
    expect(after.announcement.status).toBe('withdrawn');
  });

  it('a refused publish leaves no partial write: no recipient, no bell entry, status and version unchanged', async () => {
    const role = await makeRole(h, []);
    await makeAdmin(h, { roleId: role.id });
    const created = (
      await post(API, ADMIN, { title: 'T', body: 'B', audience: [{ kind: 'role', refId: role.id }] })
    ).json() as StaffAnnouncementDetail;
    const stale = await post(`${API}/${created.id}/publish`, ADMIN, { expectedVersion: created.version + 7 });
    expect(stale.statusCode, stale.body).toBe(409);
    expect((stale.json() as { error: { code: string } }).error.code).toBe('STAFF_ANNOUNCEMENT_VERSION_CONFLICT');
    await h.em().nativeUpdate(AdminUser, { adminRoleId: role.id }, { adminRoleId: null } as never);
    await h.em().nativeDelete(AdminRole, { id: role.id });
    const gone = await post(`${API}/${created.id}/publish`, ADMIN, { expectedVersion: created.version });
    expect(gone.statusCode, gone.body).toBe(422);

    const [stored] = await sql<{ status: string; version: number; recipient_count: number | null }>(
      `select status, version, recipient_count from staff_announcements where id = ?`,
      [created.id],
    );
    expect(stored).toMatchObject({ status: 'draft', version: created.version });
    const [{ n } = { n: -1 }] = await sql<{ n: string }>(
      `select count(*) as n from staff_announcement_recipients where announcement_id = ?`,
      [created.id],
    );
    expect(Number(n)).toBe(0);
    const [{ b } = { b: -1 }] = await sql<{ b: string }>(
      `select count(*) as b from admin_notifications where subject_id = ?`,
      [created.id],
    );
    expect(Number(b)).toBe(0);
  });

  it('title is accepted at 200 characters and refused at 201; body at 20 000 and 20 001', async () => {
    const ok = await post(API, ADMIN, { title: 'a'.repeat(200), body: 'b'.repeat(20_000) });
    expect(ok.statusCode, ok.body.slice(0, 300)).toBe(201);
    const longTitle = await post(API, ADMIN, { title: 'a'.repeat(201) });
    expect(longTitle.statusCode).toBe(400);
    const longBody = await post(API, ADMIN, { body: 'b'.repeat(20_001) });
    expect(longBody.statusCode).toBe(400);
    expect((longBody.json() as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('an unknown or malformed report id never answers 500', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const res = await h.app.inject({ method: 'GET', url: `${API}/${id}/report`, cookies: ADMIN });
      expect([400, 404], `${id}: ${res.body}`).toContain(res.statusCode);
    }
  });
});
