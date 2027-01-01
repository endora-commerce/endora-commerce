import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  OPEN_QUOTE_REQUEST_STATUSES,
  type HandoverJournal,
  type HandoverMoveResult,
  type QuoteRequestStatus,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import {
  findVisible,
  rfqAssignedEvent,
  type QuoteRequestAdminCommandDeps,
  type QuoteRequestOperator,
  type QuoteRequestWriteOptions,
} from './quote-request-admin-commands.js';

/**
 * `specs/228-bulk-owner-reassignment/` (research R-10) — `quote_request.assign` as a change of the
 * responsible person: a selection action's write and, later, a hand-over's. The single route keeps
 * `makeAssignQuoteRequestCommand`, whose answer to "assign the person who already holds it" is a
 * write; a caller of that route could not tell which behaviour it got if this were an option on it.
 *
 * Same action, same visibility read (`findVisible`), same assignee rule and same event as the single
 * assignment, so history labels, `rfq.assigned.v1` (which a paired opportunity follows) and the
 * audit coverage key on one name (FR-010). It differs in four ways:
 *
 *  - it states whom it expects to hold the quote, and a quote held by anybody else is `skipped`
 *    with `no_longer_held`, so a change made after the confirmation is not overwritten (FR-019);
 *    `orUnassigned` also accepts a quote nobody holds;
 *  - a quote the recipient already holds is `unchanged`: no version, no entry, no event (FR-006);
 *  - a recipient who cannot reach the quote's customer is a reason on this record, not a refusal of
 *    the action: whether the recipient may take quotes at all is the caller's question, asked once;
 *  - the after-state carries the action's `operationId`, and a move calls the caller's journal on
 *    this Command's transaction (research R-6).
 *
 * **Lock, then ask** (`contracts/ports-and-events.md` §2 rule 2): who holds the quote, whether it is
 * open and whether it moved since it was read are decided on the row as the lock reads it, so two
 * actions racing over one quote leave it with one of them and the other answers `no_longer_held`.
 * A quote the actor may not see throws `404 NOT_FOUND` exactly as an unknown id does, before its
 * holder is read: the caller turns that into its one answer for hidden, deleted and unknown ids.
 */

export interface ReassignQuoteRequestInput extends Pick<QuoteRequestWriteOptions, 'source' | 'extensions'> {
  readonly operator: QuoteRequestOperator;
  readonly quoteRequestId: string;
  readonly toAdminUserId: string;
  readonly operationId: string;
  /** The holder the caller showed; `null` = nobody. */
  readonly expectedAdminUserId: string | null;
  /** Also accept a quote that nobody holds (a paired opportunity's follow, FR-014). */
  readonly orUnassigned?: boolean | undefined;
  /** Skip a quote that is no longer open (a hand-over without closed records, FR-016). */
  readonly requireOpen?: boolean | undefined;
  readonly journal?: HandoverJournal<EntityManager> | undefined;
}

/** The record's answer, and who held it before, for the bell entry of the person replaced. */
export type QuoteReassignment = HandoverMoveResult & { readonly previousAdminUserId?: string | null };

interface LockedRow {
  readonly version: number;
  readonly status: QuoteRequestStatus;
  readonly assignedAdminUserId: string | null;
}

async function lockRow(em: EntityManager, quoteRequestId: string): Promise<LockedRow | undefined> {
  const [row] = await em.execute<Array<{ version: number | string; status: QuoteRequestStatus; assigned_admin_user_id: string | null }>>(
    'select "version", "status", "assigned_admin_user_id" from "quote_requests" where "id" = ? for update',
    [quoteRequestId],
  );
  return row
    ? { version: Number(row.version), status: row.status, assignedAdminUserId: row.assigned_admin_user_id ?? null }
    : undefined;
}

const nothingWritten = (result: QuoteReassignment) => ({ result, skipAudit: true as const });

export function makeReassignQuoteRequestCommand(
  deps: Pick<QuoteRequestAdminCommandDeps, 'salesRepAssignment' | 'quoteVisibility' | 'isPlatformAdmin' | 'assigneeEligibility'>,
  input: ReassignQuoteRequestInput,
): Command<QuoteReassignment> {
  let previous: string | null = null;
  let movedQuote: Parameters<typeof rfqAssignedEvent>[0] | null = null;
  return {
    action: 'quote_request.assign',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...(input.extensions ? { extensions: input.extensions } : {}),
    ...(input.source !== undefined ? { callerSource: input.source } : {}),
    event: () => (movedQuote ? rfqAssignedEvent(movedQuote, previous) : undefined),
    run: async ({ em }) => {
      const rfq = await findVisible(em, deps, input.operator, input.quoteRequestId);
      const row = await lockRow(em, rfq.id);
      if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');

      const holder = row.assignedAdminUserId;
      if (holder === input.toAdminUserId) return nothingWritten({ outcome: 'unchanged' });
      const held = holder === input.expectedAdminUserId || (input.orUnassigned === true && holder === null);
      // A version that moved since the read is a change in the meantime, whoever holds the quote now.
      if (!held || row.version !== rfq.version) return nothingWritten({ outcome: 'skipped', reason: 'no_longer_held' });
      const open = OPEN_QUOTE_REQUEST_STATUSES.includes(row.status);
      if (input.requireOpen === true && !open) return nothingWritten({ outcome: 'skipped', reason: 'no_longer_held' });
      if (!(await deps.assigneeEligibility(input.toAdminUserId, rfq.organizationId))) {
        return nothingWritten({ outcome: 'skipped', reason: 'recipient_no_customer_access' });
      }

      previous = holder;
      rfq.assignedAdminUserId = input.toAdminUserId;
      rfq.version = row.version + 1;
      await em.flush();
      await input.journal?.(em, { recordId: rfq.id, restore: { wasClosed: !open, previousHolder: holder } });
      movedQuote = rfq;
      return {
        result: { outcome: 'moved', previousAdminUserId: holder },
        before: { assignedAdminUserId: holder },
        after: { assignedAdminUserId: input.toAdminUserId, operationId: input.operationId },
      };
    },
  };
}
