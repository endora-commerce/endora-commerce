import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { LinkedInTriggerAction, UpdateLinkedInConversionMapping } from '@endora-commerce/contracts';
import { LinkedInConversionMapping } from '../entities/linkedin-conversion-mapping.entity.js';

/**
 * The LinkedIn conversion mapping Commands (issue #2474, Constitution XIII).
 * `POST`, `PATCH` and `DELETE /api/v1/admin/linkedin-ads/conversion-mappings`
 * run `linkedin_ads.conversion_mapping.created`, `.updated` and `.deleted`;
 * the Command Bus records each write's one audit entry, with the actor it
 * derives from the request, in the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `LinkedInConversionMapping` is `@GlobalEntity` and
 * is about no tenant-scoped record, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the trigger action, the conversion
 * id and, on a change, the enabled flag.
 */
export const LINKEDIN_CONVERSION_MAPPING_CREATED_ACTION = 'linkedin_ads.conversion_mapping.created';
export const LINKEDIN_CONVERSION_MAPPING_UPDATED_ACTION = 'linkedin_ads.conversion_mapping.updated';
export const LINKEDIN_CONVERSION_MAPPING_DELETED_ACTION = 'linkedin_ads.conversion_mapping.deleted';
export const LINKEDIN_CONVERSION_MAPPING_OBJECT_TYPE = 'linkedin_conversion_mapping';

/** A mapping as the create Command writes it. */
export interface LinkedInConversionMappingCreateValues {
  salesChannelId: string | null;
  triggerAction: LinkedInTriggerAction;
  conversionId: string;
  conversionRuleUrn: string | null;
  enabled: boolean;
}

export interface LinkedInConversionMappingCommandDeps {
  /** Refuses an unknown mapping (404). Thrown inside the Command, so nothing is written or recorded. */
  notFound(id: string): Error;
  /** Refuses a stale `version` (409). */
  versionConflict(): Error;
}

function namesOf(row: LinkedInConversionMapping): Record<string, unknown> {
  return { triggerAction: row.triggerAction, conversionId: row.conversionId };
}

function stateOf(row: LinkedInConversionMapping): Record<string, unknown> {
  return { ...namesOf(row), enabled: row.enabled };
}

async function load(
  em: EntityManager,
  id: string,
  deps: LinkedInConversionMappingCommandDeps,
): Promise<LinkedInConversionMapping> {
  const row = await em.findOne(LinkedInConversionMapping, { id });
  if (row === null) throw deps.notFound(id);
  return row;
}

/**
 * `linkedin_ads.conversion_mapping.created` — writes a new mapping.
 *
 * @param rowId the new mapping's id, chosen before the Command runs so the
 *   entry is recorded against it.
 */
export function makeCreateLinkedInConversionMappingCommand(
  values: LinkedInConversionMappingCreateValues,
  rowId: string,
): Command<LinkedInConversionMapping> {
  return {
    action: LINKEDIN_CONVERSION_MAPPING_CREATED_ACTION,
    objectType: LINKEDIN_CONVERSION_MAPPING_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      const row = em.create(LinkedInConversionMapping, { id: rowId, ...values });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: namesOf(row) };
    },
  };
}

/**
 * `linkedin_ads.conversion_mapping.updated` — applies a change under the
 * optimistic-version guard; an absent member leaves the stored value, a `null`
 * sales channel makes the mapping apply to every channel and a `null` rule URN
 * derives it from the conversion id at delivery time. An unknown mapping and a
 * stale version are refused inside the Command, so a refusal writes and
 * records nothing.
 */
export function makeUpdateLinkedInConversionMappingCommand(
  deps: LinkedInConversionMappingCommandDeps,
  id: string,
  change: UpdateLinkedInConversionMapping,
): Command<LinkedInConversionMapping> {
  return {
    action: LINKEDIN_CONVERSION_MAPPING_UPDATED_ACTION,
    objectType: LINKEDIN_CONVERSION_MAPPING_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id, deps);
      if (row.version !== change.version) throw deps.versionConflict();
      const before = stateOf(row);

      if (change.salesChannelId !== undefined) row.salesChannelId = change.salesChannelId;
      if (change.triggerAction !== undefined) row.triggerAction = change.triggerAction;
      if (change.conversionId !== undefined) row.conversionId = change.conversionId;
      if (change.conversionRuleUrn !== undefined) row.conversionRuleUrn = change.conversionRuleUrn;
      if (change.enabled !== undefined) row.enabled = change.enabled;
      row.version += 1;
      await em.flush();
      return { result: row, before, after: stateOf(row) };
    },
  };
}

/** `linkedin_ads.conversion_mapping.deleted` — removes the mapping; an unknown one is refused (404). */
export function makeDeleteLinkedInConversionMappingCommand(
  deps: LinkedInConversionMappingCommandDeps,
  id: string,
): Command<void> {
  return {
    action: LINKEDIN_CONVERSION_MAPPING_DELETED_ACTION,
    objectType: LINKEDIN_CONVERSION_MAPPING_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id, deps);
      const before = namesOf(row);
      em.remove(row);
      await em.flush();
      return { result: undefined, before, after: null };
    },
  };
}
