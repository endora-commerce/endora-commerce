'use client';

import { useRouter, usePathname } from 'next/navigation';
import { useMemo, useTransition, type ChangeEvent, type ReactNode } from 'react';
import type { ProductListSort } from '@endora-commerce/contracts';
import { format } from '../lib/i18n/format';
import { formatCount } from '../lib/orderMinimum';
import { useTranslator } from '../lib/i18n/translation-overrides';
import { startNavigation } from './NavigationFeedback';

/**
 * Optional mobile-only Filters trigger (the `MobileFilterSheet` element)
 * rendered at the start of the toolbar. It is `md:hidden` on its own, so it
 * never affects the desktop toolbar.
 */

/**
 * Bordered toolbar that sits between the catalog title and the product
 * grid. Mirrors `.toolbar` from the Industria design:
 *   left  — "Showing X–Y" hint (mono numerals)
 *   right — sort select + per-page select + grid/list viewmode toggle
 *
 * Stays in sync with the URL: changing any control re-pushes the
 * current pathname with the new param, and `useTransition` keeps the
 * UI responsive while the SSR re-render runs. `baseQuery` carries
 * search params we want to preserve across pushes (q, attribute
 * filters, etc.) — `cursor` is intentionally dropped so pagination
 * rewinds to page 1 when sort/limit/view changes. `page` is dropped by a
 * sort or page-size change and kept by a view change, which shows the same
 * products (`specs/221-numbered-pagination/` FR-032).
 */
export function CatalogToolbar(props: {
  shown: number;
  /**
   * `specs/221-numbered-pagination/` FR-015 — the page of a numbered listing
   * being shown, so the range line reads its positions in the whole listing
   * (`25–48` on page 2 of 24). 1 when not given.
   */
  page?: number;
  sort: ProductListSort;
  limit: 24 | 48 | 96;
  view: 'grid' | 'list';
  baseQuery: Record<string, string>;
  locale: string;
  /**
   * Feature 086 / FR-023 — whether this page may be ordered by price at all,
   * as the **server** answered it on this response.
   *
   * Never inferred here: `pricing.unauthenticated_display_mode = none` hides
   * prices until login, on one channel or on all of them, and a
   * storefront that guessed would guess wrong on exactly the deployments that
   * care. Offering an ordering the API refuses is a worse defect than offering
   * none, so `false` is the answer for an older backend that sends no
   * capability at all.
   */
  priceOrdering: boolean;
  /**
   * FR-024 — the note rendered under the toolbar whenever a price ordering or a
   * price range is active: the figures are unit prices, and quantity discounts
   * and promotions are applied in the cart. It is true of every listing card,
   * and it is shown *here* because this is where the buyer is looking at the
   * ordering rather than at a help page.
   */
  priceControlsActive: boolean;
  /** Issue #2678 — whether this page may be ordered by rating, as the server answered it. Without it no option is offered. */
  ratingOrdering?: boolean;
  /** Feature 044 / US2 — mobile Filters trigger rendered at the toolbar start. */
  filtersSlot?: ReactNode;
}): ReactNode {
  const t = useTranslator(props.locale);
  const router = useRouter();
  const pathname = usePathname() ?? '/catalog';
  const [pending, startTransition] = useTransition();

  const baseEntries = useMemo<Array<[string, string]>>(() => {
    return Object.entries(props.baseQuery).filter(([k]) => k !== 'cursor');
  }, [props.baseQuery]);

  const navigate = (overrides: Record<string, string>, keepPage = false): void => {
    const params = new URLSearchParams(baseEntries.filter(([k]) => keepPage || k !== 'page'));
    for (const [k, v] of Object.entries(overrides)) {
      if (v) params.set(k, v);
      else params.delete(k);
    }
    const qs = params.toString();
    const target = qs ? `${pathname}?${qs}` : pathname;
    // Issue #2876 — the progress bar. Outside the transition, which would hold the bar back until
    // the new listing is there; and not for the address already shown, which never commits.
    if (new URL(target, window.location.href).href !== window.location.href) startNavigation();
    startTransition(() => {
      router.push(target);
    });
  };

  const onSortChange = (e: ChangeEvent<HTMLSelectElement>): void => {
    const next = e.target.value;
    navigate({ sort: next === 'relevance' ? '' : next });
  };
  const onLimitChange = (e: ChangeEvent<HTMLSelectElement>): void => {
    const next = Number(e.target.value);
    navigate({ limit: next === 24 ? '' : String(next) });
  };
  const onViewChange = (next: 'grid' | 'list'): void => {
    navigate({ view: next === 'grid' ? '' : next }, true);
  };

  const from = ((props.page ?? 1) - 1) * props.limit + 1;
  const to = from + props.shown - 1;

  return (
    <>
    <div
      className="mb-[14px] flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-surface px-[16px] py-[12px] max-md:sticky max-md:top-[108px] max-md:z-20 max-md:px-[12px] max-md:py-[8px]"
      aria-busy={pending ? 'true' : undefined}
    >
      <div className="flex items-center gap-3 text-[13px] text-muted">
        {props.filtersSlot != null ? (
          <div key="filters-slot" className="contents">
            {props.filtersSlot}
          </div>
        ) : null}
        <span key="shown-count" className="max-md:text-[12px]">
          {props.shown === 0 ? (
            // Issue #1326 — an empty listing has no range to show ("1–0").
            t('commerce.listing.noResults')
          ) : (
            <>
              {t('commerce.listing.showing')}{' '}
              <strong className="font-mono font-semibold text-fg">
                {from}–{to}
              </strong>{' '}
              {/* The noun agrees with the number next to it, the range's end. */}
              <span className="max-md:hidden">{t.plural('commerce.listing.results', to)}</span>
            </>
          )}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <select
          className="industria-select"
          name="sort"
          // An ordering the page does not offer was not applied: the listing is in its default one.
          value={props.sort === '-rating' && !props.ratingOrdering ? 'relevance' : props.sort}
          onChange={onSortChange}
          aria-label={t('commerce.listing.sort.label')}
        >
          <option value="relevance">{t('commerce.listing.sort.relevance')}</option>
          <option value="-createdAt">{t('commerce.listing.sort.newest')}</option>
          <option value="name">{t('commerce.listing.sort.nameAsc')}</option>
          <option value="-name">{t('commerce.listing.sort.nameDesc')}</option>
          {props.priceOrdering ? (
            <option key="price" value="price">
              {t('catalog.sort.priceAsc')}
            </option>
          ) : null}
          {props.priceOrdering ? (
            <option key="-price" value="-price">
              {t('catalog.sort.priceDesc')}
            </option>
          ) : null}
          {props.ratingOrdering ? (
            <option key="-rating" value="-rating">
              {t('catalog.sort.ratingDesc')}
            </option>
          ) : null}
        </select>
        <select
          className="industria-select max-md:hidden"
          name="limit"
          value={String(props.limit)}
          onChange={onLimitChange}
          aria-label={t('commerce.listing.perPage.label')}
        >
          {([24, 48, 96] as const).map((n) => (
            <option key={n} value={String(n)}>
              {format(t('commerce.listing.perPage.option'), { count: formatCount(n, props.locale) })}
            </option>
          ))}
        </select>
        <div
          className="inline-flex h-[32px] items-center gap-[2px] rounded-sm border border-line bg-surface-alt p-[2px] max-md:hidden"
          role="radiogroup"
          aria-label={t('commerce.listing.view.label')}
        >
          <button
            type="button"
            role="radio"
            aria-checked={props.view === 'grid'}
            aria-label={t('commerce.listing.view.grid')}
            className={`flex h-[26px] w-[28px] items-center justify-center rounded-[3px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--brand-600)] ${
              props.view === 'grid'
                ? 'bg-surface text-fg shadow-sm'
                : 'text-muted hover:text-fg'
            }`}
            onClick={(): void => onViewChange('grid')}
          >
            <GridIcon />
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={props.view === 'list'}
            aria-label={t('commerce.listing.view.list')}
            className={`flex h-[26px] w-[28px] items-center justify-center rounded-[3px] outline-none transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--brand-600)] ${
              props.view === 'list'
                ? 'bg-surface text-fg shadow-sm'
                : 'text-muted hover:text-fg'
            }`}
            onClick={(): void => onViewChange('list')}
          >
            <ListIcon />
          </button>
        </div>
      </div>
    </div>
    {props.priceControlsActive ? (
      <p className="mb-[14px] text-[12px] text-muted">{t('catalog.price.unitNote')}</p>
    ) : null}
    </>
  );
}

function svg(children: ReactNode, size = 14): ReactNode {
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

function GridIcon(): ReactNode {
  return svg(
    <>
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="3" width="7" height="7" />
      <rect x="3" y="14" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
    </>,
    14,
  );
}

function ListIcon(): ReactNode {
  return svg(
    <>
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </>,
    14,
  );
}
