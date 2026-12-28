import type { BulkImportWarning } from '@endora-commerce/contracts';

/**
 * The 1-based spreadsheet row of a warning's 0-based data-row `index` — the header being row 1, so
 * the first data row is 2, as the server counts `errors` and `fieldErrors` — or absent when the
 * warning names no row (`specs/214-category-url-keys/`).
 *
 * It sits in a file of its own, with nothing but a type import, so the backend integration test that
 * runs the real categories adapter can check the screen's number against the sheet without
 * compiling the admin kit.
 */
export function warningRowNumber(warning: Omit<BulkImportWarning, 'kind'> & { readonly kind: string }): number | undefined {
  const index: unknown = warning.index;
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index + 2 : undefined;
}
