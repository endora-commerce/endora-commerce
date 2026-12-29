import { decodeCarried, encodeCarried, type CarriedReport } from '../batchReport';
import type { OrderItem } from '../api/orders';
import type { MessageKey } from '../i18n/messages';

/**
 * Issue #3558 — the lines of an earlier order that ordering again left out, carried to the order's page
 * as ids and reason codes (`?leftOut=`). The page takes the names from the order itself, so the
 * address cannot put a text on it.
 */
const REASON_KEYS = {
  discontinued: 'commerce.cart.dropped.reason.notPurchasable',
  out_of_catalog_scope: 'commerce.cart.dropped.reason.notPurchasable',
  out_of_stock: 'commerce.cart.dropped.reason.outOfStock',
  no_price: 'commerce.cart.dropped.reason.noPriceInCustomerList',
  composite_product: 'commerce.cart.dropped.reason.compositeProduct',
  variant_required: 'commerce.cart.dropped.reason.variantRequired',
  variant_unavailable: 'commerce.cart.dropped.reason.variantUnavailable',
} as const satisfies Record<string, MessageKey>;

interface LeftOutLine {
  productId: string;
  variantId: string | null;
  reason: string;
}

function isLeftOutLine(value: unknown): value is LeftOutLine {
  if (typeof value !== 'object' || value === null) return false;
  const { productId, variantId, reason } = value as Record<string, unknown>;
  return typeof productId === 'string' && (variantId === null || typeof variantId === 'string') && typeof reason === 'string';
}

export function encodeLeftOut(lines: ReadonlyArray<{ productId: string; variantId?: string | null; reason: string }>): string {
  return encodeCarried<LeftOutLine>(lines, (line) => {
    const { productId, variantId, reason } = line as (typeof lines)[number];
    return { productId, variantId: variantId ?? null, reason };
  });
}

export interface LeftOutView {
  name: string;
  /** The product's page, where a variant is chosen; `null` when it cannot be opened. */
  slug: string | null;
  reasonKey: MessageKey;
}

/** What `?leftOut=` says about this order; a line that is not the order's is dropped. */
export function readLeftOut(raw: string | undefined, items: readonly OrderItem[]): CarriedReport<LeftOutView> {
  const { lines, more } = decodeCarried(raw, isLeftOutLine);
  return {
    more,
    lines: lines.flatMap((line) => {
      const item = items.find((entry) => entry.productId === line.productId && (entry.variantId ?? null) === line.variantId);
      if (!item) return [];
      const variant = item.variantSnapshot;
      return [
        {
          name: variant ? `${item.productSnapshot.name} (${variant.label || variant.sku})` : item.productSnapshot.name,
          slug: item.productSlug ?? null,
          reasonKey: Object.hasOwn(REASON_KEYS, line.reason)
            ? REASON_KEYS[line.reason as keyof typeof REASON_KEYS]
            : 'commerce.cart.dropped.reason.notPurchasable',
        },
      ];
    }),
  };
}
