/**
 * Issue #3213 — the product page's `Product` structured data as the page states it: the backend's
 * object (name, SKU, description, offer), less every top-level value that is an empty string — a
 * product without a description stated `"description": ""` — plus the page's own absolute address
 * (`url`) and its images (`image`) where the object names neither. The images are the ones a crawler
 * can fetch (issue #3209, `share-image.ts`), already resolved to absolute addresses by the caller.
 *
 * Nothing the backend stated with a value is changed: an `image` or `url` it names stays as it is.
 */
export function productStructuredData(
  data: Readonly<Record<string, unknown>>,
  page: { readonly url: string; readonly images: readonly string[] },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string' && value.trim() === '') continue;
    out[key] = value;
  }
  if (out['url'] === undefined) out['url'] = page.url;
  if (out['image'] === undefined && page.images.length > 0) out['image'] = [...page.images];
  return out;
}
