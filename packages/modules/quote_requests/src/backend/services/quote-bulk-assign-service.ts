import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  planReassignmentDigest,
  reassignmentResult,
  type AdminNotificationMessage,
  type AdminNotificationRecordPort,
  type AdminUserReadPort,
  type HandoverReason,
  type PermissionReadPort,
  type ReassignmentRecordResult,
  type ReassignmentResult,
  type RecordSelectionAssignRequest,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { makeReassignQuoteRequestCommand } from '../commands/reassign-quote-request-command.js';
import { assigneeNotEligible } from './assignee-eligibility.js';
import { holdsRfqHandle, isActiveAdministrator } from './notifications/recipients.js';
import { RfqAdminService, type AdminContext } from './rfq-admin-service.js';

/** The record type quotes are counted under in every result and bell entry (`RECORD_HANDOVER_BUILTIN_ORDER`). */
export const QUOTE_REQUEST_RECORD_TYPE = 'quote_request';
/** The bell's kind for both entries of a selection action on quotes. */
export const QUOTE_BULK_ASSIGN_NOTIFICATION_KIND = 'quote_requests.bulk_assigned';
/** Where the recipient finds the quotes that came: their own (research R-13). */
export const QUOTE_BULK_ASSIGN_LINK_PATH = '/quote-requests?scope=mine';

export interface QuoteBulkAssignServiceDeps {
  readonly admin: () => Pick<RfqAdminService, 'commandDeps' | 'runWrite'>;
  readonly adminUsers: Pick<AdminUserReadPort, 'findById' | 'findByIds'>;
  readonly permissions: Pick<PermissionReadPort, 'listPermissions'>;
  /** `degrades-without`: resolved only after `isPresent('admin_notifications')` answered yes. */
  readonly bell: Pick<AdminNotificationRecordPort<EntityManager>, 'record'>;
  readonly isPresent: (moduleId: string) => boolean;
  readonly log?: { warn: (context: Record<string, unknown>, message: string) => void } | undefined;
}

/**
 * `specs/228-bulk-owner-reassignment/` (US1, US5; research R-10, R-13, R-17) —
 * `POST /api/v1/admin/quote-requests/bulk/assign`: the ticked quotes of one page to one person.
 *
 * Shaped as the orders' bulk status route: **per record, not all-or-nothing**. Each quote is its own
 * `quote_request.assign` Command on the Command Bus, so one that is skipped or fails undoes or stops
 * none of the others (FR-019), and each that moves has exactly one history entry, carrying the
 * action's operation id (FR-029).
 *
 * - **The recipient is judged first, once**: inactive, removed, unknown or without `rfqs:handle` is
 *   `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` for the whole request, before anything is read or written —
 *   a fact about the person, not about a record. Whether they reach a quote's customer is the
 *   record's own answer.
 * - **One answer for hidden, deleted and unknown ids** (FR-024, threat model T-4): each takes the one
 *   `404` path of the Command and becomes `not_available`, with the id from the request and nothing
 *   else. A record the actor can no longer see once it moved is still counted (FR-027).
 * - **The bell is told once per person**, after the last record (FR-030, SC-003): one entry for the
 *   recipient and one for each person replaced, none for the actor, and none at all while
 *   `admin_notifications` is off — the quotes move all the same.
 */
export class QuoteBulkAssignService {
  constructor(private readonly deps: QuoteBulkAssignServiceDeps) {}

  async assign(ctx: AdminContext, body: RecordSelectionAssignRequest): Promise<ReassignmentResult> {
    const recipient = await this.deps.adminUsers.findById(body.toAdminUserId);
    if (!isActiveAdministrator(recipient ?? undefined) || !(await holdsRfqHandle(this.deps.permissions, body.toAdminUserId))) {
      throw assigneeNotEligible();
    }

    const operationId = randomUUID();
    const admin = this.deps.admin();
    const operator = RfqAdminService.operatorOf(ctx);
    const answers: ReassignmentRecordResult[] = [];
    const moved: Array<{ recordType: string; recordId: string; replacedAdminUserIds: string[] }> = [];
    for (const [index, record] of body.records.entries()) {
      try {
        const answer = await admin.runWrite(
          makeReassignQuoteRequestCommand(admin.commandDeps, {
            operator,
            quoteRequestId: record.id,
            toAdminUserId: body.toAdminUserId,
            operationId,
            expectedAdminUserId: record.expectedAdminUserId,
          }),
          { notifies: false },
        );
        if (answer.outcome === 'skipped') {
          answers.push({ id: record.id, outcome: 'skipped', reason: answer.reason });
          continue;
        }
        answers.push({ id: record.id, outcome: answer.outcome });
        if (answer.outcome === 'moved') {
          moved.push({
            recordType: QUOTE_REQUEST_RECORD_TYPE,
            recordId: record.id,
            replacedAdminUserIds: answer.previousAdminUserId ? [answer.previousAdminUserId] : [],
          });
        }
      } catch (err) {
        if (err instanceof ModuleDisabledError) {
          // Nothing moved yet: the request ends as a single assignment would. Once a quote has moved
          // and committed, failing the request would hide it: this record and every one after it
          // could not be changed, and the people concerned hear about the quotes that moved.
          if (moved.length === 0) throw err;
          this.deps.log?.warn(
            { err, quoteRequestId: record.id, operationId, notTried: body.records.length - index },
            'quote_requests: a module was switched off during a bulk assignment; the rest of it was not changed',
          );
          for (const rest of body.records.slice(index)) answers.push({ id: rest.id, outcome: 'skipped', reason: 'could_not_change' });
          break;
        }
        answers.push({ id: record.id, outcome: 'skipped', reason: this.#reasonFor(err, record.id) });
      }
    }

    await this.#tell(ctx.adminUserId, body.toAdminUserId, moved);
    return reassignmentResult(operationId, answers);
  }

  /**
   * A refusal of the Command as a reason. `404` is the one path of a hidden, a deleted and an
   * unknown quote. A switched-off module is not a record's problem and never reaches here: it ends
   * the request, or what is left of it (see the loop). Anything else is logged in full and
   * reported as "could not be changed, try again"; the quote was not written, because the Command
   * decides every refusal before it writes and rolls back on a throw.
   */
  #reasonFor(err: unknown, quoteRequestId: string): HandoverReason {
    if (err instanceof HttpError && err.statusCode === 404 && err.code === ERROR_CODES.NOT_FOUND) return 'not_available';
    this.deps.log?.warn({ err, quoteRequestId }, 'quote_requests: a quote of a bulk assignment could not be changed');
    return 'could_not_change';
  }

  /**
   * The bell entries of the action. The recipient's count is every quote that moved: each was
   * given to them only after the assignee rule found that they reach its customer, under the row
   * lock, and as its assignee they see it under either visibility setting. Nothing here names a
   * quote. **Nothing here fails the request**: the quotes have moved and committed, so a failure —
   * reading the people included — is logged in full and the answer still goes out.
   */
  async #tell(
    actorAdminUserId: string,
    recipientAdminUserId: string,
    moved: ReadonlyArray<{ recordType: string; recordId: string; replacedAdminUserIds: readonly string[] }>,
  ): Promise<void> {
    if (moved.length === 0) return;
    try {
      await this.#tellUnguarded(actorAdminUserId, recipientAdminUserId, moved);
    } catch (err) {
      // Decided here, `ModuleDisabledError` included: an owner switched off on the way (the people,
      // the bell) is logged like any other failure and does not fail the request either, because
      // the quotes have committed and the answer must say so.
      this.deps.log?.warn(
        { err, moduleDisabled: err instanceof ModuleDisabledError, operationKind: QUOTE_BULK_ASSIGN_NOTIFICATION_KIND, moved: moved.length },
        'quote_requests: the bell entries of a bulk assignment were not written',
      );
    }
  }

  async #tellUnguarded(
    actorAdminUserId: string,
    recipientAdminUserId: string,
    moved: ReadonlyArray<{ recordType: string; recordId: string; replacedAdminUserIds: readonly string[] }>,
  ): Promise<void> {
    if (!this.deps.isPresent('admin_notifications')) return;
    const replacedIds = [...new Set(moved.flatMap((record) => record.replacedAdminUserIds))];
    const people = await this.deps.adminUsers.findByIds([recipientAdminUserId, ...replacedIds]);
    const byId = new Map(people.map((person) => [person.id, person]));
    const active = (id: string) => isActiveAdministrator(byId.get(id));
    const plan = planReassignmentDigest({
      actorAdminUserId,
      recipient: { adminUserId: recipientAdminUserId, active: active(recipientAdminUserId) },
      replaced: replacedIds.filter((id) => byId.has(id)).map((id) => ({ adminUserId: id, active: active(id) })),
      moved,
      visibleToRecipient: new Set(moved.map((record) => `${record.recordType}:${record.recordId}`)),
    });
    const recipient = byId.get(recipientAdminUserId);
    const recipientName = recipient ? `${recipient.firstName} ${recipient.lastName}`.trim() : '';
    for (const entry of plan) {
      const quotes = entry.counts.get(QUOTE_REQUEST_RECORD_TYPE) ?? 0;
      const text = entry.role === 'recipient' ? recipientText(quotes) : replacedText(quotes, recipientName);
      try {
        await this.deps.bell.record({
          audience: 'admin_user',
          targetAdminUserId: entry.adminUserId,
          kind: QUOTE_BULK_ASSIGN_NOTIFICATION_KIND,
          sourceModuleId: 'quote_requests',
          linkPath: entry.role === 'recipient' ? QUOTE_BULK_ASSIGN_LINK_PATH : null,
          ...text,
        });
      } catch (err) {
        if (err instanceof ModuleDisabledError) return;
        this.deps.log?.warn({ err, operationKind: QUOTE_BULK_ASSIGN_NOTIFICATION_KIND }, 'quote_requests: a bulk assignment bell entry was not written');
      }
    }
  }
}

const message = (key: string, params: Record<string, string | number>): AdminNotificationMessage => ({
  scope: 'quote_requests',
  key: `notifications.bulk_assigned.${key}`,
  params,
});

/** The recipient's entry: how many quotes came. Each count is a figure after a label (R-13). */
export function recipientText(quotes: number) {
  return {
    title: 'Quote requests were assigned to you',
    titleMessage: message('recipient.title', {}),
    body: `Quote requests: ${quotes}`,
    bodyMessage: message('recipient.body', { quotes }),
  };
}

/** The entry of a person replaced: how many went, and to whom; never which. */
export function replacedText(quotes: number, recipient: string) {
  return {
    title: 'Your quote requests were reassigned',
    titleMessage: message('replaced.title', {}),
    body: `Quote requests: ${quotes}, now assigned to ${recipient}`,
    bodyMessage: message('replaced.body', { quotes, recipient }),
  };
}
