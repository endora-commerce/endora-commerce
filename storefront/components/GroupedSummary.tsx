import type { ReactNode } from 'react';
import { formatMoney } from '../lib/i18n/money';
import { lineAmountHalfUp, type ProductVariantAxis } from '@endora-commerce/contracts';
import { linkedPrice, type LinkedPriceLabels } from '../lib/linked-price';
import { LocalizedAnchor } from '../lib/i18n/localized-link';
import { tForLocale } from '../lib/i18n/messages';
import { SetNotForSale, cannotBeOrdered, setMemberVariantName, type SetMemberVariant } from './set-member-variants';

/**
 * Feature 002 US5 — read-only summary of a grouped product's children
 * with a single "Add bundle to cart" CTA. Buyer cannot configure a
 * grouped product (research §US5: grouped = fixed contents, bundle =
 * configurable), except for the variant of a child sold in variants
 * (issue #3558): it is chosen here, and the set waits for all of them.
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
    /** On a product sold in variants: the ones to choose from. */
    variants?: SetMemberVariant[] | undefined;
    variantAxes?: ProductVariantAxis[] | undefined;
    priceVariesByVariant?: boolean | undefined;
  };
}

export function GroupedSummary(props: {
  items: GroupedSummaryItem[];
  addToCartLabel: string;
  /**
   * Server action that adds the whole set to the cart. Each child is submitted
   * as an `item` field encoded `productId:quantity`, or `productId:quantity:variantId`;
   * the action loops over them and adds one cart line per child. An empty `item` is a
   * child whose variant was not chosen.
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
  const t = tForLocale(props.locale ?? 'en-US');
  const missing = props.items.find((item) => cannotBeOrdered(item.product));

  const contents = (
    <>
      <ul className="m-0 flex list-none flex-col gap-2 rounded-md border border-line p-[12px]">
        {props.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-mono text-muted">{item.quantity} ×</span>
            <LocalizedAnchor href={`/p/${item.product.slug}`} className="text-fg hover:text-accent-text">
              {item.product.name}
            </LocalizedAnchor>
            {item.product.price ? (
              <span className="ml-auto font-mono font-medium text-fg">
                {item.product.priceVariesByVariant ? (
                  <span className="text-[11px] font-normal text-muted">{t('product.priceFromVariants')} </span>
                ) : null}
                <LineAmount
                  item={item}
                  price={item.product.price}
                  netLabel={props.netLabel}
                  grossLabel={props.grossLabel}
                  {...(props.locale ? { locale: props.locale } : {})}
                />
              </span>
            ) : null}
            {item.product.variants && item.product.variants.length > 0 ? (
              <label className="flex w-full flex-col gap-1">
                <span className="text-muted">{t('card.chooseVariant')}</span>
                <select
                  name="item"
                  required
                  defaultValue=""
                  aria-label={`${t('card.chooseVariant')}: ${item.product.name}`}
                  className="w-full rounded-sm border border-line px-[8px] py-[6px]"
                >
                  <option value="">—</option>
                  {item.product.variants.map((variant) => (
                    <option key={variant.id} value={`${item.product.id}:${item.quantity}:${variant.id}`}>
                      {setMemberVariantName(variant, item.product.variantAxes, props.locale ?? 'en-US')}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
  if (missing) {
    return (
      <div className="flex flex-col gap-3">
        {contents}
        <SetNotForSale part={missing.product.name} locale={props.locale ?? 'en-US'} />
      </div>
    );
  }

  return (
    <form action={props.addToCartAction} className="flex flex-col gap-3">
      {contents}
      {props.items.map((item) =>
        item.product.variants ? null : (
          <input key={item.id} type="hidden" name="item" value={`${item.product.id}:${item.quantity}`} />
        ),
      )}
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
