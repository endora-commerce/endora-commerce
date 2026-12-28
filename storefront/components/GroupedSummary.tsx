import type { ReactNode } from 'react';
import { formatMoney } from '../lib/i18n/money';
import { lineAmountHalfUp } from '@endora-commerce/contracts';
import { linkedPrice, type LinkedPriceLabels } from '../lib/linked-price';
import { LocalizedAnchor } from '../lib/i18n/localized-link';

/**
 * Feature 002 US5 — read-only summary of a grouped product's children
 * with a single "Add bundle to cart" CTA. Buyer cannot configure a
 * grouped product (research §US5: grouped = fixed contents, bundle =
 * configurable).
 */

export interface GroupedSummaryItem {
  id: string;
  position: number;
  quantity: number;
  product: {
    id: string;
    sku: string;
    slug: string;
    name: string;
    primaryAssetUrl: string | null;
    price: { amount: number; currency: string } | null;
    /** The buyer's VAT rate for this product, a fraction; absent from an older backend. */
    vatRate?: number | null | undefined;
  };
}

export function GroupedSummary(props: {
  items: GroupedSummaryItem[];
  addToCartLabel: string;
  /**
   * Server action that adds the whole set to the cart. Each child is submitted
   * as a hidden `item` field encoded `productId:quantity`; the action loops
   * over them and adds one cart line per child.
   */
  addToCartAction: (formData: FormData) => void | Promise<void>;
  /** Active Sales Channel display locale (e.g. `pl-PL`). */
  locale?: string;
  /** The word beside a net price; set on a store that shows gross prices, alone or beside the net. */
  netLabel?: string | undefined;
  /** Set on a store that shows gross prices only: a line shows the gross where its rate is known. */
  grossLabel?: string | undefined;
}): ReactNode {
  if (props.items.length === 0) return null;

  return (
    <form action={props.addToCartAction} className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-2 rounded-md border border-line p-[12px]">
        {props.items.map((item) => (
          <li key={item.id} className="flex items-center gap-2 text-[13px]">
            <span className="font-mono text-muted">{item.quantity} ×</span>
            <LocalizedAnchor href={`/p/${item.product.slug}`} className="text-fg hover:text-accent-text">
              {item.product.name}
            </LocalizedAnchor>
            {item.product.price ? (
              <span className="ml-auto font-mono font-medium text-fg">
                <LineAmount
                  item={item}
                  price={item.product.price}
                  netLabel={props.netLabel}
                  grossLabel={props.grossLabel}
                  {...(props.locale ? { locale: props.locale } : {})}
                />
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {props.items.map((item) => (
        <input
          key={item.id}
          type="hidden"
          name="item"
          value={`${item.product.id}:${item.quantity}`}
        />
      ))}
      <button type="submit" className="b2b-cta">
        {props.addToCartLabel}
      </button>
    </form>
  );
}

/** A line's amount: the price times the quantity, rounded to the cent, then its gross where the store shows gross prices. */
function LineAmount(
  props: { item: GroupedSummaryItem; price: { amount: number; currency: string }; locale?: string } & LinkedPriceLabels,
): ReactNode {
  const { item, price } = props;
  const shown = linkedPrice(Number(lineAmountHalfUp(price.amount, item.quantity)), item.product.vatRate, props);
  return (
    <>
      {formatMoney(shown.amount, price.currency, props.locale)}
      {shown.label ? <span className="text-[11px] font-normal text-muted"> {shown.label}</span> : null}
    </>
  );
}
