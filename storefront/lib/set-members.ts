/** What the page of a grouped product or a bundle posts: a cart line per member. */
export interface SetMemberLine {
  productId: string;
  /** Issue #3558 — the chosen variant of a member sold in variants. */
  variantId?: string;
  quantity: number;
}

function line(productId: string, variantId: string | undefined, quantityRaw: string | undefined): SetMemberLine {
  const quantity = Number(quantityRaw ?? '1');
  return {
    productId,
    ...(variantId ? { variantId } : {}),
    quantity: Number.isFinite(quantity) && quantity >= 1 ? Math.floor(quantity) : 1,
  };
}

/**
 * `item` is `productId:quantity`, or `productId:quantity:variantId`. An empty one is a member whose
 * variant was not chosen: the answer is `null`, and nothing of the set may be added.
 */
export function groupedSetLines(formData: FormData): SetMemberLine[] | null {
  const entries = formData.getAll('item').map((entry) => String(entry).trim());
  if (entries.includes('')) return null;
  return entries.flatMap((entry) => {
    const [productId, quantity, variantId] = entry.split(':');
    return productId ? [line(productId, variantId, quantity)] : [];
  });
}

/**
 * Per slot `slot_<slotId>_product`, a `productId` or `productId:variantId`, and `slot_<slotId>_qty`.
 * An optional slot without a choice is left out.
 */
export function bundleSetLines(formData: FormData): SetMemberLine[] {
  return [...formData.entries()].flatMap(([key, value]) => {
    const slotId = /^slot_(.+)_product$/.exec(key)?.[1];
    const [productId, variantId] = String(value).trim().split(':');
    if (slotId === undefined || !productId) return [];
    const quantity = formData.get(`slot_${slotId}_qty`);
    return [line(productId, variantId, quantity === null ? undefined : String(quantity))];
  });
}
