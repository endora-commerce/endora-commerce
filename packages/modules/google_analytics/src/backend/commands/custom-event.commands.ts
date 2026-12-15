import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command } from '@endora-commerce/platform/commands';
import type { GaCustomEventField, GaCustomEventUpdate, GaTriggerAction } from '@endora-commerce/contracts';
import { GaCustomEvent } from '../entities/ga-custom-event.entity.js';

/**
 * The GA custom event Commands (issue #2474, Constitution XIII). `POST`,
 * `PATCH` and `DELETE /api/v1/admin/google-analytics/custom-events` run
 * `google_analytics.custom_event.created`, `.updated` and `.deleted`; the
 * Command Bus records each write's one audit entry, with the actor it derives
 * from the request, in the write's own transaction.
 *
 * The action names, the object and the recorded state are the ones the service
 * wrote by hand before. A `GaCustomEvent` is `@GlobalEntity` and is about no
 * tenant-scoped record, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the event name, the trigger action
 * and, on a change, the enabled flag.
 */
export const GA_CUSTOM_EVENT_CREATED_ACTION = 'google_analytics.custom_event.created';
export const GA_CUSTOM_EVENT_UPDATED_ACTION = 'google_analytics.custom_event.updated';
export const GA_CUSTOM_EVENT_DELETED_ACTION = 'google_analytics.custom_event.deleted';
export const GA_CUSTOM_EVENT_OBJECT_TYPE = 'ga_custom_event';

/** A custom event as the create Command writes it: the sales channel already resolved to its id. */
export interface GaCustomEventCreateValues {
  salesChannelId: string | null;
  eventName: string;
  triggerAction: GaTriggerAction;
  buttonId: string | null;
  enabled: boolean;
  fields: GaCustomEventField[];
}

export interface GaCustomEventCommandDeps {
  /** Refuses an unknown event (404). Thrown inside the Command, so nothing is written or recorded. */
  notFound(id: string): Error;
  /** Refuses a stale `version` (409). */
  versionConflict(): Error;
  /** Resolves a sales-channel code to its id, refusing an unknown one (400). */
  resolveChannelId(code: string): Promise<string>;
}

function namesOf(row: GaCustomEvent): Record<string, unknown> {
  return { eventName: row.eventName, triggerAction: row.triggerAction };
}

function stateOf(row: GaCustomEvent): Record<string, unknown> {
  return { ...namesOf(row), enabled: row.enabled };
}

async function load(em: EntityManager, id: string, deps: GaCustomEventCommandDeps): Promise<GaCustomEvent> {
  const row = await em.findOne(GaCustomEvent, { id });
  if (row === null) throw deps.notFound(id);
  return row;
}

/**
 * `google_analytics.custom_event.created` — writes a new event.
 *
 * @param rowId the new event's id, chosen before the Command runs so the
 *   entry is recorded against it.
 */
export function makeCreateGaCustomEventCommand(
  values: GaCustomEventCreateValues,
  rowId: string,
): Command<GaCustomEvent> {
  return {
    action: GA_CUSTOM_EVENT_CREATED_ACTION,
    objectType: GA_CUSTOM_EVENT_OBJECT_TYPE,
    objectId: rowId,
    run: async ({ em }) => {
      const row = em.create(GaCustomEvent, { id: rowId, ...values });
      em.persist(row);
      await em.flush();
      return { result: row, before: null, after: namesOf(row) };
    },
  };
}

/**
 * `google_analytics.custom_event.updated` — applies a change under the
 * optimistic-version guard; an absent member leaves the stored value, and a
 * `null` sales-channel code makes the event apply to every channel. An unknown
 * event, a stale version and an unknown sales channel are refused inside the
 * Command, so a refusal writes and records nothing.
 */
export function makeUpdateGaCustomEventCommand(
  deps: GaCustomEventCommandDeps,
  id: string,
  change: GaCustomEventUpdate,
): Command<GaCustomEvent> {
  return {
    action: GA_CUSTOM_EVENT_UPDATED_ACTION,
    objectType: GA_CUSTOM_EVENT_OBJECT_TYPE,
    objectId: id,
    run: async ({ em }) => {
      const row = await load(em, id, deps);
      if (row.version !== change.version) throw deps.versionConflict();
      const before = stateOf(row);

      if (change.salesChannelCode !== undefined) {
        row.salesChannelId =
          change.salesChannelCode === null ? null : await deps.resolveChannelId(change.salesChannelCode);
      }
      if (change.eventName !== undefined) row.eventName = change.eventName;
      if (change.triggerAction !== undefined) row.triggerAction = change.triggerAction;
      if (change.buttonId !== undefined) row.buttonId = change.buttonId;
      if (change.enabled !== undefined) row.enabled = change.enabled;
      if (change.fields !== undefined) row.fields = change.fields;
      row.version += 1;
      await em.flush();
      return { result: row, before, after: stateOf(row) };
    },
  };
}

/** `google_analytics.custom_event.deleted` — removes the event; an unknown one is refused (404). */
export function makeDeleteGaCustomEventCommand(deps: GaCustomEventCommandDeps, id: string): Command<void> {
  return {
    action: GA_CUSTOM_EVENT_DELETED_ACTION,
    objectType: GA_CUSTOM_EVENT_OBJECT_TYPE,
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
