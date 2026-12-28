import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';

/**
 * `/returns/refund-due` — the palette's way to the returns list on the consumer
 * withdrawals whose refund an operator has to see to (issue #905).
 */
export function RefundDueRedirect(): ReactNode {
  return <Navigate to="/returns?reimbursement=overdue,due_soon,payout_pending,settlement_unfinished" replace />;
}

export default RefundDueRedirect;
