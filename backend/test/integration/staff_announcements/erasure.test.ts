import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  MyStaffAnnouncementsListResponse,
  StaffAnnouncementDetail,
  StaffAnnouncementReportResponse,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { makeEraseRecipientCommand } from '../../../../packages/modules/staff_announcements/src/backend/commands/erase-recipient.command.js';
import type { StaffAnnouncementErasureService } from '../../../../packages/modules/staff_announcements/src/backend/services/erasure-service.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * Erasure of a person's recipient records (`specs/212-staff-announcements/`
 * FR-010, FR-015b, FR-017, research R-10; tasks.md T053). The declared erasure
 * Command, run through the composed `CommandBus` with the module's grant — via
 * `staffAnnouncementErasureService` from the container, since no trigger ships
 * in v1.
 */

const API = '/api/v1/admin/staff-announcements';
const MINE = '/api/v1/admin/my-announcements';

interface RecipientRow {
  admin_user_id: string | null;
  first_read_at: Date | null;
  acknowledged_at: Date | null;
  role_id_at_publication: string | null;
  role_name_at_publication: string | null;
  erased_at: Date | null;
}

describe('staff_announcements — erasure (FR-010, FR-015b)', () => {
  let h: BackendServerHandle;
  let erasure: StaffAnnouncementErasureService;

  const call = (method: 'GET' | 'POST', url: string, cookies: Record<string, string> = ADMIN) =>
    h.app.inject({ method, url, cookies, ...(method === 'POST' ? { payload: {} } : {}) });

  const rowsOf = (announcementId: string): Promise<RecipientRow[]> =>
    h
      .em()
      .getConnection()
      .execute<RecipientRow[]>(
        `select admin_user_id, first_read_at, acknowledged_at, role_id_at_publication,
                role_name_at_publication, erased_at
           from staff_announcement_recipients where announcement_id = ? order by created_at, id`,
        [announcementId],
      );
  const bellEntriesOf = async (adminUserId: string): Promise<number> => {
    const rows = await h
      .em()
      .getConnection()
      .execute<Array<{ n: string }>>(
        `select count(*) as n from admin_notifications
          where subject_type = 'staff_announcement' and target_admin_user_id = ?`,
        [adminUserId],
      );
    return Number(rows[0]?.n);
  };
  const erasures = async (adminUserId: string) =>
    (await h.auditLogService.query({ objectType: 'admin_user', objectId: adminUserId })).filter(
      (entry) => entry.action === 'staff_announcement.recipient.erase_for_admin_user',
    );
  const report = async (id: string): Promise<StaffAnnouncementReportResponse> => {
    const res = await call('GET', `${API}/${id}/report`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as StaffAnnouncementReportResponse;
  };

  /** A role with two members; `count` announcements to it, the first opened and acknowledged by `person`. */
  const scenario = async (count = 2) => {
    const role = await makeRole(h, [], 'Erasure crew');
    const person = await makeAdmin(h, { roleId: role.id });
    const colleague = await makeAdmin(h, { roleId: role.id });
    const announcements: StaffAnnouncementDetail[] = [];
    for (let i = 0; i < count; i += 1) {
      announcements.push(
        await publish(h, { title: `Erasure ${i}`, audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement: true }),
      );
    }
    const first = announcements[0] as StaffAnnouncementDetail;
    expect((await call('POST', `${MINE}/${first.id}/acknowledge`, person.cookies)).statusCode).toBe(200);
    return { role, person, colleague, announcements };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
    erasure = h.container.resolve('staffAnnouncementErasureService') as StaffAnnouncementErasureService;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('nulls the person’s columns on every row, sets erased_at, removes their bell entries, one counts-only audit entry', async () => {
    const { person, colleague, announcements } = await scenario(2);
    expect(await bellEntriesOf(person.adminUserId)).toBe(2);

    const result = await erasure.eraseForAdminUser(person.adminUserId);
    expect(result).toEqual({ erasedRecipientRows: 2, removedBellEntries: 2 });

    for (const announcement of announcements) {
      const rows = await rowsOf(announcement.id);
      expect(rows).toHaveLength(2);
      const erased = rows.filter((row) => row.erased_at !== null);
      expect(erased).toEqual([
        expect.objectContaining({
          admin_user_id: null,
          first_read_at: null,
          acknowledged_at: null,
          role_id_at_publication: null,
          role_name_at_publication: null,
        }),
      ]);
      // The colleague's row is untouched.
      expect(rows.find((row) => row.admin_user_id === colleague.adminUserId)?.erased_at).toBeNull();
    }
    expect(await bellEntriesOf(person.adminUserId)).toBe(0);
    expect(await bellEntriesOf(colleague.adminUserId)).toBe(2);

    const entries = await erasures(person.adminUserId);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.stateBefore ?? null).toBeNull();
    expect(entries[0]?.stateAfter).toEqual({ erasedRecipientRows: 2, removedBellEntries: 2 });
  });

  it('writes no audit entry when there is nothing to erase', async () => {
    const nobody = await makeAdmin(h, { roleId: null });
    expect(await erasure.eraseForAdminUser(nobody.adminUserId)).toEqual({ erasedRecipientRows: 0, removedBellEntries: 0 });
    expect(await erasures(nobody.adminUserId)).toHaveLength(0);
  });

  it('FR-015b: the report row becomes former, without dates, counted in recipients and noLongerActive while the person is still active', async () => {
    const { person, announcements } = await scenario(1);
    const id = (announcements[0] as StaffAnnouncementDetail).id;
    expect((await report(id)).totals).toEqual({ recipients: 2, read: 1, acknowledged: 1, outstanding: 1, noLongerActive: 0 });

    await erasure.eraseForAdminUser(person.adminUserId);
    const after = await report(id);
    expect(after.totals).toEqual({ recipients: 2, read: 0, acknowledged: 0, outstanding: 1, noLongerActive: 1 });
    const former = after.rows.find((row) => row.state === 'former');
    expect(former).toMatchObject({
      person: null,
      roleAtPublication: null,
      noLongerActive: true,
      firstReadAt: null,
      acknowledgedAt: null,
    });
  });

  it('the erased person no longer sees those announcements: not listed, no bell entry, open and acknowledge 404 recording nothing', async () => {
    const { person, announcements } = await scenario(2);
    await erasure.eraseForAdminUser(person.adminUserId);

    const mine = await call('GET', MINE, person.cookies);
    expect(mine.statusCode, mine.body).toBe(200);
    expect((mine.json() as MyStaffAnnouncementsListResponse).items).toEqual([]);
    expect((mine.json() as MyStaffAnnouncementsListResponse).unreadCount).toBe(0);
    const bell = await call('GET', '/api/v1/admin/notifications?limit=100', person.cookies);
    expect(
      (bell.json() as { items: Array<{ subjectType: string | null }> }).items.some(
        (item) => item.subjectType === 'staff_announcement',
      ),
    ).toBe(false);

    const second = (announcements[1] as StaffAnnouncementDetail).id;
    for (const path of ['open', 'acknowledge']) {
      const res = await call('POST', `${MINE}/${second}/${path}`, person.cookies);
      expect(res.statusCode, res.body).toBe(404);
    }
    const rows = await rowsOf(second);
    expect(rows.filter((row) => row.first_read_at !== null || row.acknowledged_at !== null)).toEqual([]);
  });

  it('FR-017: erasure after withdrawal — the withdrawn report’s row becomes former and its totals still add up', async () => {
    const { person, announcements } = await scenario(1);
    const id = (announcements[0] as StaffAnnouncementDetail).id;
    expect((await call('POST', `${API}/${id}/withdraw`)).statusCode).toBe(200);
    await erasure.eraseForAdminUser(person.adminUserId);

    const after = await report(id);
    expect(after.announcement.status).toBe('withdrawn');
    expect(after.rows.filter((row) => row.state === 'former')).toHaveLength(1);
    const t = after.totals;
    expect(t.recipients).toBe(2);
    expect((t.acknowledged as number) + t.outstanding + t.noLongerActive).toBe(t.recipients);
  });

  it('leaves authorship untouched', async () => {
    const role = await makeRole(h, ['staff_announcements:manage']);
    const author = await makeAdmin(h, { roleId: role.id });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }] }, author.cookies);
    await erasure.eraseForAdminUser(author.adminUserId);
    const detail = (await call('GET', `${API}/${published.id}`)).json() as StaffAnnouncementDetail;
    expect(detail.author.id).toBe(author.adminUserId);
    expect(detail.publishedBy?.id).toBe(author.adminUserId);
  });

  it('is refused COMMAND_ERASURE_UNBOUND without the erasure grant, and writes nothing', async () => {
    const { person, announcements } = await scenario(1);
    const bus = h.container.resolve('commandBus') as CommandBus;
    const { erasure: _grant, ...command } = makeEraseRecipientCommand(
      { adminUserId: person.adminUserId, erasure: undefined as never },
      { bell: h.container.resolve('adminNotificationRecordPort') as never },
    );
    await expect(withSystemScope('staff announcements erasure test', () => bus.run(command))).rejects.toMatchObject({
      code: 'COMMAND_ERASURE_UNBOUND',
    });
    const rows = await rowsOf((announcements[0] as StaffAnnouncementDetail).id);
    expect(rows.filter((row) => row.erased_at !== null)).toEqual([]);
    expect(await erasures(person.adminUserId)).toHaveLength(0);
  });

  it('no trigger in v1: no route erases or edits a recipient row, and the manifest declares no cliCommands', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/_openapi.json',
      cookies: ADMIN,
    });
    expect(res.statusCode).toBe(200);
    const paths = (res.json() as { paths: Record<string, Record<string, unknown>> }).paths;
    const served = Object.entries(paths)
      .filter(([path]) => path.startsWith(API) || path.startsWith(MINE))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path}`))
      .sort();
    expect(served).toEqual(
      [
        `GET ${API}`,
        `POST ${API}`,
        `GET ${API}/form-defaults`,
        `GET ${API}/audience-options`,
        `GET ${API}/{id}`,
        `PATCH ${API}/{id}`,
        `DELETE ${API}/{id}`,
        `POST ${API}/{id}/publish`,
        `POST ${API}/{id}/withdraw`,
        `GET ${API}/{id}/report`,
        `GET ${MINE}`,
        `POST ${MINE}/{id}/open`,
        `POST ${MINE}/{id}/acknowledge`,
      ].sort(),
    );
    const manifest = REGISTERED_MANIFESTS.find((entry) => entry.manifest.id === 'staff_announcements')?.manifest;
    expect(manifest).toBeDefined();
    expect((manifest as { cliCommands?: unknown }).cliCommands).toBeUndefined();
  });
});
