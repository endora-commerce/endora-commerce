import type { AudienceEntry } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';
import { snapshotAnnouncement } from '../services/audit-state.js';
import { actingAdminOf, ANNOUNCEMENT_OBJECT_TYPE, createAudienceRows } from './shared.js';

export interface CreateAnnouncementInput {
  /** The new row's id, minted by the caller so the audit entry names it. */
  id: string;
  title: string;
  body: string;
  audience: readonly AudienceEntry[];
  /** Already resolved: the request's value or the setting's (FR-012). */
  requiresAcknowledgement: boolean;
}

/**
 * `staff_announcement.create` — a draft, possibly incomplete (US1). The author
 * is the acting administrator. Audit state names the shape only
 * (`audit-state.ts`).
 */
export function makeCreateAnnouncementCommand(input: CreateAnnouncementInput): Command<StaffAnnouncement> {
  return {
    action: 'staff_announcement.create',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em, actor }) => {
      const authorAdminUserId = actingAdminOf(actor);
      const announcement = em.create(StaffAnnouncement, {
        id: input.id,
        title: input.title,
        body: input.body,
        requiresAcknowledgement: input.requiresAcknowledgement,
        authorAdminUserId,
      });
      em.persist(announcement);
      // Two flushes: the audience rows reference the announcement by a foreign
      // key the entities do not model, so the unit of work cannot order them.
      await em.flush();
      createAudienceRows(em, input.id, input.audience);
      await em.flush();
      return { result: announcement, before: null, after: snapshotAnnouncement(announcement, input.audience) };
    },
  };
}
