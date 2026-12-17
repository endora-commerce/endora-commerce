import type { PromptActionResult, PromptActionStatus } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { PromptActionRequest } from '../entities/prompt-action-request.entity.js';
import {
  completeAuditState,
  executeAuditState,
  refusedAuditState,
  type PromptActionRefusalPhase,
} from './prompt-action-audit-state.js';

/**
 * The prompt assistant's audited writes (issue #2474, Constitution XIII).
 *
 * Each is the **terminal write** of one step of a request, run through
 * `CommandBus.run` so the request row and its one audit entry commit together.
 * What happens before it stays outside the transaction on purpose: the LLM call
 * of interpretation, the plan execution — which runs other modules' services,
 * each with its own Commands — and confirm's claim of the request. A Command
 * here never makes a network or LLM call.
 *
 * The state follows `specs/conventions/audit-state.md` §1/§2 through the
 * helpers in `prompt-action-audit-state.ts`.
 */

export const PROMPT_ACTION_OBJECT_TYPE = 'prompt_action_request';

/** The fields of a request row these Commands write. */
type TerminalFields = Partial<
  Pick<PromptActionRequest, 'status' | 'result' | 'error' | 'finishedAt' | 'bulkOperationId'>
>;

function changedFieldsOf(fields: TerminalFields): string[] {
  return Object.keys(fields).sort();
}

/**
 * `prompt_action.execute` — the confirmed plan ran. A plan whose work was
 * handed to a bulk run stays `executing` and records the bulk operation's id;
 * its end is `prompt_action.complete`.
 */
export function makePromptActionExecuteCommand(
  row: PromptActionRequest,
  write: { result: PromptActionResult; bulkOperationId: string | null; finishedAt: Date },
): Command<void> {
  const fields: TerminalFields = write.bulkOperationId
    ? { result: write.result, bulkOperationId: write.bulkOperationId }
    : { result: write.result, status: write.result.outcome, finishedAt: write.finishedAt };
  return {
    action: 'prompt_action.execute',
    objectType: PROMPT_ACTION_OBJECT_TYPE,
    objectId: row.id,
    async run(ctx) {
      await ctx.em.nativeUpdate(
        PromptActionRequest,
        { id: row.id },
        { ...fields, updatedAt: write.finishedAt },
      );
      return {
        result: undefined,
        after: executeAuditState(row, {
          status: fields.status ?? 'executing',
          bulkOperationId: write.bulkOperationId,
          changedFields: changedFieldsOf(fields),
        }),
      };
    },
  };
}

/**
 * `prompt_action.complete` — the delegated bulk run finished.
 *
 * The write **is** the claim: one conditional update on `status = 'executing'`.
 * Two polls that both fold a finished run both reach it; the database serialises
 * them on the row, and the second finds the status already terminal, writes
 * nothing and records nothing (`skipAudit`). The result says which poll won.
 */
export function makePromptActionCompleteCommand(
  row: PromptActionRequest,
  write: {
    status: PromptActionStatus;
    result: PromptActionResult | null;
    error: string | null;
    bulkOperationId: string;
    finishedAt: Date;
  },
): Command<boolean> {
  const fields: TerminalFields = {
    status: write.status,
    result: write.result,
    finishedAt: write.finishedAt,
    ...(write.error !== null ? { error: write.error } : {}),
  };
  return {
    action: 'prompt_action.complete',
    objectType: PROMPT_ACTION_OBJECT_TYPE,
    objectId: row.id,
    async run(ctx) {
      const claimed = await ctx.em.nativeUpdate(
        PromptActionRequest,
        { id: row.id, status: 'executing' },
        { ...fields, updatedAt: write.finishedAt },
      );
      if (claimed === 0) return { result: false, skipAudit: true };
      return {
        result: true,
        after: completeAuditState(row, {
          status: write.status,
          bulkOperationId: write.bulkOperationId,
          changedFields: changedFieldsOf(fields),
        }),
      };
    },
  };
}

/**
 * `prompt_action.refused` — the request was refused: by the model at
 * interpretation, or at execution because the operator no longer holds a
 * permission the plan needs. The detail goes on the row, never in the entry.
 */
export function makePromptActionRefusedCommand(
  row: PromptActionRequest,
  write: { phase: PromptActionRefusalPhase; error: string | null; finishedAt: Date },
): Command<void> {
  const fields: TerminalFields = {
    status: 'refused',
    error: write.error,
    finishedAt: write.finishedAt,
  };
  return {
    action: 'prompt_action.refused',
    objectType: PROMPT_ACTION_OBJECT_TYPE,
    objectId: row.id,
    async run(ctx) {
      await ctx.em.nativeUpdate(
        PromptActionRequest,
        { id: row.id },
        { ...fields, updatedAt: write.finishedAt },
      );
      return {
        result: undefined,
        after: refusedAuditState(write.phase, changedFieldsOf(fields)),
      };
    },
  };
}
