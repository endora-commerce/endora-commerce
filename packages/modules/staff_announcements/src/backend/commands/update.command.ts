import type { AudienceEntry } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { assertDraft, assertVersion } from '../domain/guards.js';
import type { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import { snapshotAnnouncement } from '../services/audit-state.js';
import {
  ANNOUNCEMENT_OBJECT_TYPE,
  createAudienceRows,
  loadAudience,
  lockAnnouncement,
  sameAudience,
  toAudienceEntry,
} from './shared.js';

export interface UpdateAnnouncementInput {
  id: string;
  expectedVersion: number;
  title?: string | undefined;
  body?: string | undefined;
  audience?: readonly AudienceEntry[] | undefined;
  requiresAcknowledgement?: boolean | undefined;
}

/**
 * `staff_announcement.update` — a draft only (FR-016), at the version the
 * caller read (R-14). The draft check comes first, so a published announcement
 * answers `STAFF_ANNOUNCEMENT_NOT_DRAFT` whatever version is sent. Records
 * which fields changed, by name.
 */
export function makeUpdateAnnouncementCommand(input: UpdateAnnouncementInput): Command<StaffAnnouncement> {
  return {
    action: 'staff_announcement.update',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const announcement = await lockAnnouncement(em, input.id);
      assertDraft(announcement.status);
      assertVersion(input.expectedVersion, announcement.version);
      const stored = await loadAudience(em, input.id);
      const storedAudience = stored.map(toAudienceEntry);
      const before = snapshotAnnouncement(announcement, storedAudience);

      const changedFields: string[] = [];
      if (input.title !== undefined && input.title !== announcement.title) {
        announcement.title = input.title;
        changedFields.push('title');
      }
      if (input.body !== undefined && input.body !== announcement.body) {
        announcement.body = input.body;
        changedFields.push('body');
      }
      if (
        input.requiresAcknowledgement !== undefined &&
        input.requiresAcknowledgement !== announcement.requiresAcknowledgement
      ) {
        announcement.requiresAcknowledgement = input.requiresAcknowledgement;
        changedFields.push('requiresAcknowledgement');
      }
      let audience = storedAudience;
      if (input.audience !== undefined && !sameAudience(input.audience, storedAudience)) {
        for (const row of stored) em.remove(row);
        createAudienceRows(em, input.id, input.audience);
        audience = [...input.audience];
        changedFields.push('audience');
      }
      announcement.version += 1;
      await em.flush();
      return {
        result: announcement,
        before,
        after: { ...snapshotAnnouncement(announcement, audience), changedFields },
      };
    },
  };
}
