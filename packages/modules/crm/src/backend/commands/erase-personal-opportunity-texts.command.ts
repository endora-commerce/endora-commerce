import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { CrmOpportunityComment } from '../entities/crm-opportunity-comment.entity.js';
import { CrmOpportunityEvent } from '../entities/crm-opportunity-event.entity.js';
import { CrmOpportunityReference } from '../entities/crm-opportunity-reference.entity.js';
import { CrmOpportunityStatusHistory } from '../entities/crm-opportunity-status-history.entity.js';
import { CrmOpportunityValueChange } from '../entities/crm-opportunity-value-change.entity.js';
import { rewrittenValues, TYPED_REASON_TRIGGERS, withoutOrganizationName } from '../domain/opportunity-text-erasure.js';

/** The erasure's action, as the manifest's `erasureActions` lists it. */
export const CRM_ERASE_PERSONAL_TEXTS_ACTION = 'crm.opportunity.erase_personal_texts';

/**
 * The version of {@link PERSONAL_TEXT_PLACES} (issue #3914). Raise it by one when a place is added
 * or a rule changes: the daily pass then takes every Opportunity done under an older version up
 * again.
 */
export const PERSONAL_TEXT_ERASURE_RULES_VERSION = 1;

interface Batch {
  readonly opportunityIds: readonly string[];
  readonly opportunities: ReadonlyArray<{ readonly id: string; readonly number: string }>;
  /** The numbers of each Opportunity's linked Orders and Quote Requests. */
  readonly documentNumbers: ReadonlyMap<string, readonly string[]>;
  /** What an Event is called once its name went: the word for an Event in the platform's default language. */
  readonly eventName: string;
  /** The bell keeps the reminders it was given, each with the Event's name. */
  readonly eraseReminderNames: ((em: EntityManager, opportunity: { id: string; number: string }) => Promise<number>) | null;
  /** Sentences a quote trigger stores itself — nobody's words. */
  readonly triggerSentences: ReadonlySet<string>;
}

/** The one place outside this module: `admin_notifications` keeps it, and may be off. */
const BELL_PLACE = 'event_reminders';

interface Place {
  readonly place: string;
  /** Removes the texts of one place; answers how many rows it changed. */
  readonly erase: (em: EntityManager, batch: Batch) => Promise<number>;
}

const of = (batch: Batch): { opportunityId: { $in: string[] } } => ({ opportunityId: { $in: [...batch.opportunityIds] } });

/**
 * Every place a text about the person is kept. **To add one, add an entry and raise
 * {@link PERSONAL_TEXT_ERASURE_RULES_VERSION}.** Attached files, titles typed by hand, tags and
 * custom fields of the Opportunity stay; the module's guide names them.
 */
export const PERSONAL_TEXT_PLACES: readonly Place[] = [
  {
    // Deleted ones too: a note somebody deleted keeps its row and its text.
    place: 'notes_and_messages',
    erase: (em, batch) => em.nativeDelete(CrmOpportunityComment, of(batch)),
  },
  {
    // What a note, a message or a description mentioned.
    place: 'references',
    erase: (em, batch) => em.nativeDelete(CrmOpportunityReference, of(batch)),
  },
  {
    place: 'description',
    erase: async (em, batch) =>
      (await em.nativeUpdate(
        CrmOpportunity,
        { id: { $in: [...batch.opportunityIds] }, description: { $ne: null } },
        { description: null },
      )) + (await eraseValues(em, batch, 'description', () => null)),
  },
  {
    place: 'events',
    erase: async (em, batch) =>
      (await em.nativeUpdate(
        CrmOpportunityEvent,
        { ...of(batch), $or: [{ name: { $ne: batch.eventName } }, { description: { $ne: null } }] },
        // `updated_at` moves: an Event dialog that is open is refused rather than saving the texts back.
        { name: batch.eventName, description: null, updatedAt: new Date() },
      )) + (await eraseValues(em, batch, 'eventName', () => null)),
  },
  {
    place: BELL_PLACE,
    erase: async (em, batch) => {
      if (batch.eraseReminderNames === null) return 0;
      let changed = 0;
      for (const opportunity of batch.opportunities) changed += await batch.eraseReminderNames(em, opportunity);
      return changed;
    },
  },
  {
    place: 'status_reasons',
    erase: async (em, batch) => {
      const rows = await em.find(CrmOpportunityStatusHistory, { ...of(batch), reason: { $ne: null } }, { disableIdentityMap: true });
      return eraseReasons(
        em,
        rows.filter(
          (row) =>
            row.cause !== 'quote_trigger' ||
            (TYPED_REASON_TRIGGERS.includes(row.causeTrigger ?? '') && !batch.triggerSentences.has(row.reason!)),
        ),
      );
    },
  },
  {
    // The platform wrote the Organization's name — a person's — into the title; a title typed by hand stays.
    place: 'automatic_titles',
    erase: async (em, batch) => {
      let changed = 0;
      const rows = await em.find(CrmOpportunity, { id: { $in: [...batch.opportunityIds] } }, { disableIdentityMap: true });
      for (const row of rows) {
        const title = withoutOrganizationName(row.title, batch.documentNumbers.get(row.id) ?? []);
        if (title !== row.title) changed += await em.nativeUpdate(CrmOpportunity, { id: row.id }, { title });
      }
      return (
        changed +
        (await eraseValues(em, batch, 'title', (title, opportunityId) =>
          withoutOrganizationName(title, batch.documentNumbers.get(opportunityId) ?? []),
        ))
      );
    },
  },
];

/** Rewrites one field of the values the change history shows. */
async function eraseValues(
  em: EntityManager,
  batch: Pick<Batch, 'opportunityIds'>,
  field: string,
  erase: (value: string, opportunityId: string) => string | null,
): Promise<number> {
  // command-coverage-ignore: runs inside the two erasure Commands, on their transaction; their entries count it.
  const rows = await em.find(
    CrmOpportunityValueChange,
    { opportunityId: { $in: [...batch.opportunityIds] } },
    { disableIdentityMap: true },
  );
  let changed = 0;
  for (const row of rows) {
    const values = rewrittenValues(row, field, (value) => erase(value, row.opportunityId));
    if (values === null) continue;
    await em.nativeUpdate(CrmOpportunityValueChange, { id: row.id }, { before: values.before, after: values.after });
    changed += 1;
  }
  return changed;
}

/** Empties the reason of these status changes, and the same words in the change history. */
export async function eraseReasons(
  em: EntityManager,
  rows: ReadonlyArray<Pick<CrmOpportunityStatusHistory, 'id' | 'opportunityId' | 'reason'>>,
): Promise<number> {
  // command-coverage-ignore: runs inside the two erasure Commands, on their transaction; their entries count it.
  if (rows.length === 0) return 0;
  const words = new Map<string, Set<string>>();
  for (const row of rows) words.set(row.opportunityId, (words.get(row.opportunityId) ?? new Set()).add(row.reason ?? ''));
  await em.nativeUpdate(CrmOpportunityStatusHistory, { id: { $in: rows.map((row) => row.id) } }, { reason: null, reasonAuthorAccountId: null });
  const values = await eraseValues(em, { opportunityIds: [...words.keys()] }, 'reason', (reason, opportunityId) =>
    words.get(opportunityId)?.has(reason) ? null : reason,
  );
  return rows.length + values;
}

/** The ones that have or had an Event, by the Event or by the change history: one deleted since may still be in the bell. */
async function withAnEvent(em: EntityManager, rows: ReadonlyArray<Pick<CrmOpportunity, 'id'>>): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const ids = rows.map((row) => row.id);
  const marks = ids.map(() => '?').join(', ');
  const found = await em.execute<Array<{ id: string }>>(
    `select "opportunity_id" as "id" from "crm_opportunity_events" where "opportunity_id" in (${marks})
     union
     select "opportunity_id" from "crm_opportunity_value_changes"
      where "opportunity_id" in (${marks}) and (jsonb_exists("before", 'eventName') or jsonb_exists("after", 'eventName'))`,
    [...ids, ...ids],
  );
  return new Set(found.map((row) => row.id));
}

export interface ErasePersonalOpportunityTextsInput extends Omit<Batch, 'opportunities'> {
  readonly organizationId: string;
  /** The ones whose documents' numbers could not all be read: erased, and taken up again later. */
  readonly unfinishedIds: readonly string[];
  /**
   * Whether the Organization is a person's — asked in the transaction, holding its row, so a
   * conversion to a company waits or is seen. That its accounts are all anonymised is the caller's
   * to have read just before: an anonymisation is never taken back.
   */
  readonly isPersonal: (em: EntityManager) => Promise<boolean>;
  readonly erasure?: ErasureGrant | undefined;
}

export interface PersonalTextErasureResult {
  readonly opportunityCount: number;
  /** Rows changed, by place. */
  readonly changed: Readonly<Record<string, number>>;
}

/**
 * `crm.opportunity.erase_personal_texts` — the texts about a person on the Opportunities of their
 * personal Organization, once the account is anonymised (issue #3914): every place of
 * {@link PERSONAL_TEXT_PLACES}. An Opportunity of a company is never touched: the Organization of
 * each row is read again under its lock, so one that moved in a merge meanwhile is left alone.
 *
 * The Opportunities, their statuses, dates, values and documents stay, `updated_at` included.
 * `version` moves on each one taken up: an open edit form is refused rather than saving a text back.
 * The audit entry holds counts only. Idempotent.
 *
 * **A declared erasure** (`specs/189-command-middleware/` D-296.13).
 */
export function makeErasePersonalOpportunityTextsCommand(
  input: ErasePersonalOpportunityTextsInput,
): Command<PersonalTextErasureResult | null> {
  return {
    action: CRM_ERASE_PERSONAL_TEXTS_ACTION,
    objectType: 'organization',
    objectId: input.organizationId,
    ...(input.erasure === undefined ? {} : { erasure: input.erasure }),
    run: async ({ em }) => {
      if (!(await input.isPersonal(em))) return { result: null, skipAudit: true };
      const locked = await em.find(
        CrmOpportunity,
        { id: { $in: [...input.opportunityIds] }, organizationId: input.organizationId },
        { orderBy: { id: 'asc' }, lockMode: LockMode.PESSIMISTIC_WRITE, disableIdentityMap: true },
      );
      if (locked.length === 0) return { result: null, skipAudit: true };
      const batchOf = (rows: CrmOpportunity[]): Batch => ({ ...input, opportunityIds: rows.map((row) => row.id), opportunities: rows });
      const isDone = (row: CrmOpportunity): boolean =>
        (row.personalTextsErasedVersion ?? 0) >= PERSONAL_TEXT_ERASURE_RULES_VERSION;
      const due = locked.filter((row) => !isDone(row));
      const inBell = locked.filter((row) => isDone(row) && row.personalTextsInBell);
      const changed: Record<string, number> = {};
      for (const { place, erase } of PERSONAL_TEXT_PLACES) {
        const rows = place === BELL_PLACE ? [...due, ...inBell] : due;
        const count = rows.length === 0 ? 0 : await erase(em, batchOf(rows));
        if (count > 0) changed[place] = count;
      }
      const wasChanged = Object.keys(changed).length > 0;
      const bellErased = input.eraseReminderNames !== null;
      if (bellErased && inBell.length > 0) {
        await em.nativeUpdate(CrmOpportunity, { id: { $in: inBell.map((row) => row.id) } }, { personalTextsInBell: false });
      }
      const mayBeInBell = bellErased ? new Set<string>() : await withAnEvent(em, due);
      const unfinished = new Set(input.unfinishedIds);
      for (const row of due) {
        const done = !unfinished.has(row.id);
        if (!wasChanged && !done) continue;
        await em.nativeUpdate(
          CrmOpportunity,
          { id: row.id },
          {
            version: wasChanged ? row.version + 1 : row.version,
            personalTextsErasedVersion: done ? PERSONAL_TEXT_ERASURE_RULES_VERSION : (row.personalTextsErasedVersion ?? null),
            personalTextsInBell: mayBeInBell.has(row.id),
          },
        );
      }
      const result = { opportunityCount: locked.length, changed };
      return wasChanged ? { result, before: null, after: { ...result } } : { result, skipAudit: true };
    },
  };
}
