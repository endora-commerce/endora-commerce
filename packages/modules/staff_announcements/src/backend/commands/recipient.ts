import type { EntityManager } from '@mikro-orm/postgresql';
import { StaffAnnouncementRecipient } from '../entities/staff-announcement-recipient.entity.js';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import { announcementNotFound } from './shared.js';

/** The caller's own recipient row and its announcement. */
export interface OwnRecipient {
  announcement: StaffAnnouncement;
  recipient: StaffAnnouncementRecipient;
}

/**
 * The caller's recipient row of `announcementId`, looked up **without** a
 * status filter (tasks.md T038), so the Command decides by the announcement's
 * status. No row — not a recipient, a draft, an erased link — is 404, the same
 * answer as a missing announcement (FR-006, SC-006).
 */
export async function findOwnRecipient(
  em: EntityManager,
  announcementId: string,
  adminUserId: string,
): Promise<OwnRecipient> {
  const recipient = await em.findOne(StaffAnnouncementRecipient, {
    announcementId,
    adminUserId,
    erasedAt: null,
  });
  if (!recipient) throw announcementNotFound();
  const announcement = await em.findOne(StaffAnnouncement, { id: announcementId });
  if (!announcement || announcement.status === 'draft') throw announcementNotFound();
  return { announcement, recipient };
}

/** The row's stored dates, read again after a guarded update — whoever won it. */
export async function storedDates(
  em: EntityManager,
  recipientId: string,
): Promise<{ firstReadAt: Date | null; acknowledgedAt: Date | null }> {
  const rows = await em.execute<Array<{ first_read_at: Date | string | null; acknowledged_at: Date | string | null }>>(
    `select "first_read_at", "acknowledged_at" from "staff_announcement_recipients" where "id" = ?`,
    [recipientId],
  );
  const row = rows[0];
  // A raw read answers the driver's value, which may be a string: normalise.
  const asDate = (value: Date | string | null | undefined) => (value == null ? null : new Date(value));
  return { firstReadAt: asDate(row?.first_read_at), acknowledgedAt: asDate(row?.acknowledged_at) };
}
