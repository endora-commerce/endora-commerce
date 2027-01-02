import { randomUUID } from 'node:crypto';
import {
  REFUND_ANOMALIES_KEY,
  REFUND_ANOMALY_KEY,
  refundAnomaliesOf,
  type RefundAnomaly,
  type RefundAnomalyReport,
} from '@endora-commerce/contracts';

/** A provider that repeats itself with ever different reports must not grow the row without end. */
const REFUND_ANOMALIES_KEPT = 20;

type Details = Record<string, unknown>;

/** What writing some details did to the refund anomalies of an attempt (issue #4036). */
export interface RefundAnomalyWrite {
  /** The details to write, with the kept anomalies in place of the reported one. */
  readonly details: Details;
  /** The reports that were not kept yet, oldest first. */
  readonly added: readonly RefundAnomaly[];
}

/** Whether `reported` is the very report `kept` holds; two that say nothing telling them apart are two. */
function sameReport(kept: RefundAnomaly, reported: RefundAnomaly): boolean {
  if (kept.reason !== reported.reason) return false;
  if (reported.reportedAt !== null && kept.reportedAt === reported.reportedAt) return true;
  return (
    (reported.reportedRefundedAmount !== null || reported.externalRefundId !== null) &&
    kept.reportedRefundedAmount === reported.reportedRefundedAmount &&
    kept.currency === reported.currency &&
    kept.externalRefundId === reported.externalRefundId
  );
}

/** What a patch reports: its list, if a module keeps one, and the latest report when the list lacks it. */
function reportsIn(patch: Details): RefundAnomaly[] {
  const list = patch[REFUND_ANOMALIES_KEY];
  const listed = Array.isArray(list) ? refundAnomaliesOf({ [REFUND_ANOMALIES_KEY]: list }) : [];
  const [latest] = refundAnomaliesOf({ [REFUND_ANOMALY_KEY]: patch[REFUND_ANOMALY_KEY] });
  if (!latest) return listed;
  const last = Array.isArray(list) ? JSON.stringify(list.at(-1)) : undefined;
  const isListed = last === JSON.stringify(patch[REFUND_ANOMALY_KEY]) || listed.some((entry) => sameReport(entry, latest));
  return isListed ? listed : [...listed, latest];
}

/**
 * `patch` ready to be laid over the details of an attempt that holds `previous`. What the attempt
 * keeps about refund anomalies is never lost by a write: a report in `patch` is added, a repeat of a
 * kept one changes nothing, so it stays checked, and a patch that says nothing keeps them all.
 */
export function withRefundAnomalies(previous: Details | null | undefined, patch: Details): RefundAnomalyWrite {
  const kept = refundAnomaliesOf(previous);
  const added = reportsIn(patch)
    // A module that writes the list back sends the kept ones with the id they have here.
    .filter((reported) => !kept.some((entry) => entry.id === reported.id || sameReport(entry, reported)))
    .map((reported) => ({
      ...reported,
      id: randomUUID(),
      reportedAt: reported.reportedAt ?? new Date().toISOString(),
      // Who writes a report cannot say it was checked.
      checkedAt: null,
    }));
  const rest = Object.fromEntries(
    Object.entries(patch).filter(([key]) => key !== REFUND_ANOMALY_KEY && key !== REFUND_ANOMALIES_KEY),
  );
  return { details: { ...rest, ...anomalyDetails([...kept, ...added].slice(-REFUND_ANOMALIES_KEPT)) }, added };
}

/** The same for a report this module makes itself. */
export function reportRefundAnomaly(previous: Details | null | undefined, report: RefundAnomalyReport): RefundAnomalyWrite {
  return withRefundAnomalies(previous, { [REFUND_ANOMALY_KEY]: report });
}

/** The details of an attempt whose anomaly `id` was checked at `at`; `null` when it keeps none of that id. */
export function checkRefundAnomaly(
  previous: Details | null | undefined,
  id: string,
  at: Date,
): { details: Details; anomaly: RefundAnomaly; changed: boolean } | null {
  const kept = refundAnomaliesOf(previous);
  const anomaly = kept.find((entry) => entry.id === id);
  if (!anomaly) return null;
  if (anomaly.checkedAt !== null) return { details: previous ?? {}, anomaly, changed: false };
  const checked = { ...anomaly, checkedAt: at.toISOString() };
  return {
    details: { ...(previous ?? {}), ...anomalyDetails(kept.map((entry) => (entry === anomaly ? checked : entry))) },
    anomaly: checked,
    changed: true,
  };
}

function anomalyDetails(kept: readonly RefundAnomaly[]): Details {
  return kept.length === 0 ? {} : { [REFUND_ANOMALY_KEY]: kept.at(-1), [REFUND_ANOMALIES_KEY]: kept };
}
