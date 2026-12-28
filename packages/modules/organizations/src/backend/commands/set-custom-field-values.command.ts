import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type OrganizationUpdateHookData,
  type OrganizationUpdateOutbox,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Organization } from '../entities/organization.entity.js';
import { changedKeys } from '../services/organization-audit-state.js';
import { organizationValues, recordOrganizationValueChange } from '../services/organization-value-store.js';
import { toOrganizationRecord } from '../services/organization-details-port.js';

/** The caller's read-modify-write over an Organization's custom-field bag. */
export type OrganizationCustomFieldMerge = (
  current: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/**
 * The live Organization a write targets, on the Command's transactional `em`:
 * `404 NOT_FOUND` for an id that is not a uuid, an unknown id or a soft-deleted
 * row. Shared by both Commands that write the bag, so they cannot disagree
 * about which rows are writable. A Command that writes takes the row with
 * {@link lockLiveOrganization} instead.
 */
export async function loadLiveOrganization(em: EntityManager, organizationId: string): Promise<Organization> {
  if (!isUuidShape(organizationId)) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
  const org = await em.findOne(Organization, { id: organizationId, deletedAt: null });
  if (!org) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
  return org;
}

/**
 * {@link loadLiveOrganization} under the row's lock, read again once it is
 * held: of two edits at the same time the second waits, and what it records as
 * the value before is what the first one wrote (issue #1031). `no key update`
 * holds off every other writer of the row and not the records that only
 * reference it, so an order is still placed meanwhile.
 */
export async function lockLiveOrganization(em: EntityManager, organizationId: string): Promise<Organization> {
  if (!isUuidShape(organizationId)) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
  await em.execute('select "id" from "organizations" where "id" = ? for no key update', [organizationId]);
  const org = await em.findOne(Organization, { id: organizationId, deletedAt: null }, { refresh: true });
  if (!org) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
  }
  return org;
}

/**
 * The one step that writes an Organization's custom-field bag: the caller's
 * `merge` over a **copy** of the current bag, its answer stored on the entity.
 * The copy keeps a merge that mutates its argument from rewriting the
 * before-state its caller compares the answer with. `merge` may throw; nothing
 * is assigned then, and the Command's transaction rolls back.
 *
 * Both `organization.set_custom_field_values` and the admin PATCH
 * (`organization.admin_patch`) run their custom-field write through this.
 */
export async function applyCustomFieldMerge(
  org: Organization,
  merge: OrganizationCustomFieldMerge,
): Promise<void> {
  org.customFieldValues = await merge({ ...(org.customFieldValues ?? {}) });
}

/**
 * `organization.set_custom_field_values` — the Command behind
 * `organizationCommandPort.setCustomFieldValues` (Principle XIII).
 *
 * The caller's `merge` runs between this Command's load and its write, on the
 * bus's one transaction, so the bag is read, validated (by the caller, inside
 * `merge`) and written atomically, with one audit row naming the changed keys
 * and pointing at the values it changed (issue #1031). The actor is whatever the ambient tenant context says; a
 * subscriber or worker records a null one.
 */
export function makeSetCustomFieldValuesCommand(input: {
  organizationId: string;
  merge: OrganizationCustomFieldMerge;
  /** Extension input for the hook modules on this action, keyed by module id (176 FR-018). */
  extensions?: Readonly<Record<string, unknown>>;
}): Command<Organization> {
  // What `run` changed, for the hook data — set before the hooks run.
  let changedCustomFields: string[] = [];
  return {
    action: 'organization.set_custom_field_values',
    objectType: 'organization',
    objectId: input.organizationId,
    // Hookable (176 FR-024, `ORGANIZATION_HOOKABLE_ACTIONS.setCustomFieldValues`).
    ...(input.extensions ? { extensions: input.extensions } : {}),
    hookData: (org): OrganizationUpdateHookData => ({
      organization: toOrganizationRecord(org),
      changedFields: [],
      changedCustomFields,
    }),
    outboxData: (org): OrganizationUpdateOutbox => ({
      organizationId: org.id,
      changedFields: [],
      changedCustomFields,
    }),
    run: async ({ em }) => {
      const org = await lockLiveOrganization(em, input.organizationId);
      const before = organizationValues(org);
      await applyCustomFieldMerge(org, input.merge);
      const after = organizationValues(org);
      const stored = await recordOrganizationValueChange(em, org.id, before, after);
      await em.flush();
      changedCustomFields = changedKeys(before.customFieldValues, after.customFieldValues);
      return {
        result: org,
        before: null,
        after: { changedCustomFields, ...stored },
      };
    },
  };
}
