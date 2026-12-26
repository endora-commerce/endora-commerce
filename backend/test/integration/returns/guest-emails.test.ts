import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { ADMIN_COOKIE, resetReturnGraph } from './helpers.js';
import { complaintReasonId } from './off-platform-fixtures.js';
import { captureReturnsNotificationJobs, processReturnsNotification, type CapturedReturnsJob } from './notification-jobs.js';
import { allowGuests, fileGuestCase, track, trackingTokenOf } from './guest-fixtures.js';

/**
 * `specs/181-guest-complaints/` T037 (US2; FR-044, FR-072; research R-5, R-7): every
 * e-mail about a guest's case is the guest twin, sent to the verified address with the
 * **current** tracking link — and nothing is sent once the guest's data is erased.
 */
describe('returns — the e-mails of a guest’s case', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  let reasonId: string;
  let undo: () => Promise<void>;
  const jobs: CapturedReturnsJob[] = [];

  const mailsFor = (kind: string, id: string) =>
    mailer.sent.filter((m) => m.meta?.['kind'] === kind && m.meta?.['returnCaseId'] === id);
  const linkOf = (caseId: string, version: number) => `http://localhost:3000/returns/track/${trackingTokenOf(h, caseId, version)}`;

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer, moduleOverrides: captureReturnsNotificationJobs(jobs) });
    await resetReturnGraph(h.em());
    reasonId = await complaintReasonId(h.em());
    undo = await allowGuests(h);
  });
  afterAll(async () => {
    await undo();
    await teardownBackendServer(h);
  });

  const admin = (method: 'POST' | 'PATCH', url: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  async function notifiedComment(caseId: string, body: string): Promise<void> {
    const res = await admin('POST', `/api/v1/admin/returns/${caseId}/comments`, { body, isCustomerVisible: true, notifyCustomer: true });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    const job = jobs.find((j) => j.kind === 'comment_notify' && j.returnCaseCommentId === id);
    expect(job).toBeTruthy();
    await processReturnsNotification(h, job!);
  }

  it('sends a notified comment as the guest twin with the tracking link', async () => {
    const filed = await fileGuestCase(h, reasonId);
    await notifiedComment(filed.caseId, 'We need a photo of the label');
    const mails = mailsFor('return_guest_comment_added', filed.caseId);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe(filed.email);
    expect(mails[0]!.text).toContain('We need a photo of the label');
    expect(mails[0]!.text).toContain(linkOf(filed.caseId, 1));
    expect(mailsFor('return_comment_added', filed.caseId)).toHaveLength(0);
  });

  it('sends the authorization, the status entry and the rejection as guest twins', async () => {
    const res = await admin('PATCH', '/api/v1/admin/returns/statuses/received', { notifyCustomerOnEntry: true });
    expect(res.statusCode).toBe(200);
    try {
      const filed = await fileGuestCase(h, reasonId);
      const authorized = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/authorize`);
      expect(authorized.statusCode, authorized.body).toBe(200);
      const rma = (authorized.json() as { data: { rmaNumber: string } }).data.rmaNumber;
      const auth = mailsFor('return_guest_authorized', filed.caseId);
      expect(auth).toHaveLength(1);
      expect(auth[0]!.to).toBe(filed.email);
      expect(auth[0]!.text).toContain(rma);
      expect(auth[0]!.text).toContain(linkOf(filed.caseId, 1));
      expect(mailsFor('return_authorized', filed.caseId)).toHaveLength(0);

      const moved = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/transition`, { to: 'received' });
      expect(moved.statusCode, moved.body).toBe(200);
      const job = jobs.find((j) => j.kind === 'status_entered' && j.returnCaseId === filed.caseId);
      expect(job).toBeTruthy();
      await processReturnsNotification(h, job!);
      const status = mailsFor('return_guest_status_entered', filed.caseId);
      expect(status).toHaveLength(1);
      expect(status[0]!.to).toBe(filed.email);
      expect(status[0]!.text).toContain(linkOf(filed.caseId, 1));

      const rejected = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/reject`, { reason: 'Damaged by use' });
      expect(rejected.statusCode, rejected.body).toBe(200);
      const reject = mailsFor('return_guest_rejected', filed.caseId);
      expect(reject).toHaveLength(1);
      expect(reject[0]!.text).toContain('Damaged by use');
      expect(reject[0]!.text).toContain(linkOf(filed.caseId, 1));
    } finally {
      await admin('PATCH', '/api/v1/admin/returns/statuses/received', { notifyCustomerOnEntry: false });
    }
  });

  // Issue #3284 — one e-mail says how the case was settled, and the shop's own note stays with the shop.
  it('tells the guest once how the complaint was settled, also on the tracking page, never the internal note', async () => {
    const entry = await admin('PATCH', '/api/v1/admin/returns/statuses/resolved', { notifyCustomerOnEntry: true });
    expect(entry.statusCode, entry.body).toBe(200);
    try {
      const filed = await fileGuestCase(h, reasonId);
      expect((await admin('POST', `/api/v1/admin/returns/${filed.caseId}/authorize`)).statusCode).toBe(200);
      const settled = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/settlement`, {
        lines: [],
        resolutionType: 'settled_outside',
        resolutionNote: 'Difficult customer',
      });
      expect(settled.statusCode, settled.body).toBe(200);

      const own = jobs.filter((j) => 'returnCaseId' in j && j.returnCaseId === filed.caseId && j.kind !== 'case_submitted');
      expect(own).toEqual([{ kind: 'case_settled', returnCaseId: filed.caseId }]);
      await processReturnsNotification(h, own[0]!);
      const mails = mailsFor('return_guest_settled', filed.caseId);
      expect(mails).toHaveLength(1);
      expect(mails[0]!.to).toBe(filed.email);
      expect(mails[0]!.text).toMatch(/settled outside the shop|poza sklepem/);
      expect(mails[0]!.text).toContain(linkOf(filed.caseId, 1));
      expect(JSON.stringify(mails[0])).not.toContain('Difficult customer');

      const page = await track(h, trackingTokenOf(h, filed.caseId, 1));
      expect(page.statusCode, page.body).toBe(200);
      expect((page.json() as { data: { resolutionType: string } }).data.resolutionType).toBe('settled_outside');
      expect(page.body).not.toContain('Difficult customer');
    } finally {
      await admin('PATCH', '/api/v1/admin/returns/statuses/resolved', { notifyCustomerOnEntry: false });
    }
  });

  it('carries the new link in the next e-mail after a reissue', async () => {
    const filed = await fileGuestCase(h, reasonId);
    const reissued = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/guest/tracking-link`, {});
    expect(reissued.statusCode, reissued.body).toBe(200);
    await notifiedComment(filed.caseId, 'After the new link');
    const mails = mailsFor('return_guest_comment_added', filed.caseId);
    expect(mails.at(-1)!.text).toContain(linkOf(filed.caseId, 2));
    expect(mails.at(-1)!.text).not.toContain(linkOf(filed.caseId, 1));
  });

  // Issue #3206 — the authorization is sent by the request, the comment by the queue's job.
  it('links the case’s own channel when that channel has a Storefront URL', async () => {
    const filed = await fileGuestCase(h, reasonId);
    const [channel] = (await h.em().execute(
      `select sc."code", sc."id" from "return_cases" rc join "sales_channels" sc on sc."id" = rc."sales_channel_id" where rc."id" = ?`,
      [filed.caseId],
    )) as Array<{ code: string; id: string }>;
    const code = 'sales_channels.storefront_url';
    await h.settings.adminService.setValueForSubset(code, [channel!.code], 'https://second.returns.test/', null, {
      actorAdminUserId: null,
    });
    try {
      await notifiedComment(filed.caseId, 'From the second shop');
      const authorized = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/authorize`);
      expect(authorized.statusCode, authorized.body).toBe(200);
      const link = `https://second.returns.test/returns/track/${trackingTokenOf(h, filed.caseId, 1)}`;
      expect(mailsFor('return_guest_comment_added', filed.caseId).at(-1)!.text).toContain(link);
      expect(mailsFor('return_guest_authorized', filed.caseId).at(-1)!.text).toContain(link);
    } finally {
      await h.em().execute(
        `delete from "setting_values" where "sales_channel_id" = ? and "setting_id" = (select "id" from "settings" where "code" = ?)`,
        [channel!.id, code],
      );
      await h.settings.cache.invalidate(code);
    }
  });

  it('sends nothing once the guest’s data is erased (FR-072)', async () => {
    const filed = await fileGuestCase(h, reasonId);
    await h
      .em()
      .getConnection()
      .execute(`update "return_cases" set "personal_data_erased_at" = now(), "contact" = null, "return_address" = null where "id" = ?`, [
        filed.caseId,
      ]);
    await notifiedComment(filed.caseId, 'Nobody reads this');
    const rejected = await admin('POST', `/api/v1/admin/returns/${filed.caseId}/reject`, { reason: 'Too late' });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(mailer.sent.filter((m) => m.meta?.['returnCaseId'] === filed.caseId && m.meta?.['kind'] !== 'return_new_case')).toEqual([]);
    expect(mailer.sent.filter((m) => m.to === filed.email)).toEqual([]);
  });
});
