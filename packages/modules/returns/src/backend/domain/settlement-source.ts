import { nothingComesBack } from './reimbursement-deadline.js';
import { RETURN_STATUS_AUTHORIZED, RETURN_STATUS_RESOLVED, type ReturnStatusGraph } from './return-status-graph.js';
import { hasUnfinishedSettlement } from './settlement-decision.js';

/** What of a case decides the status its settlement may start from. */
export interface SettlementSourceFacts {
  readonly id: string;
  readonly statusCode: string;
  readonly kind: string;
  readonly consumerWithdrawal?: boolean | null;
  readonly goodsNotExpected?: boolean;
  readonly goodsReceivedAt?: Date | null;
  readonly returnProofAt?: Date | null;
  readonly settlementDecision?: unknown;
  readonly settlementDecidedAt?: Date | null;
}

/**
 * Issue #3824 — a consumer's withdrawal for which no goods are expected is settled straight from
 * `authorized`: nothing is to be received, so `received` would say something untrue. It holds
 * whatever edges the shop configured, as long as `authorized` is open and `resolved` exists, and
 * only for the settlement — a plain transition still follows the graph. *Goods are coming back*,
 * goods received or their sending proven close it again for a settlement not yet decided; one
 * decided and not finished keeps it, since its money may have moved and `resolved` is its only end.
 */
export function settlesWithoutReceipt(rc: SettlementSourceFacts, graph: ReturnStatusGraph): boolean {
  return (
    rc.statusCode === RETURN_STATUS_AUTHORIZED &&
    rc.kind === 'return' &&
    rc.consumerWithdrawal === true &&
    (nothingComesBack(rc) || hasUnfinishedSettlement(rc)) &&
    graph.has(RETURN_STATUS_AUTHORIZED) &&
    !graph.isTerminal(RETURN_STATUS_AUTHORIZED) &&
    graph.has(RETURN_STATUS_RESOLVED)
  );
}

/** Whether a settlement may take the case to `resolved` from its status: the graph's edge, or {@link settlesWithoutReceipt}. */
export function settlementReachesResolved(rc: SettlementSourceFacts, graph: ReturnStatusGraph): boolean {
  return graph.canTransition(rc.statusCode, RETURN_STATUS_RESOLVED) || settlesWithoutReceipt(rc, graph);
}
