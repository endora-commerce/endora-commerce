import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  RETURN_REFUND_SETTLED_EVENT,
  compareDecimals,
  isUuidShape,
  returnCaseOrderLockKey,
  roundHalfUp,
} from '@endora-commerce/contracts';
import type {
  CorrectiveInvoiceBasis,
  CorrectiveInvoiceInput,
  CorrectiveInvoicePort,
  CreditTopupPort,
  DebitNoteOutcome,
  DebitNotePort,
  DeductionKind,
  OrderReturnContext,
  OrderReturnContextPort,
  PaymentRefundPort,
  ReturnRefundSettledEventV1,
  SettlementPrefill,
  SettlementRequest,
  SettlementResult,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { Refund } from '../entities/refund.entity.js';
import { RETURN_STATUS_RESOLVED } from '../domain/return-status-graph.js';
import { approvedAmount, returnedLineDiscount, settlementApproved, sumApproved } from '../domain/refund-math.js';
import { buildCorrectionInput, isoDay } from './correction-input.js';
import { debitNoteInputOf } from './return-debit-note-service.js';
import { allowedDeductionKinds, withheldAmount } from '../domain/deduction-split.js';
import { withheldOnRefusedParcel } from './return-delivery-refused-service.js';
import { isLineReturnable } from './return-eligibility.js';
import { chargeApproved, isWithinWithdrawalWindow, type ChargeRefund } from '../domain/charge-refunds.js';
import { withdrawalPeriodAnchor } from '../domain/withdrawal-period.js';
import { caseCharges, caseDefaults, loadOrderCases, type OrderCases } from './default-refund-service.js';
import {
  consentRequiredFor,
  defaultResolution,
  refundMethodDiffers,
  resolutionNeedsConsent,
  type ConsentState,
} from '../domain/consumer-withdrawal.js';
import type { PreparedReturnTransition, ReturnTransitionService } from './return-transition-service.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import type { VatInvoiceIssuer } from './order-invoiced.js';

/** How long a settlement waits for another settlement of the same order. */
const SETTLEMENT_LOCK_TIMEOUT = '15s';
/** PostgreSQL's `lock_not_available`, raised when `lock_timeout` elapses. */
const LOCK_NOT_AVAILABLE = '55P03';

export interface ReturnSettlementServiceDeps {
  emFactory: () => EntityManager;
  events: EventBus;
  transitions: ReturnTransitionService;
  graphService: ReturnStatusGraphService;
  paymentRefund: PaymentRefundPort;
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
  /**
   * Whether the order's Organization is personal (B2C), through
   * `organizations`' port (issue #876): a consumer's withdrawal that completes
   * the order refunds the delivery and the payment surcharge. Absent: no
   * Organization is, and no case refunds a charge.
   */
  isPersonalOrganization?: (organizationId: string | null, placedAt?: Date) => Promise<boolean>;
  /**
   * `returns.time_zone` for a sales channel (issue #905): the zone the
   * withdrawal window that decides the charges' default counts calendar days
   * in, as `ReturnCaseService` counts the free-return window.
   */
  resolveTimeZone: (salesChannelId: string) => Promise<string>;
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
  /** Whether the line was returnable when bought — a non-returnable complaint line's 0 is an amount. */
  returnable: boolean;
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
    return {
      currency: rc.currency,
      ...this.#prefillCharges(rc, charges),
      resolutionOptions: ['refund', 'credit', 'replacement', 'repair'],
      // Issue #905 (design D1) — a consumer withdrawal settles as a refund to
      // the order's own method; the other resolutions wait for consent.
      defaultResolution: defaultResolution(),
      consentRequiredFor: consentRequiredFor(consentStateOf(rc)),
      defaultRefundPaymentMethodId: order?.paymentMethodId ?? null,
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
        return {
          returnCaseItemId: it.id,
          productName: it.productName,
          quantity: it.quantity,
          // The most the operator may approve.
          defaultRefundAmount: Number(d.effective),
          approvedRefundAmount: Number('approved' in mapped ? mapped.approved : d.effective),
          ...kinds,
        };
      }),
    };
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
      current: items.map((it) => ({ orderItemId: orderItemIdOf(it), quantity: it.quantity })),
      isPersonal: (await this.deps.isPersonalOrganization?.(context.organizationId, context.placedAt)) ?? false,
      withinWindow: isWithinWithdrawalWindow({
        freeReturnEligible: rc.freeReturnEligible,
        submittedAt: rc.submittedAt,
        completingAt: withdrawalPeriodAnchor(context),
        timeZone: await this.deps.resolveTimeZone(context.salesChannelId),
      }),
    });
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
      current: items.map((it) => ({ orderItemId: orderItemIdOf(it), quantity: it.quantity })),
    });
    const returnable = new Map(context.lines.map((l) => [l.orderItemId, isLineReturnable(l.returnableAtPurchase)]));
    return new Map(
      items.map((it, i) => {
        const c = computed[i]!;
        return [
          it.id,
          { refund: c.refund, discount: c.discount, effective: c.effective, returnable: returnable.get(orderItemIdOf(it)) ?? true },
        ] as const;
      }),
    );
  }

  /** What `requested` settles at on line `it`, against its recomputed default ({@link settlementApproved}). */
  #approved(rc: ReturnCase, it: ReturnCaseItem, d: LineDefault, requested: string | number) {
    return settlementApproved({
      requested,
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
   * the same ones. The lock is the one case creation takes, keyed by the order,
   * held on a connection of its own for the whole settlement: the ports keep
   * their own units of work, so the ordering law below is unchanged. A
   * settlement that waits longer than {@link SETTLEMENT_LOCK_TIMEOUT} for it is
   * refused as retryable, with nothing written, rather than holding a
   * connection the one it waits for may need.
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
    const connection = em.getConnection();
    return connection.transactional(async (lock) => {
      await connection.execute(`select set_config('lock_timeout', ?, true)`, [SETTLEMENT_LOCK_TIMEOUT], 'all', lock);
      try {
        await connection.execute(
          'select pg_advisory_xact_lock(hashtext(?))',
          [returnCaseOrderLockKey(orderIdOf(rc))],
          'all',
          lock,
        );
      } catch (err) {
        if ((err as { code?: string }).code !== LOCK_NOT_AVAILABLE) throw err;
        throw new HttpError(
          409,
          ERROR_CODES.RETURN_SETTLEMENT_IN_PROGRESS,
          'Another return of this order is being settled. Try again in a moment.',
          { orderId: rc.orderId },
        );
      }
      return this.#settle(id, adminUserId, input);
    });
  }

  async #settle(id: string, adminUserId: string, input: SettlementRequest): Promise<SettlementResult> {
    // Read again under the lock: a settlement that waited sees what the one it
    // waited for wrote — the case it may have resolved, the correction it issued.
    const em = this.deps.emFactory();
    if (!isUuidShape(id)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
    const rc = await em.findOne(ReturnCase, { id });
    if (!rc) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');

    // The default is recomputed from the order (issue #875), so an order that
    // cannot be read refuses the settlement, before any effect and with nothing
    // written — as case creation does. A switched-off `orders` throws its own
    // `ModuleDisabledError` (503), which is never caught here.
    const context = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    if (!context) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');

    // Fail fast if the case cannot reach `resolved` before mutating anything.
    const graph = await this.deps.graphService.loadGraph();
    if (!graph.canTransition(rc.statusCode, RETURN_STATUS_RESOLVED)) {
      throw new HttpError(
        409,
        ERROR_CODES.INVALID_TRANSITION,
        `Cannot settle a case in status "${rc.statusCode}".`,
      );
    }
    if (input.resolutionType === 'refund' && !input.refundPaymentMethodId) {
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A refund payment method is required.', {
        code: 'payment_method_required',
      });
    }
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
    const withdrawalAudit = await this.#withdrawalAudit(rc, input);

    // Step 1 — validate. The approved amounts are computed into a map and
    // **not** assigned: an assignment on a managed entity is a write the next
    // flush carries, and under the ordering law nothing is written until step 4.
    const items = await em.find(ReturnCaseItem, { returnCaseId: id });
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
        returnable: true,
      };
    // What this settlement refunds, over **every** line of the case: a line the
    // request leaves out settles at its stored approved amount, and the
    // correction below credits it at that amount, so the refund and the
    // correction come from one set of lines (review of PR #423, B1). An amount
    // equal to a default is the default approved, and settles at the
    // recomputed one; a lower one is kept as typed; anything else is refused.
    const approvedByItemId = new Map<string, number>();
    for (const it of items) {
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
    const deductions = this.#deductions(rc, items, input.resolutionType, declaredByItemId, (it) =>
      withheldAmount(defaultOf(it).effective, approvedOf(it)),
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
    const deliveryRefund = chargeOutcome('delivery', input.deliveryRefundAmount, charges.delivery);
    const surchargeRefund = chargeOutcome('surcharge', input.surchargeRefundAmount, charges.surcharge);
    // What the money moves: the goods, plus the charges (issue #876) — so on a
    // consumer's completing withdrawal it is more than the sum of the lines.
    const total = sumApproved([...items.map(approvedOf), deliveryRefund, surchargeRefund]);
    // Which charges were refunded, by kind — never how much (#470, D-288: the
    // audit log is read without the Organization's reach).
    const refundedCharges = (
      [
        ['delivery', deliveryRefund],
        ['surcharge', surchargeRefund],
      ] as const
    )
      .filter(([, approved]) => compareDecimals(approved, 0) > 0)
      .map(([kind]) => kind);
    const chargesAudited = refundedCharges.length > 0 ? { refundedCharges } : {};
    // What the audit entry records of the recompute: which line's default
    // moved, and which line the ceiling bound — by id, never by amount (#470).
    const recomputedDefaultItemIds = items
      .filter((it) => compareDecimals(defaultOf(it).refund, it.defaultRefundAmount) !== 0)
      .map((it) => it.id);
    const ceilingBoundItemIds = items
      .filter((it) => compareDecimals(defaultOf(it).effective, defaultOf(it).refund) < 0)
      .map((it) => it.id);

    const movesMoney = input.resolutionType === 'refund' || input.resolutionType === 'credit';

    // The correction this settlement will ask for, built once and validated
    // **before** any money moves (issue #417, review of PR #423): a correction
    // that cannot be made must never follow a refund that was.
    // A case settled before the order's first VAT invoice has its correction
    // whatever the caller asked (issues #2754, #2787): it is mandatory. After a
    // VAT invoice the platform issued it is mandatory too, and an opt-out is
    // refused rather than ignored (issue #2819): the caller asked for something
    // the law does not allow, and must know it was not done.
    const rule = movesMoney ? await this.#correctionRule(rc) : null;
    if (rule?.correctiveInvoiceBasis === 'platform_invoice' && input.createCorrectiveInvoice === false) {
      throw correctiveInvoiceRequired();
    }
    const wantsCorrection =
      movesMoney && ((input.createCorrectiveInvoice ?? true) || rule?.correctiveInvoiceRequired === true);
    // The settlement's moment: the case is resolved at it, and a complaint's
    // price reduction is agreed at it (issue #2754), which its correction names.
    const resolvedAt = new Date();
    const timeZone = await this.deps.resolveTimeZone(rc.salesChannelId);
    // One builder for every correction a case asks for (issue #2754): this
    // settlement's, and the one issued straight after the order's first VAT
    // invoice for a complaint settled before it.
    const correctionInput: CorrectiveInvoiceInput = buildCorrectionInput({
      rc: {
        id: rc.id,
        kind: rc.kind,
        orderId: orderIdOf(rc),
        currency: rc.currency,
        rmaNumber: rc.rmaNumber ?? null,
        deliveryRefused: rc.deliveryRefused === true,
      },
      // The approved amount for this settlement, which is not on the row yet:
      // the rows are written in step 4. A returned line carries back its
      // whole recomputed default discount, whatever was approved (issue
      // #1365): the figure the read port reports for the line once stored as
      // `defaultDiscountAmount` below.
      lines: items.map((it) => ({
        orderItemId: orderItemIdOf(it),
        productName: it.productName,
        quantity: it.quantity,
        amount: approvedOf(it),
        discount: returnedLineDiscount(defaultOf(it).discount),
        // Issue #2787 — what the operator withheld below the effective default
        // (the ceiling's cut is not withheld), and what it is: a fee named on
        // a return line, or damages credited on it (PR 3).
        withheld: deductions.get(it.id)?.amount ?? '0.00',
        ...(deductions.has(it.id) ? { deductionKind: deductions.get(it.id)!.kind, deductionReason: deductions.get(it.id)!.reason } : {}),
      })),
      total,
      deliveryRefund,
      surchargeRefund,
      agreedAt: resolvedAt,
      timeZone,
    });
    // Issue #2787 (PR 3) — the debit note the damages are documented by,
    // validated before any money moves as the correction is: damages are
    // never withheld without their note. With `invoices` off the settlement
    // stands and the note is recorded `unavailable`, for an operator to issue.
    // A retry after a failed commit finds the note that attempt issued: other
    // damages — or none at all — are refused here, `DEBIT_NOTE_AMOUNT_CHANGED`,
    // before the refund and the correction (issue #2903). With `invoices` off
    // nothing can be asked, and a settlement withholding no damages settles.
    const debitNoteInput = debitNoteInputOf(
      rc,
      items
        .filter((it) => deductions.has(it.id))
        .map((it) => ({ orderItemId: orderItemIdOf(it), productName: it.productName, ...deductions.get(it.id)! })),
      isoDay(resolvedAt, timeZone),
    );
    const debitNote = debitNoteInput && this.deps.debitNoteAvailable?.() === true ? this.deps.debitNote : undefined;
    if (debitNoteInput && debitNote) await debitNote.validateForReturn(debitNoteInput);
    else if (!debitNoteInput && rc.orderId != null && this.deps.debitNote && this.deps.debitNoteAvailable?.() === true) {
      await this.deps.debitNote.validateNoNoteForReturn(rc.id);
    }
    // Asked after the note, whose refusal says more when both documents of a
    // failed attempt disagree: the correction this settlement will issue. A
    // retry finds the one that attempt issued: other amounts — or no correction
    // at all, as for a replacement — are refused here with
    // `INVOICE_CORRECTION_AMOUNT_CHANGED` (issue #2903). `debitNoteAvailable`
    // is whether `invoices` is present; while it is off, a settlement that
    // asks for no correction asks nothing.
    if (wantsCorrection) await this.deps.correctiveInvoice.validateCorrection(correctionInput);
    else if (this.deps.debitNoteAvailable?.() === true) await this.deps.correctiveInvoice.validateNoCorrection(rc.id);

    // Step 2 — every external effect, money first, then the document. A refusal
    // from any of them propagates with the case still in `received` and nothing
    // written, which is what makes the settlement retryable.
    let gatewayOutcome: Awaited<ReturnType<PaymentRefundPort['refund']>> | null = null;
    let creditApplied: boolean | null = null;
    let correction: Awaited<ReturnType<CorrectiveInvoicePort['createCorrection']>> | null = null;

    if (movesMoney) {
      if (input.resolutionType === 'refund') {
        gatewayOutcome = await this.deps.paymentRefund.refund({
          orderId: orderIdOf(rc),
          amount: total,
          currency: rc.currency,
          ...(input.refundPaymentMethodId ? { paymentMethodId: input.refundPaymentMethodId } : {}),
          idempotencyKey: rc.id,
        });
        if (gatewayOutcome.state === 'failed') {
          // The gateway's own words travel as `failureReason`, never as the
          // sentence: they are in whatever language the provider writes
          // (issue #625).
          throw new HttpError(502, ERROR_CODES.RETURN_REFUND_GATEWAY_FAILED, 'Payment gateway rejected the refund.', {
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
          ? await this.deps.creditTopup.creditFromReturn({
              organizationId: creditOrganizationId,
              amount: total,
              currency: rc.currency,
              returnCaseId: rc.id,
            })
          : { applied: false };
        creditApplied = credit.applied;
      }

      if (wantsCorrection) correction = await this.deps.correctiveInvoice.createCorrection(correctionInput);
    }

    // Issue #2787 (PR 3) — the note, after the money and the correction it
    // refers to. Money has moved by now, so a refusal leaves the settlement
    // standing and the note `failed`, for an operator to issue again; the note
    // is keyed by the case, so a retry never issues a second one.
    let debitNoteOutcome: { outcome: DebitNoteOutcome; id: string | null; number: string | null } | null = null;
    if (debitNoteInput) {
      if (!debitNote) {
        debitNoteOutcome = { outcome: 'unavailable', id: null, number: null };
      } else {
        try {
          const note = await debitNote.issueForReturn(debitNoteInput);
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
    const refundFields = movesMoney
      ? {
          returnCaseId: id,
          resolutionType: (input.resolutionType === 'refund' ? 'refund' : 'credit') as
            | 'refund'
            | 'credit',
          amount: approvedAmount(total),
          currency: rc.currency,
          paymentMethodId: input.refundPaymentMethodId ?? null,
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
    let refund: Refund | null = null;
    const transition = await this.deps.transitions.prepare(
      id,
      RETURN_STATUS_RESOLVED,
      { kind: 'admin', adminUserId, source: 'settlement' },
      {
        mutate: async (target, tx) => {
          target.resolutionType = input.resolutionType;
          target.refundPaymentMethodId = input.refundPaymentMethodId ?? null;
          target.totalRefundAmount = approvedAmount(total);
          // Issue #876 — the recomputed default and the approved amount of each charge.
          target.defaultDeliveryRefund = charges.delivery.default;
          target.approvedDeliveryRefund = deliveryRefund;
          target.defaultSurchargeRefund = charges.surcharge.default;
          target.approvedSurchargeRefund = surchargeRefund;
          target.resolvedAt = resolvedAt;
          if (debitNoteOutcome) {
            target.debitNoteOutcome = debitNoteOutcome.outcome;
            target.debitNoteId = debitNoteOutcome.id;
            target.debitNoteNumber = debitNoteOutcome.number;
          }

          for (const it of await tx.find(ReturnCaseItem, { returnCaseId: id })) {
            const approved = approvedByItemId.get(it.id);
            if (approved !== undefined) it.approvedRefundAmount = approvedAmount(approved);
            // Issue #2787 (PR 3) — what was withheld, as the operator declared it.
            const deduction = deductions.get(it.id);
            if (deduction) {
              it.deductionKind = deduction.kind;
              it.deductionAmount = deduction.amount;
              it.deductionReason = deduction.reason;
            }
            // The recomputed default of the goods, which the next case of the
            // order reads as `earlier` (issue #875).
            const original = byId.get(it.id);
            if (original) {
              const d = defaultOf(original);
              it.defaultRefundAmount = d.refund;
              it.defaultDiscountAmount = d.discount;
            }
          }

          if (refundFields) {
            refund = tx.create(Refund, refundFields);
            tx.persist(refund);
          }
        },
      },
    );
    await this.#commit(rc, transition, {
      resolutionType: input.resolutionType,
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
      ...(recomputedDefaultItemIds.length > 0 ? { recomputedDefaultItemIds } : {}),
      ...(ceilingBoundItemIds.length > 0 ? { ceilingBoundItemIds } : {}),
      ...chargesAudited,
      // Issue #2787 (PR 3) — the kind of each deduction, by line; never its
      // amount or the operator's reason (#470).
      ...(deductions.size > 0 ? { deductions: [...deductions].map(([itemId, d]) => ({ itemId, kind: d.kind })) } : {}),
      // The note's outcome and id, never its number.
      ...(debitNoteOutcome
        ? { debitNote: debitNoteOutcome.outcome, ...(debitNoteOutcome.id ? { debitNoteId: debitNoteOutcome.id } : {}) }
        : {}),
    });

    // Step 5 — after commit.
    this.emitSettled(rc, refund, total);
    return result;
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

  /**
   * Settle a case without a platform order (FR-B33, FR-B33a, R-19): repair or
   * replacement where the graph reaches `resolved`, or `settled_outside` — with a note
   * — from authorization until the case is closed. No refund row, no money port, no
   * correction; the settlement audit records `hasNote`, never the note.
   */
  async #settleOffPlatform(rc: ReturnCase, adminUserId: string, input: SettlementRequest): Promise<SettlementResult> {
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
      throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Say how the case was settled.', {
        code: 'resolution_note_required',
      });
    }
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
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Say what was withheld on this line.', {
          code: 'deduction_reason_required',
          returnCaseItemId: it.id,
        });
      }
      out.set(it.id, { kind, amount, reason: said.reason });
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
   * another payment method than the order's own. Not refused: a
   * cash-on-delivery order cannot be refunded by the same means.
   */
  async #withdrawalAudit(rc: ReturnCase, input: SettlementRequest): Promise<Record<string, unknown>> {
    if (rc.consumerWithdrawal !== true) return {};
    if (input.resolutionType !== 'refund') return { consumerWithdrawal: true };
    const order = await this.deps.orderContext.getReturnContext(orderIdOf(rc));
    return {
      consumerWithdrawal: true,
      refundMethodDiffers: refundMethodDiffers(consentStateOf(rc), input.refundPaymentMethodId, order?.paymentMethodId ?? null),
    };
  }

  private emitSettled(rc: ReturnCase, refund: Refund | null, total: number): void {
    const payload: ReturnRefundSettledEventV1 = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      returnCaseId: rc.id,
      // `specs/215-product-reviews/` §1b — additive; `null` for a case without a platform order.
      orderId: rc.orderId ?? null,
      refundId: refund?.id ?? null,
      resolutionType: rc.resolutionType ?? null,
      amount: total,
      currency: rc.currency,
      settlementState: refund?.settlementState ?? null,
    };
    this.deps.events.emit(RETURN_REFUND_SETTLED_EVENT, payload);
  }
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
