import type { EntityManager } from '@mikro-orm/postgresql';
import {
  STAFF_ANNOUNCEMENT_SUBJECT_TYPE,
  type AdminUserRecord,
  type AudienceEntry,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { resolveRecipients } from '../domain/audience.js';
import { assertDraft, assertPublishable, assertVersion } from '../domain/guards.js';
import { StaffAnnouncementRecipient } from '../entities/staff-announcement-recipient.entity.js';
import type { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import type { StaffAnnouncementsPorts } from '../ports.js';
import {
  actingAdminOf,
  ANNOUNCEMENT_OBJECT_TYPE,
  loadAudience,
  lockAnnouncement,
  toAudienceEntry,
} from './shared.js';

/** The module id the bell entries carry, so they follow its presence (research R-7). */
export const STAFF_ANNOUNCEMENTS_MODULE_ID = 'staff_announcements';

export interface PublishAnnouncementInput {
  id: string;
  expectedVersion: number;
}

/** The accounts an audience may reach: every account for `everyone`, the selected roles' members otherwise. */
async function candidatesFor(
  ports: Pick<StaffAnnouncementsPorts, 'adminUsers'>,
  audience: readonly AudienceEntry[],
): Promise<AdminUserRecord[]> {
  if (audience.some((entry) => entry.kind === 'everyone')) {
    return ports.adminUsers.listAll({ activeOnly: true });
  }
  const lists = await Promise.all(
    audience.flatMap((entry) => (entry.kind === 'role' ? [ports.adminUsers.listByRoleId(entry.refId)] : [])),
  );
  return lists.flat();
}

/**
 * `staff_announcement.publish` (US1, FR-003, research R-3, R-5). Inside one
 * transaction, after locking the draft: the completeness check (every selected
 * role must still exist), the recipients resolved from the accounts as they are
 * now, one recipient row and one personal bell entry each, the audience label
 * snapshots refreshed and frozen, then `recipient_count`, `published_*` and the
 * version. A refusal anywhere writes nothing. Zero recipients is allowed — the
 * editor warned before.
 */
export function makePublishAnnouncementCommand(
  input: PublishAnnouncementInput,
  ports: Pick<StaffAnnouncementsPorts, 'adminUsers' | 'adminRoles' | 'bell'>,
): Command<StaffAnnouncement> {
  return {
    action: 'staff_announcement.publish',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em, actor }) => {
      const publisherId = actingAdminOf(actor);
      const announcement = await lockAnnouncement(em, input.id);
      assertDraft(announcement.status);
      assertVersion(input.expectedVersion, announcement.version);
      const before = { status: announcement.status, version: announcement.version };

      const stored = await loadAudience(em, input.id);
      const audience = stored.map(toAudienceEntry);
      const roles = await ports.adminRoles.list();
      assertPublishable(
        { title: announcement.title, body: announcement.body, audience },
        new Set(roles.map((role) => role.id)),
      );

      const { recipients } = resolveRecipients(audience, await candidatesFor(ports, audience), roles);
      const roleNames = new Map(roles.map((role) => [role.id, role.name]));
      for (const row of stored) {
        if (row.kind === 'role' && row.refId) row.labelSnapshot = roleNames.get(row.refId) ?? null;
      }

      const publishedAt = new Date();
      for (const recipient of recipients) {
        em.persist(
          em.create(StaffAnnouncementRecipient, {
            announcementId: announcement.id,
            adminUserId: recipient.adminUserId,
            roleIdAtPublication: recipient.roleIdAtPublication,
            roleNameAtPublication: recipient.roleNameAtPublication,
            createdAt: publishedAt,
          }),
        );
        recordBellEntry(em, ports, announcement, recipient.adminUserId);
      }

      announcement.status = 'published';
      announcement.recipientCount = recipients.length;
      announcement.publishedAt = publishedAt;
      announcement.publishedByAdminUserId = publisherId;
      announcement.version += 1;
      await em.flush();

      return {
        result: announcement,
        before,
        after: {
          status: announcement.status,
          publishedAt: publishedAt.toISOString(),
          recipientCount: recipients.length,
          requiresAcknowledgement: announcement.requiresAcknowledgement,
          audienceKinds: [...new Set(audience.map((entry) => entry.kind))].sort(),
          roleIds: audience.flatMap((entry) => (entry.kind === 'role' ? [entry.refId] : [])),
          version: announcement.version,
        },
      };
    },
  };
}

/**
 * One personal bell entry (research R-3): `admin_user` audience, so a recipient
 * without `admin:read` sees it (FR-005); the reader's language through
 * `titleMessage`, with the English sentence as the fallback.
 */
function recordBellEntry(
  em: EntityManager,
  ports: Pick<StaffAnnouncementsPorts, 'bell'>,
  announcement: StaffAnnouncement,
  adminUserId: string,
): void {
  ports.bell.recordWithin(em, {
    audience: 'admin_user',
    targetAdminUserId: adminUserId,
    kind: 'staff_announcements.published',
    subjectType: STAFF_ANNOUNCEMENT_SUBJECT_TYPE,
    subjectId: announcement.id,
    linkPath: `/my-announcements/${announcement.id}`,
    title: `Announcement: ${announcement.title}`,
    titleMessage: {
      scope: 'staff_announcements',
      key: 'notifications.published.title',
      params: { title: announcement.title },
    },
    body: null,
    sourceModuleId: STAFF_ANNOUNCEMENTS_MODULE_ID,
  });
}
