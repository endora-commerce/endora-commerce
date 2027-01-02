import { randomUUID } from 'crypto';
import { LockMode } from '@mikro-orm/core';
import type { OrderPaymentStatusLockPort } from '@endora-commerce/mod-orders/ports';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  RETURN_REFUND_SETTLED_EVENT,
  compareDecimals,
  isUuidShape,
  moneyDifference,
  moneySum,
  roundHalfUp,
} from '@endora-commerce/contracts';
import type {
  CorrectiveInvoiceBasis,
  CorrectiveInvoiceInput,
  CorrectiveInvoicePort,
  CreditTopupPort,
  DebitNoteInput,
  DebitNoteOutcome,
  DebitNotePort,
  DeductionKind,
  OrderReturnContext,
  OrderReturnContextPort,
  PaymentRefundPort,
  RefundUnconfirmed,
  ReturnRefundSettledEventV1,
  SettlementDecisionView,
  SettlementMissing,
  SettlementPrefill,
  SettlementPreview,
  SettlementRequest,
  SettlementResult,
  SettlementWitness,
  CorrectionReplacement,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { Refund } from '../entities/refund.entity.js';
import { RETURN_STATUS_RESOLVED, type ReturnStatusGraph } from '../domain/return-status-graph.js';
import { ReturnStatusTransition } from '../entities/return-status-transition.entity.js';
import { settlementReachesResolved, settlesWithoutReceipt } from '../domain/settlement-source.js';
import { approvedAmount, returnedLineDiscount, settlementApproved, sumApproved } from '../domain/refund-math.js';
import { replacementAudit } from '../commands/return-case-corrective-invoice-record.command.js';
import { buildCorrectionInput, isoDay } from './correction-input.js';
import { debitNoteInputOf } from './return-debit-note-service.js';
import { allowedDeductionKinds, withheldAmount } from '../domain/deduction-split.js';
import { withheldOnRefusedParcel } from './return-delivery-refused-service.js';
import { isLineReturnable } from './return-eligibility.js';
import { chargeApproved, isWithinWithdrawalWindow, type ChargeRefund } from '../domain/charge-refunds.js';
import { withdrawalPeriodAnchor } from '../domain/withdrawal-period.js';
import { caseReference } from '../domain/case-reference.js';
import { caseCharges, caseDefaults, complaintsByLine, loadOrderCases, type OrderCases } from './default-refund-service.js';
import { paymentMissing } from './money-owed.js';
import {
  consentRequiredFor,
  defaultResolution,
  refundMethodDiffers,
  resolutionNeedsConsent,
  withdrawalStatedAt,
  type ConsentState,
} from '../domain/consumer-withdrawal.js';
import type { PreparedReturnTransition, ReturnTransitionService } from './return-transition-service.js';
import { lockReturnWorkflow, type ReturnStatusGraphService } from './return-status-graph-service.js';
import type { VatInvoiceIssuer } from './order-invoiced.js';
import { withOrderSettlementLock } from './order-settlement-lock.js';
import type { RefundMethodConsent } from './refund-method-consent.js';
import type { AttemptAsStated, SettlementAttempts } from './settlement-attempts.js';
import {
  correctedCharge,
  correctedLines,
  disagreesWithEarlierAttempt,
  type EarlierAttempt,
} from '../domain/earlier-attempt.js';
import {
  earlierAttemptUnknown,
  hasUnfinishedSettlement,
  isDecision,
  isSameSettlement,
  readSettlementDecision,
  refundStatementRefused,
  settlementAlreadyDecided,
  settlementUnfinished,
  correctionWaiverRefused,
  damagesWithoutPayout,
  paymentNotRecorded,
  paymentRecordedSince,
  paymentStatedReceived,
  payoutMismatch,
  withinACent,
  type SettlementDecision,
  type SettlementPlan,
} from '../domain/settlement-decision.js';

/** `payments`' refusal of a refund above what is left of the payment, before the gateway is asked. */
const REFUND_EXCEEDS_REMAINING = 'PAYMENT_REFUND_EXCEEDS_REMAINING';

/** Issue #3757 — a payment was recorded while a case that pays nothing out was being finished; rolls that back. */
class PaidMeanwhile extends Error {}

/**
 * Whether an attempt an older version made at `rc` can still be waiting to be
 * finished (issue #2903). A case closed another way is not finished any more.
 */
function mayHaveOldAttempt(rc: ReturnCase, graph: ReturnStatusGraph): boolean {
  return rc.filedBeforeDecisions && rc.resolutionType == null && !graph.isTerminal(rc.statusCode);
}

export interface ReturnSettlementServiceDeps {
  emFactory: () => EntityManager;
  events: EventBus;
  transitions: ReturnTransitionService;
  graphService: ReturnStatusGraphService;
  paymentRefund: PaymentRefundPort;
  /** Issue #905 — by which payment method a consumer withdrawal may be refunded. */
  refundMethods: Pick<RefundMethodConsent, 'methodsWithoutConsent' | 'assertAllowed' | 'paidOutBy'>;
  correctiveInvoice: CorrectiveInvoicePort;
  creditTopup: CreditTopupPort;
  /**
   * Whether the order still waits for its first VAT invoice, through
   * `invoices`' published reader (issue #2754): a complaint settled with money
   * before it must have its correction, so `createCorrectiveInvoice: false` is
   * ignored for it. `false` while `invoices` is off.
   */
  awaitingFirstInvoice: (orderId: string) => Promise<boolean>;
  /**
   * Who issued the order's VAT invoice, through the same published reader
   * (issues #2787, #2819): after one the platform issued, every settlement
   * with money must have its correction, and `createCorrectiveInvoice: false`
   * is refused. `elsewhere` while `invoices` is off.
   */
  vatInvoiceIssuer: (orderId: string) => Promise<VatInvoiceIssuer>;
  /**
   * `orders`' return context (a hard manifest dependency): the order facts the
   * default refund is recomputed from at settlement (issue #875), and the
   * order's own payment method, which the refund of a consumer withdrawal
   * proposes and is compared with (issue #905, design D1).
   */
  orderContext: OrderReturnContextPort;
  /** Issue #3757 — the order's payment status, read and locked on the transaction that finishes the case. */
  orderPaymentLock: OrderPaymentStatusLockPort;
  /**
   * Whether a consumer placed the order (`placedByConsumer`, issue #876): a
   * consumer's withdrawal that completes the order refunds the delivery and the
   * payment surcharge. Absent: no order is, and no case refunds a charge.
   */
  isConsumersOrder?: (context: OrderReturnContext) => Promise<boolean>;
  /**
   * `returns.time_zone` for a sales channel (issue #905): the zone the
   * withdrawal window that decides the charges' default counts calendar days
   * in, as `ReturnCaseService` counts the free-return window.
   */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
  /**
   * Issue #2903 — what an unfinished settlement left behind: the money's state
   * the case page shows, and the attempts an older version stored no decision of.
   */
  attempts: SettlementAttempts;
  /**
   * The settlement's write is the Command `return.settled`, and the case's move to
   * `resolved` its child Command `return.status_changed` (issue #2474).
   */
  commandBus: Pick<CommandBus, 'run'>;
  /**
   * Issue #2787 (PR 3) — whether `invoices`, which issues the debit note
   * damages are documented on, is present. Absent: never.
   */
  debitNoteAvailable?: () => boolean;
  /**
   * Issue #2787 (PR 3) — `invoices`' debit notes (`degrades-without`): asked
   * only while {@link debitNoteAvailable} says `invoices` is present.
   */
  debitNote?: DebitNotePort;
  /** Issue #3284 — has the note mailed to the buyer, once the case is settled. Absent: no mail. */
  emailDebitNote?: (rc: ReturnCase) => void;
}

/**
 * Issue #3859 — what becomes of something the request only lacks: the settlement throws the refusal,
 * the preview lists what is missing and goes on.
 */
type OnMissing = (missing: SettlementMissing, refusal: () => HttpError) => void;

const refuseMissing: OnMissing = (_missing, refusal) => {
  throw refusal();
};

/** How a settlement is decided: by which rule on what is missing, and after which statement. */
interface Deciding {
  readonly onMissing: OnMissing;
  /** The operator stated that the refund nothing confirmed was not made (issue #2903). */
  readonly refundStatedNotMade: boolean;
  /** Issue #3859 — only a preview: the statement above, or a decision taken back, is not recorded yet. */
  readonly asStated?: AttemptAsStated;
}

/** The order's two charges as recomputed for this case (issue #876). */
interface CaseChargeRefunds {
  delivery: ChargeRefund;
  surcharge: ChargeRefund;
}

/** A line's default as recomputed for this settlement (issues #874, #875). */
interface LineDefault {
  /** The default of the goods, stored on the line: the next case's telescoping `earlier`. */
  refund: string;
  discount: string;
  /** What may be refunded: the default, bounded by the line ceiling. */
  effective: string;
  /** What the form proposes: `effective`, less the price reductions of the units withdrawn from (issue #905). */
  proposed: string;
  /** Whether the line was returnable when bought — a non-returnable complaint line's 0 is an amount. */
  returnable: boolean;
}

/** Issue #3859 — a settlement that gives nothing back. */
const NO_MONEY = {
  total: 0,
  goods: 0,
  delivery: 0,
  surcharge: 0,
  withheld: 0,
  debtLowered: 0,
  amountDueLowered: 0,
  credited: 0,
  paidOut: 0,
  paidOutBy: null,
} satisfies Partial<SettlementPreview>;

/**
 * Of an order still owed on a credit limit, once it is known that something is paid out (issue #3395).
 * A stored decision that pays nothing out has no method, also when the order was paid since.
 * Nor has one of an order with no recorded payment, until the operator says that the money came (issue #3757).
 */
function requireRefundMethod(context: OrderReturnContext, input: SettlementRequest, onMissing: OnMissing): void {
  if (
    input.resolutionType === 'refund' &&
    !input.refundPaymentMethodId &&
    !context.owedOnCreditLimit &&
    !paymentMissing(context) &&
    input.paymentNotRecorded !== 'amount_due_lowered'
  ) {
    onMissing({ code: 'payment_method' }, paymentMethodRequired);
  }
}

/** The refusal of a refund that pays something out and names no method for it. */
function paymentMethodRequired(): HttpError {
  return new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A refund payment method is required.', {
    code: 'payment_method_required',
  });
}

/**
 * `specs/182-related-payers/` (FR-082, RP-7) — whose credit a return's credit resolution tops up:
 * the payer's when a related payer paid for the order, the buyer's otherwise. The return itself
 * stays the buyer's case to start and follow.
 */
export function creditTopupOrganizationId(
  caseOrganizationId: string | null,
  context: { readonly payerOrganizationId?: string | null } | null,
): string | null {
  return context?.payerOrganizationId ?? caseOrganizationId;
}

/** Issue #3412 — a settlement finished without its corrective invoice. */
interface CorrectionWaiver {
  /** The code `invoices` refused the correction with. */
  readonly refusedWith: string;
  /** What stands in for the correction; `null`: it is still to be issued. */
  readonly document: CorrectionReplacement | null;
  /** The operator stated that they paid the refund themselves. */
  readonly paidByHand: boolean;
}

/**
 * ReturnSettlementService — feature 046 (US5).
 *
 * Validates per-line refund amounts (never exceeding the paid amount), advances
 * the case to `resolved`, and orchestrates the financial side-effects through
 * the documented ports: money refund (payments), store credit (credit_limits),
 * and the corrective invoice (invoices). Replacement/repair resolutions move no
 * money.
 *
 * **The ordering law (D-91, issue #157). Every external effect is attempted
 * before any state is written, and the case reaches `resolved` in the same unit
 * of work as the `Refund` row that records what happened.** In order:
 *
 *  1. **Validate** — the graph transition, the refund method, the per-line
 *     caps. The default of each line is recomputed from the cases settled by
 *     now (issue #875): an amount equal to a default settles at the recomputed
 *     one, a lower one is kept, anything else is refused. Nothing is assigned
 *     and nothing is flushed.
 *     A settlement that moves money then stores what it decided, in a commit
 *     of its own (`return.settlement_decided`, issue #2903): a retry repeats
 *     that decision, and works out nothing again.
 *  2. **Attempt every external effect: money, then document.** The gateway
 *     refund or the store credit, then the corrective invoice. Outcomes are
 *     held in memory. A refusal here — a `ModuleDisabledError` from a
 *     switched-off `payments`, `credit_limits` or `invoices`, a gateway
 *     rejection — propagates, and because nothing has been written the case is
 *     still `received` and the whole settlement is retryable.
 *  3. **Build the `Refund` row from those outcomes**, including its
 *     `settlementState` and its provider details.
 *  4. **One unit of work** — the Command `return.settled`, whose child Command
 *     is the transition to `resolved` (`return.status_changed`): the item
 *     amounts and recomputed defaults, the `Refund` row and the new status in
 *     the transition's single flush, and both audit entries, on one
 *     transaction. Either the case is resolved with a complete record of what
 *     happened, or it is untouched.
 *  5. **After commit** — the settled event.
 *
 * The gateway arm has followed this since feature 046 ("a PSP rejection must
 * not leave the RMA looking successfully settled"); the `credit` and
 * corrective-invoice arms called their ports *after* the case was resolved and
 * flushed, so a refusal arrived too late to prevent anything and left "case
 * resolved, refund row absent, money possibly already moved" behind. That is a
 * fact about the relationship between an irreversible effect and a state
 * change, not a fact about PSPs — so it holds for a store credit and for a VAT
 * document, and any arm added later follows it too.
 *
 * The retry the law makes reachable is what makes the two non-gateway effects
 * take a key: `creditFromReturn` applies once per return case and
 * `createCorrection` takes `idempotencyKey: rc.id`, the same key
 * `paymentRefund.refund` has always taken.
 */
export class ReturnSettlementService {
  constructor(private readonly deps: ReturnSettlementServiceDeps) {}

  async getPrefill(id: string): Promise<SettlementPrefill> {
    const em = this.deps.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await em.findOne(ReturnCase, { id });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const items = await em.find(ReturnCaseItem, { returnCaseId: id });
    if (rc.orderId == null) return this.#offPlatformPrefill(rc, items);
    // An open case previews what the settlement would recompute (issue #875):
    // the default on the settled basis, bounded by the line ceiling, and the
    // stored approved amount mapped onto it as the settlement maps it. Read
    // without the lock, so another settlement of the order may still move it;
    // the settlement itself decides. A settled case shows what it settled at.
    const order = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    const context = rc.resolutionType == null ? order : null;
    const history = context ? await loadOrderCases(em, orderIdOf(rc)) : null;
    const defaults = context && history ? await this.#recompute(em, rc, items, context, history) : null;
    const charges = context && history ? await this.#charges(rc, items, context, history) : null;
    const deductible = rc.kind === 'return' && rc.resolutionType == null;
    const chargesLeft = context && history ? await this.#chargesLeft(rc, items, context, history) : null;
    const decision = readSettlementDecision(rc);
    // Issue #921 — not on a decided settlement, whose amounts are fixed.
    const complaints = history && deductible && !decision ? complaintsByLine(history, rc.id) : null;
    const refundUnconfirmed = rc.resolutionType == null ? await this.#refundUnconfirmed(rc) : null;
    const refundMethods = context && !decision ? await this.deps.refundMethods.methodsWithoutConsent(rc, context) : null;
    return {
      ...(decision ? { decision: await this.#decisionView(rc, items, decision, context) } : {}),
      ...(context?.owedOnCreditLimit ? { creditDebt: { owed: await this.#owedNumber(rc) } } : {}),
      ...(context && paymentMissing(context)
        ? { paymentNotRecorded: true as const, ...(context.unmatchedPayments ? { unmatchedPayments: context.unmatchedPayments } : {}) }
        : {}),
      ...(context && history && paymentMissing(context) ? await this.#statedReceivedPrefill(em, rc, history) : {}),
      ...(decision || rc.resolutionType != null ? {} : await this.#earlierAttemptPrefill(em, rc)),
      ...(refundUnconfirmed ? { refundUnconfirmed } : {}),
      currency: rc.currency,
      ...this.#prefillCharges(rc, charges),
      ...(chargesLeft ? { chargesNotReturned: chargesLeft } : {}),
      resolutionOptions: ['refund', 'credit', 'replacement', 'repair'],
      // Issue #905 (design D1) — a consumer withdrawal settles as a refund to
      // the order's own method; the other resolutions wait for consent.
      defaultResolution: defaultResolution(),
      consentRequiredFor: consentRequiredFor(consentStateOf(rc)),
      defaultRefundPaymentMethodId: order?.paymentMethodId ?? null,
      ...(refundMethods ? { refundMethodsWithoutConsent: refundMethods } : {}),
      // Issue #2754 — on an open case: whether the form may switch the
      // correction off, and why (issue #2819). Not after a VAT invoice the
      // platform issued, nor before the order's first VAT invoice, which its
      // correction follows, mandatorily.
      ...(rc.resolutionType == null ? await this.#correctionRule(rc) : {}),
      // Issue #2787 (PR 3) — on an open return: what an amount withheld on a
      // line may be declared as, and whether the debit note damages need can
      // be issued now.
      ...(deductible ? { debitNoteAvailable: this.deps.debitNoteAvailable?.() ?? false } : {}),
      items: items.map((it) => {
        const kinds = deductible ? { allowedDeductionKinds: allowedDeductionKinds({ deliveryRefused: rc.deliveryRefused === true }) } : {};
        const d = defaults?.get(it.id);
        if (!d) {
          return {
            returnCaseItemId: it.id,
            productName: it.productName,
            quantity: it.quantity,
            defaultRefundAmount: Number(it.defaultRefundAmount),
            approvedRefundAmount: Number(it.approvedRefundAmount),
            ...kinds,
          };
        }
        const mapped = this.#approved(rc, it, d, it.approvedRefundAmount);
        const earlierComplaints = it.orderItemId ? complaints?.get(it.orderItemId) : undefined;
        return {
          returnCaseItemId: it.id,
          productName: it.productName,
          quantity: it.quantity,
          // What is proposed, and the most the operator may approve where that is more.
          defaultRefundAmount: Number(d.proposed),
          ...(compareDecimals(d.effective, d.proposed) > 0 ? { maxRefundAmount: Number(d.effective) } : {}),
          approvedRefundAmount: Number('approved' in mapped ? mapped.approved : d.proposed),
          ...kinds,
          ...(earlierComplaints ? { earlierComplaints } : {}),
        };
      }),
    };
  }

  /** Issue #2903 — what the form asks the operator to confirm before the case is settled. */
  async #earlierAttemptPrefill(em: EntityManager, rc: ReturnCase): Promise<Pick<SettlementPrefill, 'earlierAttemptUnknownTo' | 'earlierCorrectionIssued'>> {
    const siblings = await em.find(ReturnCase, { orderId: orderIdOf(rc) });
    const unanswered = this.#unanswered(rc, siblings, await this.deps.graphService.loadGraph());
    if (unanswered.length === 0) return {};
    const corrected = (await this.deps.attempts.withoutDecision(rc.id))?.correction != null;
    return { earlierAttemptUnknownTo: unanswered, ...(corrected ? { earlierCorrectionIssued: true as const } : {}) };
  }

  /** Issue #2903 — the refund a gateway was asked to make for the case, while nothing confirms its answer. */
  async #refundUnconfirmed(rc: ReturnCase): Promise<RefundUnconfirmed | null> {
    const decision = readSettlementDecision(rc);
    if (decision && decision.resolutionType !== 'refund') return null;
    return this.deps.attempts.refundUnconfirmed(rc.id, decision);
  }

  /**
   * Issue #2903 — the switched-off modules that may know of an attempt an older
   * version made at this case, or at another the order still has to settle.
   */
  #unanswered(rc: ReturnCase, cases: readonly ReturnCase[], graph: ReturnStatusGraph): SettlementWitness[] {
    const old = rc.filedBeforeDecisions || cases.some((c) => c.id !== rc.id && mayHaveOldAttempt(c, graph));
    return old ? this.deps.attempts.unanswered() : [];
  }

  /** Issue #3395 — what is still owed for the case's order; `null` while nobody can say. */
  async #owedNumber(rc: ReturnCase): Promise<number | null> {
    const owed = await this.deps.attempts.owed(rc.id, { id: orderIdOf(rc), owed: true }, rc.currency);
    return owed === null ? null : Number(owed);
  }

  /** Issue #2903 — an unfinished settlement, as the case page shows it. */
  async #decisionView(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    decision: SettlementDecision,
    context: OrderReturnContext | null,
  ): Promise<SettlementDecisionView> {
    const order = { id: orderIdOf(rc), owed: context?.owedOnCreditLimit === true };
    const split =
      decision.lowersDebt || (decision.resolutionType === 'credit' && order.owed)
        ? await this.deps.attempts.debtSplit(rc.id, order, decision.total, rc.currency)
        : null;
    return {
      ...(split ? { creditDebt: { lowered: Number(split.lowered), rest: Number(split.rest) } } : {}),
      ...(decision.lowersAmountDue ? { lowersAmountDue: true as const } : {}),
      decidedAt: decision.decidedAt,
      resolutionType: decision.resolutionType,
      refundPaymentMethodId: decision.refundPaymentMethodId,
      // As a repeat applies it: the order may have been invoiced since.
      createCorrectiveInvoice: decision.createCorrection || (await this.#correctionRule(rc)).correctiveInvoiceRequired,
      totalRefundAmount: Number(decision.total),
      deliveryRefundAmount: Number(decision.delivery.approved),
      surchargeRefundAmount: Number(decision.surcharge.approved),
      items: decision.lines.map((l) => ({
        returnCaseItemId: l.returnCaseItemId,
        approvedRefundAmount: Number(l.approved),
        deduction: l.deduction ? { ...l.deduction, amount: Number(l.deduction.amount) } : null,
      })),
      moneyState: await this.deps.attempts.moneyState(rc.id, decision),
      ...((await this.#correctionRefusedNow(rc, items, decision)) ? { correctionRefused: true as const } : {}),
    };
  }

  /** Issue #3412 — for the case page: `invoices` switched off refuses nothing, it may issue the document once on. */
  async #correctionRefusedNow(rc: ReturnCase, items: readonly ReturnCaseItem[], decision: SettlementDecision): Promise<boolean> {
    if (this.deps.debitNoteAvailable?.() !== true) return false;
    const { correctiveInvoiceRequired } = await this.#correctionRule(rc);
    const plan = { ...decision, createCorrection: decision.createCorrection || correctiveInvoiceRequired };
    return (await this.#correctionRefusal(rc, items, plan)) !== null;
  }

  /** Issue #3412 — the code `invoices` refuses the plan's correction with now; `null` when it can be issued, or none is asked for. */
  async #correctionRefusal(rc: ReturnCase, items: readonly ReturnCaseItem[], plan: SettlementPlan): Promise<string | null> {
    const { correction } = this.#documents(rc, items, plan);
    if (!correction) return null;
    try {
      await this.deps.correctiveInvoice.validateCorrection(correction);
      return null;
    } catch (error) {
      // Off is not a refusal: switched on, it may issue the document.
      rethrowIfModuleDisabled(error);
      if (error instanceof HttpError) return error.code;
      throw error;
    }
  }

  /**
   * Issue #3412 — whether the started settlement may be finished without its
   * corrective invoice: `invoices` refuses it now, and the money is known to
   * have moved, or nothing on the platform would know and the operator states
   * that they paid it by hand. An unconfirmed gateway refund is stated first
   * (`refundMade`), in the same request too: `statedMade`, which is recorded
   * only once this has let it through. Asks for no money, so nothing is paid here.
   */
  async #waiveCorrection(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    plan: SettlementPlan,
    asked: NonNullable<SettlementRequest['withoutCorrectiveInvoice']>,
    statedMade: boolean,
  ): Promise<CorrectionWaiver> {
    if (!isDecision(plan)) throw correctionWaiverRefused(rc, 'not_started');
    if (asked.document && asked.document.date > isoDay(new Date(), await this.deps.resolveTimeZone(rc.salesChannelId))) {
      throw correctionWaiverRefused(rc, 'future_date');
    }
    const refusedWith = await this.#correctionRefusal(rc, items, plan);
    if (refusedWith === null) throw correctionWaiverRefused(rc, 'correction_possible');
    let paidByHand = false;
    const money = statedMade && this.deps.attempts.canAsk(plan) ? 'moved' : await this.deps.attempts.moneyState(rc.id, plan);
    if (money !== 'moved') {
      if (money !== 'not_recorded' || plan.resolutionType !== 'refund') throw correctionWaiverRefused(rc, 'money_not_moved');
      const split = plan.lowersDebt
        ? await this.deps.attempts.debtSplit(rc.id, { id: orderIdOf(rc), owed: true }, plan.total, rc.currency)
        : null;
      // Nothing is paid out when all of it lowers a debt on a credit limit.
      paidByHand = !split || compareDecimals(split.rest, 0) > 0;
      if (paidByHand && !asked.refundPaidByHand) throw correctionWaiverRefused(rc, 'money_not_moved');
      await this.#validateDocuments({ ...this.#documents(rc, items, plan), correction: null }, rc);
    }
    return { refusedWith, document: asked.document ?? null, paidByHand };
  }

  /**
   * Issues #2754, #2787, #2819 — whether a case settled with money must have
   * its correction, and on what basis.
   *
   * - After a VAT invoice the platform issued (owner's ruling on #2819): a
   *   settlement with money lowers that invoice's value, and art. 106j(1) of
   *   the Polish VAT Act requires its correction — a return, a complaint's price
   *   reduction and a refused parcel's goods never delivered (#2787) alike.
   * - Before the order's first VAT invoice (#2754, #2787): that invoice
   *   documents the sale at full value, from the delivery, and the correction
   *   follows it. A refused parcel excepted: its goods stay off that invoice
   *   and nothing corrects them.
   * - After a VAT invoice issued elsewhere — an ERP import, or anything while
   *   `invoices` is off: the choice is the operator's, and the correction is
   *   issued where that invoice was.
   */
  async #correctionRule(
    rc: ReturnCase,
  ): Promise<{ correctiveInvoiceRequired: boolean; correctiveInvoiceBasis?: CorrectiveInvoiceBasis }> {
    if (rc.orderId == null) return { correctiveInvoiceRequired: false };
    const issuer = await this.deps.vatInvoiceIssuer(rc.orderId);
    if (issuer === 'platform') return { correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'platform_invoice' };
    if (issuer === 'elsewhere') return { correctiveInvoiceRequired: false, correctiveInvoiceBasis: 'issued_elsewhere' };
    if (rc.deliveryRefused === true || !(await this.deps.awaitingFirstInvoice(rc.orderId))) {
      return { correctiveInvoiceRequired: false };
    }
    return { correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'awaiting_first_invoice' };
  }

  /**
   * The charges the prefill shows (issue #876): on an open case, each charge
   * whose recomputed cap is above 0, at its recomputed default — what an
   * omitted field settles at (ruling Q2 on PR #965); on a settled case, what it
   * settled at, with `cap` equal to `approved` and a charge settled at 0 left
   * out (ruling Q4: the cap at settlement is in the `return.settled` audit
   * entry). Absent when there is none, so a business customer's or a partial
   * case shows nothing.
   */
  #prefillCharges(rc: ReturnCase, charges: CaseChargeRefunds | null): Pick<SettlementPrefill, 'charges'> {
    const out: NonNullable<SettlementPrefill['charges']> = {};
    const one = (key: 'delivery' | 'surcharge', approved: string) => {
      if (charges) {
        const recomputed = charges[key];
        if (compareDecimals(recomputed.cap, 0) <= 0) return;
        out[key] = { cap: Number(recomputed.cap), approved: Number(recomputed.default) };
        return;
      }
      if (rc.resolutionType == null) return;
      if (compareDecimals(approved, 0) > 0) out[key] = { cap: Number(approved), approved: Number(approved) };
    };
    one('delivery', rc.approvedDeliveryRefund);
    one('surcharge', rc.approvedSurchargeRefund);
    return Object.keys(out).length > 0 ? { charges: out } : {};
  }

  /**
   * The order's charges `rc` refunds, recomputed on the settled basis (issue
   * #876): the cap and the default of the delivery and of the surcharge, over
   * the same cases as the goods ({@link caseCharges}). The window is the case's:
   * the channel's free-return window it was opened in, or the statutory 14 days
   * from the order's completing status.
   */
  async #charges(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    context: OrderReturnContext,
    history: OrderCases,
  ): Promise<CaseChargeRefunds> {
    return caseCharges({
      context,
      history,
      basis: 'settled',
      excludeCaseId: rc.id,
      kind: rc.kind,
      consumerWithdrawal: rc.consumerWithdrawal === true,
      current: items.map((it) => ({ orderItemId: orderItemIdOf(it), quantity: it.quantity })),
      isPersonal: rc.consumerWithdrawal === true || ((await this.deps.isConsumersOrder?.(context)) ?? false),
      withinWindow: isWithinWithdrawalWindow({
        freeReturnEligible: rc.freeReturnEligible,
        submittedAt: withdrawalStatedAt(rc),
        completingAt: withdrawalPeriodAnchor(context),
        consumerWithdrawal: rc.consumerWithdrawal ?? null,
        timeZone: await this.deps.resolveTimeZone(context.salesChannelId),
      }),
    });
  }

  /**
   * Issue #905 — what the consumer paid for delivery and the surcharge, on an open complaint with
   * which a full refund would give back the last of an order they withdrew from: a complaint gives
   * back neither, so the form says so while the operator can still choose another way.
   */
  async #chargesLeft(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    context: OrderReturnContext,
    history: OrderCases,
  ): Promise<{ delivery: number; surcharge: number } | null> {
    if (rc.kind !== 'complaint' || rc.resolutionType != null) return null;
    if (!history.cases.some((c) => c.consumerWithdrawal === true && c.resolutionType != null)) return null;
    const { delivery, surcharge } = caseCharges({
      context,
      history,
      basis: 'settled',
      excludeCaseId: rc.id,
      kind: 'return',
      consumerWithdrawal: true,
      current: items.map((it) => ({ orderItemId: orderItemIdOf(it), quantity: it.quantity })),
      isPersonal: true,
      withinWindow: true,
    });
    const left = { delivery: Number(delivery.cap), surcharge: Number(surcharge.cap) };
    return left.delivery > 0 || left.surcharge > 0 ? left : null;
  }

  /**
   * The default of each line of `rc`, recomputed from the order's other cases
   * on the settled basis (issues #874, #875): the kept state is the returns
   * settled with money, and a complaint settled with money counts against
   * what is left paid and against its line. `null` when the order cannot be
   * read: the prefill then shows the stored figures, and the settlement has
   * already refused.
   */
  async #recompute(
    em: EntityManager,
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    known?: OrderReturnContext,
    loaded?: OrderCases,
  ): Promise<Map<string, LineDefault> | null> {
    const context = known ?? (await this.deps.orderContext.getReturnContext(orderIdOf(rc)));
    if (!context) return null;
    const history = loaded ?? (await loadOrderCases(em, orderIdOf(rc)));
    const computed = caseDefaults({
      context,
      history,
      basis: 'settled',
      excludeCaseId: rc.id,
      kind: rc.kind,
      consumerWithdrawal: rc.consumerWithdrawal === true,
      current: items.map((it) => ({ orderItemId: orderItemIdOf(it), quantity: it.quantity })),
    });
    const returnable = new Map(context.lines.map((l) => [l.orderItemId, isLineReturnable(l.returnableAtPurchase)]));
    return new Map(
      items.map((it, i) => {
        const c = computed[i]!;
        return [
          it.id,
          {
            refund: c.refund,
            discount: c.discount,
            effective: c.effective,
            proposed: c.proposed,
            returnable: returnable.get(orderItemIdOf(it)) ?? true,
          },
        ] as const;
      }),
    );
  }

  /** What `requested` settles at on line `it`, against its recomputed default ({@link settlementApproved}). */
  #approved(rc: ReturnCase, it: ReturnCaseItem, d: LineDefault, requested: string | number) {
    // The amount proposed when the withdrawal was filed is the proposal, whatever it comes to now.
    const proposalKept = rc.consumerWithdrawal === true && compareDecimals(approvedAmount(requested), it.approvedRefundAmount) === 0;
    return settlementApproved({
      requested: proposalKept ? d.proposed : requested,
      previousDefault: it.defaultRefundAmount,
      recomputedDefault: d.refund,
      effectiveDefault: d.effective,
      zeroIsAmount: rc.kind === 'complaint' && !d.returnable,
    });
  }

  /**
   * One settlement of an order at a time (issue #417, review of PR #423): a
   * correction reads the earlier corrections of the invoice — the cap and the
   * cumulative nets — so two cases of one order settled at once would both read
   * the same ones (`withOrderSettlementLock`). The ports keep their own units of
   * work, so the ordering law below is unchanged.
   */
  async settle(id: string, adminUserId: string, input: SettlementRequest): Promise<SettlementResult> {
    const em = this.deps.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await em.findOne(ReturnCase, { id });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    // 180 R-10, R-19 — a case without a platform order takes no order lock and
    // reaches no money port; `settled_outside` is that case's alone.
    if (rc.orderId == null) return this.#settleOffPlatform(rc, adminUserId, input);
    if (input.resolutionType === 'settled_outside') throw unavailableOffPlatform('settled_outside');
    return withOrderSettlementLock(em, orderIdOf(rc), () => this.#settle(id, adminUserId, input));
  }

  /**
   * Issue #3859 — what {@link settle} would come to for `input`, worked out by the same steps, with
   * nothing written, sent or locked. What is only missing is listed beside the figures; what is wrong is
   * refused as the settlement refuses it. The documents are not checked: that is the settlement's, once
   * nothing is missing. One exception (issue #4006): a debit note for damages names the seller data it
   * lacks, since nothing else in the settlement's form says so — where the settlement would refuse without
   * it, not on a repeat that goes on and leaves the note failed.
   */
  async preview(id: string, input: SettlementRequest): Promise<SettlementPreview> {
    const missing: SettlementMissing[] = [];
    const onMissing: OnMissing = (item) => {
      const listed = missing.some((m) => m.code === item.code && m.returnCaseItemId === item.returnCaseItemId);
      if (!listed) missing.push(item);
    };
    const em = this.deps.emFactory();
    const rc = await this.#caseOf(em, id);
    if (rc.orderId == null) {
      await this.#checkOffPlatform(rc, input, onMissing);
      return { ...NO_MONEY, currency: rc.currency, resolutionType: input.resolutionType, missing };
    }
    if (input.resolutionType === 'settled_outside') throw unavailableOffPlatform('settled_outside');
    const { context, graph } = await this.#admit(rc, input, onMissing);
    const unconfirmed = await this.#refundToStateNotMade(rc, input);
    if (!unconfirmed) await this.#refuseReportedLate(rc, input);
    const items = await em.find(ReturnCaseItem, { returnCaseId: rc.id });
    const stored = readSettlementDecision(rc);
    const anew = stored !== null && (unconfirmed !== null || (await this.#settledAnew(rc, items, stored, input)));
    if (input.withoutCorrectiveInvoice && !stored) throw correctionWaiverRefused(rc, 'not_started');
    const statedMade = input.refundMade ? await this.#checkRefundMade(rc, input, input.refundMade) : false;
    if (anew) requireRefundMethod(context, input, onMissing);
    const plan =
      stored && !anew
        ? await this.#repeat(rc, items, stored, input)
        : await this.#decide(em, rc, items, context, graph, input, {
            onMissing,
            refundStatedNotMade: unconfirmed !== null,
            asStated: { refundNotMade: unconfirmed !== null, takenBack: anew },
          });
    const repeat = stored !== null && !anew;
    if (await this.#checksDocuments(rc, plan, input, { repeat, statedMade })) await this.#sellerDataOfNote(rc, items, plan, onMissing);
    return { ...(await this.#figures(rc, context, plan, input, { takenBack: anew })), missing };
  }

  /**
   * Issue #4006 — whether {@link settle} checks the documents before it carries `plan` out, so that a note
   * it cannot issue refuses the settlement. A first attempt always does. A repeat does only while no money
   * is known to have moved ({@link #validateAgain}, {@link #waiveCorrection}); after that the settlement
   * goes on and leaves the note failed, so nothing is missing for it.
   */
  async #checksDocuments(
    rc: ReturnCase,
    plan: SettlementPlan,
    input: SettlementRequest,
    { repeat, statedMade }: { repeat: boolean; statedMade: boolean },
  ): Promise<boolean> {
    if (!repeat) return true;
    if (!isDecision(plan)) return false;
    if (!input.withoutCorrectiveInvoice) return (await this.deps.attempts.moneyState(rc.id, plan)) === 'not_recorded';
    if (statedMade && this.deps.attempts.canAsk(plan)) return false;
    return (await this.deps.attempts.moneyState(rc.id, plan)) !== 'moved';
  }

  /**
   * Issue #4006 — whether the debit note `plan` would issue lacks the seller's company data. Asked as the
   * settlement asks it, before any money moves; any other refusal of the note is left to the settlement.
   */
  async #sellerDataOfNote(rc: ReturnCase, items: readonly ReturnCaseItem[], plan: SettlementPlan, onMissing: OnMissing): Promise<void> {
    const debitNotes = this.#debitNotes();
    const note = debitNotes ? this.#documents(rc, items, plan).debitNote : null;
    if (!debitNotes || !note) return;
    try {
      await debitNotes.validateForReturn(note);
    } catch (err) {
      rethrowIfModuleDisabled(err);
      if (err instanceof HttpError && err.code === ERROR_CODES.INVOICE_SELLER_DATA_MISSING) {
        onMissing({ code: 'seller_data' }, () => err);
      }
    }
  }

  /** Issue #3859 — where the money of `plan` goes, as {@link #carryOut} would send it. */
  async #figures(
    rc: ReturnCase,
    context: OrderReturnContext,
    plan: SettlementPlan,
    input: SettlementRequest,
    stated: AttemptAsStated,
  ): Promise<Omit<SettlementPreview, 'missing'>> {
    let to: Pick<SettlementPreview, 'debtLowered' | 'amountDueLowered' | 'credited' | 'paidOut' | 'paidOutBy'> = NO_MONEY;
    if (plan.lowersAmountDue) to = { ...NO_MONEY, amountDueLowered: Number(plan.total) };
    else if (plan.resolutionType === 'refund') {
      const paidOut = plan.payout ?? plan.total;
      const byHand = input.withoutCorrectiveInvoice?.refundPaidByHand === true;
      to = {
        ...NO_MONEY,
        debtLowered: Number(moneyDifference(plan.total, paidOut)),
        paidOut: Number(paidOut),
        paidOutBy:
          compareDecimals(paidOut, 0) === 0 ? null : byHand ? 'hand' : await this.deps.refundMethods.paidOutBy(orderIdOf(rc), context),
      };
    } else if (plan.resolutionType === 'credit') {
      const order = { id: orderIdOf(rc), owed: context.owedOnCreditLimit };
      // Nobody's limit is raised for a guest, so nobody is asked.
      const split = creditTopupOrganizationId(rc.organizationId ?? null, context)
        ? await this.deps.attempts.debtSplit(rc.id, order, plan.total, rc.currency, stated)
        : { lowered: '0.00', rest: plan.total };
      if (!split) throw new ModuleDisabledError('credit_limits');
      to = { ...NO_MONEY, debtLowered: Number(split.lowered), credited: Number(split.rest) };
    }
    return {
      ...to,
      currency: rc.currency,
      resolutionType: plan.resolutionType,
      total: Number(plan.total),
      goods: Number(moneySum(plan.lines.map((l) => l.approved))),
      delivery: Number(plan.delivery.approved),
      surcharge: Number(plan.surcharge.approved),
      withheld: Number(moneySum(plan.lines.map((l) => l.deduction?.amount ?? '0.00'))),
    };
  }

  async #caseOf(em: EntityManager, id: string): Promise<ReturnCase> {
    const rc = isUuidShape(id) ? await em.findOne(ReturnCase, { id }) : null;
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    return rc;
  }

  /** What every settlement of a case with an order is refused for, before anything else is read. */
  async #admit(
    rc: ReturnCase,
    input: SettlementRequest,
    onMissing: OnMissing,
  ): Promise<{ context: OrderReturnContext; graph: ReturnStatusGraph }> {
    // The default is recomputed from the order (issue #875), so an order that
    // cannot be read refuses the settlement, before any effect and with nothing
    // written — as case creation does. A switched-off `orders` throws its own
    // `ModuleDisabledError` (503), which is never caught here.
    const context = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    if (!context) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');

    // Fail fast if the case cannot reach `resolved` before mutating anything.
    const graph = await this.deps.graphService.loadGraph();
    if (!settlementReachesResolved(rc, graph)) {
      throw new HttpError(
        409,
        ERROR_CODES.INVALID_TRANSITION,
        `Cannot settle a case in status "${rc.statusCode}".`,
      );
    }
    if (!hasUnfinishedSettlement(rc)) requireRefundMethod(context, input, onMissing);
    // Issue #905 (design D1) — a consumer withdrawal settles otherwise than by
    // a refund only with the consumer's consent to that resolution on record.
    if (resolutionNeedsConsent(consentStateOf(rc), input.resolutionType)) {
      throw new HttpError(
        422,
        ERROR_CODES.RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED,
        `A consumer withdrawal is settled as a refund unless the consumer has agreed to a ${input.resolutionType}. Record their consent first.`,
        { resolution: input.resolutionType },
      );
    }
    return { context, graph };
  }

  /** Issue #2903 — the refund nothing confirms that `input` states was not made; `null` when it states none. */
  async #refundToStateNotMade(rc: ReturnCase, input: SettlementRequest): Promise<RefundUnconfirmed | null> {
    const unconfirmed = input.refundNotMade ? await this.#refundUnconfirmed(rc) : null;
    if (unconfirmed && unconfirmed.notMade !== 'allowed') throw refundStatementRefused(rc, unconfirmed.notMade, unconfirmed);
    // It takes the decision back, and there is nothing to finish without a correction then.
    if (unconfirmed && input.withoutCorrectiveInvoice) throw correctionWaiverRefused(rc, 'money_not_moved');
    return unconfirmed;
  }

  /**
   * Issue #3342 — the provider's report goes before the statement that no refund was made, so paying
   * out is not repeated until the operator states what it is.
   */
  async #refuseReportedLate(rc: ReturnCase, input: SettlementRequest): Promise<void> {
    if (input.resolutionType !== 'refund' || input.refundMade) return;
    const late = await this.deps.attempts.reportedAfterStatement(rc.id);
    if (late) throw refundStatementRefused(rc, 'reported_after_statement', late);
  }

  /**
   * Issue #3757 — a decision that pays nothing out has moved nothing, so other choices replace it. A
   * corrective invoice it issued keeps its amounts, which the new settlement has to repeat.
   */
  async #settledAnew(rc: ReturnCase, items: readonly ReturnCaseItem[], stored: SettlementDecision, input: SettlementRequest): Promise<boolean> {
    return stored.lowersAmountDue && !input.withoutCorrectiveInvoice && !(await this.#asksAgain(rc, items, stored, input)).same;
  }

  async #settle(id: string, adminUserId: string, input: SettlementRequest, refundStatedNotMade = false): Promise<SettlementResult> {
    // Read again under the lock: a settlement that waited sees what the one it
    // waited for wrote — the case it may have resolved, the correction it issued.
    const em = this.deps.emFactory();
    const rc = await this.#caseOf(em, id);
    const { context, graph } = await this.#admit(rc, input, refuseMissing);

    // Issue #2903 — the operator checked with the provider that the refund
    // nothing confirms was not made, so the case is settled as if it was not
    // asked for. The refund's record first: until the decision goes too, the
    // statement can be made again.
    if (!refundStatedNotMade) {
      const unconfirmed = await this.#refundToStateNotMade(rc, input);
      if (unconfirmed && (await this.deps.paymentRefund.stateNotMade(rc.id))) {
        if (hasUnfinishedSettlement(rc)) await this.#takeBackDecision(rc, readSettlementDecision(rc), 'refund_stated_not_made');
        return this.#settle(id, adminUserId, input, true);
      }
    }
    await this.#refuseReportedLate(rc, input);
    const items = await em.find(ReturnCaseItem, { returnCaseId: id });
    // Issue #2903 — a settlement decided earlier is carried out again as it was
    // decided: nothing is recomputed, so the amounts, the dates and the way the
    // money goes are the first attempt's.
    const stored = readSettlementDecision(rc);
    if (stored && (await this.#settledAnew(rc, items, stored, input))) {
      await this.#takeBackDecision(rc, null, 'settled_anew');
      return this.#settle(id, adminUserId, input, refundStatedNotMade);
    }
    // Issue #3412 — a case nothing was started for is settled with its correction.
    if (input.withoutCorrectiveInvoice && !stored) throw correctionWaiverRefused(rc, 'not_started');
    const made = input.refundMade && (await this.#checkRefundMade(rc, input, input.refundMade)) ? input.refundMade : null;
    // Of an attempt that stored no decision, what is decided depends on the statement.
    let refundStatedMade = made && !stored ? await this.#recordRefundMade(rc, made) : false;
    const plan = stored
      ? await this.#repeat(rc, items, stored, input)
      : await this.#decide(em, rc, items, context, graph, input, { onMissing: refuseMissing, refundStatedNotMade });
    const waiver = input.withoutCorrectiveInvoice ? await this.#waiveCorrection(rc, items, plan, input.withoutCorrectiveInvoice, made !== null) : null;
    // Issue #3412 — only once nothing above refused the settlement, so a refused one states nothing.
    if (made && stored) refundStatedMade = await this.#recordRefundMade(rc, made);
    if (stored) {
      if (!waiver) await this.#validateAgain(rc, items, plan);
    } else {
      await this.#validateFirst(rc, items, plan);
      if (isDecision(plan)) await this.#recordDecision(rc, plan);
    }
    return this.#carryOut(rc, items, context, plan, { adminUserId, decidedNow: !stored, refundStatedMade, waiver });
  }

  /**
   * Issues #2903, #3342 — the operator read at the provider that the refund
   * nothing confirms was made: whether there is one to record. The statement
   * about any other refund is refused: going on would send the money. One issued
   * meanwhile needs no statement.
   */
  async #checkRefundMade(
    rc: ReturnCase,
    input: SettlementRequest,
    made: NonNullable<SettlementRequest['refundMade']>,
  ): Promise<boolean> {
    if (input.resolutionType !== 'refund' || input.refundNotMade) throw refundStatementRefused(rc, 'none_unconfirmed');
    if (made.date > isoDay(new Date(), await this.deps.resolveTimeZone(rc.salesChannelId))) {
      throw refundStatementRefused(rc, 'future_date');
    }
    if (await this.#refundUnconfirmed(rc)) return true;
    await this.#requireRefundMade(rc);
    return false;
  }

  /** It is recorded as issued, so the settlement goes on without asking a gateway. */
  async #recordRefundMade(rc: ReturnCase, made: NonNullable<SettlementRequest['refundMade']>): Promise<boolean> {
    const stated = { externalReference: made.reference, refundedOn: made.date };
    if (await this.deps.paymentRefund.stateMade(rc.id, stated)) return true;
    await this.#requireRefundMade(rc);
    return false;
  }

  async #requireRefundMade(rc: ReturnCase): Promise<void> {
    const money = await this.deps.attempts.moneyState(rc.id, { resolutionType: 'refund', lowersDebt: false });
    if (money !== 'moved') throw refundStatementRefused(rc, 'none_unconfirmed');
  }

  /**
   * Issue #2903 — the stored decision, when `input` asks for it again; anything
   * else is refused, because the first attempt's money may have moved. The one
   * rule read again is whether the correction is mandatory: the order may have
   * been invoiced since.
   */
  async #repeat(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    decision: SettlementDecision,
    input: SettlementRequest,
  ): Promise<SettlementPlan> {
    const { plan, same, rule } = await this.#asksAgain(rc, items, decision, input);
    if (rule.correctiveInvoiceBasis === 'platform_invoice' && input.createCorrectiveInvoice === false) {
      throw correctiveInvoiceRequired();
    }
    if (!same) throw settlementAlreadyDecided(rc.currency, decision);
    return plan;
  }

  async #asksAgain(rc: ReturnCase, items: readonly ReturnCaseItem[], decision: SettlementDecision, input: SettlementRequest) {
    const rule = await this.#correctionRule(rc);
    const plan = { ...decision, createCorrection: decision.createCorrection || rule.correctiveInvoiceRequired };
    const same = isSameSettlement(plan, input, {
      createCorrection: (input.createCorrectiveInvoice ?? true) || rule.correctiveInvoiceRequired,
      storedAmountOf: (itemId) => items.find((it) => it.id === itemId)?.approvedRefundAmount,
    });
    return { plan, same, rule };
  }

  /**
   * Step 1 — what this settlement does, worked out and refused where it must
   * be, with nothing written and no money moved.
   */
  async #decide(
    em: EntityManager,
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    context: OrderReturnContext,
    graph: ReturnStatusGraph,
    input: SettlementRequest,
    { onMissing, refundStatedNotMade, asStated }: Deciding,
  ): Promise<SettlementPlan> {
    // Issue #2903 — what the order has refunded is not known while another of
    // its settlements is unfinished, and every amount below depends on it.
    const cases = await em.find(ReturnCase, { orderId: orderIdOf(rc) });
    const siblings = cases.filter((c) => c.id !== rc.id);
    const unfinished = siblings.find(hasUnfinishedSettlement);
    if (unfinished) throw settlementUnfinished(unfinished);
    // Issue #2903 — an attempt an older version left unfinished stored no
    // decision, only what it made. This case's own is finished first; without
    // one, another case's is, as a stored decision of it would be.
    const attempt = await this.deps.attempts.withoutDecision(rc.id, asStated);
    if (!attempt) {
      for (const sibling of siblings) {
        if (mayHaveOldAttempt(sibling, graph) && (await this.deps.attempts.withoutDecision(sibling.id))) {
          throw settlementUnfinished(sibling);
        }
      }
    }
    // What a switched-off module would know is the operator's to say, never
    // taken for "nothing" — unless the case's corrective invoice was issued,
    // which happens only after its money moved.
    const unanswered = this.#unanswered(rc, cases, graph);
    if (unanswered.length > 0 && attempt?.correction) throw earlierAttemptUnknown(rc, unanswered);
    if (unanswered.length > 0 && !input.nothingDoneEarlier) {
      onMissing({ code: 'nothing_done_earlier' }, () => earlierAttemptUnknown(rc, unanswered));
    }
    const movesMoney = input.resolutionType === 'refund' || input.resolutionType === 'credit';

    // The approved amounts are computed into a map and **not** assigned: an
    // assignment on a managed entity is a write the next flush carries.
    const byId = new Map(items.map((it) => [it.id, it]));
    const requestedByItemId = new Map<string, number>();
    const declaredByItemId = new Map<string, { kind?: DeductionKind; reason?: string }>();
    for (const line of input.lines) {
      if (!byId.has(line.returnCaseItemId)) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Unknown return line.', {
          code: 'unknown_line',
        });
      }
      requestedByItemId.set(line.returnCaseItemId, line.approvedRefundAmount);
      if (line.deductionKind !== undefined || line.deductionReason !== undefined) {
        declaredByItemId.set(line.returnCaseItemId, {
          ...(line.deductionKind !== undefined ? { kind: line.deductionKind } : {}),
          ...(line.deductionReason !== undefined ? { reason: line.deductionReason } : {}),
        });
      }
    }
    // The default, recomputed under the lock from the cases settled by now
    // (issue #875): a case settled out of creation order, or after an earlier
    // case was rejected, refunds what leaves the kept goods' invoice equal to
    // what is left paid, and a complaint is outside the kept state (issue
    // #874), bounded with the returns of its line by what the line was paid
    // (the line ceiling).
    const history = await loadOrderCases(em, orderIdOf(rc));
    const recomputed = await this.#recompute(em, rc, items, context, history);
    const defaultOf = (it: ReturnCaseItem): LineDefault =>
      recomputed?.get(it.id) ?? {
        refund: roundHalfUp(it.defaultRefundAmount),
        discount: roundHalfUp(it.defaultDiscountAmount),
        effective: roundHalfUp(it.defaultRefundAmount),
        proposed: roundHalfUp(it.defaultRefundAmount),
        returnable: true,
      };
    // What this settlement refunds, over **every** line of the case: a line the
    // request leaves out settles at its stored approved amount, and the
    // correction below credits it at that amount, so the refund and the
    // correction come from one set of lines (review of PR #423, B1). An amount
    // equal to a default is the default approved, and settles at the
    // recomputed one; a lower one is kept as typed; anything else is refused.
    const approvedByItemId = new Map<string, number>();
    // Issue #2903 — an earlier attempt's correction is never changed, so its
    // figures settle the case, whatever a recompute would give now.
    const corrected = attempt?.correction
      ? this.#correctedAmounts(rc, items, attempt, input, {
          declared: declaredByItemId,
          discountOf: (it) => returnedLineDiscount(defaultOf(it).discount),
          effectiveOf: (it) => defaultOf(it).proposed,
        })
      : null;
    for (const it of items) {
      if (corrected) {
        approvedByItemId.set(it.id, Number(corrected.lines.get(it.id)!.approved));
        continue;
      }
      const requested = requestedByItemId.get(it.id) ?? it.approvedRefundAmount;
      const outcome = this.#approved(rc, it, defaultOf(it), requested);
      if ('refused' in outcome) {
        // The amounts are two-decimal strings: the envelope fills a placeholder
        // with `String(value)` (issue #625).
        throw new HttpError(
          422,
          ERROR_CODES.RETURN_REFUND_EXCEEDS_PAID,
          'Refund amount cannot exceed the amount paid for the line.',
          {
            returnCaseItemId: it.id,
            requested: approvedAmount(requested),
            maximum: approvedAmount(defaultOf(it).effective),
            currency: rc.currency,
          },
        );
      }
      // At the two places it is stored at, half-up (issue #417).
      approvedByItemId.set(it.id, Number(outcome.approved));
    }
    const approvedOf = (it: ReturnCaseItem): number => approvedByItemId.get(it.id)!;
    // Issue #2787 (PR 3) — what was withheld on each line, and what the
    // operator declared it as, judged against the effective default
    // recomputed under the lock. Refused before any money moves.
    const deductions = this.#deductions(rc, items, input.resolutionType, declaredByItemId, onMissing, (it) =>
      corrected ? corrected.lines.get(it.id)!.withheld : withheldAmount(defaultOf(it).proposed, approvedOf(it)),
    );
    // Issue #876 — the order's delivery cost and payment surcharge, recomputed
    // under the lock from the cases settled by now: only a consumer's
    // withdrawal that completes the order has a cap above 0, and within the
    // window its default is the cap. An omitted amount settles at the
    // recomputed default; a present one exactly as sent, 0 included, when it
    // is within the cap (ruling Q2 on PR #965; art. 13(2)); anything above the
    // cap is refused — a partial case cannot be given a charge (ruling E1).
    // A replacement or a repair is not a withdrawal: the buyer keeps the
    // goods, so its cap is 0 (ruling Q1) and an amount above 0 is refused.
    const withdraws = input.resolutionType === 'refund' || input.resolutionType === 'credit';
    const NO_CHARGE: ChargeRefund = { cap: '0.00', default: '0.00' };
    const recomputedCharges = await this.#charges(rc, items, context, history);
    const charges: CaseChargeRefunds = withdraws ? recomputedCharges : { delivery: NO_CHARGE, surcharge: NO_CHARGE };
    const chargeOutcome = (
      charge: 'delivery' | 'surcharge',
      requested: number | undefined,
      recomputed: ChargeRefund,
    ): string => {
      const outcome = chargeApproved({ requested, recomputed });
      if ('refused' in outcome) {
        // The line's code, with the charge as the token that picks its sentence.
        throw new HttpError(
          422,
          ERROR_CODES.RETURN_REFUND_EXCEEDS_PAID,
          'Refund amount cannot exceed what was paid for the charge.',
          {
            code: charge,
            requested: roundHalfUp(requested ?? 0),
            maximum: roundHalfUp(recomputed.cap),
            currency: rc.currency,
          },
        );
      }
      return outcome.approved;
    };
    const deliveryRefund = corrected?.delivery ?? chargeOutcome('delivery', input.deliveryRefundAmount, charges.delivery);
    const surchargeRefund = corrected?.surcharge ?? chargeOutcome('surcharge', input.surchargeRefundAmount, charges.surcharge);
    // What the money moves: the goods, plus the charges (issue #876) — so on a
    // consumer's completing withdrawal it is more than the sum of the lines.
    const total = sumApproved([...items.map(approvedOf), deliveryRefund, surchargeRefund]);
    // Issue #2903 — money already moved is never asked for again as another
    // amount or by another way.
    if (attempt?.moved && (attempt.moved.resolutionType !== input.resolutionType || compareDecimals(attempt.moved.amount, approvedAmount(total)) !== 0)) {
      throw disagreesWithEarlierAttempt(attempt, { currency: rc.currency, lines: corrected?.shown ?? [] });
    }
    // What the audit entry records of the recompute: which line's default
    // moved, and which line the ceiling bound — by id, never by amount (#470).
    const recomputedDefaultItemIds = items
      .filter((it) => compareDecimals(defaultOf(it).refund, it.defaultRefundAmount) !== 0)
      .map((it) => it.id);
    const ceilingBoundItemIds = items
      .filter((it) => compareDecimals(defaultOf(it).effective, defaultOf(it).refund) < 0)
      .map((it) => it.id);

    // The correction this settlement will ask for, built once and validated
    // **before** any money moves (issue #417, review of PR #423): a correction
    // that cannot be made must never follow a refund that was.
    // A case settled before the order's first VAT invoice has its correction
    // whatever the caller asked (issues #2754, #2787): it is mandatory. After a
    // VAT invoice the platform issued it is mandatory too, and an opt-out is
    // refused rather than ignored (issue #2819): the caller asked for something
    // the law does not allow, and must know it was not done.
    // Issue #3395 — a refund of an order still owed on a credit limit lowers that
    // debt first. The customer is paid only what they have paid of it.
    const lowersDebt = input.resolutionType === 'refund' && context.owedOnCreditLimit;
    const lowersAmountDue = this.#lowersAmountDue(rc, context, input, total, onMissing);
    if (lowersAmountDue) {
      const statedBy = await statedReceivedBy(em, rc, history);
      if (statedBy) throw paymentStatedReceived(statedBy);
    }
    if (lowersAmountDue && attempt?.moved) {
      throw disagreesWithEarlierAttempt(attempt, { currency: rc.currency, lines: corrected?.shown ?? [] });
    }
    if (lowersAmountDue && [...deductions.values()].some((deduction) => deduction.kind === 'damages')) throw damagesWithoutPayout();
    let payout: string | null = null;
    if (input.resolutionType === 'refund' && !lowersAmountDue) {
      const split = lowersDebt
        ? await this.deps.attempts.debtSplit(rc.id, { id: orderIdOf(rc), owed: true }, approvedAmount(total), rc.currency, asStated)
        : { lowered: '0.00', rest: approvedAmount(total) };
      if (!split) throw new ModuleDisabledError('credit_limits');
      if (input.payoutAmount !== undefined && compareDecimals(input.payoutAmount, split.rest) !== 0) {
        throw payoutMismatch(rc.currency, input.payoutAmount, split);
      }
      const paysOut = compareDecimals(split.rest, 0) > 0;
      if (paysOut && !input.refundPaymentMethodId) onMissing({ code: 'payment_method' }, paymentMethodRequired);
      // Money an earlier attempt already moved is not judged again: the settlement has to be finished.
      if (input.refundPaymentMethodId && !attempt?.moved) {
        await this.deps.refundMethods.assertAllowed(rc, context, input.refundPaymentMethodId, paysOut).catch((error: unknown) => {
          rethrowIfModuleDisabled(error);
          if (!(error instanceof HttpError) || error.code !== ERROR_CODES.RETURN_REFUND_METHOD_CONSENT_REQUIRED) throw error;
          onMissing({ code: 'refund_method_consent' }, () => error);
        });
      }
      if (lowersDebt) payout = split.rest;
    }
    const rule = movesMoney ? await this.#correctionRule(rc) : null;
    if (rule?.correctiveInvoiceBasis === 'platform_invoice' && input.createCorrectiveInvoice === false) {
      throw correctiveInvoiceRequired();
    }
    const createCorrection =
      movesMoney &&
      ((input.createCorrectiveInvoice ?? true) || rule?.correctiveInvoiceRequired === true || attempt?.correction != null);
    // The settlement's moment: the case is resolved at it, and a complaint's
    // price reduction is agreed at it (issue #2754), which its correction names.
    const resolvedAt = new Date();
    const timeZone = await this.deps.resolveTimeZone(rc.salesChannelId);
    return {
      version: 1,
      resolutionType: input.resolutionType,
      refundPaymentMethodId: lowersAmountDue ? null : (input.refundPaymentMethodId ?? null),
      createCorrection,
      lowersDebt,
      lowersAmountDue,
      ...(payout === null ? {} : { payout }),
      decidedAt: resolvedAt.toISOString(),
      timeZone,
      lines: items.map((it) => ({
        returnCaseItemId: it.id,
        requested: roundHalfUp(requestedByItemId.get(it.id) ?? it.approvedRefundAmount),
        approved: approvedAmount(approvedOf(it)),
        defaultRefund: defaultOf(it).refund,
        defaultDiscount: corrected?.lines.get(it.id)!.discount ?? defaultOf(it).discount,
        deduction: deductions.get(it.id) ?? null,
      })),
      delivery: {
        default: charges.delivery.default,
        approved: deliveryRefund,
        stated: input.deliveryRefundAmount !== undefined,
      },
      surcharge: {
        default: charges.surcharge.default,
        approved: surchargeRefund,
        stated: input.surchargeRefundAmount !== undefined,
      },
      total: approvedAmount(total),
      audit: {
        recomputedDefaultItemIds,
        ceilingBoundItemIds,
        earlierAttempt: attempt != null,
        // Nothing recorded how the earlier attempt paid, so the operator said it.
        resolutionStatedByOperator: attempt != null && attempt.moved == null,
        nothingEarlierStatedFor: unanswered,
        ...(refundStatedNotMade ? { refundStatedNotMade: true as const } : {}),
        ...(movesMoney && !lowersAmountDue && total > 0 && paymentMissing(context) ? { paymentStatedReceived: true as const } : {}),
      },
    };
  }

  /**
   * Issue #3757 — whether this refund lowers what the customer has to pay instead of paying anything
   * out. On an order with no recorded payment the operator says which, and nothing is paid out
   * without that; a credit would turn money nobody paid into a limit, so it needs the payment.
   */
  #lowersAmountDue(rc: ReturnCase, context: OrderReturnContext, input: SettlementRequest, total: number, onMissing: OnMissing): boolean {
    const { resolutionType } = input;
    if (resolutionType !== 'refund' && resolutionType !== 'credit') return false;
    if (context.owedOnCreditLimit) return false;
    const lowers = input.paymentNotRecorded === 'amount_due_lowered';
    if (!paymentMissing(context)) {
      if (lowers) throw paymentRecordedSince(rc);
      return false;
    }
    if (lowers && resolutionType === 'refund') return true;
    if (input.paymentNotRecorded !== 'payment_received' && total > 0) {
      onMissing({ code: 'payment_not_recorded' }, () => paymentNotRecorded(resolutionType));
    }
    return false;
  }

  async #statedReceivedPrefill(em: EntityManager, rc: ReturnCase, history: OrderCases): Promise<Pick<SettlementPrefill, 'paymentStatedReceivedBy'>> {
    const by = await statedReceivedBy(em, rc, history);
    return by ? { paymentStatedReceivedBy: by.reference } : {};
  }

  /**
   * Issue #3757 — a payment may be recorded while the case is settled as one that pays nothing out.
   * Nothing has moved then, so the decision is taken back and the operator decides again. A
   * correction issued by now keeps its figures for that.
   */
  async #stillUnpaid(rc: ReturnCase, plan: SettlementPlan): Promise<void> {
    if (!plan.lowersAmountDue) return;
    const context = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    if (!context || !paymentMissing(context)) await this.#paidSince(rc);
  }

  async #paidSince(rc: ReturnCase): Promise<never> {
    await this.#dropDecision(rc, null, 'refused_before_payment');
    throw paymentRecordedSince(rc);
  }

  /**
   * Issue #2903 — the amounts of an earlier attempt's correction, per line and
   * charge, when the request asks for them to a cent. Damages are credited
   * with the refund on the document, so a line declared as damages keeps the
   * operator's refund and the rest of the credit is the damages.
   */
  #correctedAmounts(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    attempt: EarlierAttempt,
    input: SettlementRequest,
    of: {
      declared: ReadonlyMap<string, { kind?: DeductionKind }>;
      discountOf: (it: ReturnCaseItem) => string;
      effectiveOf: (it: ReturnCaseItem) => string;
    },
  ): {
    lines: Map<string, { approved: string; withheld: string; discount: string }>;
    delivery: string;
    surcharge: string;
    shown: Array<{ returnCaseItemId: string; productName: string; credit: string }>;
  } {
    const correction = attempt.correction!;
    const credits = correctedLines(correction, items.map((it) => ({ orderItemId: orderItemIdOf(it), discount: of.discountOf(it) })));
    const shown = items.map((it, i) => ({ returnCaseItemId: it.id, productName: it.productName, credit: credits[i]!.credit }));
    const disagrees = () => disagreesWithEarlierAttempt(attempt, { currency: rc.currency, lines: shown });
    if (input.resolutionType !== 'refund' && input.resolutionType !== 'credit') throw disagrees();

    const requested = new Map(input.lines.map((l) => [l.returnCaseItemId, l.approvedRefundAmount]));
    const lines = new Map<string, { approved: string; withheld: string; discount: string }>();
    items.forEach((it, i) => {
      const { credit, discount } = credits[i]!;
      const asked = roundHalfUp(requested.get(it.id) ?? it.approvedRefundAmount);
      if (of.declared.get(it.id)?.kind === 'damages') {
        const damages = moneyDifference(credit, asked);
        if (compareDecimals(damages, 0) <= 0) throw disagrees();
        lines.set(it.id, { approved: asked, withheld: damages, discount });
        return;
      }
      if (!withinACent(asked, credit)) throw disagrees();
      const effective = of.effectiveOf(it);
      lines.set(it.id, { approved: credit, withheld: withinACent(effective, credit) ? '0.00' : withheldAmount(effective, Number(credit)), discount });
    });
    const charge = (kind: 'delivery' | 'payment_surcharge', amount: number | undefined): string => {
      const credited = correctedCharge(correction, kind);
      if (amount !== undefined && !withinACent(roundHalfUp(amount), credited)) throw disagrees();
      return credited;
    };
    return {
      lines,
      delivery: charge('delivery', input.deliveryRefundAmount),
      surcharge: charge('payment_surcharge', input.surchargeRefundAmount),
      shown,
    };
  }

  /** The documents a plan asks for: the correction, and the debit note of its damages (`null` without any). */
  #documents(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    plan: SettlementPlan,
  ): { correction: CorrectiveInvoiceInput | null; debitNote: DebitNoteInput | null } {
    const agreedAt = new Date(plan.decidedAt);
    const byId = new Map(plan.lines.map((l) => [l.returnCaseItemId, l]));
    const planned = items.map((it) => ({ it, line: byId.get(it.id)! }));
    return {
      // One builder for every correction a case asks for (issue #2754): this
      // settlement's, and the one issued straight after the order's first VAT
      // invoice for a complaint settled before it.
      correction: plan.createCorrection
        ? buildCorrectionInput({
            rc: {
              id: rc.id,
              kind: rc.kind,
              orderId: orderIdOf(rc),
              currency: rc.currency,
              rmaNumber: rc.rmaNumber ?? null,
              deliveryRefused: rc.deliveryRefused === true,
            },
            // The approved amount for this settlement, which is not on the row
            // yet: the rows are written in step 4. A returned line carries back
            // its whole recomputed default discount, whatever was approved
            // (issue #1365): the figure the read port reports for the line once
            // stored as `defaultDiscountAmount`.
            lines: planned.map(({ it, line }) => ({
              orderItemId: orderItemIdOf(it),
              productName: it.productName,
              quantity: it.quantity,
              amount: Number(line.approved),
              discount: returnedLineDiscount(line.defaultDiscount),
              // Issue #2787 — what the operator withheld below the effective
              // default (the ceiling's cut is not withheld), and what it is: a
              // fee named on a return line, or damages credited on it (PR 3).
              withheld: line.deduction?.amount ?? '0.00',
              ...(line.deduction ? { deductionKind: line.deduction.kind, deductionReason: line.deduction.reason } : {}),
            })),
            total: Number(plan.total),
            deliveryRefund: plan.delivery.approved,
            surchargeRefund: plan.surcharge.approved,
            agreedAt,
            timeZone: plan.timeZone,
          })
        : null,
      debitNote: debitNoteInputOf(
        rc,
        planned.flatMap(({ it, line }) =>
          line.deduction
            ? [
                {
                  orderItemId: orderItemIdOf(it),
                  productName: it.productName,
                  kind: line.deduction.kind,
                  amount: line.deduction.amount,
                  // Erased with the customer's data: `invoices` states a generic wording.
                  reason: line.deduction.reason ?? '',
                },
              ]
            : [],
        ),
        isoDay(agreedAt, plan.timeZone),
      ),
    };
  }

  /** `invoices`' debit notes while it is present; off, the note is recorded `unavailable`. */
  #debitNotes(): DebitNotePort | null {
    return this.deps.debitNoteAvailable?.() === true ? (this.deps.debitNote ?? null) : null;
  }

  /**
   * The documents, validated **before** any money moves (issue #417, review of
   * PR #423): a correction that cannot be made must never follow a refund that
   * was, and damages are never withheld without their note (issue #2787, PR 3).
   * An attempt that stored no decision may have issued a note: other damages
   * than it states — or none at all — are refused here (issue #2903).
   */
  async #validateDocuments(
    documents: { correction: CorrectiveInvoiceInput | null; debitNote: DebitNoteInput | null },
    rc: ReturnCase,
  ): Promise<void> {
    if (documents.correction) await this.deps.correctiveInvoice.validateCorrection(documents.correction);
    const debitNotes = this.#debitNotes();
    if (!debitNotes) return;
    if (documents.debitNote) await debitNotes.validateForReturn(documents.debitNote);
    else await debitNotes.validateNoNoteForReturn(rc.id);
  }

  /**
   * The same for a settlement decided now. Issue #3412 — when an attempt that
   * stored no decision asked for the money already, and only the correction is
   * refused, the decision is stored before the refusal is answered: the case can
   * then be finished without its corrective invoice, and the money is not sent
   * again.
   */
  async #validateFirst(rc: ReturnCase, items: readonly ReturnCaseItem[], plan: SettlementPlan): Promise<void> {
    const documents = this.#documents(rc, items, plan);
    try {
      await this.#validateDocuments(documents, rc);
    } catch (error) {
      const moneyAsked = plan.audit.earlierAttempt && !plan.audit.resolutionStatedByOperator;
      if (moneyAsked && isDecision(plan) && (await this.#correctionRefusal(rc, items, plan)) !== null) {
        await this.#validateDocuments({ ...documents, correction: null }, rc);
        await this.#recordDecision(rc, plan);
      }
      throw error;
    }
  }

  /**
   * Issue #2903 — the same before a repeat, as long as no money is known to
   * have moved: the invoice may have been corrected since the first attempt.
   * A credit that was not given is then not given, and the decision is taken
   * back; a refund may have been paid by hand, so its decision stays.
   */
  async #validateAgain(rc: ReturnCase, items: readonly ReturnCaseItem[], plan: SettlementPlan): Promise<void> {
    if (!isDecision(plan)) return;
    if ((await this.deps.attempts.moneyState(rc.id, plan)) !== 'not_recorded') return;
    try {
      await this.#validateDocuments(this.#documents(rc, items, plan), rc);
    } catch (error) {
      if (plan.resolutionType === 'credit' && error instanceof HttpError && !(error instanceof ModuleDisabledError)) {
        await this.#dropDecision(rc, plan, 'refused_before_payment');
      }
      throw error;
    }
  }

  /**
   * Issue #2903 — the decision, committed on its own right before the money
   * moves: from here on only this settlement can finish the case. The case is
   * read again under a row lock, and must still be the one it was decided on;
   * the workflow is held as it is, so its way to `resolved` cannot be taken
   * away in the same moment.
   */
  async #recordDecision(rc: ReturnCase, decision: SettlementDecision): Promise<void> {
    await this.deps.commandBus.run<void>({
      action: 'return.settlement_decided',
      objectType: 'return_case',
      objectId: rc.id,
      run: async ({ em }) => {
        await lockReturnWorkflow(em, 'read');
        const target = await em.findOne(ReturnCase, { id: rc.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const toResolved = await em.count(ReturnStatusTransition, {
          fromStatusCode: rc.statusCode,
          toStatusCode: RETURN_STATUS_RESOLVED,
        });
        // Issue #3824 — a withdrawal no goods are expected for needs no edge.
        if (toResolved === 0 && !(target && settlesWithoutReceipt(target, await this.deps.graphService.loadGraph()))) {
          throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, `Cannot settle a case in status "${rc.statusCode}".`);
        }
        if (
          !target ||
          hasUnfinishedSettlement(target) ||
          target.statusCode !== rc.statusCode ||
          target.deliveryRefused !== rc.deliveryRefused ||
          target.alternativeConsentResolution !== rc.alternativeConsentResolution
        ) {
          throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'The case changed while it was being settled. Reload it and settle it again.', {
            returnCaseId: rc.id,
          });
        }
        target.settlementDecision = decision;
        target.settlementDecidedAt = new Date(decision.decidedAt);
        await em.flush();
        return {
          result: undefined,
          before: null,
          after: {
            resolutionType: decision.resolutionType,
            currency: rc.currency,
            ...(decision.audit.earlierAttempt ? { earlierAttempt: true } : {}),
            ...(decision.audit.resolutionStatedByOperator ? { resolutionStatedByOperator: true } : {}),
            ...(decision.audit.nothingEarlierStatedFor.length > 0
              ? { nothingEarlierStatedFor: decision.audit.nothingEarlierStatedFor }
              : {}),
            ...(decision.audit.refundStatedNotMade ? { refundStatedNotMade: true } : {}),
          },
        };
      },
    });
  }

  /**
   * Issue #2903 — takes back a decision whose money cannot have moved, so the
   * operator can settle the case another way. A decision that cannot be taken
   * back stays, which is safe, and never hides why the settlement failed.
   */
  async #dropDecision(
    rc: ReturnCase,
    decision: SettlementDecision | null,
    cause: 'gateway_failed' | 'refused_before_payment',
  ): Promise<void> {
    try {
      await this.#takeBackDecision(rc, decision, cause);
    } catch (error) {
      // `credit_limits` switched off in between: nothing gives the debt back
      // until it is on, and the answer says so (issue #3395).
      rethrowIfModuleDisabled(error);
      console.warn('[returns] the settlement decision was not taken back; the case offers only to finish it', {
        returnCaseId: rc.id,
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  async #takeBackDecision(
    rc: ReturnCase,
    /** What may have lowered a debt, which is given back first; `null`: nothing was. */
    decision: SettlementDecision | null,
    cause: 'gateway_failed' | 'refused_before_payment' | 'refund_stated_not_made' | 'settled_anew',
  ): Promise<void> {
    if (decision?.lowersDebt) await this.#restoreDebt(rc);
    await this.deps.commandBus.run<void>({
      action: 'return.settlement_decision_dropped',
      objectType: 'return_case',
      objectId: rc.id,
      run: async ({ em }) => {
        const target = await em.findOne(ReturnCase, { id: rc.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!target || !hasUnfinishedSettlement(target)) return { result: undefined, skipAudit: true };
        target.settlementDecision = null;
        target.settlementDecidedAt = null;
        await em.flush();
        return { result: undefined, before: null, after: { cause } };
      },
    });
  }

  /**
   * Issue #3342 — takes a started settlement back because the operator states
   * that its refund was not made, and leaves the case open. The statement, the
   * debt given back and the decision that goes are one transaction: a failure in
   * any of them leaves the settlement as it was. The caller holds the order's
   * settlement lock and has read `rc` under it.
   */
  async takeBackUnfinishedRefund(rc: ReturnCase, statement: { reason: string }): Promise<void> {
    const decision = readSettlementDecision(rc);
    const unconfirmed = await this.#refundUnconfirmed(rc);
    if (!unconfirmed) throw refundStatementRefused(rc, 'none_unconfirmed');
    if (unconfirmed.notMade !== 'allowed') throw refundStatementRefused(rc, unconfirmed.notMade, unconfirmed);
    // One already known not to have been made is stated too: its record is read again under its lock, and says who took this back.
    const notMade = await this.deps.paymentRefund.stateNotMadeCommand(rc.id, statement);
    let refused = false;
    const debt = decision?.lowersDebt ? await this.#owedAgain(rc) : null;
    const restored = debt ? this.deps.creditTopup.restoreDebtFromReturnCommand(debt) : null;
    const takeBack = this.deps.commandBus.run<void>({
      action: 'return.settlement_decision_dropped',
      objectType: 'return_case',
      objectId: rc.id,
      run: async (ctx) => {
        if (!ctx.run) throw new Error('[returns] a settlement is taken back with child Commands, and this context runs none');
        const target = await ctx.em.findOne(ReturnCase, { id: rc.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!target || !hasUnfinishedSettlement(target)) throw refundStatementRefused(rc, 'none_unconfirmed');
        // The provider's report can come at this moment, under no lock of the order: it goes first.
        refused = !(notMade && (await ctx.run(notMade)));
        if (refused) throw refundStatementRefused(rc, 'none_unconfirmed');
        if (restored) await ctx.run(restored);
        target.settlementDecision = null;
        target.settlementDecidedAt = null;
        await ctx.em.flush();
        return { result: undefined, before: null, after: { cause: 'refund_stated_not_made' } };
      },
    });
    await takeBack.catch(async (error: unknown) => {
      const now = refused ? await this.#refundUnconfirmed(rc) : null;
      throw now && now.notMade !== 'allowed' ? refundStatementRefused(rc, now.notMade, now) : error;
    });
  }

  /** Issue #3395 — the debt a refund lowered is owed again, as the refund is not made after all. */
  async #restoreDebt(rc: ReturnCase): Promise<void> {
    const debt = await this.#owedAgain(rc);
    if (debt) await this.deps.creditTopup.restoreDebtFromReturn(debt);
  }

  /** What `credit_limits` is asked to give back; `null` when the order has no Organization to give it to. */
  async #owedAgain(rc: ReturnCase): Promise<Parameters<CreditTopupPort['restoreDebtFromReturn']>[0] | null> {
    // Read again: the order may have been paid for while a gateway was asked.
    const context = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    const organizationId = context && creditTopupOrganizationId(rc.organizationId ?? null, context);
    if (!context || !organizationId) return null;
    return { organizationId, returnCaseId: rc.id, owedOrderId: context.owedOnCreditLimit ? orderIdOf(rc) : null };
  }

  /** Steps 2 to 5 — a plan carried out, the first time or again. */
  async #carryOut(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    context: OrderReturnContext,
    plan: SettlementPlan,
    attempt: { adminUserId: string; decidedNow: boolean; refundStatedMade: boolean; waiver: CorrectionWaiver | null },
  ): Promise<SettlementResult> {
    const id = rc.id;
    const total = Number(plan.total);
    const movesMoney = isDecision(plan);
    const { waiver } = attempt;
    const documents = this.#documents(rc, items, plan);
    const withdrawalAudit = await this.#withdrawalAudit(rc, plan);
    const lineOf = new Map(plan.lines.map((l) => [l.returnCaseItemId, l]));
    const deductions = plan.lines.flatMap((l) => (l.deduction ? [{ itemId: l.returnCaseItemId, kind: l.deduction.kind }] : []));
    // Which charges were refunded, by kind — never how much (#470, D-288: the
    // audit log is read without the Organization's reach).
    const refundedCharges = (
      [
        ['delivery', plan.delivery.approved],
        ['surcharge', plan.surcharge.approved],
      ] as const
    )
      .filter(([, approved]) => compareDecimals(approved, 0) > 0)
      .map(([kind]) => kind);
    const chargesAudited = refundedCharges.length > 0 ? { refundedCharges } : {};

    // Step 2 — every external effect, money first, then the document. A refusal
    // from any of them propagates with the case still in `received` and nothing
    // written, which is what makes the settlement retryable.
    let gatewayOutcome: Awaited<ReturnType<PaymentRefundPort['refund']>> | null = null;
    let creditApplied: boolean | null = null;
    /** What the customer had paid of the refund or the credit; the rest lowered a debt (issue #3395). */
    let paidPart = total;
    let correction: Awaited<ReturnType<CorrectiveInvoicePort['createCorrection']>> | null = null;

    await this.#stillUnpaid(rc, plan);
    if (movesMoney) {
      if (plan.lowersAmountDue) {
        // Issue #3757 — no module is asked for anything: the refund's own row says what it lowered.
        paidPart = 0;
        gatewayOutcome = { state: 'issued', moneySent: true };
      } else if (plan.resolutionType === 'refund') {
        gatewayOutcome = await this.#asked(rc, plan, attempt.decidedNow, async () => {
          if (plan.lowersDebt) paidPart = await this.#lowerDebt(rc, context, plan);
          // Nothing to pay out: all of it lowered the debt, or nothing is refunded at all.
          if (paidPart === 0) return { state: 'issued', moneySent: true };
          const refund = {
            orderId: orderIdOf(rc),
            amount: paidPart,
            currency: rc.currency,
            ...(plan.refundPaymentMethodId ? { paymentMethodId: plan.refundPaymentMethodId } : {}),
            idempotencyKey: rc.id,
          };
          if (!waiver?.paidByHand) {
            // No method was confirmed for it, so nobody was told to pay: never `issued` (issue #3395).
            return plan.refundPaymentMethodId ? this.deps.paymentRefund.refund(refund) : { state: 'pending_manual' };
          }
          // Issue #3412 — paid by hand, on the operator's word: no gateway is asked for it, and `payments`
          // is told, so nobody pays it again.
          if (!(await this.deps.paymentRefund.statePaidByHand(refund))) throw correctionWaiverRefused(rc, 'money_not_moved');
          return { state: 'issued', moneySent: true, providerDetails: { statedByOperator: true } };
        });
        if (gatewayOutcome.state === 'failed') {
          // Anything less than a confirmed refusal may have paid: the decision
          // stays, to be finished or released on the operator's statement.
          if (gatewayOutcome.nothingMoved) await this.#dropDecision(rc, plan, 'gateway_failed');
          // The gateway's own words travel as `failureReason`, never as the
          // sentence: they are in whatever language the provider writes
          // (issue #625).
          throw new HttpError(502, ERROR_CODES.RETURN_REFUND_GATEWAY_FAILED, 'Payment gateway rejected the refund.', {
            ...(gatewayOutcome.nothingMoved ? {} : { code: 'unconfirmed' }),
            settlementState: gatewayOutcome.state,
            failureReason: gatewayOutcome.failureReason ?? null,
            providerDetails: gatewayOutcome.providerDetails ?? null,
          });
        }
      } else {
        // `credit_limits` applies once per return case, so this survives the
        // retry the law above makes reachable.
        // `specs/182-related-payers/` (FR-082, RP-7) — a paid order's credit is the payer's.
        const creditOrganizationId = creditTopupOrganizationId(rc.organizationId ?? null, context);
        const credit = creditOrganizationId
          ? await this.#asked(rc, plan, attempt.decidedNow, () =>
              this.deps.creditTopup.creditFromReturn({
                organizationId: creditOrganizationId,
                amount: total,
                currency: rc.currency,
                returnCaseId: rc.id,
                owedOrderId: context.owedOnCreditLimit ? orderIdOf(rc) : null,
              }),
            )
          : { applied: false, lowered: '0.00' };
        creditApplied = credit.applied;
        paidPart = Number(moneyDifference(total, credit.lowered));
      }

      if (documents.correction && !waiver) correction = await this.deps.correctiveInvoice.createCorrection(documents.correction);
    }

    // Issue #2787 (PR 3) — the note, after the money and the correction it
    // refers to. Money has moved by now, so a refusal leaves the settlement
    // standing and the note `failed`, for an operator to issue again; the note
    // is keyed by the case, so a retry never issues a second one.
    let debitNoteOutcome: { outcome: DebitNoteOutcome; id: string | null; number: string | null } | null = null;
    if (documents.debitNote) {
      const debitNotes = this.#debitNotes();
      if (!debitNotes) {
        debitNoteOutcome = { outcome: 'unavailable', id: null, number: null };
      } else {
        try {
          const note = await debitNotes.issueForReturn(documents.debitNote);
          debitNoteOutcome = { outcome: 'issued', id: note.id, number: note.number };
        } catch (error) {
          // A switched-off `invoices` is a presence answer, never a failed note.
          rethrowIfModuleDisabled(error);
          debitNoteOutcome = { outcome: 'failed', id: null, number: null };
        }
      }
    }

    // Step 3 — the outcomes, as the values the row and the response carry.
    const result: SettlementResult = { totalRefundAmount: total };
    // No method paid anything when nothing went out (issue #3395).
    const paidOutBy = paidPart === 0 ? null : plan.refundPaymentMethodId;
    const refundFields = movesMoney
      ? {
          returnCaseId: id,
          resolutionType: plan.resolutionType,
          amount: approvedAmount(total),
          currency: rc.currency,
          paymentMethodId: paidOutBy,
          creditDebtLowered: plan.lowersAmountDue || paidPart === total ? null : moneyDifference(total, paidPart),
          amountDueLowered: plan.lowersAmountDue && total > 0 ? approvedAmount(total) : null,
          paymentStatedReceived: plan.audit.paymentStatedReceived === true,
          settlementState: 'pending_manual' as Refund['settlementState'],
          externalReference: null as string | null,
          providerDetails: null as Record<string, unknown> | null,
          failureReason: null as string | null,
          creditLimitTopupApplied: false,
          correctiveInvoiceId: null as string | null,
          // D-92 — the three-way answer on the row, so it survives a page
          // reload. `not_requested` is the default because the caller can
          // switch the correction off; the two other values are set below,
          // inside the branch that asked for one.
          correctiveInvoiceOutcome:
            'not_requested' as Refund['correctiveInvoiceOutcome'],
          correctionReplacedByNumber: waiver?.document?.number ?? null,
          correctionReplacedByDate: waiver?.document?.date ?? null,
          payoutDue: false,
          paidOutAt: null as Date | null,
          paidOutByAdminUserId: null as string | null,
        }
      : null;

    if (refundFields) {
      if (gatewayOutcome) {
        refundFields.settlementState = gatewayOutcome.state;
        refundFields.externalReference = gatewayOutcome.externalReference ?? null;
        refundFields.providerDetails = gatewayOutcome.providerDetails ?? null;
        refundFields.failureReason = gatewayOutcome.failureReason ?? null;
        result.refund = {
          settlementState: gatewayOutcome.state,
          externalReference: gatewayOutcome.externalReference ?? null,
          failureReason: gatewayOutcome.failureReason ?? null,
        };
      } else {
        refundFields.settlementState = creditApplied ? 'issued' : 'pending_manual';
        refundFields.creditLimitTopupApplied = creditApplied ?? false;
        result.creditLimitTopupApplied = creditApplied ?? false;
        result.refund = { settlementState: refundFields.settlementState };
      }

      // Issue #905 — the money that a person sends, until an operator confirms that it went out.
      refundFields.payoutDue =
        paidPart > 0 && (waiver?.paidByHand === true || !(refundFields.settlementState === 'issued' && (creditApplied || gatewayOutcome?.moneySent)));
      if (waiver?.paidByHand && refundFields.payoutDue) {
        refundFields.paidOutAt = new Date();
        refundFields.paidOutByAdminUserId = attempt.adminUserId;
      }

      if (waiver) {
        // Issue #3412 — finished without it: still to be issued, unless another document stands in for it.
        refundFields.correctiveInvoiceOutcome = waiver.document ? 'replaced' : 'failed';
        result.correctiveInvoiceId = null;
        result.correctiveInvoice = { issued: false, reason: waiver.document ? 'replaced' : 'refused' };
      }
      if (correction) {
        // An order that was never invoiced has nothing to correct (#135). The
        // settlement still stands — the refund is recorded on the return case
        // and on the payment record — and the result says which of the two
        // happened, because a silent absence would read as a lost document.
        if (correction.issued) {
          refundFields.correctiveInvoiceId = correction.invoiceId;
          refundFields.correctiveInvoiceOutcome = 'issued';
          result.correctiveInvoiceId = correction.invoiceId;
          result.correctiveInvoice = {
            issued: true,
            invoiceId: correction.invoiceId,
            number: correction.number,
          };
        } else {
          // Issues #2754, #2787 — the first VAT invoice is issued at full
          // value, from the delivery, and the correction of a complaint's price
          // reduction or of a return's goods follows that invoice. A parcel
          // refused and never delivered is the exception (accountant's ruling
          // of 2026-12-20): no tax point, so its goods stay off that invoice and
          // nothing is ever due for them.
          refundFields.correctiveInvoiceOutcome = rc.deliveryRefused === true ? 'not_due' : 'awaiting_invoice';
          result.correctiveInvoiceId = null;
          result.correctiveInvoice = { issued: false, reason: correction.reason };
        }
      }
    }

    // Step 4 — one unit of work: `return.settled`, whose child Command is the
    // transition. The transition flushes once, so the item amounts, the `Refund`
    // row and the resolution commit together, with both entries, or not at all.
    await this.#stillUnpaid(rc, plan);
    let refund: Refund | null = null;
    const transition = await this.deps.transitions.prepare(
      id,
      RETURN_STATUS_RESOLVED,
      { kind: 'admin', adminUserId: attempt.adminUserId, source: 'settlement' },
      {
        finishesSettlement: true,
        mutate: async (target, tx) => {
          // Issue #3757 — the last look, under the order's lock: a payment recorded from now on waits for this commit.
          if (plan.lowersAmountDue && (await this.deps.orderPaymentLock.lockPaymentRecorded(tx, orderIdOf(rc))) !== false) {
            throw new PaidMeanwhile();
          }
          // Issue #2903 — finished: the case itself holds the outcome now.
          target.settlementDecision = null;
          target.settlementDecidedAt = null;
          target.resolutionType = plan.resolutionType;
          target.refundPaymentMethodId = paidOutBy;
          target.totalRefundAmount = approvedAmount(total);
          // Issue #876 — the recomputed default and the approved amount of each charge.
          target.defaultDeliveryRefund = plan.delivery.default;
          target.approvedDeliveryRefund = plan.delivery.approved;
          target.defaultSurchargeRefund = plan.surcharge.default;
          target.approvedSurchargeRefund = plan.surcharge.approved;
          target.resolvedAt = new Date(plan.decidedAt);
          if (debitNoteOutcome) {
            target.debitNoteOutcome = debitNoteOutcome.outcome;
            target.debitNoteId = debitNoteOutcome.id;
            target.debitNoteNumber = debitNoteOutcome.number;
          }

          for (const it of await tx.find(ReturnCaseItem, { returnCaseId: id })) {
            const line = lineOf.get(it.id);
            if (!line) continue;
            it.approvedRefundAmount = line.approved;
            // Issue #2787 (PR 3) — what was withheld, as the operator declared it.
            if (line.deduction) {
              it.deductionKind = line.deduction.kind;
              it.deductionAmount = line.deduction.amount;
              it.deductionReason = line.deduction.reason;
            }
            // The recomputed default of the goods, which the next case of the
            // order reads as `earlier` (issue #875).
            it.defaultRefundAmount = line.defaultRefund;
            it.defaultDiscountAmount = line.defaultDiscount;
          }

          if (refundFields) {
            refund = tx.create(Refund, refundFields);
            tx.persist(refund);
          }
        },
      },
    );
    await this.#commit(rc, transition, {
      resolutionType: plan.resolutionType,
      // No amount (#470): what was refunded is on the refund and the case.
      currency: rc.currency,
      settlementState: refundFields?.settlementState ?? null,
      // Says which of the three happened — issued, not due, or never
      // asked for — so "no corrective invoice" is readable after the
      // fact instead of being an absent field (#135).
      correctiveInvoice: result.correctiveInvoice
        ? result.correctiveInvoice.issued
          ? 'issued'
          : result.correctiveInvoice.reason
        : 'not_requested',
      ...withdrawalAudit,
      ...(plan.audit.recomputedDefaultItemIds.length > 0 ? { recomputedDefaultItemIds: plan.audit.recomputedDefaultItemIds } : {}),
      ...(plan.audit.ceilingBoundItemIds.length > 0 ? { ceilingBoundItemIds: plan.audit.ceilingBoundItemIds } : {}),
      ...(plan.audit.earlierAttempt ? { earlierAttempt: true } : {}),
      ...(plan.audit.resolutionStatedByOperator ? { resolutionStatedByOperator: true } : {}),
      ...(plan.audit.nothingEarlierStatedFor.length > 0 ? { nothingEarlierStatedFor: plan.audit.nothingEarlierStatedFor } : {}),
      ...(plan.audit.refundStatedNotMade ? { refundStatedNotMade: true } : {}),
      ...(attempt.refundStatedMade ? { refundStatedMade: true } : {}),
      // Issue #3757 — what the operator said of an order with no recorded payment.
      ...(plan.lowersAmountDue ? { paymentNotRecorded: 'amount_due_lowered' } : {}),
      ...(plan.audit.paymentStatedReceived ? { paymentNotRecorded: 'payment_received' } : {}),
      ...(waiver
        ? {
            correctionRefusedWith: waiver.refusedWith,
            ...replacementAudit(waiver.document),
            ...(waiver.paidByHand ? { refundStatedPaidByHand: true } : {}),
          }
        : {}),
      ...chargesAudited,
      // Issue #2787 (PR 3) — the kind of each deduction, by line; never its
      // amount or the operator's reason (#470).
      ...(deductions.length > 0 ? { deductions } : {}),
      // The note's outcome and id, never its number.
      ...(debitNoteOutcome
        ? { debitNote: debitNoteOutcome.outcome, ...(debitNoteOutcome.id ? { debitNoteId: debitNoteOutcome.id } : {}) }
        : {}),
    }).catch((error: unknown) => {
      if (error instanceof PaidMeanwhile) return this.#paidSince(rc);
      throw error;
    });

    // Step 5 — after commit.
    this.emitSettled(rc, refund, total, plan.resolutionType === 'refund' ? paidPart : undefined);
    if (debitNoteOutcome?.outcome === 'issued') this.deps.emailDebitNote?.(rc);
    return result;
  }

  /**
   * Issue #3377 — takes the refund off what is still owed for the order, and
   * answers what is left to pay out. `credit_limits` does it once per case.
   *
   * Issue #3395 — a payment for the order may arrive after the decision. More is
   * then left to pay out than the operator confirmed, so nothing is lowered, the
   * decision is dropped and the operator is asked again.
   */
  async #lowerDebt(rc: ReturnCase, context: OrderReturnContext, plan: SettlementPlan): Promise<number> {
    const total = Number(plan.total);
    const organizationId = creditTopupOrganizationId(rc.organizationId ?? null, context);
    if (!organizationId) return total;
    const { lowered, remainder, unexpected } = await this.deps.creditTopup.lowerDebtFromReturn({
      organizationId,
      amount: total,
      currency: rc.currency,
      returnCaseId: rc.id,
      owedOrderId: context.owedOnCreditLimit ? orderIdOf(rc) : null,
      ...(plan.payout !== undefined ? { expectedRemainder: plan.payout } : {}),
    });
    if (unexpected) {
      // Nothing was lowered for the case before, so no money was asked for either.
      await this.#dropDecision(rc, null, 'refused_before_payment');
      throw payoutMismatch(rc.currency, Number(plan.payout), { lowered, rest: remainder });
    }
    return Number(remainder);
  }

  /**
   * Asks for the money. A refusal that comes before anything can have moved —
   * the payment cannot refund that much, the module is off — takes back the
   * decision, once its owner confirms that nothing was asked for: a gateway may
   * have been asked before the refusal, or by a first attempt. Only the owner
   * itself being off before a settlement decided now asks it needs no such word:
   * it refused the call. One that went off meanwhile may have acted.
   * Any other failure keeps the decision.
   */
  async #asked<T>(
    rc: ReturnCase,
    decision: SettlementDecision,
    decidedNow: boolean,
    ask: () => Promise<T>,
  ): Promise<T> {
    const ownerOff = decidedNow && !this.deps.attempts.canAsk(decision);
    try {
      return await ask();
    } catch (error) {
      const refused = error instanceof ModuleDisabledError || (error as { code?: unknown } | null)?.code === REFUND_EXCEEDS_REMAINING;
      // Refused by the first owner itself, nothing was lowered either.
      if (refused && ownerOff) await this.#dropDecision(rc, null, 'refused_before_payment');
      else if (refused && (await this.deps.attempts.noMoneyAsked(rc.id, decision))) {
        await this.#dropDecision(rc, decision, 'refused_before_payment');
      }
      throw error;
    }
  }

  /**
   * The prefill of a case without a platform order (`specs/180-off-platform-complaints/`
   * FR-B33, FR-B33a, D-5, research R-19): served from authorization onwards. Until the
   * graph lets the case reach `resolved` (in practice from `received`) only
   * `settled_outside` is offered; then repair (the default), replacement and
   * `settled_outside`. No money, no payment method, no charges.
   */
  async #offPlatformPrefill(rc: ReturnCase, items: readonly ReturnCaseItem[]): Promise<SettlementPrefill> {
    const options = await this.#offPlatformOptions(rc);
    return {
      currency: rc.currency,
      resolutionOptions: options,
      defaultResolution: options.includes('repair') ? 'repair' : options[0]!,
      consentRequiredFor: [],
      defaultRefundPaymentMethodId: null,
      items: items.map((it) => ({
        returnCaseItemId: it.id,
        productName: it.productName,
        quantity: it.quantity,
        defaultRefundAmount: 0,
        approvedRefundAmount: 0,
      })),
    };
  }

  /** What an off-platform case may be settled as now; refused before authorization. */
  async #offPlatformOptions(rc: ReturnCase): Promise<SettlementPrefill['resolutionOptions']> {
    if (rc.resolutionType) return [rc.resolutionType];
    const graph = await this.deps.graphService.loadGraph();
    if (!rc.authorizedAt || graph.isTerminal(rc.statusCode)) {
      throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, `Cannot settle a case in status "${rc.statusCode}".`);
    }
    return graph.canTransition(rc.statusCode, RETURN_STATUS_RESOLVED)
      ? ['replacement', 'repair', 'settled_outside']
      : ['settled_outside'];
  }

  /** What a settlement of a case without a platform order is refused for (180 FR-B33). */
  async #checkOffPlatform(rc: ReturnCase, input: SettlementRequest, onMissing: OnMissing): Promise<{ outside: boolean }> {
    if (input.resolutionType === 'refund' || input.resolutionType === 'credit') throw unavailableOffPlatform(input.resolutionType);
    if (input.createCorrectiveInvoice === true) throw unavailableOffPlatform(input.resolutionType);
    if (rc.resolutionType) {
      throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, 'This case is already settled.');
    }
    const options = await this.#offPlatformOptions(rc);
    if (!options.includes(input.resolutionType)) {
      throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, `Cannot settle a case in status "${rc.statusCode}".`);
    }
    const outside = input.resolutionType === 'settled_outside';
    if (outside && !input.resolutionNote) {
      onMissing(
        { code: 'resolution_note' },
        () => new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Say how the case was settled.', { code: 'resolution_note_required' }),
      );
    }
    return { outside };
  }

  /**
   * Settle a case without a platform order (FR-B33, FR-B33a, R-19): repair or
   * replacement where the graph reaches `resolved`, or `settled_outside` — with a note
   * — from authorization until the case is closed. No refund row, no money port, no
   * correction; the settlement audit records `hasNote`, never the note.
   */
  async #settleOffPlatform(rc: ReturnCase, adminUserId: string, input: SettlementRequest): Promise<SettlementResult> {
    const { outside } = await this.#checkOffPlatform(rc, input, refuseMissing);
    const transition = await this.deps.transitions.prepare(
      rc.id,
      RETURN_STATUS_RESOLVED,
      { kind: 'admin', adminUserId, source: 'settlement' },
      {
        viaOutsideSettlement: outside,
        mutate: (target) => {
          target.resolutionType = input.resolutionType;
          target.resolutionNote = outside ? input.resolutionNote! : null;
          target.totalRefundAmount = approvedAmount(0);
          target.resolvedAt = new Date();
        },
      },
    );
    await this.#commit(rc, transition, {
      resolutionType: input.resolutionType,
      currency: rc.currency,
      offPlatform: true,
      // That there is a note, never its text (D-288).
      hasNote: outside,
      correctiveInvoice: 'not_requested',
    });
    const settled = await this.deps.emFactory().findOneOrFail(ReturnCase, { id: rc.id });
    this.emitSettled(settled, null, 0);
    return { totalRefundAmount: 0 };
  }

  /**
   * The settlement's unit of work (step 4): the Command `return.settled`, about the
   * case, whose child Command is the prepared transition to `resolved`. Each records
   * its own entry on the one transaction — `return.status_changed` and then
   * `return.settled`, as a settlement always recorded both — and the transition's
   * after-commit work (the `.after` events, the entered status's e-mail) follows the
   * commit. `after` is the settlement's names-only state (#470).
   */
  /**
   * Issue #2787 (PR 3) — the deduction on each line of a return settled with
   * money: what was withheld below the effective default (`withheld`), the
   * kind the operator declared it as (absent: a fee) and their reason, which
   * is required. A kind or a reason on a line nothing is withheld on, on a
   * complaint's line, or on a settlement that moves no money, is refused; so
   * is anything but damages on a refused parcel, which was never delivered
   * (accountant's ruling of 2026-12-21).
   */
  #deductions(
    rc: ReturnCase,
    items: readonly ReturnCaseItem[],
    resolutionType: SettlementRequest['resolutionType'],
    declared: ReadonlyMap<string, { kind?: DeductionKind; reason?: string }>,
    onMissing: OnMissing,
    withheld: (it: ReturnCaseItem) => string,
  ): Map<string, { kind: DeductionKind; amount: string; reason: string }> {
    const out = new Map<string, { kind: DeductionKind; amount: string; reason: string }>();
    const movesMoney = resolutionType === 'refund' || resolutionType === 'credit';
    for (const it of items) {
      const said = declared.get(it.id);
      if (!movesMoney || rc.kind !== 'return') {
        if (said) throw deductionNotApplicable(it.id);
        continue;
      }
      const amount = withheld(it);
      if (compareDecimals(amount, 0) <= 0) {
        if (said) throw deductionNotApplicable(it.id);
        continue;
      }
      const kind = said?.kind ?? 'fee';
      if (!allowedDeductionKinds({ deliveryRefused: rc.deliveryRefused === true }).includes(kind)) {
        throw withheldOnRefusedParcel(it.id);
      }
      if (!said?.reason) {
        onMissing(
          { code: 'deduction_reason', returnCaseItemId: it.id },
          () =>
            new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Say what was withheld on this line.', {
              code: 'deduction_reason_required',
              returnCaseItemId: it.id,
            }),
        );
      }
      out.set(it.id, { kind, amount, reason: said?.reason ?? '' });
    }
    return out;
  }

  async #commit(rc: ReturnCase, transition: PreparedReturnTransition, after: Record<string, unknown>): Promise<ReturnCase> {
    // The graph check above refused a case that cannot move, so the case is not
    // already `resolved` here; refused rather than settled without a write.
    if (transition.kind === 'unchanged') {
      throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, `Cannot settle a case in status "${rc.statusCode}".`);
    }
    const resolved = await this.deps.commandBus.run<ReturnCase>({
      action: 'return.settled',
      objectType: 'return_case',
      objectId: rc.id,
      run: async (ctx) => {
        if (!ctx.run) throw new Error('return.settled runs the transition as a child Command, which needs the Command Bus.');
        const target = await ctx.run(transition.command);
        return { result: target, before: null, after };
      },
    });
    await transition.afterCommit(resolved);
    return resolved;
  }

  /**
   * What the audit row says about a consumer withdrawal (issue #905, design
   * D1): that it was one, and — for a refund — whether the money went to
   * another payment method than the order's own, which the customer's consent
   * allows (`RefundMethodConsent`), or a second bank transfer method.
   */
  async #withdrawalAudit(
    rc: ReturnCase,
    input: Pick<SettlementPlan, 'resolutionType' | 'refundPaymentMethodId' | 'lowersAmountDue'>,
  ): Promise<Record<string, unknown>> {
    if (rc.consumerWithdrawal !== true) return {};
    if (input.resolutionType !== 'refund' || input.lowersAmountDue) return { consumerWithdrawal: true };
    const order = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    return {
      consumerWithdrawal: true,
      refundMethodDiffers: refundMethodDiffers(consentStateOf(rc), input.refundPaymentMethodId ?? undefined, order?.paymentMethodId ?? null),
    };
  }

  private emitSettled(rc: ReturnCase, refund: Refund | null, total: number, paidOutAmount?: number): void {
    const payload: ReturnRefundSettledEventV1 = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      returnCaseId: rc.id,
      // `specs/215-product-reviews/` §1b — additive; `null` for a case without a platform order.
      orderId: rc.orderId ?? null,
      refundId: refund?.id ?? null,
      resolutionType: rc.resolutionType ?? null,
      amount: total,
      ...(paidOutAmount === undefined ? {} : { paidOutAmount }),
      currency: rc.currency,
      settlementState: refund?.settlementState ?? null,
    };
    this.deps.events.emit(RETURN_REFUND_SETTLED_EVENT, payload);
  }
}

/** Issue #3765 — the first other return of the order that was settled on the statement that its money did arrive. */
async function statedReceivedBy(em: EntityManager, rc: ReturnCase, history: OrderCases): Promise<{ id: string; reference: string } | null> {
  const others = new Map(history.cases.filter((c) => c.id !== rc.id).map((c) => [c.id, c]));
  if (others.size === 0) return null;
  const refund = await em.findOne(
    Refund,
    { returnCaseId: { $in: [...others.keys()] }, paymentStatedReceived: true },
    { orderBy: { createdAt: 'asc', id: 'asc' } },
  );
  const by = refund && others.get(refund.returnCaseId);
  return by ? { id: by.id, reference: caseReference(by) } : null;
}

/** The two facts of a case the consent gate reads (issue #905). */
function consentStateOf(rc: ReturnCase): ConsentState {
  return {
    consumerWithdrawal: rc.consumerWithdrawal ?? null,
    alternativeConsentResolution: rc.alternativeConsentResolution ?? null,
  };
}

/**
 * The order of a case against one. A case without a platform order
 * (`specs/180-off-platform-complaints/` R5) takes its own branch before any order
 * path (research R-10), so reaching here with one is a defect, not a refusal.
 */
function orderIdOf(rc: ReturnCase): string {
  if (rc.orderId == null) throw new Error(`Return case ${rc.id} has no platform order.`);
  return rc.orderId;
}

/** The order line of a line of a case against an order (see {@link orderIdOf}). */
function orderItemIdOf(it: ReturnCaseItem): string {
  if (it.orderItemId == null) throw new Error(`Return line ${it.id} names no order line.`);
  return it.orderItemId;
}

/** 180 FR-B33 — money through the platform, or `settled_outside` on an order case. */
function unavailableOffPlatform(resolution: string): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM,
    resolution === 'settled_outside'
      ? 'Only a case without a platform order is settled outside the platform.'
      : 'A case without a platform order is settled by repair, replacement or outside the platform.',
    { resolution },
  );
}

/** Issue #2787 (PR 3) — a deduction declared where nothing is withheld, or where nothing can be. */
function deductionNotApplicable(returnCaseItemId: string): HttpError {
  return new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Nothing is withheld on this line, so it takes no deduction kind.', {
    code: 'deduction_not_applicable',
    returnCaseItemId,
  });
}

/**
 * Issue #2819 (owner's ruling, 2026-12-22) — a settlement with money that opts
 * out of the correction after a VAT invoice the platform issued: the invoice's
 * value goes down, so its correction is required (art. 106j(1) of the Polish
 * VAT Act). Refused before any money moves; the operator settles again with
 * the correction.
 */
export function correctiveInvoiceRequired(): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    'The order has a VAT invoice issued by the platform: a settlement that lowers its value must issue a corrective invoice, so createCorrectiveInvoice cannot be false.',
    { code: 'corrective_invoice_required' },
  );
}
