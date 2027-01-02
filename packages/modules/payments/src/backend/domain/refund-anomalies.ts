import { createHash, randomUUID } from 'node:crypto';
import {
  REFUND_ANOMALIES_KEY,
  REFUND_ANOMALY_KEY,
  REFUND_ANOMALY_REASONS,
  refundAnomaliesOf,
  type RefundAnomaly,
  type RefundAnomalyReport,
} from '@endora-commerce/contracts';

/** A provider that repeats itself with ever different reports must not grow the row without end. */
const REFUND_ANOMALIES_KEPT = 20;
/** The marks of those the limit dropped ({@link marksOf}), so that a module's own list does not bring them back. */
const FORGOTTEN_KEY = 'refundAnomaliesForgotten';
const FORGOTTEN_KEPT = 200;

type Details = Record<string, unknown>;

/** What writing some details did to the refund anomalies of an attempt (issue #4036). */
export interface RefundAnomalyWrite {
  /** The details to write, with the kept anomalies in place of the reported one. */
  readonly details: Details;
  /** The reports that were not kept yet, oldest first. */
  readonly added: readonly RefundAnomaly[];
}

const hash = (...parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

/** By what one report is told from another: its id, its time, and what it says of the refund. */
function identityOf(entry: RefundAnomaly, id: string | null): string[] {
  return [
    ...(id === null ? [] : [`id:${id}`]),
    ...(entry.reportedAt === null ? [] : [`at:${hash(entry.reason, entry.reportedAt)}`]),
    ...(entry.reportedRefundedAmount === null && entry.externalRefundId === null
      ? []
      : [`of:${hash(entry.reason, entry.reportedRefundedAmount, entry.currency, entry.externalRefundId)}`]),
  ];
}
const reasonMark = (entry: RefundAnomaly): string => `as:${hash(entry.reason)}`;
/** What is remembered of a known report. No text of the provider's is in it. */
const marksOf = (entry: RefundAnomaly): string[] => [...identityOf(entry, entry.id), reasonMark(entry)];

interface Reported {
  readonly entry: RefundAnomaly;
  /** What tells it from others; a mark of a known report among them means that it is that report. */
  readonly marks: readonly string[];
}

/** One value a patch carries. An entry of a list that nothing tells apart goes by its reason: the list is written again and again. */
function reportedOf(raw: unknown, inList: boolean): Reported[] {
  const [entry] = refundAnomaliesOf({ [REFUND_ANOMALY_KEY]: raw });
  if (!entry) return [];
  const given = (raw as { id?: unknown }).id;
  const marks = identityOf(entry, typeof given === 'string' && given !== '' ? given : null);
  return [{ entry, marks: marks.length === 0 && inList ? [reasonMark(entry)] : marks }];
}

/** What a patch reports: its list, if a module keeps one, and the latest report when the list lacks it. */
function reportsIn(patch: Details): Reported[] {
  const value = patch[REFUND_ANOMALIES_KEY];
  const list: unknown[] = Array.isArray(value) ? value : [];
  const listed = list.flatMap((raw) => reportedOf(raw, true));
  const latest = patch[REFUND_ANOMALY_KEY];
  if (list.length > 0 && JSON.stringify(list.at(-1)) === JSON.stringify(latest)) return listed;
  const inList = new Set(listed.flatMap(({ marks }) => marks));
  return [...listed, ...reportedOf(latest, false).filter(({ marks }) => !marks.some((mark) => inList.has(mark)))];
}

/**
 * `patch` ready to be laid over the details of an attempt that holds `previous`. What the attempt
 * keeps about refund anomalies is never lost by a write: a report in `patch` is added, a repeat of a
 * known one changes nothing, so it stays checked, and a patch that says nothing keeps them all.
 */
export function withRefundAnomalies(previous: Details | null | undefined, patch: Details): RefundAnomalyWrite {
  const kept = refundAnomaliesOf(previous);
  const remembered = previous?.[FORGOTTEN_KEY];
  const forgotten: string[] = Array.isArray(remembered) ? remembered.filter((mark) => typeof mark === 'string') : [];
  const known = new Set([...forgotten, ...kept.flatMap(marksOf)]);
  const added = reportsIn(patch)
    .filter(({ marks }) => !marks.some((mark) => known.has(mark)))
    .map(({ entry }) => ({
      ...entry,
      id: randomUUID(),
      reportedAt: entry.reportedAt ?? new Date().toISOString(),
      // Who writes a report cannot say it was checked.
      checkedAt: null,
    }));
  const all = [...kept, ...added];
  const dropped = all.slice(0, -REFUND_ANOMALIES_KEPT).flatMap(marksOf);
  const marks = [...new Set([...forgotten, ...dropped])].slice(-FORGOTTEN_KEPT);
  const rest = Object.fromEntries(
    Object.entries(patch).filter(([key]) => key !== REFUND_ANOMALY_KEY && key !== REFUND_ANOMALIES_KEY && key !== FORGOTTEN_KEY),
  );
  return {
    details: {
      ...rest,
      ...anomalyDetails(all.slice(-REFUND_ANOMALIES_KEPT)),
      ...(marks.length > 0 ? { [FORGOTTEN_KEY]: marks } : {}),
    },
    added,
  };
}

/** Only what `patch` reports of refunds, for a write that takes nothing else of it. */
export function refundReportsOf(patch: Details | null | undefined): Details {
  return Object.fromEntries([REFUND_ANOMALY_KEY, REFUND_ANOMALIES_KEY].filter((key) => patch?.[key] !== undefined).map((key) => [key, patch![key]]));
}

/** A reason as logs and the audit log may hold it: one of the known ones, or `other`, never a module's own text. */
export function reasonForRecords(reason: string): string {
  return (REFUND_ANOMALY_REASONS as readonly string[]).includes(reason) ? reason : 'other';
}

/** The same for a report this module makes itself. */
export function reportRefundAnomaly(previous: Details | null | undefined, report: RefundAnomalyReport): RefundAnomalyWrite {
  return withRefundAnomalies(previous, { [REFUND_ANOMALY_KEY]: report });
}

/** The details of an attempt whose anomaly `id` was checked at `at`, and how many others are `open`; `null` when it keeps none of that id. */
export function checkRefundAnomaly(
  previous: Details | null | undefined,
  id: string,
  at: Date,
): { details: Details; anomaly: RefundAnomaly; changed: boolean; open: number } | null {
  const kept = refundAnomaliesOf(previous);
  const anomaly = kept.find((entry) => entry.id === id);
  if (!anomaly) return null;
  const open = kept.filter((entry) => entry !== anomaly && entry.checkedAt === null).length;
  if (anomaly.checkedAt !== null) return { details: previous ?? {}, anomaly, changed: false, open };
  const checked = { ...anomaly, checkedAt: at.toISOString() };
  return {
    details: { ...(previous ?? {}), ...anomalyDetails(kept.map((entry) => (entry === anomaly ? checked : entry))) },
    anomaly: checked,
    changed: true,
    open,
  };
}

function anomalyDetails(kept: readonly RefundAnomaly[]): Details {
  return kept.length === 0 ? {} : { [REFUND_ANOMALY_KEY]: kept.at(-1), [REFUND_ANOMALIES_KEY]: kept };
}
