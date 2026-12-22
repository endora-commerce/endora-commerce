import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  myStaffAnnouncementOpenResponseSchema,
  myStaffAnnouncementsListResponseSchema,
  staffAnnouncementAcknowledgeResponseSchema,
  staffAnnouncementAudienceOptionsSchema,
  staffAnnouncementDetailSchema,
  staffAnnouncementListResponseSchema,
  type StaffAnnouncementDetail,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  ADMIN,
  makeAdmin,
  makeRole,
  publish,
  switchOnStaffAnnouncements,
} from '../../integration/staff_announcements/fixtures.js';

/**
 * The management and recipient API shapes of `staff_announcements`
 * (`specs/212-staff-announcements/contracts/admin-api.md` §1, §3; tasks.md
 * T028, T036, T050). The module ships off (FR-022), so the file switches it on first.
 */

const API = '/api/v1/admin/staff-announcements';

/** The platform's error envelope. */
function errorOf(res: { json(): unknown }): { code: string; details?: { fields?: Record<string, string> } } {
  return (res.json() as { error: { code: string; details?: { fields?: Record<string, string> } } }).error;
}

describe('staff_announcements admin API — contract', () => {
  let h: BackendServerHandle;

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
    cookies: Record<string, string> = ADMIN,
  ) => h.app.inject({ method, url, cookies, ...(payload === undefined ? {} : { payload }) });

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('management (US1)', () => {
    it('POST creates a draft and answers 201 with the detail shape', async () => {
      const role = await makeRole(h, ['admin:read']);
      const res = await call('POST', API, {
        title: '  Office closed on Friday  ',
        body: 'The office is closed.',
        audience: [{ kind: 'role', refId: role.id, labelSnapshot: 'client value is dropped' }],
        requiresAcknowledgement: true,
      });
      expect(res.statusCode, res.body).toBe(201);
      const detail = staffAnnouncementDetailSchema.parse(res.json());
      expect(detail).toMatchObject({
        title: 'Office closed on Friday',
        body: 'The office is closed.',
        status: 'draft',
        requiresAcknowledgement: true,
        version: 1,
        recipientCount: null,
        publishedAt: null,
        publishedBy: null,
        withdrawnAt: null,
        withdrawnBy: null,
      });
      expect(detail.audience).toEqual([{ kind: 'role', refId: role.id, labelSnapshot: null }]);
      expect(detail.author.id).toBeTruthy();
    });

    it('POST accepts an empty body — a draft may be incomplete', async () => {
      const res = await call('POST', API, {});
      expect(res.statusCode, res.body).toBe(201);
      const detail = staffAnnouncementDetailSchema.parse(res.json());
      expect(detail).toMatchObject({ title: '', body: '', audience: [], status: 'draft' });
    });

    it('POST refuses a malformed body with 400 VALIDATION_FAILED', async () => {
      const res = await call('POST', API, { audience: [{ kind: 'everyone' }, { kind: 'everyone' }] });
      expect(res.statusCode, res.body).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_FAILED');
    });

    it('GET /:id answers the detail; an unknown id is 404 NOT_FOUND', async () => {
      const created = (await call('POST', API, { title: 'Read me' })).json() as StaffAnnouncementDetail;
      const res = await call('GET', `${API}/${created.id}`);
      expect(res.statusCode, res.body).toBe(200);
      expect(staffAnnouncementDetailSchema.parse(res.json())).toMatchObject({ id: created.id, title: 'Read me' });

      const missing = await call('GET', `${API}/00000000-0000-4000-8000-00000000dead`);
      expect(missing.statusCode).toBe(404);
      expect(errorOf(missing).code).toBe('NOT_FOUND');
    });

    it('PATCH updates a draft with expectedVersion; a stale version is 409 STAFF_ANNOUNCEMENT_VERSION_CONFLICT', async () => {
      const created = (await call('POST', API, { title: 'First' })).json() as StaffAnnouncementDetail;
      const res = await call('PATCH', `${API}/${created.id}`, {
        expectedVersion: created.version,
        title: 'Second',
        body: 'Now with a body',
        audience: [{ kind: 'everyone' }],
      });
      expect(res.statusCode, res.body).toBe(200);
      const updated = staffAnnouncementDetailSchema.parse(res.json());
      expect(updated).toMatchObject({
        title: 'Second',
        body: 'Now with a body',
        audience: [{ kind: 'everyone' }],
        version: created.version + 1,
      });

      const stale = await call('PATCH', `${API}/${created.id}`, { expectedVersion: created.version, title: 'Third' });
      expect(stale.statusCode, stale.body).toBe(409);
      expect(errorOf(stale).code).toBe('STAFF_ANNOUNCEMENT_VERSION_CONFLICT');
      const after = (await call('GET', `${API}/${created.id}`)).json() as StaffAnnouncementDetail;
      expect(after.title).toBe('Second');
    });

    it('GET /audience-options answers everyone and the roles with their active member counts', async () => {
      const role = await makeRole(h, []);
      await makeAdmin(h, { roleId: role.id });
      await makeAdmin(h, { roleId: role.id });
      await makeAdmin(h, { roleId: role.id, status: 'inactive' });
      await makeAdmin(h, { roleId: role.id, deleted: true });
      const res = await call('GET', `${API}/audience-options`);
      expect(res.statusCode, res.body).toBe(200);
      const options = staffAnnouncementAudienceOptionsSchema.parse(res.json());
      expect(options.roles.find((r) => r.id === role.id)).toEqual({
        id: role.id,
        name: role.name,
        activeMemberCount: 2,
      });
      expect(options.everyone.activeMemberCount).toBeGreaterThanOrEqual(2);
    });

    it('POST /:id/publish answers 200 with the published detail', async () => {
      const role = await makeRole(h, []);
      await makeAdmin(h, { roleId: role.id });
      const created = (
        await call('POST', API, {
          title: 'Published',
          body: 'Body',
          audience: [{ kind: 'role', refId: role.id }],
          requiresAcknowledgement: false,
        })
      ).json() as StaffAnnouncementDetail;
      const res = await call('POST', `${API}/${created.id}/publish`, { expectedVersion: created.version });
      expect(res.statusCode, res.body).toBe(200);
      const detail = staffAnnouncementDetailSchema.parse(res.json());
      expect(detail).toMatchObject({
        status: 'published',
        recipientCount: 1,
        version: created.version + 1,
        audience: [{ kind: 'role', refId: role.id, labelSnapshot: role.name }],
      });
      expect(detail.publishedAt).not.toBeNull();
      expect(detail.publishedBy?.id).toBe(detail.author.id);
    });

    it('publishing an incomplete draft is 422 STAFF_ANNOUNCEMENT_INCOMPLETE with details.fields', async () => {
      const created = (await call('POST', API, {})).json() as StaffAnnouncementDetail;
      const res = await call('POST', `${API}/${created.id}/publish`, { expectedVersion: created.version });
      expect(res.statusCode, res.body).toBe(422);
      const error = errorOf(res);
      expect(error.code).toBe('STAFF_ANNOUNCEMENT_INCOMPLETE');
      expect(error.details?.fields).toEqual({ title: 'required', body: 'required', audience: 'required' });

      const after = (await call('GET', `${API}/${created.id}`)).json() as StaffAnnouncementDetail;
      expect(after).toMatchObject({ status: 'draft', version: created.version });
    });

    it('publishing to a role that no longer exists is 422 with audience: role_missing', async () => {
      const created = (
        await call('POST', API, {
          title: 'T',
          body: 'B',
          audience: [{ kind: 'role', refId: '00000000-0000-4000-8000-00000000beef' }],
        })
      ).json() as StaffAnnouncementDetail;
      const res = await call('POST', `${API}/${created.id}/publish`, { expectedVersion: created.version });
      expect(res.statusCode, res.body).toBe(422);
      expect(errorOf(res).details?.fields).toEqual({
        audience: 'role_missing',
      });
    });
  });

  describe('recipient (US2)', () => {
    it('POST /my-announcements/:id/open answers the announcement with the first read date', async () => {
      const role = await makeRole(h, []);
      const reader = await makeAdmin(h, { roleId: role.id });
      const published = await publish(h, {
        title: 'Open me',
        body: 'The text',
        audience: [{ kind: 'role', refId: role.id }],
        requiresAcknowledgement: true,
      });
      const res = await call('POST', `/api/v1/admin/my-announcements/${published.id}/open`, {}, reader.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const opened = myStaffAnnouncementOpenResponseSchema.parse(res.json());
      expect(opened).toMatchObject({
        id: published.id,
        title: 'Open me',
        body: 'The text',
        requiresAcknowledgement: true,
        acknowledgedAt: null,
      });
      expect(opened.author.id).toBe(published.author.id);
    });

    it('POST /my-announcements/:id/acknowledge answers both dates', async () => {
      const role = await makeRole(h, []);
      const reader = await makeAdmin(h, { roleId: role.id });
      const published = await publish(h, {
        audience: [{ kind: 'role', refId: role.id }],
        requiresAcknowledgement: true,
      });
      const res = await call(
        'POST',
        `/api/v1/admin/my-announcements/${published.id}/acknowledge`,
        {},
        reader.cookies,
      );
      expect(res.statusCode, res.body).toBe(200);
      const ack = staffAnnouncementAcknowledgeResponseSchema.parse(res.json());
      expect(ack.firstReadAt).toBeTruthy();
      expect(ack.acknowledgedAt).toBeTruthy();
    });

    it('a recipient whose role holds no permission at all opens and acknowledges (FR-005)', async () => {
      const bare = await makeRole(h, []);
      const noRole = await makeAdmin(h, { roleId: null });
      const withBareRole = await makeAdmin(h, { roleId: bare.id });
      const published = await publish(h, { audience: [{ kind: 'everyone' }], requiresAcknowledgement: true });
      for (const reader of [noRole, withBareRole]) {
        const open = await call('POST', `/api/v1/admin/my-announcements/${published.id}/open`, {}, reader.cookies);
        expect(open.statusCode, open.body).toBe(200);
        const ack = await call(
          'POST',
          `/api/v1/admin/my-announcements/${published.id}/acknowledge`,
          {},
          reader.cookies,
        );
        expect(ack.statusCode, ack.body).toBe(200);
      }
    });
  });

  describe('lifecycle (US6)', () => {
    it('GET answers the list shape: progress for published, null for drafts', async () => {
      const role = await makeRole(h, []);
      await makeAdmin(h, { roleId: role.id });
      const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement: true });
      const draft = (await call('POST', API, { title: 'Draft' })).json() as StaffAnnouncementDetail;
      const res = await call('GET', `${API}?limit=100`);
      expect(res.statusCode, res.body).toBe(200);
      const list = staffAnnouncementListResponseSchema.parse(res.json());
      expect(list.items.find((i) => i.id === published.id)?.progress).toEqual({ recipients: 1, read: 0, acknowledged: 0 });
      expect(list.items.find((i) => i.id === draft.id)?.progress).toBeNull();
    });

    it('GET refuses an unknown status and an out-of-range limit with 400', async () => {
      expect((await call('GET', `${API}?status=archived`)).statusCode).toBe(400);
      expect((await call('GET', `${API}?limit=101`)).statusCode).toBe(400);
    });

    it('DELETE answers 204 with no body; without expectedVersion it is 400', async () => {
      const draft = (await call('POST', API, { title: 'Draft' })).json() as StaffAnnouncementDetail;
      expect((await call('DELETE', `${API}/${draft.id}`)).statusCode).toBe(400);
      const res = await call('DELETE', `${API}/${draft.id}?expectedVersion=${draft.version}`);
      expect(res.statusCode, res.body).toBe(204);
      expect(res.body).toBe('');
    });

    it('POST /:id/withdraw answers the withdrawn detail; a non-empty body is 400', async () => {
      const role = await makeRole(h, []);
      const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
      expect((await call('POST', `${API}/${published.id}/withdraw`, { reason: 'x' })).statusCode).toBe(400);
      const res = await call('POST', `${API}/${published.id}/withdraw`, {});
      expect(res.statusCode, res.body).toBe(200);
      const detail = staffAnnouncementDetailSchema.parse(res.json());
      expect(detail.status).toBe('withdrawn');
      expect(detail.withdrawnBy).not.toBeNull();
    });

    it('GET /my-announcements answers the list shape', async () => {
      const role = await makeRole(h, []);
      const reader = await makeAdmin(h, { roleId: role.id });
      await publish(h, { audience: [{ kind: 'role', refId: role.id }] });
      const res = await call('GET', '/api/v1/admin/my-announcements?state=unread', undefined, reader.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const mine = myStaffAnnouncementsListResponseSchema.parse(res.json());
      expect(mine.items).toHaveLength(1);
      expect(mine.unreadCount).toBe(1);
      expect((await call('GET', '/api/v1/admin/my-announcements?state=bogus', undefined, reader.cookies)).statusCode).toBe(400);
    });
  });
});
