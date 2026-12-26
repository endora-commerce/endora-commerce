/**
 * Issue #3384 — the sentence of an import preview with no recognised row: the file's missing
 * `sku,quantity` header row when the import found none, otherwise that no row matched.
 */
export function previewEmptyKey(summary: { missingHeader?: boolean }): string {
  return summary.missingHeader === true ? 'onBehalf.preview.missingHeader' : 'onBehalf.preview.empty';
}
