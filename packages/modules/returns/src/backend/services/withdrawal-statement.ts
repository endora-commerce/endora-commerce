import { createHash } from 'node:crypto';
import {
  normalizeBankAccountNumber,
  withdrawalAcknowledgementFailureSchema,
  type OrderReturnContext,
  type ReturnableResponse,
  type SubmitWithdrawalRequest,
  type WithdrawalAcknowledgementFailure,
  type WithdrawalScope,
  type WithdrawalStatement,
  type WithdrawalUnavailableReason,
} from '@endora-commerce/contracts';
import type { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import { isWithdrawalAvailableAt, type WithdrawalPeriod } from '../domain/withdrawal-period.js';
import { isLineReturnable, requestedTotals, type RequestedLine } from './return-eligibility.js';

/**
 * The consumer's withdrawal statement (issue #905, design §5.2, §5.3) — the parts that need no
 * entity manager: whether the function is available for an order, what a "whole order" names, and
 * how a stored statement is shown. `ReturnCaseService` reads the facts and writes the rows.
 */

/** What decides whether the account that placed an order may withdraw from it. */
export interface WithdrawalFacts {
  /** The Organization was a consumer when the order was placed (`placedByConsumer`). */
  readonly wasConsumer: boolean;
  readonly orderCancelled: boolean;
  readonly period: WithdrawalPeriod;
}

/** Whether the contract as a whole is outside the function, whatever is left of the order's lines. */
export function withdrawalRefusal(facts: WithdrawalFacts, at: Date): WithdrawalUnavailableReason | null {
  if (!facts.wasConsumer) return 'not_consumer';
  if (facts.orderCancelled) return 'order_cancelled';
  if (!isWithdrawalAvailableAt(facts.period, at)) return 'period_ended';
  return null;
}

type OrderLines = ReturnableResponse['lines'];

/** The order's lines with what live cases have left of each. */
export function returnableLines(ctx: OrderReturnContext, consumed: ReadonlyMap<string, number>): OrderLines {
  return ctx.lines.map((l) => {
    // Feature 155 (FR-017, FR-025) — the stamp recorded at placement governs;
    // `null` (placed before the feature) is returnable.
    const returnable = isLineReturnable(l.returnableAtPurchase);
    return {
      orderItemId: l.orderItemId,
      productId: l.productId,
      name: l.name,
      purchasedQty: l.purchasedQty,
      remainingReturnableQty: Math.max(0, l.purchasedQty - (consumed.get(l.orderItemId) ?? 0)),
      paidUnitAmount: l.paidUnitAmount,
      currency: ctx.currency,
      returnable,
      ...(returnable ? {} : { notReturnableReason: 'product_not_returnable' as const }),
    };
  });
}

/** Every unit a withdrawal from the whole order names: what is left of each line that may be returned. */
export function wholeOrderLines(lines: OrderLines): Array<{ orderItemId: string; quantity: number }> {
  return lines
    .filter((l) => l.returnable && l.remainingReturnableQty > 0)
    .map((l) => ({ orderItemId: l.orderItemId, quantity: l.remainingReturnableQty }));
}

/** What is left of the order and stays out of a withdrawal from the whole of it: it cannot be returned. */
export function notIncludedLines(lines: OrderLines): WithdrawalStatement['notIncludedLines'] {
  return lines
    .filter((l) => !l.returnable && l.remainingReturnableQty > 0)
    .map((l) => ({ orderItemId: l.orderItemId, productName: l.name, quantity: l.remainingReturnableQty }));
}

/**
 * The confirmed content of a request, without its id: two confirmations of one content are one
 * statement. It is cleared with the account number, which it would otherwise confirm to a guess.
 */
export function submissionDigest(input: SubmitWithdrawalRequest): string {
  const lines = (input.lines ?? []).map((l) => `${l.orderItemId}:${l.quantity}`).sort();
  const { consumerName, confirmationEmail, scope, reasonId, comment, refund } = input;
  const account = refund?.accountNumber?.trim() ?? '';
  const content = [
    [consumerName, confirmationEmail, scope, lines, reasonId ?? null, comment ?? null],
    // A number that is not valid is not kept, so nothing here is made of it either.
    [account === '' ? null : (normalizeBankAccountNumber(account) ?? 'invalid'), refund?.transferConsent === true],
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/** The scope of a return filed through the returns form, which never states one. */
export function scopeOf(requested: readonly RequestedLine[], lines: OrderLines): WithdrawalScope {
  const totals = requestedTotals(requested);
  const whole = wholeOrderLines(lines).every((l) => totals.get(l.orderItemId) === l.quantity);
  return whole && notIncludedLines(lines).length === 0 ? 'whole_order' : 'lines';
}

const ACKNOWLEDGEMENT_FAILURES: ReadonlySet<string> = new Set(withdrawalAcknowledgementFailureSchema.options);

/**
 * A stored statement as an API answers it; `hideEmail` for a colleague of the consumer. The operator's
 * view (`operatorView`) also says how its acknowledgement went (issue #905); `personalDataErased` is
 * the case's, and tells an address erased from one never given.
 */
export function withdrawalStatementOf(
  row: ReturnWithdrawalStatement,
  opts: { hideEmail?: boolean; operatorView?: boolean; personalDataErased?: boolean } = {},
): WithdrawalStatement {
  const hasAddress = Boolean(row.confirmationEmail);
  const failure = row.acknowledgementLastFailure ?? null;
  return {
    id: row.id,
    returnCaseId: row.returnCaseId,
    orderId: row.orderId,
    channel: row.channel as WithdrawalStatement['channel'],
    submittedAt: row.submittedAt.toISOString(),
    consumerName: row.consumerName ?? null,
    confirmationEmail: opts.hideEmail ? null : (row.confirmationEmail ?? null),
    orderNumber: row.orderNumber,
    scope: row.scope as WithdrawalScope,
    lines: row.lines,
    notIncludedLines: row.notIncludedLines ?? [],
    withinStatutoryPeriod: row.withinStatutoryPeriod,
    periodEndsAt: row.periodEndsAt?.toISOString() ?? null,
    acknowledgementSentAt: row.acknowledgementSentAt?.toISOString() ?? null,
    ...(opts.operatorView
      ? {
          acknowledgementDelivery: {
            attempts: row.acknowledgementAttempts ?? 0,
            lastAttemptAt: row.acknowledgementLastAttemptAt?.toISOString() ?? null,
            // A code an older or newer version wrote is read as the one that says least.
            lastFailure: failure === null ? null : ACKNOWLEDGEMENT_FAILURES.has(failure) ? (failure as WithdrawalAcknowledgementFailure) : 'failed',
            hasAddress,
            addressErased: !hasAddress && opts.personalDataErased === true,
          },
        }
      : {}),
  };
}
