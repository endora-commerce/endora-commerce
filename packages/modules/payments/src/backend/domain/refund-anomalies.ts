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
  /** Whether what is kept differs: something was added, or a kept one was reported once more. */
  readonly changed: boolean;
}

const hash = (...parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
/** All that a report says of the refund. */
const contentOf = (entry: RefundAnomaly): unknown[] => [entry.reason, entry.reportedRefundedAmount, entry.currency, entry.externalRefundId];
const contentMark = (entry: RefundAnomaly): string => `of:${hash(...contentOf(entry))}`;

/** What names one report: its id, its time, and the provider's reference. An amount does not: two refunds may have the same. */
function identityOf(entry: RefundAnomaly, id: string | null): string[] {
  return [
    ...(id === null ? [] : [`id:${hash(id)}`]),
    ...(entry.reportedAt === null ? [] : [`at:${hash(entry.reportedAt, ...contentOf(entry))}`]),
    ...(entry.externalRefundId === null ? [] : [contentMark(entry)]),
  ];
}
const timesOf = (entry: RefundAnomaly): number => entry.reportedCount ?? 1;
/** What is remembered of a known report. Hashes only; the content mark once, with `*3` when it was reported three times. */
function marksOf(entry: RefundAnomaly): string[] {
  const content = contentMark(entry);
  const times = timesOf(entry);
  return [...identityOf(entry, entry.id).filter((mark) => mark !== content), times > 1 ? `${content}*${times}` : content];
}
/** A remembered mark, and how many reports it stands for. */
function readMark(mark: string): [string, number] {
  const [name = mark, times] = mark.split('*');
  return [name, times === undefined ? 1 : Number(times) || 1];
}

interface Reported {
  readonly entry: RefundAnomaly;
  /** A mark of a known report among them means that it is that report; none when nothing names it. */
  readonly marks: readonly string[];
  readonly inList: boolean;
}

function reportedOf(raw: unknown, inList: boolean): Reported[] {
  const [entry] = refundAnomaliesOf({ [REFUND_ANOMALY_KEY]: raw });
  if (!entry) return [];
  const given = (raw as { id?: unknown }).id;
  return [{ entry, marks: identityOf(entry, typeof given === 'string' && given !== '' ? given : null), inList }];
}

/** What a patch reports: its list, if a module keeps one, and the latest report when the list lacks it. */
function reportsIn(patch: Details): Reported[] {
  const list = patch[REFUND_ANOMALIES_KEY];
  const listed = (Array.isArray(list) ? list : []).flatMap((raw) => reportedOf(raw, true));
  const inList = new Set(listed.flatMap(({ marks }) => marks));
  const last = listed.at(-1);
  const lacking = reportedOf(patch[REFUND_ANOMALY_KEY], false).filter(({ entry, marks }) =>
    marks.length > 0
      ? !marks.some((mark) => inList.has(mark))
      : !(last && last.marks.length === 0 && contentMark(last.entry) === contentMark(entry)),
  );
  return [...listed, ...lacking];
}

/**
 * Those of `reports` that `known` marks do not hold. One that nothing names is new when it comes alone,
 * because two refunds may look the same. In a list, which is written again and again, it is new when
 * the list has more of its content than is known.
 */
function unknownOf(reports: readonly Reported[], known: readonly string[]): Reported[] {
  const names = new Set<string>();
  const left = new Map<string, number>();
  for (const [mark, times] of known.map(readMark)) {
    names.add(mark);
    left.set(mark, (left.get(mark) ?? 0) + times);
  }
  const take = (mark: string, times = 1): boolean => {
    const count = left.get(mark) ?? 0;
    left.set(mark, Math.max(0, count - times));
    return count > 0;
  };
  const repeats = new Set<Reported>();
  for (const report of reports) {
    if (report.marks.some((mark) => names.has(mark))) {
      repeats.add(report);
      // A list as it was read says itself how many reports an entry stands for.
      take(contentMark(report.entry), timesOf(report.entry));
    }
    for (const mark of report.marks) names.add(mark);
  }
  // After the named ones, so that none of them stands for one without a name.
  for (const report of reports) {
    if (report.inList && report.marks.length === 0 && take(contentMark(report.entry))) repeats.add(report);
  }
  return reports.filter((report) => !repeats.has(report));
}

/**
 * `patch` ready to be laid over the details of an attempt that holds `previous`. What the attempt
 * keeps about refund anomalies is never lost by a write: a report in `patch` is added, a repeat of a
 * known one changes nothing, so it stays checked, and a patch that says nothing keeps them all.
 */
export function withRefundAnomalies(previous: Details | null | undefined, patch: Details): RefundAnomalyWrite {
  const known = knownMarksOf(previous);
  return writeOf(previous, patch, unknownOf(reportsIn(patch), known));
}

/**
 * The same for a report this module makes itself. Its amount is the total refunded so far, so the
 * same total told again is a repeat, also without the provider's reference.
 */
export function reportRefundAnomaly(previous: Details | null | undefined, report: RefundAnomalyReport): RefundAnomalyWrite {
  const known = new Set(knownMarksOf(previous).map((mark) => readMark(mark)[0]));
  const own = refundAnomaliesOf({ [REFUND_ANOMALY_KEY]: report }).map((entry) => ({ entry, marks: [contentMark(entry)], inList: false }));
  return writeOf(previous, {}, own.filter(({ marks }) => !marks.some((mark) => known.has(mark))));
}

function forgottenOf(previous: Details | null | undefined): string[] {
  const marks = previous?.[FORGOTTEN_KEY];
  return Array.isArray(marks) ? marks.filter((mark) => typeof mark === 'string') : [];
}
const knownMarksOf = (previous: Details | null | undefined): string[] => [
  ...forgottenOf(previous),
  ...refundAnomaliesOf(previous).flatMap(marksOf),
];

function writeOf(previous: Details | null | undefined, patch: Details, reports: readonly Reported[]): RefundAnomalyWrite {
  const kept = refundAnomaliesOf(previous);
  const all = [...kept];
  for (const { entry, marks } of reports) {
    // Nothing tells it from one that is still open: a count, so that a provider that repeats itself
    // for days neither floods the staff nor pushes other reports out of the list.
    const same = marks.length > 0 ? -1 : all.findIndex((other) => other.checkedAt === null && contentMark(other) === contentMark(entry));
    if (same >= 0) {
      const open = all[same]!;
      all[same] = { ...open, reportedCount: timesOf(open) + 1 };
      continue;
    }
    // Who writes a report cannot say that it was checked, or how often it came.
    const { reportedCount: _told, ...told } = entry;
    all.push({ ...told, id: randomUUID(), reportedAt: entry.reportedAt ?? new Date().toISOString(), checkedAt: null });
  }
  const added = all.slice(kept.length);
  const marks = [...forgottenOf(previous), ...all.slice(0, -REFUND_ANOMALIES_KEPT).flatMap(marksOf)].slice(-FORGOTTEN_KEPT);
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
    changed: reports.length > 0,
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
