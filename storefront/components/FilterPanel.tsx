import type { ReactNode } from 'react';
import type { FilterDefinition } from '@endora-commerce/contracts';
import { tForLocale } from '../lib/i18n/messages';
import { format } from '../lib/i18n/format';
import { formatCount } from '../lib/orderMinimum';
import { LocalizedLink } from '../lib/i18n/localized-link';
import { ListingFilterForm } from './ListingFilterForm';

export interface FilterPanelProps {
  /** `null`: the backend could not count them in time. The panel says so and keeps the selection. */
  filters: FilterDefinition[] | null;
  selected: Record<string, string[]>;
  baseQuery: Record<string, string>;
  basePath: string;
  locale: string;
  /**
   * Feature 044 / US2 — when reused inside the mobile filter sheet the
   * sheet's footer owns the apply action, so the panel's own submit button
   * and the sticky/border chrome are suppressed to avoid a double control.
   */
  variant?: 'sidebar' | 'sheet';
  /**
   * Feature 086 / FR-023 — whether this page may be narrowed by price, as the
   * **server** answered it on the listing response. The panel renders no range
   * control when it may not; it never infers the answer from the display mode,
   * which it cannot see.
   */
  priceRange?: boolean;
  /** Which prices the bounds compare, for the heading to say ({@link priceFieldBasis}); plain "Price" without one. */
  priceBasis?: 'net' | 'gross' | undefined;
  /** The bounds currently applied, so the inputs round-trip through the URL. */
  selectedPriceRange?: { min?: number | undefined; max?: number | undefined };
  /**
   * `specs/218-filter-landing-pages/` FR-015 — the address of the page a set of filter values has of its
   * own, or `null`. Asked for every link the panel builds to a filter state; a link that carries a
   * price bound is never asked about, no such page having one.
   */
  landingHref?: (selected: Record<string, string[]>) => string | null;
  /** Where the form submits to; the page itself when absent. */
  formAction?: string;
}

const PRICE_HEADINGS = {
  net: 'catalog.price.headingNet',
  gross: 'catalog.price.headingGross',
  unnamed: 'catalog.price.heading',
} as const;

/**
 * Industria-themed filter panel. Submits as a plain HTML form so it
 * works without JavaScript (Principle VII / FR-103). Active filter
 * values are highlighted via the `selected` map; the panel auto-renders
 * an "active filters" chip group so customers can see what's applied
 * at a glance.
 *
 * `basePath` is the route this filter panel sits on (e.g. "/catalog"
 * or "/c/lozyska"). It's used to build "Wyczyść" and per-chip ✕ remove
 * links that drop one (or all) filter param from the URL while keeping
 * the rest of `baseQuery` intact.
 */
export function FilterPanel(props: FilterPanelProps): ReactNode {
  const t = tForLocale(props.locale);
  const showPriceRange = props.priceRange === true;
  if (props.filters?.length === 0 && !showPriceRange) return null;

  const inSheet = props.variant === 'sheet';
  const activeChips = collectActiveChips(props.filters ?? [], props.selected);
  // Without their definitions the selected values have no labels, so they are counted, not named.
  const selectedCount = Object.values(props.selected).reduce((n, values) => n + values.length, 0);
  const activeCount = props.filters === null ? selectedCount : activeChips.length;
  const clearAllHref = buildHref(props.basePath, props.baseQuery);
  const hasPriceBound = props.baseQuery['minPrice'] !== undefined || props.baseQuery['maxPrice'] !== undefined;
  const stateHref = (selected: Record<string, string[]>): string => {
    const landing = hasPriceBound ? null : (props.landingHref?.(selected) ?? null);
    return landing === null ? buildHref(props.basePath, props.baseQuery, selected) : buildHref(landing, props.baseQuery);
  };

  return (
    <aside
      className={
        inSheet
          ? 'self-start'
          : 'sticky top-[132px] self-start rounded-lg border border-line bg-surface p-[18px]'
      }
    >
      <div className="mb-[14px] flex items-center justify-between">
        <h3 className="text-[14px]">{t('catalog.filters')}</h3>
        {activeCount > 0 ? (
          <LocalizedLink className="text-[12px] text-accent-text hover:text-accent-text-hover" href={clearAllHref}>
            {t('commerce.listing.clearFilters')}
          </LocalizedLink>
        ) : null}
      </div>

      <ListingFilterForm action={props.formAction ?? ''}>
        {Object.entries(props.baseQuery)
          // A filter change leads to page 1 (`specs/221-numbered-pagination/`
          // FR-032), so `page` is not replayed.
          .filter(([k]) => k !== 'page')
          // The two price bounds have real inputs below when the control is
          // shown; replaying them as hidden fields too would submit each name
          // twice and let the stale value win.
          .filter(([k]) => !(showPriceRange && (k === 'minPrice' || k === 'maxPrice')))
          .map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}

        {props.filters === null
          ? Object.entries(props.selected).flatMap(([key, values]) =>
              values.map((value) => <input key={`${key}:${value}`} type="hidden" name={`filter[attr.${key}]`} value={value} />),
            )
          : null}

        {activeCount > 0 ? (
          <div className="pt-0">
            <h4 className="mb-[10px] text-[12px] font-medium uppercase tracking-[0.06em] text-muted">
              {format(t('commerce.listing.activeFilters'), { count: formatCount(activeCount, props.locale) })}
            </h4>
            <div className="flex flex-wrap gap-[5px]">
              {activeChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--brand-100)] bg-accent-soft py-[4px] pr-[4px] pl-[8px] font-mono text-[11px] text-accent"
                >
                  {chip.label}
                  <LocalizedLink
                    href={stateHref(omitFilter(props.selected, chip.attributeKey, chip.value))}
                    aria-label={format(t('commerce.listing.removeFilterNamed'), { filter: chip.label })}
                    title={t('commerce.listing.removeFilter')}
                    className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full text-accent hover:bg-[var(--brand-100)]"
                  >
                    <XIcon />
                  </LocalizedLink>
                </span>
              ))}
            </div>
          </div>
        ) : null}

        {showPriceRange ? (
          // A group named by its heading, so that "From" and "To" are announced with the prices they compare.
          <div className="border-t border-line py-[14px]">
            <fieldset className="min-w-0">
              <legend>
                <h4 className="mb-[10px] text-[12px] font-medium uppercase tracking-[0.06em] text-muted">
                  {t(PRICE_HEADINGS[props.priceBasis ?? 'unnamed'])}
                </h4>
              </legend>
              <div className="flex items-center gap-2">
                <label className="flex flex-1 items-center gap-1 text-[12px] text-fg-soft">
                  <span className="w-[26px] shrink-0">{t('catalog.price.min')}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    name="minPrice"
                    aria-label={t('catalog.price.min')}
                    defaultValue={props.selectedPriceRange?.min ?? ''}
                    className="w-full rounded-sm border border-line bg-surface px-[8px] py-[5px] font-mono text-[12px] text-fg"
                  />
                </label>
                <label className="flex flex-1 items-center gap-1 text-[12px] text-fg-soft">
                  <span className="w-[26px] shrink-0">{t('catalog.price.max')}</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    name="maxPrice"
                    aria-label={t('catalog.price.max')}
                    defaultValue={props.selectedPriceRange?.max ?? ''}
                    className="w-full rounded-sm border border-line bg-surface px-[8px] py-[5px] font-mono text-[12px] text-fg"
                  />
                </label>
              </div>
            </fieldset>
          </div>
        ) : null}

        {props.filters === null ? <p className="border-t border-line py-[14px] text-[13px] text-fg-soft">{t('commerce.listing.filtersUnavailable')}</p> : null}

        {(props.filters ?? []).map((filter) => (
          <div key={filter.attributeKey} className="border-t border-line py-[14px]">
            <h4 className="mb-[10px] flex items-center justify-between text-[12px] font-medium uppercase tracking-[0.06em] text-muted">
              {filter.label}
              <span className="inline-flex items-center text-line-strong" aria-hidden="true">
                <ChevDownIcon />
              </span>
            </h4>
            {(filter.options ?? []).map((opt) => {
              const active = (props.selected[filter.attributeKey] ?? []).includes(
                opt.value,
              );
              return (
                <label
                  key={opt.value}
                  className="flex cursor-pointer items-center justify-between py-[5px] text-[13px]"
                >
                  <span className="inline-flex items-center gap-2 text-fg-soft">
                    <input
                      type="checkbox"
                      name={`filter[attr.${filter.attributeKey}]`}
                      value={opt.value}
                      defaultChecked={active}
                      className="accent-accent"
                    />
                    {opt.label}
                  </span>
                  <span className="font-mono text-[11px] text-subtle">
                    {formatCount(opt.count, props.locale)}
                  </span>
                </label>
              );
            })}
          </div>
        ))}

        {inSheet || (props.filters === null && !showPriceRange) ? null : (
          <button type="submit" className="btn btn--dark btn--block mt-[14px]">
            {t('common.searchAction')}
          </button>
        )}
      </ListingFilterForm>
    </aside>
  );
}

interface ActiveChip {
  key: string;
  attributeKey: string;
  value: string;
  label: string;
}

function collectActiveChips(
  filters: FilterDefinition[],
  selected: Record<string, string[]>,
): ActiveChip[] {
  const chips: ActiveChip[] = [];
  for (const filter of filters) {
    const values = selected[filter.attributeKey] ?? [];
    for (const value of values) {
      const opt = (filter.options ?? []).find((o) => o.value === value);
      chips.push({
        key: `${filter.attributeKey}:${value}`,
        attributeKey: filter.attributeKey,
        value,
        label: opt?.label ?? value,
      });
    }
  }
  return chips;
}

function omitFilter(
  selected: Record<string, string[]>,
  attributeKey: string,
  value: string,
): Record<string, string[]> {
  const next: Record<string, string[]> = {};
  for (const [k, vs] of Object.entries(selected)) {
    if (k === attributeKey) {
      const remaining = vs.filter((v) => v !== value);
      if (remaining.length > 0) next[k] = remaining;
    } else {
      next[k] = vs;
    }
  }
  return next;
}

function buildHref(
  basePath: string,
  baseQuery: Record<string, string>,
  selected: Record<string, string[]> = {},
): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(baseQuery)) {
    // `cursor` and `page` are paging state — discard them when filters change
    // so the listing rewinds to page 1 (`specs/221-numbered-pagination/` FR-032).
    if (k === 'cursor' || k === 'page') continue;
    params.set(k, v);
  }
  for (const [key, values] of Object.entries(selected)) {
    for (const value of values) {
      params.append(`filter[attr.${key}]`, value);
    }
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function svg(children: ReactNode, size = 13): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

function XIcon(): ReactNode {
  return svg(
    <>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </>,
    11,
  );
}

function ChevDownIcon(): ReactNode {
  return svg(<polyline points="6 9 12 15 18 9" />, 13);
}
