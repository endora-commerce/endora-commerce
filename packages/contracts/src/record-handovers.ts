// The shared vocabulary of a change of the responsible person
// (`specs/228-bulk-owner-reassignment/`, `contracts/admin-api.md` §1 and §3,
// `contracts/ports-and-events.md` §2 and §4).
//
// A record changes hands in two ways: a **selection action** on a list, owned
// by the record's module and answered at once, and a **hand-over** run in the
// background. Both move each record through its owner's own audited Command and
// answer in the same terms: an outcome per record, a reason from one fixed set
// for a record that was skipped, and one operation id shared by the whole
// action. This file is those terms, the selection requests, and the one pure
// rule both actions share: who is told, and how much (FR-030).

import { z } from 'zod';
import { canonicalUuidSchema, uuidSchema } from './common.js';

// --- reasons and outcomes ----------------------------------------------------

/**
 * Why a record was skipped (`contracts/admin-api.md` §3, FR-022). One set for
 * selections, previews, runs and returns. No reason names a confidentiality
 * rule (FR-025), and `not_available` is the one answer for a record that is
 * hidden, deleted or unknown (FR-024).
 */
export const handoverReasonSchema = z.enum([
  'not_available',
  'no_longer_held',
  'recipient_no_customer_access',
  'recipient_no_record_access',
  'follows_quote_not_changeable',
  'follows_quote_assignee',
  'private_or_draft',
  'personal_organization',
  'temporarily_locked',
  'could_not_change',
  'closed_meanwhile',
]);
/** The same set as a list. The `z.enum` literal is its one spelling: `@extensible` reads it there. */
export const HANDOVER_REASONS = handoverReasonSchema.options;
/**
 * Why a record was skipped.
 *
 * @extensible unknown values: show the record as could not be changed, try again.
 */
export type HandoverReason = z.infer<typeof handoverReasonSchema>;

export const reassignmentOutcomeSchema = z.enum(['moved', 'unchanged', 'skipped']);
/**
 * What happened to one record of a selection action.
 *
 * @extensible unknown values: count the record as skipped.
 */
export type ReassignmentOutcome = z.infer<typeof reassignmentOutcomeSchema>;

/**
 * What one owner's Command answered for one record (`contracts/ports-and-events.md` §2). `unchanged`
 * and `skipped` wrote nothing: no version, no history entry, no event (FR-006).
 */
export type HandoverMoveResult =
  | { readonly outcome: 'moved' | 'unchanged' }
  | { readonly outcome: 'skipped'; readonly reason: HandoverReason };

/**
 * What a run writes beside a record it moved, in the same transaction
 * (research R-6). `restore` holds identifiers, dates and booleans only, never
 * a name, a title or money; it is handed back to the owner unread.
 */
export interface HandoverJournalEntry {
  readonly recordId: string;
  readonly restore: Readonly<Record<string, unknown>>;
}

/**
 * Called by the owner's Command on its own transactional EntityManager, exactly
 * once, and only when it writes. A throw rolls the move back. `EM` is the
 * caller's MikroORM `EntityManager`: a type parameter, because this package
 * holds no `@mikro-orm` import (`AdminNotificationRecordPort<EM>` is the
 * precedent).
 */
export type HandoverJournal<EM = unknown> = (em: EM, entry: HandoverJournalEntry) => Promise<void>;

// --- selection action: request and answer --------------------------------------

/** The most records one selection action takes: the ticked rows of one page (FR-035). */
export const RECORD_SELECTION_MAX = 200;

const DUPLICATE_ID_ISSUE = 'each record may be named once';

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

/**
 * The selection action on quotes and opportunities: set `toAdminUserId` as the assignee of each
 * record still held by the holder the screen showed (`expectedAdminUserId`, `null` = nobody).
 *
 * Every id is read lower-case (`canonicalUuidSchema`) before the uniqueness and recipient checks:
 * the owner compares holders as strings, so a holder named upper-case would otherwise be told apart
 * from the same person, and one record named in two cases would pass as two.
 */
export const recordSelectionAssignRequestSchema = z.object({
  toAdminUserId: canonicalUuidSchema,
  records: z
    .array(z.object({ id: canonicalUuidSchema, expectedAdminUserId: canonicalUuidSchema.nullable() }))
    .min(1)
    .max(RECORD_SELECTION_MAX)
    .refine((records) => unique(records.map((record) => record.id)), { message: DUPLICATE_ID_ISSUE }),
});
export type RecordSelectionAssignRequest = z.infer<typeof recordSelectionAssignRequestSchema>;

/**
 * The selection action on organisations, projects and tasks: replace the people named with
 * `toAdminUserId` on each record, leaving every other holder; a record held by nobody gets the
 * recipient. The recipient is not among the people replaced. Ids are read lower-case, as above.
 */
export const recordSelectionReplaceRequestSchema = z
  .object({
    toAdminUserId: canonicalUuidSchema,
    replaceAdminUserIds: z
      .array(canonicalUuidSchema)
      .max(RECORD_SELECTION_MAX)
      .refine(unique, { message: 'each person may be named once' }),
    ids: z.array(canonicalUuidSchema).min(1).max(RECORD_SELECTION_MAX).refine(unique, { message: DUPLICATE_ID_ISSUE }),
  })
  .refine((body) => !body.replaceAdminUserIds.includes(body.toAdminUserId), {
    message: 'the recipient cannot be among the people replaced',
    path: ['replaceAdminUserIds'],
  });
export type RecordSelectionReplaceRequest = z.infer<typeof recordSelectionReplaceRequestSchema>;

/**
 * The answer of every selection action (`contracts/admin-api.md` §1.1). It is not stored. `counts`
 * includes a record the actor can no longer see once it moved (FR-027); a record carries nothing
 * but the id the request named. `reason` is set exactly on `skipped`; `follows` marks a paired
 * opportunity whose quote moved, which will follow it.
 */
export const reassignmentResultSchema = z.object({
  operationId: uuidSchema,
  counts: z.object({
    moved: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  }),
  records: z.array(
    z.object({
      id: uuidSchema,
      outcome: reassignmentOutcomeSchema,
      reason: handoverReasonSchema.optional(),
      follows: z.literal(true).optional(),
    }),
  ),
});
export type ReassignmentResult = z.infer<typeof reassignmentResultSchema>;
export type ReassignmentRecordResult = ReassignmentResult['records'][number];

/** Counts and records from per-record answers, in the request's order. */
export function reassignmentResult(operationId: string, records: readonly ReassignmentRecordResult[]): ReassignmentResult {
  const counts = { moved: 0, unchanged: 0, skipped: 0 };
  for (const record of records) counts[record.outcome] += 1;
  return { operationId, counts, records: [...records] };
}

// --- who is told (FR-030, SC-003) -----------------------------------------------

export interface ReassignmentDigestEntry {
  readonly adminUserId: string;
  readonly role: 'recipient' | 'replaced';
  /** Per record type, how many; never zero, never empty. */
  readonly counts: ReadonlyMap<string, number>;
}

/**
 * Pure. Turns the records an action moved into at most one bell entry for the recipient and one
 * per person replaced (FR-030, research R-13).
 *
 * - Nobody is told who is the actor, who is inactive, or from or to whom nothing moved. A removed
 *   person is not among `replaced`, so is told nothing either.
 * - The recipient's count holds only records in `visibleToRecipient`, keyed
 *   `${recordType}:${recordId}`; a record listed because of another counts only when both are.
 * - A replaced person's count holds every record taken from them, also one they no longer see: it
 *   names none of them.
 */
export function planReassignmentDigest(input: {
  actorAdminUserId: string | null;
  recipient: { adminUserId: string; active: boolean };
  replaced: readonly { adminUserId: string; active: boolean }[];
  moved: readonly { recordType: string; recordId: string; replacedAdminUserIds: readonly string[] }[];
  visibleToRecipient: ReadonlySet<string>;
}): readonly ReassignmentDigestEntry[] {
  const tell = (person: { adminUserId: string; active: boolean }) =>
    person.active && person.adminUserId !== input.actorAdminUserId;
  const add = (counts: Map<string, number>, recordType: string) =>
    counts.set(recordType, (counts.get(recordType) ?? 0) + 1);

  const entries: ReassignmentDigestEntry[] = [];
  if (tell(input.recipient)) {
    const counts = new Map<string, number>();
    for (const record of input.moved) {
      if (input.visibleToRecipient.has(`${record.recordType}:${record.recordId}`)) add(counts, record.recordType);
    }
    if (counts.size > 0) entries.push({ adminUserId: input.recipient.adminUserId, role: 'recipient', counts });
  }
  const seen = new Set<string>([input.recipient.adminUserId]);
  for (const person of input.replaced) {
    if (seen.has(person.adminUserId)) continue;
    seen.add(person.adminUserId);
    if (!tell(person)) continue;
    const counts = new Map<string, number>();
    for (const record of input.moved) {
      if (record.replacedAdminUserIds.includes(person.adminUserId)) add(counts, record.recordType);
    }
    if (counts.size > 0) entries.push({ adminUserId: person.adminUserId, role: 'replaced', counts });
  }
  return entries;
}
