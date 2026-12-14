import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import type { ProductFeedVisibilityNarrower } from '../product-visibility-refusal.js';

/**
 * Spec 202 FR-107 (D30, FR-023, TM-22) — which of a run's recorded issues an administrator whose
 * product visibility is restricted may see. Shared by the issue list and the CSV export, so the two
 * cannot disagree.
 *
 * A row is kept when it names neither a product nor a variant (a feed-level issue), or when its
 * product exists and is visible and its variant, if named, exists under that product and is visible.
 * Every other row is left out: a hidden product or variant, a product soft-deleted or gone, a variant
 * gone or of another product, a variant named with no product (fail-closed, as FR-023: its visibility
 * cannot be shown).
 *
 * Existence is read from `catalog`, never inferred from the visibility flags, which nothing shows
 * leaving with a soft-deleted product. Ids are compared lower-cased — the database's spelling, which
 * the owner answers — so a row stored in another spelling cannot read as hidden (R9-N3).
 */

/** The two `catalog` reads the narrowing needs. */
export type RunIssueCatalog = Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>;

export interface RunIssueRef {
  productId?: string | null;
  variantId?: string | null;
}

/** The page size of the narrowed issue list's walk (plan.md, FR-107). */
export const RUN_ISSUE_WALK_PAGE = 500;

/**
 * The most rows one narrowed list request reads (spec 202 T167): 40 pages of 500, twenty times the
 * default `product_feeds.run_issue_cap`. The cap is a setting with no maximum, so without this bound
 * a restricted administrator's list of a run whose rows are mostly hidden reads every recorded row.
 * Rows past it are not reached and so are left out, which narrowing already allows (fail-closed).
 */
export const RUN_ISSUE_WALK_MAX_ROWS = 20_000;

const canonical = (id: string | null | undefined): string | null => (id ? id.toLowerCase() : null);

/**
 * The rows of one batch the narrower lets through, in their order and untouched. One
 * `findByIds`, one `listVariantsByProductIds` and one `visible` call per batch; none for a batch
 * of feed-level rows only. A failure of any read is not caught.
 */
export async function keepVisibleIssues<T extends RunIssueRef>(
  issues: readonly T[],
  narrower: ProductFeedVisibilityNarrower,
  catalog: RunIssueCatalog,
): Promise<T[]> {
  const isFeedLevel = (issue: T) => !issue.productId && !issue.variantId;
  const productIds = [...new Set(issues.map((issue) => canonical(issue.productId)).filter((id): id is string => id !== null))];
  if (productIds.length === 0) return issues.filter(isFeedLevel);

  const live = new Set((await catalog.findByIds(productIds, { liveOnly: true })).map((product) => product.id.toLowerCase()));
  if (live.size === 0) return issues.filter(isFeedLevel);

  const parentOf = new Map(
    (await catalog.listVariantsByProductIds([...live])).map((variant) => [variant.id.toLowerCase(), variant.parentProductId.toLowerCase()]),
  );
  const variantIds = [
    ...new Set(issues.map((issue) => canonical(issue.variantId)).filter((id): id is string => id !== null && parentOf.has(id))),
  ];
  const visible = await narrower.visible({ productIds: [...live], variantIds });
  const visibleProducts = new Set([...visible.productIds].map((id) => id.toLowerCase()));
  const visibleVariants = new Set([...visible.variantIds].map((id) => id.toLowerCase()));

  return issues.filter((issue) => {
    if (isFeedLevel(issue)) return true;
    const productId = canonical(issue.productId);
    if (productId === null || !live.has(productId) || !visibleProducts.has(productId)) return false;
    const variantId = canonical(issue.variantId);
    if (variantId === null) return true;
    return parentOf.get(variantId) === productId && visibleVariants.has(variantId);
  });
}

/**
 * The narrowed issue list's walk: read the run's issues page by page (by offset, in the list's
 * order), keep what `keep` lets through, stop once `limit` rows are kept or the rows run out. The
 * offset and the end of the rows follow the rows **read**, never the rows kept, so a page that is
 * entirely hidden does not end the walk. Bounded by the run's recorded issues and by `maxRows`
 * (default {@link RUN_ISSUE_WALK_MAX_ROWS}): the walk reads no row at or past it.
 */
export async function collectVisibleIssues<T>(input: {
  fetchPage: (offset: number, limit: number) => Promise<T[]>;
  keep: (page: T[]) => Promise<T[]>;
  limit: number;
  pageSize?: number;
  maxRows?: number;
}): Promise<T[]> {
  const pageSize = input.pageSize ?? RUN_ISSUE_WALK_PAGE;
  const maxRows = input.maxRows ?? RUN_ISSUE_WALK_MAX_ROWS;
  const kept: T[] = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const size = Math.min(pageSize, maxRows - offset);
    const page = await input.fetchPage(offset, size);
    if (page.length > 0) kept.push(...(await input.keep(page)));
    if (kept.length >= input.limit || page.length < size) break;
  }
  return kept.slice(0, input.limit);
}
