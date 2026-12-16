import {
  createDegradingAdminProductVisibility,
  lineCheckScope,
  type AdminLineCheckOperator,
  type AdminProductVisibilityPort,
} from '@endora-commerce/contracts';

/** One order line as the refusal names it: `path` is `items.<i>`, the line's index as the caller sent or listed it. */
export interface OrderLineRef {
  readonly productId: string;
  readonly variantId?: string | null | undefined;
  readonly path: string;
}

/**
 * Spec 202 Phase 9a (T081, research R-23 decision 3; FR-037, FR-039) — what `orders` asks of
 * `product_visibility_rules`: whether an administrator may put these lines on an order. The shared
 * `degrades-without` shell (`createDegradingAdminProductVisibility`, contracts) decides the owner's
 * absence in front of the port — absent, every scope is the system's and nothing is refused — and a
 * call made while it is present is not caught (TM-3 (4)): a scope that cannot be read answers 5xx,
 * never an unchecked order.
 */
export interface OrderLineVisibility {
  /**
   * Resolves when the administrator may order every line; otherwise throws `422
   * PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details = [{ path }]` (raised by the port, TM-15).
   * `{ kind: 'system' }` is the named system scope and refuses nothing; an administrator is never
   * inferred from a missing id (security review 3a).
   */
  assertLinesInCategory(operator: AdminLineCheckOperator, lines: readonly OrderLineRef[]): Promise<void>;
}

export function createOrderLineVisibility(deps: {
  isPresent: () => boolean;
  port: () => AdminProductVisibilityPort;
}): OrderLineVisibility {
  const base = createDegradingAdminProductVisibility(deps);
  return {
    async assertLinesInCategory(operator, lines) {
      if (lines.length === 0) return;
      const scope = await lineCheckScope(base, operator);
      await base.assertLinesInCategory(
        scope,
        lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, path: line.path })),
      );
    },
  };
}

/** `items` as the refusal names them: `items.<i>` by their index in the list given. */
export function orderLineRefs(items: ReadonlyArray<{ productId: string; variantId?: string | null | undefined }>): OrderLineRef[] {
  return items.map((item, index) => ({ productId: item.productId, variantId: item.variantId ?? null, path: `items.${index}` }));
}

/**
 * The check as a service runs it for an administrator's request. A service composed without the
 * dependency (a unit test's) refuses an administrator's lines rather than letting them through
 * unchecked; for the named system scope nothing is asked.
 */
export async function assertOrderLinesInCategory(
  visibility: OrderLineVisibility | undefined,
  operator: AdminLineCheckOperator,
  lines: readonly OrderLineRef[],
): Promise<void> {
  if (operator.kind === 'system') return;
  if (!visibility) {
    throw new Error('orders: the admin product visibility check is not composed, so an administrator’s order lines cannot be checked.');
  }
  await visibility.assertLinesInCategory(operator, lines);
}

/**
 * Spec 202 (review 3a) — whom a reorder's or a clone-to-quote's lines are checked for, said by
 * every caller: an administrator (or the named system) through {@link AdminLineCheckOperator}, or
 * `{ kind: 'buyer' }` for the storefront's own action, whose lines no category narrows. Required, so
 * a new caller cannot reach an unchecked write by leaving something out; no other option decides it.
 */
export type OrderLineCheck = AdminLineCheckOperator | { readonly kind: 'buyer' };

/** {@link assertOrderLinesInCategory} for an {@link OrderLineCheck}: a buyer's lines are not asked about. */
export async function assertOrderLinesFor(
  visibility: OrderLineVisibility | undefined,
  lineCheck: OrderLineCheck,
  lines: readonly OrderLineRef[],
): Promise<void> {
  if (lineCheck.kind === 'buyer') return;
  await assertOrderLinesInCategory(visibility, lineCheck, lines);
}
