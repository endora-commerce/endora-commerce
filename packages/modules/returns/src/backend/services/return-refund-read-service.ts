import type { EntityManager } from '@mikro-orm/postgresql';
import {
  compareDecimals,
  moneySum,
  type OrderPriceReduction,
  type OrderRefundedCharges,
  type OrderReturnRefund,
  type OrderReturnedQuantity,
  type ReturnRefundReadPort,
} from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { Refund } from '../entities/refund.entity.js';
import { settledReturnLine } from '../domain/refund-math.js';
import { MONEY_RESOLUTIONS, entersKeptState } from '../domain/kept-state.js';
import { complaintMoney, isOrderCaseItem, loadOrderCases } from './default-refund-service.js';

/**
 * A correction that waits for the order's first VAT invoice, whichever the
 * case's kind (issues #2754, #2787): `awaiting_invoice`. A complaint's
 * `not_due`, which 0.115.0 recorded for the same complaint, is read the same.
 */
const AWAITING: ReadonlyArray<Refund['correctiveInvoiceOutcome']> = ['awaiting_invoice'];

/**
 * Issue #2787 (Q-6) — outcomes recorded before 0.117.0 that wait too while the
 * order has no VAT invoice: a return's `not_due` (0.116.0 netted it out of the
 * invoice instead) and an opt-out (`not_requested`) of either kind. Nothing
 * waives the correction of a return after delivery, so they are corrected
 * after the first invoice; once the order has one, they are final.
 */
const AWAITING_BEFORE_INVOICE: ReadonlyArray<Refund['correctiveInvoiceOutcome']> = ['not_due', 'not_requested'];

/**
 * `returnRefundReadPort` — what the order's settled return cases refunded
 * (issue #428), and what of the order came back with them (issue #435). Every
 * money-moving settlement writes one `Refund` row, so the first is a read of
 * those rows over the order's cases, in the caller's tenant scope (`ReturnCase`
 * is organisation-scoped). The reader decides which of them `payments` already
 * reports.
 */
export class ReturnRefundReadService implements ReturnRefundReadPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /**
     * Whether the order still waits for its first VAT invoice (issue #2787),
     * asked only when a legacy outcome needs it. Absent: never.
     */
    private readonly awaitingFirstInvoice?: (orderId: string) => Promise<boolean>,
  ) {}

  /** The org-scoped load of the order's cases is the scope: refunds are read only for those cases. */
  async listForOrder(orderId: string): Promise<OrderReturnRefund[]> {
    const em = this.emFactory();
    const cases = await em.find(ReturnCase, { orderId });
    if (cases.length === 0) return [];
    const refunds = await em.find(
      Refund,
      { returnCaseId: { $in: cases.map((c) => c.id) } },
      { orderBy: { createdAt: 'asc', id: 'asc' } },
    );
    // Issues #2754, #2787 — a refund whose correction waits for the order's
    // first VAT invoice: that invoice is issued at full value and the correction
    // after it accounts for the money, so the invoice does not net it out.
    const complaints = new Set(cases.filter((c) => c.kind === 'complaint').map((c) => c.id));
    // Issue #2787 — a refused parcel's goods stay off the first VAT invoice and
    // nothing corrects them: its `not_due` is final, never a legacy outcome.
    const refused = new Set(cases.filter((c) => c.deliveryRefused === true).map((c) => c.id));
    let beforeInvoice: boolean | undefined;
    const waits = async (refund: Refund): Promise<boolean> => {
      const outcome = refund.correctiveInvoiceOutcome;
      if (AWAITING.includes(outcome)) return true;
      if (refused.has(refund.returnCaseId)) return false;
      if (outcome === 'not_due' && complaints.has(refund.returnCaseId)) return true;
      if (!AWAITING_BEFORE_INVOICE.includes(outcome) || !this.awaitingFirstInvoice) return false;
      beforeInvoice ??= await this.awaitingFirstInvoice(orderId);
      return beforeInvoice;
    };
    // Issue #2787 (PR 3, Q-2) — the damages each refund withheld: money the
    // buyer paid that no refund returns and no VAT document accounts for (a
    // debit note documents it), so an invoice reconciling what was paid
    // subtracts it. Read only for returns, whose lines carry a kind.
    const returns = cases.filter((c) => c.kind === 'return').map((c) => c.id);
    const damagesByCase = new Map<string, string>();
    if (returns.length > 0) {
      for (const item of await em.find(ReturnCaseItem, { returnCaseId: { $in: returns } })) {
        if (item.deductionKind !== 'damages' || item.deductionAmount == null) continue;
        damagesByCase.set(item.returnCaseId, moneySum([damagesByCase.get(item.returnCaseId) ?? '0', item.deductionAmount]));
      }
    }
    const out: OrderReturnRefund[] = [];
    for (const refund of refunds) {
      const damages = damagesByCase.get(refund.returnCaseId);
      out.push({
        resolutionType: refund.resolutionType,
        amount: refund.amount,
        settlementState: refund.settlementState,
        ...(refund.amountDueLowered != null ? { amountDueLowered: refund.amountDueLowered } : {}),
        ...(refund.creditDebtLowered != null ? { creditDebtLowered: refund.creditDebtLowered } : {}),
        ...(refund.payoutDue ? { payout: refund.paidOutAt ? ('paid_out' as const) : ('due' as const) } : {}),
        ...((await waits(refund)) ? { awaitingCorrection: true } : {}),
        ...(damages && compareDecimals(damages, 0) > 0 ? { damages } : {}),
      });
    }
    return out;
  }

  /**
   * The quantity of each order line given back for money (product-owner ruling
   * of 2026-11-07): the lines of the order's `return`-kind cases settled with a
   * refund or a credit, whether or not the money has been paid out yet — the
   * money side is the reader's, through {@link listForOrder}. A case's
   * `resolutionType` is written only by the settlement, so a case without one
   * has not been settled. A replacement and a repair send goods back to the
   * buyer, and a complaint is not a withdrawal from the sale, so none counts.
   * It is the kept state the default refund is computed on (`kept-state.ts`,
   * issues #874 and #875), so the invoice and the refunds count the same cases.
   *
   * Issue #2787 — what cases marked *Parcel refused — never delivered* gave
   * back is a row of its own per line, flagged `deliveryRefused`, after the
   * line's row of delivered goods: a VAT invoice leaves only those goods off.
   */
  async listReturnedQuantities(orderId: string): Promise<OrderReturnedQuantity[]> {
    const em = this.emFactory();
    const cases = (
      await em.find(ReturnCase, { orderId, kind: 'return', resolutionType: { $in: [...MONEY_RESOLUTIONS] } })
    ).filter(entersKeptState);
    if (cases.length === 0) return [];
    const refused = new Set(cases.filter((c) => c.deliveryRefused === true).map((c) => c.id));
    const items = await em.find(
      ReturnCaseItem,
      { returnCaseId: { $in: cases.map((c) => c.id) } },
      { orderBy: { orderItemId: 'asc', id: 'asc' } },
    );
    const byLine = new Map<
      string,
      { orderItemId: string; deliveryRefused: boolean; quantity: number; discounts: string[]; refunds: string[]; retained: string[] }
    >();
    for (const item of items.filter(isOrderCaseItem)) {
      const deliveryRefused = refused.has(item.returnCaseId);
      const key = `${item.orderItemId}|${deliveryRefused ? 1 : 0}`;
      const line = byLine.get(key) ?? { orderItemId: item.orderItemId, deliveryRefused, quantity: 0, discounts: [], refunds: [], retained: [] };
      line.quantity += item.quantity;
      // The discount the settled refund carried — the figure the settlement
      // hands a correction for the invoice's discount line (product-owner
      // ruling Q3 of 2026-11-07) — and what it withheld of the goods (issue
      // #854), from what the case line recorded.
      const settled = settledReturnLine(item);
      line.discounts.push(settled.discount);
      line.refunds.push(item.defaultRefundAmount);
      // Issue #2787 (PR 3) — only a fee stays in the goods' value; damages
      // are outside VAT, documented on a debit note. A line settled before
      // 0.117.0 has no kind: a fee.
      if (item.deductionKind !== 'damages') line.retained.push(settled.retained);
      byLine.set(key, line);
    }
    return [...byLine.values()]
      .filter((line) => line.quantity > 0)
      .sort((a, b) =>
        a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : Number(a.deliveryRefused) - Number(b.deliveryRefused),
      )
      .map((line) => ({
        orderItemId: line.orderItemId,
        quantity: line.quantity,
        discount: moneySum(line.discounts),
        refund: moneySum(line.refunds),
        retained: moneySum(line.retained),
        ...(line.deliveryRefused ? { deliveryRefused: true as const } : {}),
      }));
  }

  /**
   * What the order's settled `return` cases refunded of its delivery cost and
   * of its payment surcharge (issue #876): their approved amounts, over the same
   * cases as {@link listReturnedQuantities} — so an invoice issued afterwards
   * charges only what is left of each. Only the case that completes a
   * consumer's withdrawal refunds either.
   *
   * Issue #2787 — the part refunded by cases marked *Parcel refused — never
   * delivered* is reported again as `deliveryRefused`, when one counts: a VAT
   * invoice leaves only that part off its charges.
   */
  async listRefundedCharges(orderId: string): Promise<OrderRefundedCharges> {
    const em = this.emFactory();
    const cases = (
      await em.find(ReturnCase, { orderId, kind: 'return', resolutionType: { $in: [...MONEY_RESOLUTIONS] } })
    ).filter(entersKeptState);
    const refused = cases.filter((c) => c.deliveryRefused === true);
    return {
      delivery: moneySum(cases.map((c) => c.approvedDeliveryRefund)),
      surcharge: moneySum(cases.map((c) => c.approvedSurchargeRefund)),
      ...(refused.length > 0
        ? {
            deliveryRefused: {
              delivery: moneySum(refused.map((c) => c.approvedDeliveryRefund)),
              surcharge: moneySum(refused.map((c) => c.approvedSurchargeRefund)),
            },
          }
        : {}),
    };
  }

  /**
   * The complaint money of each order line (issue #1364): per line, the
   * approved amounts of the order's complaints settled with a refund or a
   * credit, whether or not the money has been paid out yet — the set and the
   * amounts the default refund counts against the line ({@link complaintMoney}),
   * so an invoice issued afterwards takes off exactly what the refunds were
   * bounded by. A line with nothing is left out; lines in order item order.
   */
  async listPriceReductions(orderId: string): Promise<OrderPriceReduction[]> {
    const history = await loadOrderCases(this.emFactory(), orderId);
    const byLine = new Map<string, string[]>();
    for (const c of complaintMoney(history)) byLine.set(c.orderItemId, [...(byLine.get(c.orderItemId) ?? []), c.amount]);
    return [...byLine]
      .map(([orderItemId, amounts]) => ({ orderItemId, gross: moneySum(amounts) }))
      .filter((line) => compareDecimals(line.gross, 0) > 0)
      .sort((a, b) => (a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0));
  }
}
