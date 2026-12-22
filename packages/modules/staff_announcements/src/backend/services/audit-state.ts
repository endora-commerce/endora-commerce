import type { StaffAnnouncementStatus } from '@endora-commerce/contracts';

/**
 * What a staff announcement's audit entry may say
 * (`specs/conventions/audit-state.md`, `specs/212-staff-announcements/data-model.md` §6).
 *
 * Names and structure only: the status, whether acknowledgement is required, the
 * audience's kinds and size, the lengths of the title and the body, ids, counts
 * and dates. The title, the body, people's names and role names are free text
 * and stay out (O-1); the announcement row holds the current values.
 */

/**
 * Every top-level key a staff announcement audit state may hold. Anything else
 * is a value until somebody classifies it on purpose — the sentinel test holds
 * every Command's recorded state to this list.
 */
export const STAFF_ANNOUNCEMENTS_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // The announcement's shape (create / update / delete / publish / withdraw).
  'status',
  'requiresAcknowledgement',
  'audienceKinds',
  'audienceCount',
  'titleLength',
  'bodyLength',
  'version',
  // `update`: what changed, by name.
  'changedFields',
  // `publish`.
  'publishedAt',
  'recipientCount',
  'roleIds',
  // `withdraw`.
  'withdrawnAt',
  // `recipient.open` / `recipient.acknowledge`.
  'firstReadAt',
  'acknowledgedAt',
  // `recipient.erase_for_admin_user`.
  'erasedRecipientRows',
  'removedBellEntries',
]);

/** The fields of an announcement a snapshot reads. */
export interface AnnouncementForAudit {
  status: StaffAnnouncementStatus;
  requiresAcknowledgement: boolean;
  title: string;
  body: string;
  version: number;
}

/** An audience entry as stored or as written — only its kind is read. */
export interface AudienceEntryForAudit {
  kind: string;
}

/**
 * The names-only state of an announcement: what `create`, `update` and the
 * `before` side of the other Commands record. Audience kinds are sorted and
 * deduplicated, so the entry does not depend on the author's order.
 */
export function snapshotAnnouncement(
  announcement: AnnouncementForAudit,
  audience: readonly AudienceEntryForAudit[],
): Record<string, unknown> {
  return {
    status: announcement.status,
    requiresAcknowledgement: announcement.requiresAcknowledgement,
    audienceKinds: [...new Set(audience.map((entry) => entry.kind))].sort(),
    audienceCount: audience.length,
    titleLength: announcement.title.length,
    bodyLength: announcement.body.length,
    version: announcement.version,
  };
}
