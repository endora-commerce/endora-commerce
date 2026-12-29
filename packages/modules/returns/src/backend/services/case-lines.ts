import type { EntityManager } from '@mikro-orm/postgresql';
import { resolveReturnStatusName } from '../domain/return-status-graph.js';
import { ReturnReason } from '../entities/return-reason.entity.js';

export interface CaseLinesSummary {
  productLabel: string;
  lineCount: number;
  /** The lines' approved refunds together: expected amounts until the case is settled. */
  approvedRefund: number;
}

/**
 * What a case list shows of each case's lines (`specs/180-off-platform-complaints/`
 * D-3, research R-23): the first line's product name, the number of lines and their approved
 * refunds, read for a whole page in one statement. The reader composes "+N more" in its own language.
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
  for (const row of rows) {
    out.set(row.return_case_id, {
      productLabel: row.product_label ?? '',
      lineCount: Number(row.line_count),
      approvedRefund: Number(row.approved_refund),
    });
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
