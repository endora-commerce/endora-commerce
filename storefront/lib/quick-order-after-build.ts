import {
  QUICK_ORDER_BUILD_MAX_ITEMS,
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
 *    with the import's own reason, so it reads as an unknown SKU and is not sent again.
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
 * build (200 lines or fewer, *Add all to cart*) sends whatever is left.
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
 * preview order. Unlike the last build, a step leaves the import's own rejected rows and its
 * summary notes (merged rows, rows past the import's limit) where they were: the list is not done.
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
  preview.recognized.forEach((row, index) => {
    const requestIndex = sent.get(index);
    if (requestIndex === undefined) {
      recognized.push(row);
      return;
    }
    const verdict = verdicts.get(requestIndex);
    if (verdict === undefined) return;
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
  };
}

/**
 * The build's report as verdicts by request index. The report is the backend's response, so every
 * entry is checked before it is used, and one that does not fit is left out, as is a second entry
 * for an index already taken.
 */
function verdictsOf(rejected: readonly unknown[], sentCount: number): Map<number, QuickOrderPreviewNotAdded | 'product_not_found'> {
  const verdicts = new Map<number, QuickOrderPreviewNotAdded | 'product_not_found'>();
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

function verdictOf(entry: Record<string, unknown>): QuickOrderPreviewNotAdded | 'product_not_found' | null {
  switch (entry['reason']) {
    case 'product_not_found':
      return 'product_not_found';
    case 'refused': {
      const code = entry['code'];
      return {
        reason: 'refused',
        code: typeof code === 'string' && QUICK_ORDER_PREVIEW_REFUSAL_CODE_PATTERN.test(code) ? code : UNKNOWN_REFUSAL,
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
