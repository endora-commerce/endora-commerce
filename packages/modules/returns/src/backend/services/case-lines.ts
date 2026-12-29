import type { EntityManager } from '@mikro-orm/postgresql';
import { amountGivenBack, amountLowered, compareDecimals, moneyDifference, moneySum, type ReturnCaseItemDto, type ReturnCaseSummary } from '@endora-commerce/contracts';
import { approvedAmount } from '../domain/refund-math.js';
import { resolveReturnStatusName } from '../domain/return-status-graph.js';
import { Refund } from '../entities/refund.entity.js';
import type { ReturnCase } from '../entities/return-case.entity.js';
import type { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { ReturnReason } from '../entities/return-reason.entity.js';
import { complaintsByLine, loadOrderCases } from './default-refund-service.js';

export interface CaseLinesSummary {
  productLabel: string;
  lineCount: number;
  /** The lines' approved refunds together: expected amounts until the case is settled. */
  approvedRefund: number;
  /** What the settlement lowered instead of giving it back; absent when it gave everything back. */
  refundLowered?: ReturnCaseSummary['refundLowered'];
}

/** Issue #905 — as the settlement stored it, never computed anew. */
export function refundLoweredOf(
  refund: Pick<Refund, 'amount' | 'amountDueLowered' | 'creditDebtLowered'> | null | undefined,
): Pick<CaseLinesSummary, 'refundLowered'> {
  if (!refund) return {};
  const stored = {
    amount: refund.amount,
    ...(refund.amountDueLowered != null ? { amountDueLowered: refund.amountDueLowered } : {}),
    ...(refund.creditDebtLowered != null ? { creditDebtLowered: refund.creditDebtLowered } : {}),
  };
  const amount = Number(amountLowered(stored));
  if (amount <= 0) return {};
  return {
    refundLowered: {
      amount,
      what: refund.amountDueLowered != null ? 'amount_due' : 'debt',
      givenBack: Number(amountGivenBack(stored)),
    },
  };
}

/**
 * What a case list shows of each case's lines (`specs/180-off-platform-complaints/`
 * D-3, research R-23): the first line's product name, the number of lines and their approved
 * refunds, read for a whole page in one statement, and what its refund lowered, in a second. The reader composes "+N more" in its own language.
 *
 * The statement is raw, so no tenant filter applies to it; it reads only the lines of
 * the cases the caller's own scoped read already answered.
 */
export async function caseLinesOf(
  em: EntityManager,
  caseIds: readonly string[],
): Promise<Map<string, CaseLinesSummary>> {
  const out = new Map<string, CaseLinesSummary>();
  if (caseIds.length === 0) return out;
  const ids = [...caseIds];
  const rows = await em.execute<Array<{ return_case_id: string; line_count: number; product_label: string; approved_refund: string }>>(
    `select "return_case_id", count(*)::int as line_count,
            (array_agg("product_name" order by "id"))[1] as product_label,
            sum("approved_refund_amount")::text as approved_refund
       from "return_case_items"
      where "return_case_id" in (${ids.map(() => '?').join(', ')})
      group by "return_case_id"`,
    ids,
  );
  const refunds = new Map((await em.find(Refund, { returnCaseId: { $in: ids } })).map((refund) => [refund.returnCaseId, refund]));
  for (const row of rows) {
    out.set(row.return_case_id, {
      productLabel: row.product_label ?? '',
      lineCount: Number(row.line_count),
      approvedRefund: Number(row.approved_refund),
      ...refundLoweredOf(refunds.get(row.return_case_id)),
    });
  }
  return out;
}

/**
 * Issue #905 — why the refund of a return's line is below what was paid for it, by line id: the
 * complaints settled with money on the same order line before this case took its amounts, which is
 * when it was filed, and again when it was settled. The amount is the difference the line stores,
 * less what the settlement withheld, which the page explains itself.
 */
export async function loweredByComplaints(
  em: EntityManager,
  rc: ReturnCase,
  items: readonly ReturnCaseItem[],
): Promise<Map<string, NonNullable<ReturnCaseItemDto['earlierComplaints']>>> {
  const out = new Map<string, NonNullable<ReturnCaseItemDto['earlierComplaints']>>();
  if (rc.kind !== 'return' || rc.orderId == null) return out;
  const loweredOf = (it: ReturnCaseItem): string =>
    moneyDifference(it.defaultRefundAmount, moneySum([approvedAmount(it.approvedRefundAmount), it.deductionAmount ?? '0']));
  const lowered = items.filter((it) => it.orderItemId != null && compareDecimals(loweredOf(it), 0) > 0);
  if (lowered.length === 0) return out;
  const takenAt = rc.resolvedAt ?? rc.submittedAt;
  const history = await loadOrderCases(em, rc.orderId);
  const complaints = complaintsByLine(
    { ...history, cases: history.cases.filter((c) => c.resolvedAt != null && c.resolvedAt <= takenAt) },
    rc.id,
  );
  for (const it of lowered) {
    const settled = complaints.get(it.orderItemId!) ?? [];
    const amount = Number(loweredOf(it));
    // More than the complaints gave: something else lowered the line too, so nothing is said of it.
    if (amount > settled.reduce((sum, c) => sum + c.amount, 0) + 0.004) continue;
    out.set(it.id, { amount, references: settled.map((c) => c.reference) });
  }
  return out;
}

/** A reason's label in `language`, else English, else whatever it carries. */
function reasonLabelIn(label: Record<string, string>, language: string): string {
  const english = label['en'] ?? Object.values(label)[0] ?? '';
  return resolveReturnStatusName({ name: label, defaultName: english, code: '' }, language);
}

/** The reasons of a case's lines in the buyer's language, by id; one switched off since keeps its label. */
export async function reasonLabelsOf(
  em: EntityManager,
  items: ReadonlyArray<{ reasonId?: string | null }>,
  language: string,
): Promise<Map<string, string>> {
  const ids = [...new Set(items.map((it) => it.reasonId).filter((id): id is string => Boolean(id)))];
  const reasons = ids.length > 0 ? await em.find(ReturnReason, { id: { $in: ids } }) : [];
  return new Map(reasons.map((r) => [r.id, reasonLabelIn(r.label, language)]));
}

/** The shop's day (`YYYY-MM-DD`) in a time zone. */
export function dayIn(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}
