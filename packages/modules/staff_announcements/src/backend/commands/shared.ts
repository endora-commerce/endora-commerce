import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape, type AudienceEntry } from '@endora-commerce/contracts';
import type { CommandActor } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { StaffAnnouncementAudienceEntry } from '../entities/staff-announcement-audience-entry.entity.js';
import { StaffAnnouncement } from '../entities/staff-announcement.entity.js';

/** The audit `objectType` of every announcement Command (data-model §6). */
export const ANNOUNCEMENT_OBJECT_TYPE = 'staff_announcement';

/** 404 `NOT_FOUND` — the same answer for a missing row and one the caller may not see (FR-006). */
export function announcementNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Announcement not found.');
}

/**
 * A path id that is not a uuid names no announcement: the same 404 as an
 * unknown id, before PostgreSQL sees it (issue #781).
 */
export function assertAnnouncementId(id: string): void {
  if (!isUuidShape(id)) throw announcementNotFound();
}

/** The administrator a Command runs for, or 403 before anything is written. */
export function actingAdminOf(actor: CommandActor): string {
  if (!actor.actorAdminUserId) {
    throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'An administrator is required.');
  }
  return actor.actorAdminUserId;
}

/** The announcement, locked for the rest of the Command's transaction, or 404. */
export async function lockAnnouncement(em: EntityManager, id: string): Promise<StaffAnnouncement> {
  const announcement = await em.findOne(
    StaffAnnouncement,
    { id },
    { lockMode: LockMode.PESSIMISTIC_WRITE },
  );
  if (!announcement) throw announcementNotFound();
  return announcement;
}

/** The stored audience entries in the author's order. */
export function loadAudience(em: EntityManager, announcementId: string): Promise<StaffAnnouncementAudienceEntry[]> {
  return em.find(StaffAnnouncementAudienceEntry, { announcementId }, { orderBy: { position: 'asc' } });
}

/** A stored entry as the contracts' audience entry. */
export function toAudienceEntry(entry: StaffAnnouncementAudienceEntry): AudienceEntry {
  return entry.kind === 'role'
    ? { kind: 'role', refId: entry.refId as string, labelSnapshot: entry.labelSnapshot ?? null }
    : { kind: 'everyone' };
}

/** New audience rows for `audience`, created on `em` and persisted with the Command. */
export function createAudienceRows(
  em: EntityManager,
  announcementId: string,
  audience: readonly AudienceEntry[],
): StaffAnnouncementAudienceEntry[] {
  // command-coverage-ignore: called only from the create and update Commands'
  // `run`, on their transactional em — those Commands are the audited write.
  return audience.map((entry, position) => {
    const row = em.create(StaffAnnouncementAudienceEntry, {
      announcementId,
      kind: entry.kind,
      refId: entry.kind === 'role' ? entry.refId : null,
      labelSnapshot: null,
      position,
    });
    em.persist(row);
    return row;
  });
}

/** Whether two audiences select the same entries in the same order (labels ignored). */
export function sameAudience(a: readonly AudienceEntry[], b: readonly AudienceEntry[]): boolean {
  const key = (e: AudienceEntry) => (e.kind === 'role' ? `role:${e.refId}` : e.kind);
  return a.length === b.length && a.every((entry, i) => key(entry) === key(b[i] as AudienceEntry));
}
