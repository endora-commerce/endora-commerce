import type { Command } from '@endora-commerce/platform/commands';
import { assertDraft, assertVersion } from '../domain/guards.js';
import { ANNOUNCEMENT_OBJECT_TYPE, loadAudience, lockAnnouncement } from './shared.js';

export interface DeleteAnnouncementInput {
  id: string;
  expectedVersion: number;
}

/**
 * `staff_announcement.delete` — a draft only (FR-018), at the version the
 * caller read (R-14). A draft has no recipients and no bell entries, so the
 * announcement and its audience rows are all there is to remove. The draft
 * check comes first: a published or withdrawn announcement answers
 * `STAFF_ANNOUNCEMENT_NOT_DRAFT` whatever version is sent.
 */
export function makeDeleteAnnouncementCommand(input: DeleteAnnouncementInput): Command<void> {
  return {
    action: 'staff_announcement.delete',
    objectType: ANNOUNCEMENT_OBJECT_TYPE,
    objectId: input.id,
    run: async ({ em }) => {
      const announcement = await lockAnnouncement(em, input.id);
      assertDraft(announcement.status);
      assertVersion(input.expectedVersion, announcement.version);
      const before = { status: announcement.status, version: announcement.version };
      for (const row of await loadAudience(em, input.id)) em.remove(row);
      // Two flushes, the reverse of create's: the audience rows reference the
      // announcement by a foreign key the entities do not model.
      await em.flush();
      em.remove(announcement);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}
