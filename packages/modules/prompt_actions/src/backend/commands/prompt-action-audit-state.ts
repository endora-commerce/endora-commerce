import type { PromptActionRequest } from '../entities/prompt-action-request.entity.js';

/**
 * What a `prompt_actions` audit entry may hold (issue #2474;
 * `specs/conventions/audit-state.md` §1/§2).
 *
 * A prompt request is the operator's free text and a plan built from it, so the
 * entry carries **names and codes, never values**: status and phase codes, the
 * bulk operation's id, counts, the tool ids of the plan (codes from the tool
 * registry), the provider code and the model id, and the sorted names of the
 * fields the write changed. The prompt, an operation's params, preview headline
 * and sample, the plan summary, the result's failure reasons and the refusal or
 * error detail are never recorded; the request row is where they live.
 *
 * Every state key a Command in this module records is in this set, and the
 * module's sentinel test (§6) holds it.
 */
export const PROMPT_ACTIONS_AUDIT_KEYS: ReadonlySet<string> = new Set([
  'status',
  'phase',
  'changedFields',
  'bulkOperationId',
  'operationCount',
  'toolIds',
  'provider',
  'model',
]);

/** The phase a refusal happened in — a code from a closed set. */
export type PromptActionRefusalPhase = 'interpretation' | 'execution';

function operationsOf(row: PromptActionRequest): ReadonlyArray<{ toolId: string }> {
  return row.plan?.operations ?? [];
}

/** `prompt_action.execute`: the confirmed plan ran, or was handed to a bulk run. */
export function executeAuditState(
  row: PromptActionRequest,
  write: { status: string; bulkOperationId: string | null; changedFields: readonly string[] },
): Record<string, unknown> {
  return {
    status: write.status,
    changedFields: [...write.changedFields].sort(),
    ...(write.bulkOperationId ? { bulkOperationId: write.bulkOperationId } : {}),
    operationCount: operationsOf(row).length,
    toolIds: operationsOf(row).map((operation) => operation.toolId),
    provider: row.provider,
    model: row.model,
  };
}

/** `prompt_action.complete`: the delegated bulk run finished. */
export function completeAuditState(
  row: PromptActionRequest,
  write: { status: string; bulkOperationId: string; changedFields: readonly string[] },
): Record<string, unknown> {
  return {
    status: write.status,
    changedFields: [...write.changedFields].sort(),
    bulkOperationId: write.bulkOperationId,
    operationCount: operationsOf(row).length,
  };
}

/** `prompt_action.refused`: the request was refused. */
export function refusedAuditState(
  phase: PromptActionRefusalPhase,
  changedFields: readonly string[],
): Record<string, unknown> {
  return { status: 'refused', phase, changedFields: [...changedFields].sort() };
}
