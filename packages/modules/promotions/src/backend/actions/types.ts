import type { CartLine, PromotionAction } from '@endora-commerce/contracts';

/**
 * The cart facts an action operates on. The engine clamps the returned
 * deltas so nothing goes below zero; individual actions also cap their own
 * subtotal delta defensively (FR-015).
 *
 * Issue #1350 (owner ruling 2026-11-16): a percent-off or free-unit action
 * computes on `grossSubtotal` and the lines' gross — what the buyer pays — and
 * caps there. Issue #1396 (owner ruling 2026-11-17): a "spend X" step counts
 * `grossSubtotal` too, and a fixed amount is capped at it. No built-in action
 * reads `subtotal`.
 */
export interface CartApplyContext {
  lines: readonly CartLine[];
  /**
   * The net goods subtotal less the discounts of earlier promotions. A discount
   * is a gross amount, so this is not a net after discount; read
   * `grossSubtotal` for what the buyer still pays.
   */
  subtotal: number;
  /** The goods gross (`vatByRate` over the line nets) still undiscounted by earlier promotions. */
  grossSubtotal: number;
  deliveryTotal: number;
  currency: string;
}

export interface DiscountResult {
  /** Amount removed from the cart subtotal (≥ 0). */
  discountSubtotalDelta: number;
  /** Amount removed from delivery (≥ 0; used by free_delivery). */
  discountDeliveryDelta: number;
  /**
   * Issue #926 — which lines the discount belongs to: one weight per line of
   * `ctx.lines`, in their order, 0 for a line it does not touch. An action
   * aimed at units answers their exact gross per line. The discount never goes
   * beyond these lines: what they no longer hold is not taken. Absent: the discount is on the
   * whole cart, and is spread by what the buyer still pays for each line.
   */
  lineWeights?: number[];
  /**
   * The same by product, for an action that does not tell apart two lines of
   * one product: the amount is spread over them by what the buyer still pays.
   * Read only when `lineWeights` is absent.
   */
  perLine?: { productId: string; variantId: string | null; amount: number }[];
}

/** Narrow the action union to the variant a definition handles. */
export type ActionConfigFor<T extends PromotionAction['type']> = Extract<PromotionAction, { type: T }>;

/** A registrable promotion action — built-in or contributed by another module (FR-012). */
export interface PromotionActionDefinition<C extends PromotionAction = PromotionAction> {
  type: C['type'];
  /** i18n key for the admin action picker. */
  labelKey: string;
  apply(config: C, ctx: CartApplyContext): DiscountResult;
}

export const NO_DISCOUNT: DiscountResult = { discountSubtotalDelta: 0, discountDeliveryDelta: 0 };
