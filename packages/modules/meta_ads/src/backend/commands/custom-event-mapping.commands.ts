import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { MetaTriggerAction, UpdateMetaCustomEventMapping } from '@endora-commerce/contracts';
import { MetaCustomEventMapping } from '../entities/meta-custom-event-mapping.entity.js';

/**
 * The Meta custom event mapping Commands (issue #2474, Constitution XIII).
 * `POST`, `PATCH` and `DELETE /api/v1/admin/meta-ads/custom-events` run
 * `meta_ads.custom_event.created`, `.updated` and `.deleted`; the Command Bus
 * records each write's one audit entry, with the actor it derives from the
 * request, in the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `MetaCustomEventMapping` is `@GlobalEntity` and is
 * about no tenant-scoped record, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the trigger action, the event name
 * and, on a change, the enabled flag.
 */
export const META_CUSTOM_EVENT_CREATED_ACTION = 'meta_ads.custom_event.created';
export const META_CUSTOM_EVENT_UPDATED_ACTION = 'meta_ads.custom_event.updated';
export const META_CUSTOM_EVENT_DELETED_ACTION = 'meta_ads.custom_event.deleted';
export const META_CUSTOM_EVENT_OBJECT_TYPE = 'meta_custom_event_mapping';

/** A mapping as the create Command writes it. */
export interface MetaCustomEventMappingCreateValues {
  salesChannelId: string | null;
  triggerAction: MetaTriggerAction;
  eventName: string;
  enabled: boolean;
}

export interface MetaCustomEventMappingCommandDeps {
  /** Refuses an unknown mapping (404). Thrown inside the Command, so nothing is written or recorded. */
  notFound(id: string): Error;
  /** Refuses a stale `version` (409). */
  versionConflict(): Error;
}

function namesOf(row: MetaCustomEventMapping): Record<string, unknown> {
  return { triggerAction: row.triggerAction, eventName: row.eventName };
}

function stateOf(row: MetaCustomEventMapping): Record<string, unknown> {
  return { ...namesOf(row), enabled: row.enabled };
}

async function load(
  em: EntityManager,
  id: string,
  deps: MetaCustomEventMappingCommandDeps,
): Promise<MetaCustomEventMapping> {
  const row = await em.findOne(MetaCustomEventMapping, { id });
  if (row === null) throw deps.notFound(id);
  return row;
}

/**
 * `meta_ads.custom_event.created` — writes a new mapping.
 *
 * @param rowId the new mapping's id, chosen before the Command runs so the
 *   entry is recorded against it.
 */
export function makeCreateMetaCustomEventMappingCommand(
  values: MetaCustomEventMappingCreateValues,
  rowId: string,
): Command<MetaCustomEventMapping> {
  return {
    action: META_CUSTOM_EVENT_CREATED_ACTION,
    objectType: META_CUSTOM_EVENT_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      const row = em.create(MetaCustomEventMapping, { id: rowId, ...values });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: namesOf(row) };
    },
  };
}

/**
 * `meta_ads.custom_event.updated` — applies a change under the
 * optimistic-version guard; an absent member leaves the stored value, and a
 * `null` sales channel makes the mapping apply to every channel. An unknown
 * mapping and a stale version are refused inside the Command, so a refusal
 * writes and records nothing.
 */
export function makeUpdateMetaCustomEventMappingCommand(
  deps: MetaCustomEventMappingCommandDeps,
  id: string,
  change: UpdateMetaCustomEventMapping,
): Command<MetaCustomEventMapping> {
  return {
    action: META_CUSTOM_EVENT_UPDATED_ACTION,
    objectType: META_CUSTOM_EVENT_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id, deps);
      if (row.version !== change.version) throw deps.versionConflict();
      const before = stateOf(row);

      if (change.salesChannelId !== undefined) row.salesChannelId = change.salesChannelId;
      if (change.triggerAction !== undefined) row.triggerAction = change.triggerAction;
      if (change.eventName !== undefined) row.eventName = change.eventName;
      if (change.enabled !== undefined) row.enabled = change.enabled;
      row.version += 1;
      await em.flush();
      return { result: row, before, after: stateOf(row) };
    },
  };
}

/** `meta_ads.custom_event.deleted` — removes the mapping; an unknown one is refused (404). */
export function makeDeleteMetaCustomEventMappingCommand(
  deps: MetaCustomEventMappingCommandDeps,
  id: string,
): Command<void> {
  return {
    action: META_CUSTOM_EVENT_DELETED_ACTION,
    objectType: META_CUSTOM_EVENT_OBJECT_TYPE,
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
