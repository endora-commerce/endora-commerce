import type { ReactNode } from 'react';
import type { ProductSummary } from '@endora-commerce/contracts';
import { tForLocale } from '../lib/i18n/messages';
import { format } from '../lib/i18n/format';
import { formatCount } from '../lib/orderMinimum';
import { formatMoney, grossUnitPriceFromNet } from '../lib/i18n/money';
import { LocalizedLink } from '../lib/i18n/localized-link';
import type { ModuleActionPresence } from '../lib/module-action-presence';
import type { ProductRatings } from '../lib/reviews/product-reviews-read';
import { BaseSalePriceBlock } from './pricing/BaseSalePriceBlock';
import { ProductRating } from './reviews/RatingSummary';

/**
 * List-view row for the catalog. Same data surface as `<ProductCard>`,
 * laid out horizontally per the Industria `product-row` design:
 * media · main (sku + name) · stock · price · actions.
 *
 * Migrated to Tailwind utilities (feature 041). Reuses the shared
 * `.industria-stock` atom (kept as an @apply component class).
 */
export function ProductRow(props: {
  product: ProductSummary;
  locale: string;
  /**
   * @deprecated Use `product.vatRate`, the buyer's rate the catalogue read resolves (issue #852).
   * Kept so a caller written against the old prop contract still compiles (`THEMING.md`); when
   * passed it overrides `product.vatRate`.
   */
  vatRate?: number | null;
  /** Which action modules are present (issue #672): an unpriced row invites a quote only while `quote_requests` is. */
  presence: ModuleActionPresence;
  /** The product's average rating, as a link to its reviews; nothing is shown without one. */
  rating?: ProductRatings[string] | undefined;
}): ReactNode {
  const { product, locale, presence } = props;
  // Issue #852 — the product's own rate for this buyer, as the catalogue read
  // resolved it; none, and the row shows the net, labelled net.
  const vatRate = (props.vatRate !== undefined ? props.vatRate : product.vatRate) ?? null;
  const t = tForLocale(locale);

  // A unit price: its significant places, up to four (owner ruling of 2026-10-25).
  const fmtCurrency = (amount: number): string =>
    formatMoney(amount, product.price!.currency, locale, { unitPrice: true });

  const priceFmt = product.price ? fmtCurrency(product.price.amount) : null;
  // Derived through the shared seam, so the list and grid views agree and both
  // are corrected in one place. `null` price and price `0` stay distinct: the
  // first renders no figure at all, the second renders zero.
  const gross = product.price ? grossUnitPriceFromNet(product.price.amount, vatRate) : null;
  const grossFmt = gross === null ? null : fmtCurrency(gross);

  // On a store that shows gross prices the row renders the product's resolution through the block the
  // product page uses, as the card does.
  const own = product.resolvedPrice?.displayMode === 'gross_only' ? product.resolvedPrice : null;

  return (
    <article className="grid grid-cols-[88px_minmax(0,1fr)_170px_170px_130px] items-center gap-[20px] rounded-md border border-line bg-surface p-[16px] transition hover:border-[var(--ink-700)] hover:shadow-sm max-[920px]:grid-cols-[64px_minmax(0,1fr)]">
      <LocalizedLink
        href={`/p/${product.slug}`}
        className="grid aspect-square w-full place-items-center overflow-hidden rounded-sm border border-line bg-surface-alt"
        aria-label={product.name}
      >
        {product.primaryAssetUrl ? (
          <img
            src={product.primaryAssetUrl}
            alt={product.name}
            loading="lazy"
            className="h-full w-full object-contain p-[6px]"
          />
        ) : null}
      </LocalizedLink>
      <div className="min-w-0">
        <div className="flex gap-[6px] font-mono text-[11px] text-muted">
          <span className="font-medium text-fg-soft">{product.sku}</span>
        </div>
        <h3 className="mt-[4px] mb-[6px] text-[14px] font-semibold text-fg">
          <LocalizedLink href={`/p/${product.slug}`} className="text-inherit hover:text-accent-text">
            {product.name}
          </LocalizedLink>
        </h3>
        {props.rating ? <ProductRating rating={props.rating} href={`/p/${product.slug}#reviews`} locale={locale} t={t} /> : null}
      </div>
      <div className="max-[920px]:col-start-2">{renderStock(product, t, locale)}</div>
      <div className="text-right max-[920px]:col-start-2 max-[920px]:text-left">
        {own?.basePrice ? (
          <>
            <div className="font-mono text-[10px] uppercase tracking-[0.04em] text-subtle">
              {product.priceVariesByVariant ? t('product.priceFromVariants') : t('commerce.productCard.fromPerPiece')}
            </div>
            <BaseSalePriceBlock
              basePrice={own.basePrice}
              salePrice={own.salePrice}
              listPrice={own.listPrice ?? null}
              displayMode={own.displayMode}
              locale={locale}
              vatRate={vatRate}
              variant="listing"
            />
          </>
        ) : priceFmt ? (
          <>
            <div className="font-mono text-[10px] uppercase tracking-[0.04em] text-subtle">
              {t('commerce.productCard.fromPerPiece')}
            </div>
            <div className="font-mono text-[16px] font-semibold tracking-[-0.01em] text-fg">
              {priceFmt}
            </div>
            {grossFmt ? null : (
              <div className="font-mono text-[11px] text-muted">{t('commerce.common.net')}</div>
            )}
            {grossFmt ? (
              <div className="font-mono text-[11px] text-muted">
                {format(t('commerce.productCard.grossPrice'), { amount: grossFmt })}
              </div>
            ) : null}
          </>
        ) : (
          <div className="font-mono text-[13px] font-semibold tracking-[-0.01em] text-fg">
            {t(presence.quoteRequests ? 'product.requestQuote' : 'commerce.common.priceOnRequest')}
          </div>
        )}
      </div>
      <div className="flex justify-end max-[920px]:col-start-2 max-[920px]:justify-start">
        <LocalizedLink href={`/p/${product.slug}`} className="btn btn--outline btn--sm">
          {t('product.details')}
        </LocalizedLink>
      </div>
    </article>
  );
}

function renderStock(p: ProductSummary, t: ReturnType<typeof tForLocale>, locale: string): ReactNode {
  if (p.stockLevel !== null && p.stockLevel !== undefined) {
    if (p.stockLevel <= 0) {
      return (
        <span className="industria-stock industria-stock--out">
          <span className="dot" />
          {t('product.outOfStock')}
        </span>
      );
    }
    if (p.stockLevel < 10) {
      return (
        <span className="industria-stock industria-stock--low">
          <span className="dot" />
          {format(t('commerce.stock.low'), { count: formatCount(p.stockLevel, locale) })}
        </span>
      );
    }
    return (
      <span className="industria-stock industria-stock--in">
        <span className="dot" />
        {format(t('commerce.stock.pieces'), { count: formatCount(p.stockLevel, locale) })}
      </span>
    );
  }
  if (p.stockIndicator === 'out_of_stock') {
    return (
      <span className="industria-stock industria-stock--out">
        <span className="dot" />
        {t('product.outOfStock')}
      </span>
    );
  }
  if (p.stockIndicator === 'available') {
    return (
      <span className="industria-stock industria-stock--in">
        <span className="dot" />
        {t('product.inStock')}
      </span>
    );
  }
  if (p.stockIndicator === 'to_order') {
    return (
      <span className="industria-stock industria-stock--low">
        <span className="dot" />
        {t('commerce.stock.toOrder')}
      </span>
    );
  }
  return null;
}
