/** Minimal catalog shapes for CMS storefront fetch — avoids @endora-commerce/contracts in this package. */
export interface CmsProductSummary {
  id: string;
  slug: string;
  name: string;
  sku: string;
  primaryAssetUrl: string | null;
  price: { amount: number; currency: string } | null;
  /**
   * What the host shows in place of `price`, with the word after it: a store that shows gross prices
   * answers the gross here. Absent, the card shows `price` alone.
   */
  displayPrice?: { amount: number; currency: string; label: string } | undefined;
  stockLevel: number | null;
  /**
   * A plain-text excerpt of the product's description in the request
   * language, at most 160 characters, cut at a word boundary (feature 163,
   * R-16); `null` when the product has no description. Absent from an older
   * backend.
   */
  summary?: string | null | undefined;
}

export interface CmsCategoryNode {
  id: string;
  name: string;
  /** The Global key — what a block's stored selection names. */
  slug: string;
  /**
   * The category's effective URL key at the request's channel and language (feature 214); its link
   * is `categoryLogicalPath(urlKey)`. Absent from an older backend.
   */
  urlKey?: string | undefined;
  /**
   * The slugs the 0.117.0 upgrade replaced (issue #3087): a stored selection may still name the
   * category by one. Absent when there are none, and from an older backend.
   */
  formerSlugs?: string[] | undefined;
  sortOrder: number;
  productCount: number;
  children: CmsCategoryNode[];
}
