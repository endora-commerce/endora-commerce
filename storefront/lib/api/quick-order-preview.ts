import { StorefrontApiError, type RequestContext } from './client';
import { apiGetAuthed, apiMutate } from './mutations';
import type { QuickOrderPreviewNotAdded } from '@endora-commerce/contracts';
import type { RecognizedQuickOrderItem, RejectedQuickOrderItem, QuickOrderImportSummary } from './quick-order';

/**
 * Issue #809 — the buyer's quick-order preview, between the import and the build.
 *
 * The backend keeps it (`quick_order`, `GET` / `PUT` / `DELETE /api/v1/quick-order/preview`), one
 * per buyer session, scoped to the buyer's Organization, for an hour after it was last written. It
 * used to sit in the storefront's own cookie (#805), which the reverse proxy's header budget held
 * to a few dozen lines; nothing about it is in a cookie or a URL any more. The session the call
 * forwards is what names the preview — there is no id to pass.
 */

/**
 * The preview as the page reads and writes it — `quickOrderPreviewSchema` in
 * `@endora-commerce/contracts`, mirrored the way `./quick-order` mirrors the import's shapes.
 */
export interface QuickOrderPreview {
  recognized: Array<
    RecognizedQuickOrderItem & {
      /**
       * After a partial cart build: why the cart did not take this line, which stays buildable.
       * `below_minimum` (feature 155, FR-011 (b)) carries the build's product and unit names cut
       * to `REPORT_NAME_MAX`; `refused` (feature 194) carries the API error code. The server
       * action writes them here; they never travel in a URL (issue #790). A line the build
       * reported `product_not_found` is not here: it moves to `rejected`.
       */
      notAdded?: QuickOrderPreviewNotAdded;
      /** What the line's variant is called in the language the preview was read in; never sent back. */
      variantLabel?: string;
    }
  >;
  rejected: RejectedQuickOrderItem[];
  summary: QuickOrderImportSummary & {
    /** Rows past the import's limit — kept as this count, never row by row (PR #942). */
    overflowCount?: number;
    /** The limit those rows were past; the backend stamps it. */
    rowLimit?: number;
  };
  /**
   * Issue #943 — the file lines the last step of a cart build gave a verdict, so its report names
   * those lines and no others. Written with the preview after a step; any other write drops it.
   */
  stepVerdictLines?: number[];
}

const PATH = '/api/v1/quick-order/preview';

/** The buyer session's preview, or `null` when there is none — never written, or expired. */
export async function readQuickOrderPreview(
  sessionCookie: string,
  ctx?: RequestContext,
): Promise<QuickOrderPreview | null> {
  return apiGetAuthed<QuickOrderPreview | null>({ path: PATH, sessionCookie, ...(ctx ? { ctx } : {}) });
}

/**
 * Replaces the buyer session's preview. `false` when the backend will not keep it because it is
 * too long — grown past the import row cap (`422 too_many_lines`) or over the size cap (413) — and
 * nothing was written; any other refusal throws.
 */
export async function writeQuickOrderPreview(sessionCookie: string, preview: QuickOrderPreview): Promise<boolean> {
  // The labels were read with the preview and would only count against its size.
  const body = { ...preview, recognized: preview.recognized.map(({ variantLabel: _label, ...line }) => line) };
  try {
    await apiMutate<QuickOrderPreview>({ method: 'PUT', path: PATH, body, sessionCookie });
    return true;
  } catch (err) {
    if (isTooLong(err)) return false;
    throw err;
  }
}

/** Drops the buyer session's preview. */
export async function clearQuickOrderPreview(sessionCookie: string): Promise<void> {
  await apiMutate<never>({ method: 'DELETE', path: PATH, sessionCookie });
}

function isTooLong(err: unknown): boolean {
  if (!(err instanceof StorefrontApiError)) return false;
  if (err.status === 413) return true;
  const details = err.details as { code?: unknown } | undefined;
  return err.status === 422 && err.code === 'VALIDATION_FAILED' && details?.code === 'too_many_lines';
}
