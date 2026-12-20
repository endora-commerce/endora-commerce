import { STAFF_ANNOUNCEMENT_SUBJECT_TYPE } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import type { StaffAnnouncementsPorts } from '../ports.js';
import { STAFF_ANNOUNCEMENTS_MODULE_ID } from './publish.command.js';
import { findOwnRecipient, storedDates, type OwnRecipient } from './recipient.js';
import { actingAdminOf, ANNOUNCEMENT_OBJECT_TYPE, announcementNotFound } from './shared.js';

export interface OpenResult extends OwnRecipient {
  firstReadAt: Date;
  acknowledgedAt: Date | null;
}

/**
 * `staff_announcement.recipient.open` (US2, FR-007). Records the caller's first
 * read once — a guarded `update … where first_read_at is null`, so two
 * concurrent opens keep one date — and marks the caller's bell entry of the
 * announcement read, on the same transaction. A re-open changes nothing and
 * writes no audit entry. A withdrawn announcement is 404: it disappears without
 * a trace (FR-017).
 */
export function makeOpenAnnouncementCommand(
  announcementId: string,
  ports: Pick<StaffAnnouncementsPorts, 'bell'>,
): Command<OpenResult> {
  return {
    action: 'staff_announcement.recipient.open',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: announcementId,
    run: async ({ em, actor }) => {
      const adminUserId = actingAdminOf(actor);
      const own = await findOwnRecipient(em, announcementId, adminUserId);
      if (own.announcement.status !== 'published') throw announcementNotFound();

      const changed = await em.execute<Array<{ id: string }>>(
        `update "staff_announcement_recipients" set "first_read_at" = now()
          where "id" = ? and "first_read_at" is null returning "id"`,
        [own.recipient.id],
      );
      await ports.bell.markReadBySubjectWithin(em, {
        subjectType: STAFF_ANNOUNCEMENT_SUBJECT_TYPE,
        subjectId: announcementId,
        targetAdminUserId: adminUserId,
        sourceModuleId: STAFF_ANNOUNCEMENTS_MODULE_ID,
      });
      const dates = await storedDates(em, own.recipient.id);
      const firstReadAt = dates.firstReadAt as Date;
      const result: OpenResult = { ...own, firstReadAt, acknowledgedAt: dates.acknowledgedAt };
      if (changed.length === 0) return { result, skipAudit: true };
      return { result, before: null, after: { firstReadAt: firstReadAt.toISOString() } };
    },
  };
}
