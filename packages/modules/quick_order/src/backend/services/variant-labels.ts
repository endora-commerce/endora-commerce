import type {
  CatalogProductReadPort,
  ProductAudience,
  QuickOrderPreview,
  QuickOrderPreviewRead,
} from '@endora-commerce/contracts';
import type { QuickOrderCatalogLookup } from './import-pipeline.js';

type VariantNames = Pick<CatalogProductReadPort, 'describeVariants'>;

/** What the variants are called in `language`, by variant id. The caller has vetted the ids. */
export async function variantLabels(
  names: VariantNames,
  variantIds: readonly string[],
  language: string,
): Promise<Map<string, string>> {
  if (variantIds.length === 0) return new Map();
  const described = await names.describeVariants([...new Set(variantIds)], [language]);
  return new Map(described.map((variant) => [variant.variantId, variant.labels[language] ?? variant.sku]));
}

/**
 * Issue #3855 — the preview with the label of each line's variant. The stored lines are what the buyer sent, so a
 * line is labelled only when its SKU names that variant to this buyer in this channel, as an import
 * would; any other line stays as it is.
 */
export async function withVariantLabels(
  deps: { lookup: Pick<QuickOrderCatalogLookup, 'findVariantsBySku'>; names: VariantNames },
  preview: QuickOrderPreview,
  scope: { audience: ProductAudience; salesChannelId: string; language: string },
): Promise<QuickOrderPreviewRead> {
  const lines = preview.recognized.filter((line) => line.variantId !== null);
  if (lines.length === 0) return preview;
  const skus = [...new Set(lines.map((line) => line.resolvedVariantSku ?? line.sku))];
  const seen = new Set((await deps.lookup.findVariantsBySku(skus, scope.audience, scope.salesChannelId)).map((variant) => variant.id));
  const labels = await variantLabels(
    deps.names,
    lines.flatMap((line) => (line.variantId !== null && seen.has(line.variantId) ? [line.variantId] : [])),
    scope.language,
  );
  return {
    ...preview,
    recognized: preview.recognized.map((line) => {
      const variantLabel = line.variantId === null ? undefined : labels.get(line.variantId);
      return variantLabel === undefined ? line : { ...line, variantLabel };
    }),
  };
}
