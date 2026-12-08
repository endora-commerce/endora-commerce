import {
  createDegradingAdminProductVisibility,
  lineCheckScope,
  type AdminLineCheckOperator,
  type AdminProductVisibilityPort,
} from '@endora-commerce/contracts';

/** One build line as the refusal names it: `path` is `items.<i>`, the line's index in the request. */
export interface QuickOrderLineRef {
  readonly productId: string;
  readonly variantId: string | null;
  readonly path: string;
}

/**
 * Spec `product-visibility-rules` FR-104 (D19, research R-26 decision 2; threat TM-21) — what
 * `quick_order` asks of `product_visibility_rules` for the quick order on behalf of a customer: may
 * this administrator build these lines, and which of these products and variants may they see. The
 * shared `degrades-without` shell (`createDegradingAdminProductVisibility`, contracts) decides the
 * owner's absence in front of the port — absent, every scope is the system's, nothing is refused and
 * every id is kept — and a call made while it is present is not caught (TM-3 (4)): a scope that
 * cannot be read answers 5xx, never an unchecked build or an unfiltered import.
 *
 * Built on the shared `createDegradingAdminProductVisibility` and `lineCheckScope` (contracts), as
 * `orders`' and `quote_requests`' shells are; each module composes its own, as the presence probe
 * belongs to the module that declares the edge.
 */
export interface QuickOrderProductVisibility {
  /**
   * Resolves when the administrator may build every line; otherwise throws `422
   * PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details = [{ path }]` (raised by the port, TM-15). A
   * line naming a product or variant that does not exist is not visible either, so it is refused
   * the same way. `{ kind: 'system' }` is the named system scope and refuses nothing; an
   * administrator is never inferred from a missing id (security review 3a).
   */
  assertLinesInCategory(operator: AdminLineCheckOperator, lines: readonly QuickOrderLineRef[]): Promise<void>;
  /** The ids among those given that the administrator may see (the port's `filterVisible`). */
  filterVisible(
    operator: AdminLineCheckOperator,
    ids: { productIds?: readonly string[]; variantIds?: readonly string[] },
  ): Promise<{ productIds: ReadonlySet<string>; variantIds: ReadonlySet<string> }>;
}

export function createQuickOrderProductVisibility(deps: {
  isPresent: () => boolean;
  port: () => AdminProductVisibilityPort;
}): QuickOrderProductVisibility {
  const base = createDegradingAdminProductVisibility(deps);
  return {
    async assertLinesInCategory(operator, lines) {
      if (lines.length === 0) return;
      const scope = await lineCheckScope(base, operator);
      await base.assertLinesInCategory(scope, lines);
    },
    async filterVisible(operator, ids) {
      const scope = await lineCheckScope(base, operator);
      return base.filterVisible(scope, ids);
    },
  };
}
