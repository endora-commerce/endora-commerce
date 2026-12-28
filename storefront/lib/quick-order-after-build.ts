import {
  ERROR_CODES,
  QUICK_ORDER_BUILD_MAX_ITEMS,
  QUICK_ORDER_PREVIEW_MESSAGE_MAX,
  QUICK_ORDER_PREVIEW_REFUSAL_CODE_PATTERN,
  type QuickOrderPreviewNotAdded,
} from '@endora-commerce/contracts';
import type { QuickOrderPreview } from './api/quick-order-preview';
import { cutReportName } from './batchReport';

type RecognizedRow = QuickOrderPreview['recognized'][number];
type RejectedRow = QuickOrderPreview['rejected'][number];

/** What a kept `refused` line's code reads as when the build's code is not shaped like one. */
const UNKNOWN_REFUSAL = 'UNKNOWN';

/**
 * Issue #943, coordinator ruling (b) — a line the cart refused because it already holds its
 * maximum of different products (`CART_LINE_CAP_EXCEEDED`). It is not a verdict on the line: it
 * stays in the list as a line not yet sent, and the next build sends it.
 */
const CART_FULL = 'cart_full';

type Verdict = QuickOrderPreviewNotAdded | 'product_not_found' | typeof CART_FULL;

/** A row as a line not yet sent: whatever verdict an earlier build gave it is gone. */
function unsent(row: RecognizedRow): RecognizedRow {
  const { notAdded: _notAdded, ...rest } = row;
  return rest;
}

/**
 * Feature 194 (`specs/194-quick-order-partial-add/` research R-9; FR-014 to FR-017) — the preview
 * after a basket build: exactly the lines the build did not add, each where the buyer can act on
 * it. The build's `rejected[]` names each line by its `index` in the request, which is
 * `preview.recognized` in order (the page sends it so), so two lines naming one product and
 * variant are never confused.
 *
 *  - `below_minimum` stays recognised with its verdict and the build's product and unit names, cut
 *    to `REPORT_NAME_MAX`;
 *  - `refused` stays recognised with the API error code, read as `UNKNOWN` when it is not shaped
 *    like a code (the preview is written back to the backend, which bounds it the same way);
 *  - `product_not_found` leaves `recognized` and becomes an unrecognised row, `<sku>,<quantity>`,
 *    with the import's own reason, so it reads as an unknown SKU and is not sent again;
 *  - `refused` with `CART_LINE_CAP_EXCEEDED` (issue #943) stays recognised without a verdict: the
 *    cart was full, and the line waits to be sent again.
 *
 * Nothing else is kept: not the lines the build added, and not the rows the import had already
 * refused. The report is the backend's response, so every entry is checked before it is used, and
 * one that does not fit is left out, as is a second entry for an index already taken.
 */
export function previewAfterBuild(preview: QuickOrderPreview, rejected: readonly unknown[]): QuickOrderPreview {
  const verdicts = verdictsOf(rejected, preview.recognized.length);

  const recognized: RecognizedRow[] = [];
  const notFound: RejectedRow[] = [];
  preview.recognized.forEach((row, index) => {
    const verdict = verdicts.get(index);
    if (verdict === undefined) return;
    if (verdict === CART_FULL) {
      recognized.push(unsent(row));
      return;
    }
    if (verdict === 'product_not_found') {
      notFound.push({ line: row.line, raw: `${row.sku},${row.quantity}`, reason: 'product_not_found' });
      return;
    }
    recognized.push({ ...row, notAdded: verdict });
  });
  return {
    recognized,
    rejected: notFound,
    summary: { recognizedCount: recognized.length, rejectedCount: notFound.length, mergedCount: 0, truncated: false },
  };
}

/**
 * Issue #943 — the lines the next step of a cart build sends, as indexes into
 * `preview.recognized`: the first `QUICK_ORDER_BUILD_MAX_ITEMS` in preview order that carry no
 * verdict (`notAdded`) from an earlier build. Sending such a line again would only repeat its
 * verdict, and a list of them could never empty; the buyer corrects or removes it, and the last
 * build (200 lines or fewer, *Add all to cart*) sends whatever is left. A line the full cart refused
 * carries no verdict, so it is sent again.
 */
export function buildStepIndices(preview: QuickOrderPreview): number[] {
  const indices: number[] = [];
  for (let index = 0; index < preview.recognized.length && indices.length < QUICK_ORDER_BUILD_MAX_ITEMS; index += 1) {
    if (!preview.recognized[index]!.notAdded) indices.push(index);
  }
  return indices;
}

/**
 * Issue #943 — the preview after one step of a cart build ({@link buildStepIndices}): the lines the
 * step did not add, treated as {@link previewAfterBuild} treats them (the build's `rejected[]`
 * names each by its `index` in the step's request), and every line the step did not send, in
 * preview order; a line the full cart refused stays as a line not yet sent, so the next step sends
 * it. Unlike the last build, a step leaves the import's own rejected rows and its
 * summary notes (merged rows, rows past the import's limit) where they were: the list is not done.
 * `stepVerdictLines` holds the file lines this step gave a verdict, and only those, so the step's
 * report names them and not the import's rows or a line an earlier step left out.
 */
export function previewAfterStep(
  preview: QuickOrderPreview,
  step: readonly number[],
  rejected: readonly unknown[],
): QuickOrderPreview {
  const verdicts = verdictsOf(rejected, step.length);
  const sent = new Map<number, number>(step.map((previewIndex, requestIndex) => [previewIndex, requestIndex]));

  const recognized: RecognizedRow[] = [];
  const notFound: RejectedRow[] = [];
  const stepVerdictLines: number[] = [];
  preview.recognized.forEach((row, index) => {
    const requestIndex = sent.get(index);
    if (requestIndex === undefined) {
      recognized.push(row);
      return;
    }
    const verdict = verdicts.get(requestIndex);
    if (verdict === undefined) return;
    if (verdict === CART_FULL) {
      recognized.push(unsent(row));
      return;
    }
    stepVerdictLines.push(row.line);
    if (verdict === 'product_not_found') {
      notFound.push({ line: row.line, raw: `${row.sku},${row.quantity}`, reason: 'product_not_found' });
      return;
    }
    recognized.push({ ...row, notAdded: verdict });
  });
  const rejectedRows = [...preview.rejected, ...notFound].sort((a, b) => a.line - b.line);
  return {
    recognized,
    rejected: rejectedRows,
    summary: { ...preview.summary, recognizedCount: recognized.length, rejectedCount: rejectedRows.length },
    stepVerdictLines,
  };
}

/**
 * The build's report as verdicts by request index. The report is the backend's response, so every
 * entry is checked before it is used, and one that does not fit is left out, as is a second entry
 * for an index already taken.
 */
function verdictsOf(rejected: readonly unknown[], sentCount: number): Map<number, Verdict> {
  const verdicts = new Map<number, Verdict>();
  for (const entry of rejected) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { index } = entry as Record<string, unknown>;
    if (!Number.isSafeInteger(index) || (index as number) < 0 || (index as number) >= sentCount) continue;
    if (verdicts.has(index as number)) continue;
    const verdict = verdictOf(entry as Record<string, unknown>);
    if (verdict !== null) verdicts.set(index as number, verdict);
  }
  return verdicts;
}

/**
 * Issue #943 — a build's report as the two counts the page's URL carries (issue #790: counts only):
 * the lines given a verdict (`notAdded`), and the lines the full cart refused (`cartFull`), which
 * stay in the list without one. Read as {@link previewAfterBuild} and {@link previewAfterStep} read
 * the report, so the counts and the kept list agree.
 */
export function buildReportCounts(rejected: readonly unknown[], sentCount: number): { notAdded: number; cartFull: number } {
  let notAdded = 0;
  let cartFull = 0;
  for (const verdict of verdictsOf(rejected, sentCount).values()) {
    if (verdict === CART_FULL) cartFull += 1;
    else notAdded += 1;
  }
  return { notAdded, cartFull };
}

function verdictOf(entry: Record<string, unknown>): Verdict | null {
  switch (entry['reason']) {
    case 'product_not_found':
      return 'product_not_found';
    case 'refused': {
      const { code, message } = entry;
      if (code === ERROR_CODES.CART_LINE_CAP_EXCEEDED) return CART_FULL;
      return {
        reason: 'refused',
        code: typeof code === 'string' && QUICK_ORDER_PREVIEW_REFUSAL_CODE_PATTERN.test(code) ? code : UNKNOWN_REFUSAL,
        // Issue #2143 — kept for a code this storefront has no words for.
        ...(typeof message === 'string' && message !== '' && message.length <= QUICK_ORDER_PREVIEW_MESSAGE_MAX ? { message } : {}),
      };
    }
    case 'below_minimum': {
      const { kind, minimum, productName, packagingUnitName } = entry;
      if (kind !== 'pieces' && kind !== 'packaging_unit') return null;
      if (!Number.isSafeInteger(minimum) || (minimum as number) <= 0) return null;
      return {
        reason: 'below_minimum',
        kind,
        minimum: minimum as number,
        productName: typeof productName === 'string' ? cutReportName(productName) : '',
        ...(typeof packagingUnitName === 'string' && packagingUnitName !== ''
          ? { packagingUnitName: cutReportName(packagingUnitName) }
          : {}),
      };
    }
    default:
      return null;
  }
}

/**
 * The SKU and quantity of a row {@link previewAfterBuild} moved to the unrecognised rows, read back
 * from the `<sku>,<quantity>` it wrote; `null` for a row it did not write.
 */
export function keptNotFoundLine(row: Pick<RejectedRow, 'raw' | 'reason'>): { sku: string; quantity: number } | null {
  if (row.reason !== 'product_not_found') return null;
  const comma = row.raw.lastIndexOf(',');
  if (comma <= 0) return null;
  const quantity = Number(row.raw.slice(comma + 1));
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return null;
  return { sku: row.raw.slice(0, comma), quantity };
}

/**
 * Issue #943 — whether a cart build's outcome is unknown: the request may have reached the backend
 * and added the lines, but no answer says so — the network failed, it timed out, its answer could
 * not be read, or the backend answered 5xx. A retry would add the same lines again, so the page
 * says they may already be in the cart. A refusal the backend answered below 500, or with
 * `MODULE_DISABLED` (the build never ran), is a clean refusal. Read by shape, as `lib/url-errors.ts`
 * reads the API's refusal.
 */
export function buildOutcomeUnknown(err: unknown): boolean {
  const { status, code } = (typeof err === 'object' && err !== null ? err : {}) as { status?: unknown; code?: unknown };
  if (typeof status !== 'number') return true;
  return status >= 500 && code !== ERROR_CODES.MODULE_DISABLED;
}
