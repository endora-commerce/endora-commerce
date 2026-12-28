import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import type { OrderItem } from '../entities/order-item.entity.js';

export type VariantDescriptionReads = Pick<CatalogProductReadPort, 'describeVariants'>;

/** The variant a line recorded, as an order's reply carries it: the other languages stay stored. */
export function variantSnapshotView(snapshot: OrderItem['variantSnapshot']): { sku: string; label: string } | null {
  return snapshot ? { sku: snapshot.sku, label: snapshot.label } : null;
}

/**
 * Issue #3558 — what each line keeps of its variant: the SKU and the label in `placedLanguage`, and
 * the label in every language of the channel. By variant id; read once for the whole order.
 */
export async function variantSnapshots(
  reads: VariantDescriptionReads,
  variantIds: readonly string[],
  placedLanguage: string,
  channelLanguages: readonly string[],
): Promise<ReadonlyMap<string, NonNullable<OrderItem['variantSnapshot']>>> {
  if (variantIds.length === 0) return new Map();
  const described = await reads.describeVariants(variantIds, [...new Set([placedLanguage, ...channelLanguages])]);
  return new Map(
    described.map(({ variantId, sku, labels }) => [
      variantId,
      {
        sku,
        label: labels[placedLanguage] ?? sku,
        labels: Object.fromEntries(channelLanguages.map((language) => [language, labels[language] ?? sku])),
      },
    ]),
  );
}

type VariantLine = { variantId: string | null; variantSnapshot: { sku: string; label: string } | null };

/**
 * An order's reply with `variantCurrent` on each line that names a variant and recorded none (an
 * order placed before issue #3558): the variant as it is now, `null` when it was deleted. Such an
 * order is not rewritten, because nobody knows what the variant was called then.
 */
export async function withCurrentVariants<L extends VariantLine, D extends { items: readonly L[] }>(
  reads: VariantDescriptionReads,
  detail: D & { items: readonly L[] },
  language: string,
): Promise<D & { items: Array<L & { variantCurrent?: { sku: string; label: string } | null }> }> {
  const unnamed = detail.items.flatMap((line) => (line.variantId && !line.variantSnapshot ? [line.variantId] : []));
  const described = unnamed.length === 0 ? [] : await reads.describeVariants(unnamed, [language]);
  const now = new Map(described.map((variant) => [variant.variantId, variant]));
  const items = detail.items.map((line) => {
    if (!line.variantId || line.variantSnapshot) return line;
    const variant = now.get(line.variantId);
    return { ...line, variantCurrent: variant ? { sku: variant.sku, label: variant.labels[language] ?? variant.sku } : null };
  });
  return { ...detail, items };
}
