import type {
  OrderReadPort,
  OrderRecord,
  PaymentMethodReadPort,
  PaymentRefundInput,
  PaymentRefundPort,
  PaymentRefundResult,
} from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { gatewayRefundRegistry } from './registry-singleton.js';
import type { NotMadeStatement, RefundLedger, RefundMade } from './payment-refund-ledger.js';

/** A gateway was asked and answered `issued`, or the operator stated it: nobody sends that money any more (issue #905). */
const sent = (result: PaymentRefundResult): PaymentRefundResult => (result.state === 'issued' ? { ...result, moneySent: true } : result);

/**
 * Payments-side implementation of the returns module's `PaymentRefundPort`
 * (feature 046, R5).
 *
 * Gateway payments (`kind === 'gateway'`) are delegated to the PSP handler
 * registered under the **order's** payment adapter (snapshot / order method).
 * The settlement form's `refundPaymentMethodId` is ledger metadata only — it
 * must not pick which PSP to call (otherwise Autopay orders refunded under a
 * bank-transfer method never hit Autopay).
 *
 * Offline methods (bank transfer, credit limit, pickup) are recorded as
 * `issued` — the operator performs the actual transfer, which `moneySent` left
 * out of the answer says (issue #905).
 *
 * **A gateway the operator switched off is refused, not recorded (D-71).**
 * `gatewayRefundRegistry` skips an absent owner's handler, and this provider
 * used to answer the resulting gap with `pending_manual`. Every layer above
 * reads that as *settled*: `ReturnSettlementService` goes on to resolve the
 * case, write the `Refund` row, issue the corrective invoice and mail the
 * customer, and the admin's settlement card branches on `'failed'` only, so the
 * operator is told "Settled." while no money has moved and the PSP was never
 * called. Nothing in the execution path was missing a presence probe — the
 * probe was right and the *outcome* was wrong.
 *
 * So the refusal is a {@link ModuleDisabledError}: the same 503 envelope, with
 * the same `Retry-After`, that any other call into a switched-off module
 * produces. It leaves the case exactly where it was, which is the truthful
 * state, and it names the module — switching it back on is the whole remedy.
 *
 * `pending_manual` stays, and keeping the two apart is the point: a deployment
 * that never installed a PSP integration is not in a temporary state and has
 * nothing to switch on, so its refunds belong on the platform's books for a
 * person to settle.
 *
 * **A gateway refund is capped and recognised by its key (issue #1630).** The
 * caller's total — a return settlement's lines, delivery and surcharge — was
 * never compared with the payment, and a settlement retried after its refund
 * went through (the corrective invoice failed, say) asked the gateway again.
 * Before the handler is called, {@link RefundLedger.claim} locks the order's
 * paid payment and decides by the idempotency key:
 *
 *  - a key already **issued** (or `pending_manual`) for the same amount is
 *    replayed: its stored answer is returned and the handler is not called;
 *  - a key already used for **another amount** is refused,
 *    `422 PAYMENT_REFUND_AMOUNT_CHANGED`;
 *  - a key still **pending** — the handler threw, or reported a failure it did
 *    not mark `nothingMoved`, so nobody knows whether the money moved — is asked
 *    of the gateway again with the same key, uncapped, unless the provider has
 *    reported it on the payment since: it then counts as issued;
 *  - a **new or failed** key is capped at `amount − max(refundedAmount, the
 *    payment's other issued and unconfirmed refunds)` and refused above it,
 *    `422 PAYMENT_REFUND_EXCEEDS_REMAINING`, or recorded `pending`.
 *
 * The handler is called after that transaction has committed, never under the
 * lock, and its answer is stored on the record. A gateway order with no paid
 * payment row has nothing to cap against: it is claimed and recorded without
 * the cap (issue #2903), so its retry is recognised as well.
 */
export class PaymentRefundProvider implements PaymentRefundPort {
  /**
   * Feature 075 Phase C — both reads are somebody else's, both are reads, and
   * neither is inside a transaction this class opens: the order comes from
   * `orderReadPort` and the payment method from `paymentMethodReadPort`. They
   * fail closed, which is the same answer D-71 already reaches for a
   * switched-off gateway and for the same reason — resolving a refund against
   * data the platform will not read is worse than refusing it.
   */
  constructor(
    private readonly orderRead: OrderReadPort,
    private readonly paymentMethodRead: PaymentMethodReadPort,
    private readonly ledger: RefundLedger,
  ) {}

  async refund(input: PaymentRefundInput): Promise<PaymentRefundResult> {
    const order = await this.orderRead.findById(input.orderId);
    const kind = order?.paymentMethodSnapshot?.kind;
    if (kind === 'gateway') {
      const adapterKey = await this.resolveOrderAdapterKey(order, input.paymentMethodId);
      const handler = gatewayRefundRegistry.resolve(adapterKey);
      if (handler) {
        const claim = await this.ledger.claim(input);
        if (claim.kind === 'replay') return sent(claim.result);
        if (claim.kind === 'reported_after_statement') {
          return { state: 'failed', failureReason: 'The payment provider reported a refund after it was stated that this one was not made.' };
        }
        const result = await handler.refund(input);
        // A throw above leaves the record `pending`: the next attempt asks the
        // gateway again with the same key rather than capping it. So does a
        // failure nothing confirms (issue #2903): a handler written before
        // `nothingMoved`, or a gateway refusing to repeat a refund it has made.
        if (result.state === 'failed' && (claim.mayHaveMoved || !result.nothingMoved)) {
          const { nothingMoved: _unconfirmed, ...unconfirmed } = result;
          return unconfirmed;
        }
        await this.ledger.record(claim.recordId, input, result);
        return sent(result);
      }
      // Nobody can be asked, so what the ledger holds decides first: a refund
      // already made needs no gateway (issue #3342).
      const known = await this.ledger.known(input);
      if (known !== null && known !== 'unconfirmed') return sent(known);
      // Two different situations behind one empty `resolve`, and only one of
      // them is an outcome. A gateway whose module is switched off is a
      // capability that is supposed to be here: refuse, so nothing downstream
      // resolves the case, issues a correction or mails the customer over a
      // refund that did not happen (D-71). `absentOwnerFor` is presence-blind
      // for exactly this — it still names the contributor.
      const absentOwner = gatewayRefundRegistry.absentOwnerFor(adapterKey);
      if (absentOwner !== null) throw new ModuleDisabledError(absentOwner);
      // Asked before its module was uninstalled, and nothing confirms the answer:
      // on the platform's books it would be paid by hand, maybe a second time.
      if (known === 'unconfirmed') {
        return { state: 'failed', failureReason: 'The payment gateway that was asked for this refund is no longer installed.' };
      }
      // Nobody ever registered a handler for this adapter: there is no module
      // to switch on, so the refund goes on the platform's books, named, for a
      // person to settle.
      return {
        state: 'pending_manual',
        failureReason: 'Gateway refunds require a PSP refund integration.',
      };
    }
    return { state: 'issued', externalReference: input.idempotencyKey };
  }

  stateNotMade(idempotencyKey: string, statement?: NotMadeStatement): Promise<boolean> {
    return this.ledger.stateNotMade(idempotencyKey, statement);
  }

  stateNotMadeCommand(idempotencyKey: string, statement?: NotMadeStatement): ReturnType<RefundLedger['stateNotMadeCommand']> {
    return this.ledger.stateNotMadeCommand(idempotencyKey, statement);
  }

  stateMade(idempotencyKey: string, made: RefundMade): Promise<boolean> {
    return this.ledger.stateMade(idempotencyKey, made);
  }

  eraseStatementReasons(idempotencyKeys: readonly string[]): Promise<number> {
    return this.ledger.eraseStatementReasons(idempotencyKeys);
  }

  /** Only a gateway refund is recorded ({@link refund}), so only of one is there anything to state. */
  async statePaidByHand(input: PaymentRefundInput): Promise<boolean> {
    const order = await this.orderRead.findById(input.orderId);
    return order?.paymentMethodSnapshot?.kind === 'gateway' ? this.ledger.statePaidByHand(input) : true;
  }

  /**
   * Do not use the settlement refund-method id for PSP resolution when the order already names an
   * adapter: it is the last resort (legacy callers / missing snapshot).
   */
  private async resolveOrderAdapterKey(
    order: OrderRecord | null,
    settlementPaymentMethodId: string | undefined,
  ): Promise<string | null> {
    const ofOrder = await orderAdapterKey(order, this.paymentMethodRead);
    if (ofOrder || !settlementPaymentMethodId) return ofOrder;
    return (await this.paymentMethodRead.findById(settlementPaymentMethodId))?.adapter ?? null;
  }
}

/** The adapter the order was placed with (its snapshot), else its payment method's. */
export async function orderAdapterKey(
  order: OrderRecord | null,
  paymentMethodRead: PaymentMethodReadPort,
): Promise<string | null> {
  const fromSnapshot = order?.paymentMethodSnapshot?.adapter?.trim();
  if (fromSnapshot) return fromSnapshot;
  if (!order?.paymentMethodId) return null;
  return (await paymentMethodRead.findById(order.paymentMethodId))?.adapter || null;
}
