import type { StorefrontProductStock } from '@endora-commerce/contracts';

/**
 * Issue #3213 — the product page's `Product` structured data as the page states it: the backend's
 * object (name, SKU, description, offer), less every top-level value that is an empty string — a
 * product without a description stated `"description": ""` — plus the page's own absolute address
 * (`url`) and its images (`image`) where the object names neither. The images are the ones a crawler
 * can fetch (issue #3209, `share-image.ts`), already resolved to absolute addresses by the caller.
 *
 * Nothing the backend stated with a value is changed: an `image` or `url` it names stays as it is.
 *
 * Issue #3572 — the offer also says whether the product is available, from the `stock` the page shows:
 * the catalogue does not know it. Without a stock (`inventory` is off, or its read failed) the page
 * shows none, and the offer says nothing.
 */
export function productStructuredData(
  data: Readonly<Record<string, unknown>>,
  page: { readonly url: string; readonly images: readonly string[]; readonly stock: StorefrontProductStock | null },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string' && value.trim() === '') continue;
    out[key] = value;
  }
  if (out['url'] === undefined) out['url'] = page.url;
  if (out['image'] === undefined && page.images.length > 0) out['image'] = [...page.images];
  const offer = out['offers'];
  if (page.stock !== null && typeof offer === 'object' && offer !== null) {
    out['offers'] = { ...offer, availability: `https://schema.org/${availabilityOf(page.stock)}` };
  }
  return out;
}

/** The schema.org `ItemAvailability` of the stock a product page shows; `inventory` decided what it is. */
function availabilityOf(stock: StorefrontProductStock): 'InStock' | 'OutOfStock' | 'BackOrder' {
  if (!stock.isOutOfStock) return 'InStock';
  return stock.backorderEnabled ? 'BackOrder' : 'OutOfStock';
}
