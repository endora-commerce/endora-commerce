import {
  ERROR_CODES,
  type AudienceEntry,
  type StaffAnnouncementStatus,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * The announcement's state rules (`specs/212-staff-announcements/` data-model §1
 * and §3), as pure guards over plain values. Every Command checks its
 * transition through one of these inside its transaction, after the row lock,
 * so a refused request writes nothing.
 */

/** `update`, `delete` and `publish` act on a draft only (FR-016, FR-018). */
export function assertDraft(status: StaffAnnouncementStatus): void {
  if (status !== 'draft') {
    throw new HttpError(
      409,
      ERROR_CODES.STAFF_ANNOUNCEMENT_NOT_DRAFT,
      'The announcement is no longer a draft.',
      { status },
    );
  }
}

/** `withdraw` acts on a published announcement only; there is no un-withdraw (A-4). */
export function assertPublished(status: StaffAnnouncementStatus): void {
  if (status !== 'published') {
    throw new HttpError(
      409,
      ERROR_CODES.STAFF_ANNOUNCEMENT_NOT_PUBLISHED,
      'Only a published announcement can be withdrawn.',
      { status },
    );
  }
}

/** Optimistic concurrency (research R-14): the caller's `expectedVersion` must be current. */
export function assertVersion(expected: number, current: number): void {
  if (expected !== current) {
    throw new HttpError(
      409,
      ERROR_CODES.STAFF_ANNOUNCEMENT_VERSION_CONFLICT,
      'The announcement changed since it was read.',
      { currentVersion: current },
    );
  }
}

/**
 * A recipient may acknowledge a published announcement that asks for it
 * (FR-008). A withdrawn one answers `STAFF_ANNOUNCEMENT_WITHDRAWN` — the stale
 * screen edge case — before the requirement is looked at.
 */
export function assertAcknowledgeable(announcement: {
  status: StaffAnnouncementStatus;
  requiresAcknowledgement: boolean;
}): void {
  if (announcement.status === 'withdrawn') {
    throw new HttpError(
      409,
      ERROR_CODES.STAFF_ANNOUNCEMENT_WITHDRAWN,
      'The announcement has been withdrawn.',
    );
  }
  if (!announcement.requiresAcknowledgement) {
    throw new HttpError(
      409,
      ERROR_CODES.STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED,
      'The announcement does not ask for an acknowledgement.',
    );
  }
}

/** Why a field keeps a draft from being published (contracts/admin-api.md). */
export type CompletenessReason = 'required' | 'role_missing';
export type CompletenessFields = Partial<Record<'title' | 'body' | 'audience', CompletenessReason>>;

/**
 * What a draft lacks to be published: a title, a body and at least one audience
 * entry, every `role` of which still exists (`existingRoleIds`). Empty when it
 * lacks nothing.
 */
export function publishCompleteness(
  draft: { title: string; body: string; audience: readonly AudienceEntry[] },
  existingRoleIds: ReadonlySet<string>,
): CompletenessFields {
  const fields: CompletenessFields = {};
  if (draft.title.trim() === '') fields.title = 'required';
  if (draft.body.trim() === '') fields.body = 'required';
  if (draft.audience.length === 0) {
    fields.audience = 'required';
  } else if (
    draft.audience.some((entry) => entry.kind === 'role' && !existingRoleIds.has(entry.refId))
  ) {
    fields.audience = 'role_missing';
  }
  return fields;
}

/** {@link publishCompleteness}, refusing with 422 `STAFF_ANNOUNCEMENT_INCOMPLETE`. */
export function assertPublishable(
  draft: { title: string; body: string; audience: readonly AudienceEntry[] },
  existingRoleIds: ReadonlySet<string>,
): void {
  const fields = publishCompleteness(draft, existingRoleIds);
  if (Object.keys(fields).length > 0) {
    throw new HttpError(
      422,
      ERROR_CODES.STAFF_ANNOUNCEMENT_INCOMPLETE,
      'The announcement is not complete enough to publish.',
      { fields },
    );
  }
}
