import { ERROR_CODES, QUICK_ORDER_BUILD_MAX_ITEMS, type QuickOrderBuildReportLine } from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import type { QuickOrderImportResponse, RecognizedQuickOrderItem, RejectedQuickOrderItem } from '../api/quick-order-client.js';

/**
 * Issue #943, coordinator ruling (b) — a line the customer's cart refused because it already holds
 * its maximum of different products. It is not a verdict on the line: the screen does not list it,
 * and it stays on the preview, to be sent again once the cart has room.
 */
export function isCartFullRefusal(line: QuickOrderBuildReportLine): boolean {
  return line.reason === 'refused' && line.code === ERROR_CODES.CART_LINE_CAP_EXCEEDED;
}

/**
 * Issue #943 — the lines the next step of a cart build sends, as indexes into `recognized`: the
 * first `QUICK_ORDER_BUILD_MAX_ITEMS` in preview order whose file line an earlier step did not
 * leave out (`leftOut`). Sending such a line again would only repeat its verdict, and a preview of
 * them could never empty; once 200 or fewer lines remain, *Build cart* sends whatever is left.
 */
export function buildStepIndices(
  recognized: readonly RecognizedQuickOrderItem[],
  leftOut: ReadonlySet<number>,
): number[] {
  const indices: number[] = [];
  for (let index = 0; index < recognized.length && indices.length < QUICK_ORDER_BUILD_MAX_ITEMS; index += 1) {
    if (!leftOut.has(recognized[index]!.line)) indices.push(index);
  }
  return indices;
}

/**
 * Issue #943 — the preview after one step ({@link buildStepIndices}), as the storefront keeps it
 * after a step (feature 194): the lines the step added are gone; a line the build reported
 * `product_not_found` joins the rejected rows as an unknown SKU, `<sku>,<quantity>`; a line the full
 * cart refused ({@link isCartFullRefusal}) stays as a line not yet sent; any other reported line
 * stays, and its file line joins `leftOut`; every line the step did not send stays,
 * in preview order. The build's `rejected[]` names a line by its `index` in the step's request.
 */
export function previewAfterStep(
  preview: QuickOrderImportResponse,
  step: readonly number[],
  rejected: readonly QuickOrderBuildReportLine[],
  leftOut: ReadonlySet<number>,
): { preview: QuickOrderImportResponse; leftOut: ReadonlySet<number> } {
  const reasons = new Map<number, QuickOrderBuildReportLine['reason'] | 'cart_full'>();
  for (const line of rejected) {
    if (line.index >= 0 && line.index < step.length && !reasons.has(line.index)) {
      reasons.set(line.index, isCartFullRefusal(line) ? 'cart_full' : line.reason);
    }
  }
  const sent = new Map<number, number>(step.map((previewIndex, requestIndex) => [previewIndex, requestIndex]));
  const kept = new Set(leftOut);
  const recognized: RecognizedQuickOrderItem[] = [];
  const notFound: RejectedQuickOrderItem[] = [];
  preview.recognized.forEach((row, index) => {
    const requestIndex = sent.get(index);
    if (requestIndex === undefined) {
      recognized.push(row);
      return;
    }
    const reason = reasons.get(requestIndex);
    if (reason === undefined) return;
    if (reason === 'cart_full') {
      recognized.push(row);
      return;
    }
    if (reason === 'product_not_found') {
      notFound.push({ line: row.line, raw: `${row.sku},${row.quantity}`, reason: 'product_not_found' });
      return;
    }
    recognized.push(row);
    kept.add(row.line);
  });
  const rejectedRows = [...preview.rejected, ...notFound].sort((a, b) => a.line - b.line);
  return {
    preview: {
      recognized,
      rejected: rejectedRows,
      summary: { ...preview.summary, recognizedCount: recognized.length, rejectedCount: rejectedRows.length },
    },
    leftOut: kept,
  };
}

/**
 * Issue #943 — whether a cart build's outcome is unknown: the request may have reached the server
 * and added the lines, but no answer says so — the network failed, it timed out, its answer could
 * not be read, or the server answered 5xx. A retry would add the same lines again, so the screen
 * says they may already be in the customer's cart. An answer below 500, or `MODULE_DISABLED` (the
 * build never ran), is a clean refusal.
 */
export function buildOutcomeUnknown(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  return err.status >= 500 && err.envelope.error.code !== ERROR_CODES.MODULE_DISABLED;
}
