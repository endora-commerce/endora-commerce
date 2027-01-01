import type { ReactNode } from 'react';
import { formatMoney } from '../lib/i18n/money';
import { linkedPrice, type LinkedPriceLabels } from '../lib/linked-price';
import { LocalizedAnchor } from '../lib/i18n/localized-link';

/**
 * UpsellStrip — Industria-themed up-sell card grid (feature 027 US1).
 *
 * Server-component-friendly. Renders nothing when the list is empty.
 * Used below the cart card.
 */

export interface UpsellLineViewModel {
  productId: string;
  productName: string;
  productSlug: string;
  unitPrice: { amount: number; currency: string } | null;
  /** The variants differ in price and `unitPrice` is the lowest. */
  priceVariesByVariant?: boolean | undefined;
  /** The VAT rate this basket is charged for the product, a fraction; absent from an older backend. */
  vatRate?: number | null | undefined;
}

interface UpsellStripProps {
  upsells: UpsellLineViewModel[];
  /** Active Sales Channel display locale (e.g. `pl-PL`). */
  locale?: string;
  strings: {
    heading: string;
    noPriceLabel: string;
    /** Said before the lowest price of a product whose variants differ in price. */
    fromVariantsLabel: string;
  } & LinkedPriceLabels;
}

export function UpsellStrip({ upsells, locale, strings }: UpsellStripProps): ReactNode {
  if (upsells.length === 0) return null;
  return (
    <section className="mt-[28px]" aria-label={strings.heading}>
      <div className="mb-3 flex items-end justify-between">
        <h2 className="m-0 text-[14px] font-semibold uppercase tracking-[0.04em] text-muted">
          {strings.heading}
        </h2>
      </div>
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3 p-0">
        {upsells.map((u) => (
          <li
            key={u.productId}
            className="rounded-md border border-line bg-surface p-[14px] transition hover:border-[var(--ink-700)] hover:shadow-sm"
          >
            <LocalizedAnchor href={`/p/${u.productSlug}`} className="flex flex-col gap-1.5 text-inherit">
              <span className="line-clamp-2 text-[13px] font-medium leading-[1.3] text-fg">
                {u.productName}
              </span>
              <span
                className={
                  u.unitPrice
                    ? 'font-mono text-[13px] font-medium text-accent-text'
                    : 'font-mono text-[13px] font-normal italic text-muted'
                }
              >
                {u.unitPrice && u.priceVariesByVariant ? (
                  <span className="block text-[11px] font-normal text-muted">{strings.fromVariantsLabel}</span>
                ) : null}
                {u.unitPrice ? (
                  <UpsellPrice price={u.unitPrice} vatRate={u.vatRate} locale={locale} labels={strings} />
                ) : (
                  strings.noPriceLabel
                )}
              </span>
            </LocalizedAnchor>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A unit price: its significant places, up to four (owner ruling of 2026-10-25). */
function UpsellPrice(props: {
  price: { amount: number; currency: string };
  vatRate: number | null | undefined;
  locale: string | undefined;
  labels: LinkedPriceLabels;
}): ReactNode {
  const shown = linkedPrice(props.price.amount, props.vatRate, props.labels, { unitPrice: true });
  return (
    <>
      {formatMoney(shown.amount, props.price.currency, props.locale, { unitPrice: true })}
      {shown.label ? <span className="text-[11px] font-normal text-muted"> {shown.label}</span> : null}
    </>
  );
}
