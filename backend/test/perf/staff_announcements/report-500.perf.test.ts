// perf-weight: fast — about 10 s locally (2026-12-15: seeding and publishing to 500 accounts, then one report read of 48 ms); not yet timed on the CI runner.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { staffAnnouncementReportResponseSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import {
  ADMIN,
  makeRole,
  publish,
  switchOnStaffAnnouncements,
} from '../../integration/staff_announcements/fixtures.js';

/**
 * SC-004 — the read report of an announcement with 500 recipients answers in
 * under two seconds (`specs/212-staff-announcements/` tasks.md T041).
 *
 * Seeds one role of 500 active accounts, publishes to it, then mixes the
 * states straight in the database: a third read, a third of those also
 * acknowledged, a tenth of the accounts deactivated.
 *
 * Environment:
 *   PERF_RUN — set to 'true' to run; otherwise skipped.
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const RECIPIENTS = 500;
const BUDGET_MS = 2_000;

describe.skipIf(!shouldRun)('staff_announcements — the read report at 500 recipients (SC-004)', () => {
  let h: BackendServerHandle;
  let announcementId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
    const role = await makeRole(h, []);
    const em = h.em();
    const ids: string[] = [];
    for (let i = 0; i < RECIPIENTS; i += 1) {
      const admin = em.create(AdminUser, {
        email: `sa-perf-${role.id.slice(0, 8)}-${i}@example.test`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: 'Perf',
        lastName: String(i).padStart(3, '0'),
        status: 'active',
      } as never);
      em.persist(admin);
      ids.push((admin as { id: string }).id);
    }
    await em.flush();

    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement: true });
    announcementId = published.id;
    expect(published.recipientCount).toBe(RECIPIENTS);

    const connection = h.em().getConnection();
    const mark = async (column: 'first_read_at' | 'acknowledged_at', who: string[]) =>
      connection.execute(
        `update staff_announcement_recipients set ${column} = now()
          where announcement_id = ? and admin_user_id in (${who.map(() => '?').join(', ')})`,
        [announcementId, ...who],
      );
    await mark('first_read_at', ids.filter((_, i) => i % 3 === 0));
    await mark('acknowledged_at', ids.filter((_, i) => i % 9 === 0));
    await h
      .em()
      .nativeUpdate(AdminUser, { id: { $in: ids.filter((_, i) => i % 10 === 5) } }, { status: 'inactive' } as never);
  }, 300_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it(`answers GET …/report in under ${BUDGET_MS} ms`, async () => {
    const started = performance.now();
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/staff-announcements/${announcementId}/report`,
      cookies: ADMIN,
    });
    const elapsed = performance.now() - started;
    expect(res.statusCode, res.body).toBe(200);
    const body = staffAnnouncementReportResponseSchema.parse(res.json());
    expect(body.rows).toHaveLength(RECIPIENTS);
    const { totals } = body;
    expect((totals.acknowledged as number) + totals.outstanding + totals.noLongerActive).toBe(totals.recipients);
    console.warn(`[perf] staff announcement report, ${RECIPIENTS} recipients: ${elapsed.toFixed(0)} ms`);
    expect(elapsed).toBeLessThan(BUDGET_MS);
  });
});
