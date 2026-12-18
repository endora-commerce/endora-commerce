/** Pure helpers for admin CMS catalog preview mapping (testable without React). */

import { pickLocalized, productSummaryText } from '@endora-commerce/contracts';

/**
 * A record's per-language name (a category's, a blog post's) in the language
 * being edited on the canvas. Issue #2602 — `pickLocalized`'s order: the exact
 * tag, the same primary language, English, then any name; `fallback` (the
 * slug) when there is none. A legacy string name is read as it is.
 */
export function pickAdminLocalizedName(
  name: Record<string, string> | string,
  fallback: string,
  language: string | null | undefined,
): string {
  if (typeof name === 'string') return name || fallback;
  return pickLocalized(name, language) || fallback;
}

/**
 * Issue #2602 — the tree an embedded block or template previews on the canvas:
 * the one of the language being edited, in {@link pickAdminLocalizedName}'s
 * order. `null` when the content holds no tree.
 */
export function pickEmbedTree(
  languages: Readonly<Record<string, unknown>>,
  language: string | null | undefined,
): unknown {
  const present: Record<string, string> = {};
  for (const [tag, tree] of Object.entries(languages)) {
    if (tree && typeof tree === 'object') present[tag] = tag;
  }
  const tag = pickLocalized(present, language);
  return tag ? languages[tag] : null;
}

/**
 * A product of the admin catalogue API as a preview card's product. Feature
 * 163, T196: the card's summary is derived from the description by the rule
 * the storefront's listing uses (`productSummaryText`), so a listing's "text
 * under the product name" shows the same line in the editor as on the page.
 * Feature 174 (FR-031): the editor has no channel, so both are the Global strings.
 */
export function mapAdminProductToCmsSummary(product: {
  id: string;
  slug: string;
  name: string;
  sku: string;
  description?: string | null;
}): {
  id: string;
  slug: string;
  name: string;
  sku: string;
  primaryAssetUrl: null;
  price: null;
  stockLevel: null;
  summary: string | null;
} {
  const description = product.description;
  return {
    id: product.id,
    slug: product.slug,
    name: product.name || product.slug,
    sku: product.sku,
    primaryAssetUrl: null,
    price: null,
    stockLevel: null,
    summary: description === null || description === undefined ? null : productSummaryText(description),
  };
}
