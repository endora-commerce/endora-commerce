import { randomUUID } from 'node:crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { UrlRedirectUndoConflict, UrlRedirectUndoStatus } from '@endora-commerce/contracts';
import { applyUndo, type Command, type RevertRecord } from '@endora-commerce/platform/commands';
import { UrlRedirectOperation } from '../entities/url-redirect-operation.entity.js';
import { refusalError } from '../services/issues.js';
import { changedEvent, channelsOf, flushRules, ruleRevertHandlers, type RuleTelemetry } from './rule.commands.js';

/**
 * What the checks of research R-22 §3 steps 1 – 6 answer for an operation's candidates: the
 * records to hand to `applyUndo` — their `before.row` carrying the recomputed natural-key hash and
 * an `importId` only while that import exists — and the conflicts of the rest.
 */
export interface UndoPlan {
  readonly accepted: readonly RevertRecord[];
  readonly conflicts: readonly UrlRedirectUndoConflict[];
}

/** Runs the checks on the undo's own transaction, after the operation row is locked. */
export type UndoPlanner = (em: EntityManager, candidates: readonly RevertRecord[]) => Promise<UndoPlan>;

export interface UndoOperationInput {
  readonly operationId: string;
  readonly planner: UndoPlanner;
}

export interface UndoOperationResult {
  readonly operationId: string;
  readonly undoStatus: UrlRedirectUndoStatus;
  readonly restored: number;
  readonly conflicts: UrlRedirectUndoConflict[];
  /** `null` ⇒ an all-channels rule was restored; empty when nothing was. */
  readonly salesChannelIds: string[] | null;
}

/** The record's rule as it stood at the delete. */
export function beforeRow(rec: RevertRecord): Record<string, unknown> {
  return (rec.before['row'] ?? {}) as Record<string, unknown>;
}

/** The order candidates are taken in (research R-22 §3 step 2): the deleted rule's creation time, then its id. */
export function candidateOrder(records: readonly RevertRecord[]): RevertRecord[] {
  const createdAt = (rec: RevertRecord) => (rec.before['telemetry'] as RuleTelemetry | undefined)?.createdAt ?? '';
  return [...records].sort((a, b) => {
    const at = createdAt(a);
    const bt = createdAt(b);
    if (at !== bt) return at < bt ? -1 : 1;
    return a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0;
  });
}

/**
 * `url_redirect.operation.undo` — restores the rules of one bulk deletion that are not restored yet
 * (owner ruling OD-1; research R-22 §3; `contracts/admin-api.md` §2a). The operation row is read
 * under `PESSIMISTIC_WRITE`, so two undos of one operation run one after the other; the planner
 * locks the candidates' folded natural keys and `url_redirects:rules` and refuses, per rule, what
 * another rule holds now or a save would refuse today; `applyUndo` restores the rest, refusing a
 * rule with the record's id that changed since.
 *
 * The status is computed over the whole operation (S2), never from `applyUndo`'s own. One audit
 * entry under the operation's id holds ids and counts only — the rules' values are in the deletion's
 * entry — and an attempt that restores nothing is recorded too. The rules-changed event is sent
 * only when something came back.
 */
export function makeUndoOperationCommand(input: UndoOperationInput): Command<UndoOperationResult> {
  return {
    action: 'url_redirect.operation.undo',
    objectType: 'url_redirect_operation',
    objectId: input.operationId,
    run: async ({ em }) => {
      const operation = await em.findOne(UrlRedirectOperation, { id: input.operationId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (operation === null || operation.expiresAt.getTime() <= Date.now()) {
        throw refusalError({ code: 'URL_REDIRECT_OPERATION_NOT_FOUND', details: { operationId: input.operationId } });
      }
      if (operation.undoStatus === 'reverted') {
        throw refusalError({ code: 'URL_REDIRECT_OPERATION_ALREADY_UNDONE', details: { operationId: input.operationId } });
      }
      const statusBefore = operation.undoStatus;
      const done = new Set(operation.restoredRuleIds);
      const candidates = candidateOrder(operation.revertState.filter((rec) => !done.has(rec.recordId)));
      const plan = await input.planner(em, candidates);

      const outcome = await applyUndo(em, plan.accepted, ruleRevertHandlers);
      const displayOf = new Map(candidates.map((rec) => [rec.recordId, String(beforeRow(rec)['sourceDisplay'] ?? '')]));
      const refused = new Map<string, UrlRedirectUndoConflict>(plan.conflicts.map((c) => [c.ruleId, c]));
      // `missing` cannot arise with the rule handlers (a missing rule reads as `{ version: null }`);
      // were it ever to, it is reported as a change since the operation (research R-22 §3 step 7).
      for (const conflict of outcome.conflicts) {
        refused.set(conflict.recordId, { ruleId: conflict.recordId, sourceDisplay: displayOf.get(conflict.recordId) ?? '', reason: 'changed_since_operation' });
      }
      const conflicts = candidates.flatMap((rec) => {
        const conflict = refused.get(rec.recordId);
        return conflict === undefined ? [] : [conflict];
      });

      const restoredNow = outcome.reverted;
      const restored = [...operation.restoredRuleIds, ...restoredNow.filter((id) => !done.has(id))];
      const undoStatus: UrlRedirectUndoStatus =
        restored.length === 0 ? 'none' : restored.length >= operation.revertState.length ? 'reverted' : 'partially_reverted';
      operation.restoredRuleIds = restored;
      operation.undoStatus = undoStatus;
      operation.lastConflicts = conflicts.length === 0 ? null : conflicts;
      let undoOperationId = operation.undoOperationId ?? null;
      if (restoredNow.length > 0) {
        undoOperationId = randomUUID();
        operation.undoneAt = new Date();
        operation.undoOperationId = undoOperationId;
      }
      await flushRules(em);

      const restoredRows = candidates
        .filter((rec) => restoredNow.includes(rec.recordId))
        .map((rec) => ({ salesChannelId: (beforeRow(rec)['salesChannelId'] ?? null) as string | null }));
      return {
        result: {
          operationId: operation.id,
          undoStatus,
          restored: restoredNow.length,
          conflicts,
          salesChannelIds: channelsOf(restoredRows),
        },
        before: { operationId: operation.id, undoStatus: statusBefore },
        after: {
          operationId: operation.id,
          undoOperationId,
          undoStatus,
          restoredRuleIds: restoredNow,
          restoredCount: restoredNow.length,
          conflictCount: conflicts.length,
          conflicts: conflicts.map((c) => ({ ruleId: c.ruleId, reason: c.reason })),
        },
      };
    },
    event: (result) => (result.restored === 0 ? undefined : changedEvent(result.salesChannelIds)),
  };
}
