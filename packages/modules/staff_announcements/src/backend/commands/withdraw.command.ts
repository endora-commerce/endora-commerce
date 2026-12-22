import { STAFF_ANNOUNCEMENT_SUBJECT_TYPE } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { isActiveAccount } from '../domain/audience.js';
import { assertPublished } from '../domain/guards.js';
import type { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { STAFF_ANNOUNCEMENTS_MODULE_ID } from './publish.command.js';
import { actingAdminOf, ANNOUNCEMENT_OBJECT_TYPE, lockAnnouncement } from './shared.js';

/**
 * `staff_announcement.withdraw` (US6, FR-017, research R-6, R-9). Inside one
 * transaction, after locking the announcement: a published one only
 * (`STAFF_ANNOUNCEMENT_NOT_PUBLISHED` otherwise — there is no un-withdraw);
 * every recipient row's `inactive_at_withdrawal` set from the accounts as they
 * are now, read with one `findByIds` (deleted accounts included), so the
 * report freezes as it was; every bell entry of the announcement removed —
 * read or not, archived or not — so it disappears from every recipient without
 * a trace and without a new notification. The recipient rows stay: the report
 * of a withdrawn announcement is still viewable.
 */
export function makeWithdrawAnnouncementCommand(
  id: string,
  ports: Pick<StaffAnnouncementsPorts, 'adminUsers' | 'bell'>,
): Command<StaffAnnouncement> {
  return {
    action: 'staff_announcement.withdraw',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: id,
    run: async ({ em, actor }) => {
      const withdrawerId = actingAdminOf(actor);
      const announcement = await lockAnnouncement(em, id);
      assertPublished(announcement.status);
      const before = { status: announcement.status };

      const people = await em.execute<Array<{ admin_user_id: string }>>(
        `select "admin_user_id" from "staff_announcement_recipients"
          where "announcement_id" = ? and "admin_user_id" is not null`,
        [id],
      );
      const ids = people.map((row) => row.admin_user_id);
      const accounts = ids.length > 0 ? await ports.adminUsers.findByIds(ids) : [];
      const active = accounts.filter(isActiveAccount).map((account) => account.id);
      // An erased row names nobody, so it is inactive too; the report reads it as `former` first.
      await em.execute(
        `update "staff_announcement_recipients"
            set "inactive_at_withdrawal" = not coalesce("admin_user_id" = any(?::uuid[]), false)
          where "announcement_id" = ?`,
        [`{${active.join(',')}}`, id],
      );
      // Personal entries only (the default): this module writes no broadcast.
      await ports.bell.removeBySubjectWithin(em, {
        subjectType: STAFF_ANNOUNCEMENT_SUBJECT_TYPE,
        subjectId: id,
        sourceModuleId: STAFF_ANNOUNCEMENTS_MODULE_ID,
      });

      const withdrawnAt = new Date();
      announcement.status = 'withdrawn';
      announcement.withdrawnAt = withdrawnAt;
      announcement.withdrawnByAdminUserId = withdrawerId;
      announcement.version += 1;
      await em.flush();
      return {
        result: announcement,
        before,
        after: { status: announcement.status, withdrawnAt: withdrawnAt.toISOString(), version: announcement.version },
      };
    },
  };
}
