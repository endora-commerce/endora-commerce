import type {
  CatalogProductAvailabilityPort,
  CatalogProductUrlKeyReadPort,
  OrderLineReader,
} from '@endora-commerce/contracts';

export interface OrderLineLinkDeps {
  readonly availability: Pick<CatalogProductAvailabilityPort, 'filterAvailable'>;
  readonly urlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
}

/**
 * The lines with `productSlug`: the URL key each line's product has now, where `reader` opens it,
 * and `null` for a product whose page answers 404 there: deleted, switched off, not in the
 * channel, not for this audience. A line keeps its name and SKU as ordered, so a reader links the
 * ones with a key and prints the others.
 *
 * Two reads however many lines there are: `effectiveKeys` applies no availability of its own, so
 * the ids are narrowed first, as its contract asks.
 */
export async function withProductSlugs<T extends { productId: string }>(
  deps: OrderLineLinkDeps,
  lines: readonly T[],
  reader: OrderLineReader,
): Promise<Array<T & { productSlug: string | null }>> {
  const productIds = [...new Set(lines.map((line) => line.productId))];
  const available = productIds.length > 0 ? await deps.availability.filterAvailable(productIds, reader) : new Set<string>();
  const keys =
    available.size > 0
      ? await deps.urlKeys.effectiveKeys([...available], reader.channelId)
      : new Map<string, Map<string, string>>();
  return lines.map((line) => ({
    ...line,
    productSlug: keys.get(line.productId)?.get(reader.languageCode) ?? null,
  }));
}
