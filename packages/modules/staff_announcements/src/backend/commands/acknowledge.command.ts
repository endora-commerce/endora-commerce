import { STAFF_ANNOUNCEMENT_SUBJECT_TYPE } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { assertAcknowledgeable } from '../domain/guards.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { STAFF_ANNOUNCEMENTS_MODULE_ID } from './publish.command.js';
import { findOwnRecipient, storedDates } from './recipient.js';
import { actingAdminOf, ANNOUNCEMENT_OBJECT_TYPE } from './shared.js';

export interface AcknowledgeResult {
  firstReadAt: Date;
  acknowledgedAt: Date;
}

/**
 * `staff_announcement.recipient.acknowledge` (US2, FR-008). Records the
 * caller's acknowledgement once, and the first read with it when none is
 * recorded yet (the bell entry is then marked read too). Idempotent: an
 * already acknowledged row answers its stored dates and writes no audit entry.
 * A withdrawn announcement is 409 `STAFF_ANNOUNCEMENT_WITHDRAWN` (a stale
 * screen); one that does not ask for it is 409
 * `STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED`.
 */
export function makeAcknowledgeAnnouncementCommand(
  announcementId: string,
  ports: Pick<StaffAnnouncementsPorts, 'bell'>,
): Command<AcknowledgeResult> {
  return {
    action: 'staff_announcement.recipient.acknowledge',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: announcementId,
    run: async ({ em, actor }) => {
      const adminUserId = actingAdminOf(actor);
      const own = await findOwnRecipient(em, announcementId, adminUserId);
      assertAcknowledgeable(own.announcement);

      const changed = await em.execute<Array<{ id: string }>>(
        `update "staff_announcement_recipients"
            set "acknowledged_at" = now(), "first_read_at" = coalesce("first_read_at", now())
          where "id" = ? and "acknowledged_at" is null returning "id"`,
        [own.recipient.id],
      );
      if (changed.length > 0) {
        await ports.bell.markReadBySubjectWithin(em, {
          subjectType: STAFF_ANNOUNCEMENT_SUBJECT_TYPE,
          subjectId: announcementId,
          targetAdminUserId: adminUserId,
          sourceModuleId: STAFF_ANNOUNCEMENTS_MODULE_ID,
        });
      }
      const dates = await storedDates(em, own.recipient.id);
      const result: AcknowledgeResult = {
        firstReadAt: dates.firstReadAt as Date,
        acknowledgedAt: dates.acknowledgedAt as Date,
      };
      if (changed.length === 0) return { result, skipAudit: true };
      return {
        result,
        before: null,
        after: {
          firstReadAt: result.firstReadAt.toISOString(),
          acknowledgedAt: result.acknowledgedAt.toISOString(),
        },
      };
    },
  };
}
