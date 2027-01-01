import type { CmsBlogPostCard } from '../schema/blog-types.js';
import { categoryHasSlug, categoryLogicalPath } from '@endora-commerce/contracts';
import type { CmsCategoryNode, CmsProductSummary } from '../schema/catalog-types.js';
import type { CatalogCategoryItem } from './block-data.js';
import { getCatalogPreviewApi, type FormBlockData, type NewsletterConsentBlockData } from './catalog-preview-bridge.js';

function apiBase(): string {
  if (typeof window !== 'undefined') {
    return (
      (window as unknown as { __B2B_API_BASE__?: string }).__B2B_API_BASE__ ??
      process.env['NEXT_PUBLIC_API_BASE_URL'] ??
      ''
    );
  }
  return process.env['NEXT_PUBLIC_API_BASE_URL'] ?? '';
}

async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  const base = apiBase();
  const url = base ? `${base.replace(/\/$/, '')}${path}` : path;
  const res = await fetch(url, { credentials: 'include', ...init });
  if (!res.ok) throw new Error(`Catalog fetch failed: ${res.status}`);
  return res.json() as Promise<T>;
}

export interface ListProductsResponse {
  data: CmsProductSummary[];
}

/**
 * The products of a block's slugs, in their order, each once: a key it had before and the one it has
 * now may stand side by side (issue #3088).
 */
export function distinctProducts(products: ReadonlyArray<CmsProductSummary | null | undefined>): CmsProductSummary[] {
  const seen = new Set<string>();
  return products.filter((product): product is CmsProductSummary => {
    if (!product || seen.has(product.id)) return false;
    seen.add(product.id);
    return true;
  });
}

export async function fetchProductsBySlugs(slugs: string[]): Promise<CmsProductSummary[]> {
  if (slugs.length === 0) return [];
  const preview = getCatalogPreviewApi();
  if (preview) return preview.fetchProductsBySlugs(slugs);

  const results = await Promise.all(
    slugs.map(async (slug) => {
      try {
        const res = await fetchJson<{ data: CmsProductSummary }>(
          // Issue #3088 — a document keeps the slug it was saved with.
          `/api/v1/catalog/products/${encodeURIComponent(slug)}?formerSlug=accept`,
        );
        return res.data;
      } catch {
        return null;
      }
    }),
  );
  return distinctProducts(results);
}

export async function fetchProductsList(query: {
  categorySlug?: string;
  q?: string;
  limit?: number;
}): Promise<CmsProductSummary[]> {
  const preview = getCatalogPreviewApi();
  if (preview) return preview.fetchProductsList(query);

  const params = new URLSearchParams();
  if (query.categorySlug) params.set('filter[category]', query.categorySlug);
  if (query.q) params.set('q', query.q);
  params.set('limit', String(query.limit ?? 12));
  const qs = params.toString();
  const res = await fetchJson<ListProductsResponse>(`/api/v1/catalog/products?${qs}`);
  return res.data;
}

export async function fetchCategoryTree(): Promise<CmsCategoryNode[]> {
  const preview = getCatalogPreviewApi();
  if (preview) return preview.fetchCategoryTree();

  const res = await fetchJson<{ data: CmsCategoryNode[] }>('/api/v1/catalog/categories');
  return res.data;
}

/** The newest published blog posts (feature 163), through the editor's reader when one is registered. */
export async function fetchBlogPosts(query: { limit: number; categorySlug?: string }): Promise<CmsBlogPostCard[]> {
  const preview = getCatalogPreviewApi();
  if (preview?.fetchBlogPosts) return preview.fetchBlogPosts(query);

  const params = new URLSearchParams();
  params.set('limit', String(query.limit));
  if (query.categorySlug) params.set('categorySlug', query.categorySlug);
  const res = await fetchJson<{ data: CmsBlogPostCard[] }>(`/api/v1/blog/posts?${params.toString()}`);
  return res.data;
}

/**
 * A form's read for a `forms.Form` block (`specs/170-forms-module/`), through the editor's reader
 * when one is registered — which adds the canvas note — else the public read of the request's
 * channel, which is a `200` for every well-formed id.
 */
export async function fetchForm(formId: string): Promise<FormBlockData> {
  const preview = getCatalogPreviewApi();
  if (preview?.fetchForm) return preview.fetchForm(formId);
  const res = await fetchJson<{ data: FormBlockData }>(`/api/v1/storefront/forms/${encodeURIComponent(formId)}`);
  return res.data;
}

/**
 * The editor's read of the newsletter consent definitions (`specs/196-newsletter-consents/`
 * research R-11): through the preview API when the admin registered one, else the public read.
 */
export async function fetchNewsletterConsents(): Promise<NewsletterConsentBlockData> {
  const preview = getCatalogPreviewApi();
  if (preview?.fetchNewsletterConsents) return preview.fetchNewsletterConsents();
  const res = await fetchJson<{ data: NewsletterConsentBlockData }>('/api/v1/newsletter/consents');
  return { items: res.data.items };
}

export function flattenCategories(nodes: CmsCategoryNode[], depth = 0): CatalogCategoryItem[] {
  const out: CatalogCategoryItem[] = [];
  for (const node of nodes) {
    out.push({
      slug: node.slug,
      ...(node.urlKey !== undefined ? { urlKey: node.urlKey } : {}),
      name: node.name,
      productCount: node.productCount,
      depth,
    });
    out.push(...flattenCategories(node.children, depth + 1));
  }
  return out;
}

/**
 * A listed category's link (feature 214): `categoryLogicalPath` of the tree's `urlKey` — the
 * effective key at the page's channel and language — else, from an older backend, of the Global key.
 */
export function categoryItemPath(item: Pick<CatalogCategoryItem, 'slug' | 'urlKey'>): string {
  return categoryLogicalPath(item.urlKey ?? item.slug);
}

function findCategory(nodes: CmsCategoryNode[], slug: string): CmsCategoryNode | null {
  for (const node of nodes) {
    if (categoryHasSlug(node, slug)) return node;
    const found = findCategory(node.children, slug);
    if (found) return found;
  }
  return null;
}

export function filterCategories(
  nodes: CmsCategoryNode[],
  opts: {
    selectionMode: 'all' | 'manual' | 'childrenOf';
    categorySlugs?: string[];
    parentSlug?: string;
    maxDepth?: number;
  },
): CatalogCategoryItem[] {
  const flat = flattenCategories(nodes);
  if (opts.selectionMode === 'manual') {
    const chosen = new Set((opts.categorySlugs ?? []).map((slug) => findCategory(nodes, slug)?.slug));
    return flat.filter((c) => chosen.has(c.slug));
  }
  if (opts.selectionMode === 'childrenOf' && opts.parentSlug) {
    const parent = findCategory(nodes, opts.parentSlug);
    return flattenCategories(parent?.children ?? [], 0);
  }
  const maxDepth = opts.maxDepth;
  return maxDepth !== undefined ? flat.filter((c) => c.depth <= maxDepth) : flat;
}
