import type { ReactNode } from 'react';
import type { DisplayMode } from '@endora-commerce/contracts';
import { formatMoney } from '../lib/i18n/money';
import { BaseSalePriceBlock } from './pricing/BaseSalePriceBlock';
import { LocalizedAnchor } from '../lib/i18n/localized-link';

/**
 * VariantPicker — server-rendered variant selector for configurable
 * Products (T050, feature 002 spec.md US2).
 *
 * Renders the full matrix of variants as a fieldset of clickable links,
 * each pointing at the product page with `?variant=<sku>` so the picker
 * works even with JS disabled (Constitution Principle VII —
 * SSR-first, no JS required for catalog browsing).
 *
 * Each variant shows:
 *   - the localized attribute combination (e.g. "M / Red")
 *   - SKU as small caption
 *   - a stock badge if set
 *
 * **Each variant's resolved price** (feature 160, FR-031), when the page
 * passes one: the price the cart will charge for that variant, resolved by the
 * price books. It never prints `product_variants.price_override`, which no
 * price list ever read (D-287 P0).
 *
 * The currently-selected variant (matched against the `variant` URL query
 * parameter resolved by the parent page) gets `aria-current="true"`.
 */

interface Variant {
  id: string;
  sku: string;
  variantAttributeValues: Record<string, unknown>;
  stockLevel?: number | null;
  /** Feature 160 — the variant's resolved unit price for this viewer; `null` when unpriced. */
  price?: { amount: string; currency: string } | null;
}

export interface VariantPickerProps {
  productSlug: string;
  /** Feature 160 — the locale prices are formatted in. */
  locale?: string;
  /** How this page shows the product's price; the selected variant's price follows it when it is gross. */
  displayMode?: DisplayMode | undefined;
  /** The product's VAT rate, which its variants share; `null`: no gross, and the price is labelled net. */
  vatRate?: number | null;
  variants: Variant[];
  /** SKU of the variant currently chosen (e.g. from `?variant=...`). */
  selectedSku?: string | null;
  /** Localized labels for the picker (parent passes the i18n bundle). */
  labels: {
    heading: string;
    sku: string;
    stockLevel: string;
    outOfStock: string;
    selectThisVariant: string;
  };
}

export function VariantPicker({
  productSlug,
  locale = 'pl-PL',
  displayMode,
  vatRate = null,
  variants,
  selectedSku,
  labels,
}: VariantPickerProps): ReactNode {
  if (variants.length === 0) return null;

  return (
    <fieldset className="mt-6 rounded-md border border-line p-[16px]">
      <legend className="font-semibold">{labels.heading}</legend>
      <ul className="m-0 grid list-none gap-2 p-0">
        {variants.map((v) => {
          const isSelected = selectedSku === v.sku;
          const description = describeAttributeValues(v.variantAttributeValues);
          const outOfStock = v.stockLevel != null && v.stockLevel <= 0;
          return (
            <li key={v.id}>
              <LocalizedAnchor
                href={`/p/${productSlug}?variant=${encodeURIComponent(v.sku)}`}
                aria-current={isSelected ? 'true' : undefined}
                aria-disabled={outOfStock ? 'true' : undefined}
                title={
                  outOfStock
                    ? labels.outOfStock
                    : isSelected
                      ? labels.selectThisVariant
                      : undefined
                }
                className={`flex flex-col gap-1 p-[8px] text-inherit no-underline ${
                  isSelected ? 'border-2 border-current' : 'border border-line'
                } ${outOfStock ? 'pointer-events-none bg-surface-alt' : 'bg-transparent'}`}
                rel="nofollow"
              >
                <span className={isSelected ? 'font-semibold' : 'font-normal'}>{description}</span>
                <span className="text-[0.875rem] text-muted">
                  {labels.sku}: <code>{v.sku}</code>
                </span>
                {v.price && displayMode === 'gross_only' ? (
                  <div data-testid={`variant-price-${v.sku}`}>
                    <BaseSalePriceBlock basePrice={v.price} displayMode={displayMode} locale={locale} vatRate={vatRate} variant="card" />
                  </div>
                ) : v.price ? (
                  <span data-testid={`variant-price-${v.sku}`} className="font-mono text-[0.875rem] font-semibold">
                    {formatMoney(Number(v.price.amount), v.price.currency, locale, { unitPrice: true })}
                  </span>
                ) : null}
                {v.stockLevel != null ? (
                  <span className="text-[0.875rem]">
                    {outOfStock ? labels.outOfStock : `${labels.stockLevel}: ${v.stockLevel}`}
                  </span>
                ) : null}
              </LocalizedAnchor>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

function describeAttributeValues(values: Record<string, unknown>): string {
  const entries = Object.entries(values);
  if (entries.length === 0) return '—';
  return entries
    .map(([key, value]) => `${capitalize(key)}: ${formatValue(value)}`)
    .join(' · ');
}

function capitalize(s: string): string {
  if (s.length === 0) return s;
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) return value.join(', ');
  return JSON.stringify(value);
}
