import { moneySum } from '@endora-commerce/contracts';
import type { CorrectionIncludedComplaint, CorrectiveInvoiceInput } from '@endora-commerce/contracts';
import { buildCorrectionInput, isoDay, type CorrectionInputLine } from '../services/correction-input.js';
import type { DeductionKind } from '@endora-commerce/contracts';
import { approvedAmount } from './refund-math.js';

/**
 * Issue #2787 — the corrections an order's first VAT invoice is followed by.
 *
 * That invoice documents the sale at full value, every line at its ordered
 * quantity (accountant's ruling of 2026-12-20): the tax point was the
 * delivery. Each money case settled before it is documented by a corrective
 * invoice issued straight after it, one per case, keyed by the case (D-91).
 *
 * **A line returned in full before the invoice (Q-B).** The return case that
 * completes it — the one whose settlement brings the line's returned quantity
 * to its ordered quantity, by `resolvedAt` then id — carries all the complaint
 * money of that line still waiting for its correction, so one correction
 * takes the line to zero, or to the fee withheld (damages are credited too,
 * PR 3). Such a complaint gets no
 * correction of its own for that line (`absorbed`); a complaint with lines
 * left gets its own for them. After a partial return the complaint keeps its
 * own price-reduction correction.
 *
 * **Q-4 (owner, 2026-12-20).** A waiting complaint on a line a final return
 * completed — the order invoiced before 0.117.0, net of that return, so the
 * line is not on the invoice — cannot be corrected by the platform: it is
 * named in `manualCorrection` and gets no document. A completer whose own
 * correction is already issued still carries it: the document is asked for
 * again under the same key, which answers the one issued.
 *
 * Pure and deterministic: the same cases, read in any order, give the same
 * plan. Documents come in the order of their owning refund (`createdAt`, id).
 */

/** One line of a case, as the settlement stored it. */
export interface PlanLine {
  orderItemId: string;
  productName: string;
  quantity: number;
  /** The approved amount, gross, two places. */
  approved: string;
  /** The order discount the returned line carries back (`returnedLineDiscount`). */
  discount: string;
  /** What the operator withheld on a return line (`withheldAmount`); `'0.00'` for a complaint. */
  withheld: string;
  /** Issue #2787 (PR 3) — what `withheld` is; absent: a fee (a line settled before 0.117.0). */
  deductionKind?: DeductionKind;
  /** The operator's reason for it; absent or `null` on a legacy line. */
  deductionReason?: string | null;
}

/** A money case of the order settled before its first VAT invoice. */
export interface PlanCase {
  id: string;
  kind: 'return' | 'complaint';
  orderId: string;
  currency: string;
  rmaNumber: string | null;
  /** When it was settled; `null` reads as its refund's `createdAt`. */
  resolvedAt: Date | null;
  refund: {
    id: string;
    amount: string;
    createdAt: Date;
    /** Its correction still waits (`awaiting_invoice`, `failed`, or a legacy outcome the caller reads as waiting). */
    pending: boolean;
    /**
     * Its correction will never be issued: a return the order's VAT invoice
     * was issued net of before 0.117.0 (Q-4). A waiting complaint on a line it
     * completed is for a manual correction. Absent: `false`.
     */
    final?: boolean;
  };
  lines: readonly PlanLine[];
  deliveryRefund: string;
  surchargeRefund: string;
}

/** A refund a document accounts for, besides its owner's. */
export interface PlanCarried {
  caseId: string;
  refundId: string;
}

/** One corrective invoice: owned by a case, keyed by it. */
export interface PlanDocument {
  caseId: string;
  refundId: string;
  /** Whether it is still to be issued: its own refund, or one it carries, waits. */
  pending: boolean;
  /** The complaints whose money this document folds in (Q-B). */
  carries: PlanCarried[];
  input: CorrectiveInvoiceInput;
}

/** A complaint whose money, on some of its lines, other documents carry. */
export interface PlanAbsorbed {
  caseId: string;
  refundId: string;
  /** The return cases whose documents carry it, in document order. */
  carriedBy: string[];
  /** Whether it keeps a document of its own for its other lines. */
  ownDocument: boolean;
}

export interface PreInvoicePlan {
  documents: PlanDocument[];
  absorbed: PlanAbsorbed[];
  /** Complaints the platform cannot correct (Q-4): for a manual correction. */
  manualCorrection: string[];
}

const byTime = (at: (c: PlanCase) => Date) => (a: PlanCase, b: PlanCase) =>
  at(a).getTime() - at(b).getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const settledAt = (c: PlanCase): Date => c.resolvedAt ?? c.refund.createdAt;

export function planPreInvoiceCorrections(input: {
  cases: readonly PlanCase[];
  /** The ordered quantity of each order line. */
  orderedQuantities: ReadonlyMap<string, number>;
  /** The shop's `returns.time_zone`, for the days the lines name. */
  timeZone: string;
}): PreInvoicePlan {
  const bySettlement = [...input.cases].sort(byTime(settledAt));

  // The return case that completes each line, if one does.
  const completedBy = new Map<string, PlanCase>();
  const returned = new Map<string, number>();
  for (const c of bySettlement.filter((k) => k.kind === 'return')) {
    for (const l of c.lines) {
      const total = (returned.get(l.orderItemId) ?? 0) + l.quantity;
      returned.set(l.orderItemId, total);
      const ordered = input.orderedQuantities.get(l.orderItemId);
      if (ordered !== undefined && total >= ordered && !completedBy.has(l.orderItemId)) completedBy.set(l.orderItemId, c);
    }
  }

  // Waiting complaints on a completed line: folded into a waiting completer,
  // for the accountant when the completer is final (Q-4).
  const manualCorrection: string[] = [];
  const foldInto = new Map<string, Map<string, PlanCase[]>>(); // completer → order item → complaints
  const absorbedLines = new Map<string, Set<string>>(); // complaint → its order items carried elsewhere
  for (const c of bySettlement.filter((k) => k.kind === 'complaint' && k.refund.pending)) {
    const onCompleted = c.lines.filter((l) => completedBy.has(l.orderItemId));
    if (onCompleted.some((l) => completedBy.get(l.orderItemId)!.refund.final === true)) {
      manualCorrection.push(c.id);
      continue;
    }
    for (const l of onCompleted) {
      const completer = completedBy.get(l.orderItemId)!;
      const lines = foldInto.get(completer.id) ?? new Map<string, PlanCase[]>();
      const complaints = lines.get(l.orderItemId) ?? [];
      if (!complaints.includes(c)) complaints.push(c);
      lines.set(l.orderItemId, complaints);
      foldInto.set(completer.id, lines);
      absorbedLines.set(c.id, (absorbedLines.get(c.id) ?? new Set()).add(l.orderItemId));
    }
  }

  const manual = new Set(manualCorrection);
  const documents: PlanDocument[] = [];
  for (const c of [...input.cases].sort(byTime((k) => k.refund.createdAt))) {
    if (manual.has(c.id)) continue;
    if (c.kind === 'complaint') {
      const carriedElsewhere = absorbedLines.get(c.id) ?? new Set<string>();
      const lines = c.lines.filter((l) => !carriedElsewhere.has(l.orderItemId));
      // Every line carried elsewhere: nothing of its own. A complaint with no
      // line at all still gets its (empty) document, which its caller refuses
      // and records, rather than leaving it waiting unseen (review of #2806).
      if (lines.length === 0 && c.lines.length > 0) continue;
      documents.push({
        caseId: c.id,
        refundId: c.refund.id,
        pending: c.refund.pending,
        carries: [],
        input: build(c, lines.map((l) => ({ ...lineOf(l), amount: Number(approvedAmount(l.approved)) })), input.timeZone),
      });
      continue;
    }
    const folded = foldInto.get(c.id) ?? new Map<string, PlanCase[]>();
    const used = new Set<string>();
    const lines: CorrectionInputLine[] = [];
    // A line named twice in the case: the complaint money goes on its last naming.
    const lastNaming = new Map(c.lines.map((l, i) => [l.orderItemId, i] as const));
    c.lines.forEach((l, i) => {
      const complaints = lastNaming.get(l.orderItemId) === i ? (folded.get(l.orderItemId) ?? []) : [];
      const complaintMoney = moneySum([
        '0',
        ...complaints.flatMap((k) => k.lines.filter((kl) => kl.orderItemId === l.orderItemId).map((kl) => approvedAmount(kl.approved))),
      ]);
      for (const k of complaints) used.add(k.id);
      // What was withheld is credited or named by the builder (`returnLineCredit`).
      lines.push({
        ...lineOf(l),
        amount: Number(moneySum([approvedAmount(l.approved), complaintMoney])),
        ...(complaints.length > 0 ? { includedComplaints: complaints.map((k) => included(k, input.timeZone)) } : {}),
      });
    });
    const carried = bySettlement.filter((k) => used.has(k.id));
    documents.push({
      caseId: c.id,
      refundId: c.refund.id,
      pending: c.refund.pending || carried.some((k) => k.refund.pending),
      carries: carried.map((k) => ({ caseId: k.id, refundId: k.refund.id })),
      input: build(c, lines, input.timeZone),
    });
  }

  const absorbed: PlanAbsorbed[] = bySettlement
    .filter((c) => absorbedLines.has(c.id))
    .map((c) => ({
      caseId: c.id,
      refundId: c.refund.id,
      carriedBy: documents.filter((d) => d.carries.some((k) => k.caseId === c.id)).map((d) => d.caseId),
      ownDocument: documents.some((d) => d.caseId === c.id),
    }));

  return { documents, absorbed, manualCorrection };
}

function lineOf(l: PlanLine): Omit<CorrectionInputLine, 'amount'> {
  return {
    orderItemId: l.orderItemId,
    productName: l.productName,
    quantity: l.quantity,
    discount: l.discount,
    withheld: l.withheld,
    ...(l.deductionKind ? { deductionKind: l.deductionKind } : {}),
    ...(l.deductionReason ? { deductionReason: l.deductionReason } : {}),
  };
}

function included(c: PlanCase, timeZone: string): CorrectionIncludedComplaint {
  return { ...(c.rmaNumber ? { caseReference: c.rmaNumber } : {}), agreedOn: isoDay(settledAt(c), timeZone) };
}

function build(c: PlanCase, lines: CorrectionInputLine[], timeZone: string): CorrectiveInvoiceInput {
  const goods = lines.map((l) => String(l.amount));
  const charges = c.kind === 'return' ? [c.deliveryRefund, c.surchargeRefund] : [];
  return buildCorrectionInput({
    rc: { id: c.id, kind: c.kind, orderId: c.orderId, currency: c.currency, rmaNumber: c.rmaNumber },
    lines,
    total: Number(moneySum(['0', ...goods, ...charges])),
    deliveryRefund: c.kind === 'return' ? c.deliveryRefund : '0.00',
    surchargeRefund: c.kind === 'return' ? c.surchargeRefund : '0.00',
    agreedAt: settledAt(c),
    timeZone,
  });
}
