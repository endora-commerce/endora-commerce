import type { ReactNode } from 'react';
import { formatMoney } from '../lib/i18n/money';
import { toAbsoluteAssetUrl } from '../lib/asset-url';
import { linkedPrice, type LinkedPriceLabels } from '../lib/linked-price';
import { LocalizedAnchor } from '../lib/i18n/localized-link';

/**
 * Feature 002 US4 — Related + Up-sell sections rendered after the
 * attribute table on the PDP. Cross-sell entries are NOT rendered here:
 * they belong on the cart page (CrossSellSection). Backend pre-filters
 * inactive targets and channel-restricted ones, so the component just
 * renders what it gets.
 *
 * "See all" affordance: the backend caps related at 8 / up-sell at 4
 * (spec.md US4 Assumptions). When more exist, the component shows a
 * link to the full listing — but the canonical UX renders only what's
 * provided.
 */

export interface ProductLinkSummary {
  id: string;
  kind: 'related' | 'up_sell' | 'cross_sell';
  position: number;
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

export interface ProductLinksLabels {
  related: string;
  upSell: string;
  seeAll: string;
}

function LinkCard({
  link,
  locale,
  labels,
}: {
  link: ProductLinkSummary;
  locale?: string | undefined;
  labels: LinkedPriceLabels;
}): ReactNode {
  const { price, vatRate } = link.product;
  const shown = price ? linkedPrice(price.amount, vatRate, labels, { unitPrice: true }) : null;
  return (
    <li className="overflow-hidden rounded-md border border-line bg-surface transition hover:border-[var(--ink-700)] hover:shadow-sm">
      <LocalizedAnchor
        href={`/p/${link.product.slug}`}
        className="flex flex-col gap-1.5 p-[10px] text-inherit"
      >
        {link.product.primaryAssetUrl ? (
          <img
            src={toAbsoluteAssetUrl(link.product.primaryAssetUrl)}
            alt=""
            className="aspect-square w-full rounded-sm bg-surface-alt object-contain"
            loading="lazy"
          />
        ) : (
          <div className="aspect-square w-full rounded-sm bg-surface-alt" />
        )}
        <span className="line-clamp-2 text-[12px] font-medium leading-[1.3] text-fg">
          {link.product.name}
        </span>
        {price && shown ? (
          <span className="font-mono text-[12px] font-medium text-accent-text">
            {formatMoney(shown.amount, price.currency, locale, { unitPrice: true })}
            {shown.label ? <span className="text-[11px] font-normal text-muted"> {shown.label}</span> : null}
          </span>
        ) : null}
      </LocalizedAnchor>
    </li>
  );
}

export function ProductLinksSections(props: {
  related: ProductLinkSummary[];
  upSell: ProductLinkSummary[];
  labels: ProductLinksLabels;
  /** Active Sales Channel display locale (e.g. `pl-PL`). */
  locale?: string;
  /** The word beside a net price; set on a store that shows gross prices, alone or beside the net. */
  netLabel?: string | undefined;
  /** Set on a store that shows gross prices only: a tile shows the gross where its rate is known. */
  grossLabel?: string | undefined;
}): ReactNode {
  if (props.related.length === 0 && props.upSell.length === 0) return null;

  return (
    <div className="mt-8 flex flex-col gap-8">
      {props.related.length > 0 ? (
        <section data-kind="related">
          <h2 className="mb-3 text-[14px] font-semibold uppercase tracking-[0.04em] text-muted">
            {props.labels.related}
          </h2>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 p-0">
            {props.related.map((link) => (
              <LinkCard key={link.id} link={link} locale={props.locale} labels={props} />
            ))}
          </ul>
        </section>
      ) : null}
      {props.upSell.length > 0 ? (
        <section data-kind="up-sell">
          <h2 className="mb-3 text-[14px] font-semibold uppercase tracking-[0.04em] text-muted">
            {props.labels.upSell}
          </h2>
          <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 p-0">
            {props.upSell.map((link) => (
              <LinkCard key={link.id} link={link} locale={props.locale} labels={props} />
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
