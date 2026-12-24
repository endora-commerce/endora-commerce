import type { ReactNode } from 'react';
import { listingPageLinks } from '@endora-commerce/contracts';
import { tForLocale } from '../lib/i18n/messages';
import { format } from '../lib/i18n/format';
import { LocalizedLink } from '../lib/i18n/localized-link';

/** Today's control: one "Next" link carrying the API's cursor. */
export interface CursorPaginationProps {
  mode?: 'cursor';
  basePath: string;
  baseQuery: Record<string, string>;
  nextCursor: string | null;
  hasMore: boolean;
  locale: string;
  /** The link's caption; "Next" when not given ("Show older" on a newest-first list). */
  label?: string;
}

/**
 * A numbered listing's control (`specs/221-numbered-pagination/` `contracts/listing-pages.md` §4,
 * FR-030 – FR-033).
 */
export interface NumberedPaginationProps {
  mode: 'numbered';
  /** The listing's own address, before the language prefix. */
  basePath: string;
  /** The page's query; `page` and `cursor` in it are ignored, everything else is kept on every link. */
  baseQuery: Record<string, string>;
  /** The page being shown, 1 or more. */
  page: number;
  /** Whether the page read answered that a further page exists. */
  hasMore: boolean;
  /** The number of pages from the product count; `null` while it is unknown, failed or timed out. */
  totalPages: number | null;
  /** The count is still on its way, so `totalPages: null` is not the last word: nothing stands in for the numbers. */
  counting?: boolean;
  locale: string;
}

/**
 * The listing's pagination control.
 *
 * Without `mode` (or with `'cursor'`) it is the cursor control: a "Next" link
 * as a styled outline button (matches the Industria toolbar buttons) when the
 * API reports `hasMore`. Cursor pagination is one-way; a previous-page link
 * isn't computable from a cursor.
 *
 * With `mode: 'numbered'` it renders numbered pages as plain links a crawler
 * follows without script — see {@link NumberedPagination}.
 */
export function Pagination(props: CursorPaginationProps | NumberedPaginationProps): ReactNode {
  if (props.mode === 'numbered') return <NumberedPagination {...props} />;
  const t = tForLocale(props.locale);
  if (!props.hasMore || !props.nextCursor) return null;
  const params = new URLSearchParams({
    ...props.baseQuery,
    cursor: props.nextCursor,
  });
  return (
    <nav className="mt-6 flex flex-wrap items-center justify-between gap-3" aria-label={t('commerce.listing.pagination')}>
      <span className="text-[12px] text-muted" aria-hidden="true" />
      <div className="flex gap-1.5">
        <LocalizedLink
          href={`${props.basePath}?${params.toString()}` as never}
          rel="next"
          className="btn btn--outline btn--sm"
        >
          {props.label ?? t('pagination.next')} <ChevRightIcon />
        </LocalizedLink>
      </div>
    </nav>
  );
}

/**
 * The last page the numbered control shows. The page read is fresher than the
 * count, so it wins where they disagree: with no further page the current page
 * is the last one, and with a further page the series reaches at least the next
 * one. Otherwise the count's — never below the current page, as
 * `listingPageLinks` reads it.
 */
export function numberedLastPage(page: number, totalPages: number, hasMore: boolean): number {
  if (!hasMore) return page;
  return Math.max(totalPages, page + 1);
}

/** The address of page `page`: `basePath` with `query` minus `page` and `cursor`, plus `page` from 2. */
export function listingPageHref(basePath: string, query: Record<string, string>, page: number): string {
  const params = new URLSearchParams(Object.entries(query).filter(([k]) => k !== 'page' && k !== 'cursor'));
  if (page >= 2) params.set('page', String(page));
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * A 44 × 44 px floor in px, not a `rem` size: the storefront's root is 14 px, so
 * `rem` spacing would land at 38.5 px, under the touch floor (Fitts).
 */
const TARGET = 'min-h-[44px] min-w-[44px] justify-center';

const PAGE_ITEM = `inline-flex ${TARGET} items-center px-[10px] font-mono text-[13px]`;

/** Previous and next keep their words for every reader; a phone shows the chevron only, so 14 numbers fit. */
const STEP_LINK = `btn btn--outline btn--sm ${TARGET}`;

/**
 * FR-030 – FR-033. With the number of pages known: previous, the numbers
 * `listingPageLinks` names with a gap between non-consecutive ones, the current
 * page as text marked `aria-current`, and next; nothing for a single page. With
 * it unknown: previous, "Page N" and next (issue #2876); while it is still being read, previous and
 * next only, so the products never wait for the count and no label flashes before the numbers.
 * Page 1 is the address without `page`; every link drops `cursor`.
 */
function NumberedPagination(props: NumberedPaginationProps): ReactNode {
  const t = tForLocale(props.locale);
  const { page } = props;
  const last = props.totalPages === null ? null : numberedLastPage(page, props.totalPages, props.hasMore);
  const hasPrevious = page >= 2;
  const hasNext = last === null ? props.hasMore : page < last;
  if (last === null ? !hasPrevious && !hasNext : last <= 1) return null;

  const href = (n: number): string => listingPageHref(props.basePath, props.baseQuery, n);
  const items: ReactNode[] = [];
  if (last !== null) {
    // Two sequences from one list: every number on a wide screen, and on a phone (below `sm`) only
    // the first, the last and the pages within two of the current one. The far jumps stay in the
    // markup, hidden by CSS alone, so the server HTML a crawler reads is the same on every screen.
    // Each gap is drawn where either sequence skips a number, and hidden where only the other does.
    let previousWide = 0;
    let previousPhone = 0;
    for (const n of [...listingPageLinks(page, last), page].sort((a, b) => a - b)) {
      const onPhone = n === 1 || n === last || Math.abs(n - page) <= 2;
      const wideGap = n - previousWide > 1;
      const phoneGap = onPhone && n - previousPhone > 1;
      if (wideGap || phoneGap) {
        items.push(
          <li
            key={`gap-${n}`}
            // The glyph's dots sit on the baseline; raised, they stand level with the middle of the numbers.
            className={`inline-flex min-h-[44px] -translate-y-[0.3em] items-center px-[2px] text-muted${wideGap ? (phoneGap ? '' : ' max-sm:hidden') : ' sm:hidden'}`}
            aria-hidden="true"
          >
            …
          </li>,
        );
      }
      items.push(
        <li key={n} {...(onPhone ? {} : { className: 'max-sm:hidden' })}>
          {n === page ? (
            // The primary button's own colours, so a theme that re-points them keeps its contrast;
            // not a link, so it neither lifts nor changes colour under the pointer.
            <span aria-current="page" className={`btn btn--primary btn--sm pointer-events-none ${PAGE_ITEM} font-semibold`}>
              {/* Read as "Page 50", like the links around it; the bare number is for the eye. */}
              <span className="sr-only">{format(t('commerce.listing.pageLink'), { page: String(n) })}</span>
              <span aria-hidden="true">{n}</span>
            </span>
          ) : (
            <LocalizedLink
              href={href(n) as never}
              // Up to fourteen whole listing pages in view; only "next" is worth fetching ahead.
              prefetch={false}
              aria-label={format(t('commerce.listing.pageLink'), { page: String(n) })}
              className={`btn btn--outline btn--sm ${PAGE_ITEM}`}
            >
              {n}
            </LocalizedLink>
          )}
        </li>,
      );
      previousWide = n;
      if (onPhone) previousPhone = n;
    }
  } else if (props.counting !== true) {
    items.push(
      <li key="current" className="inline-flex min-h-[44px] items-center px-[10px] text-[13px] text-fg" aria-current="page">
        {format(t('commerce.listing.pageLink'), { page: String(page) })}
      </li>,
    );
  }

  return (
    <nav className="mt-6" aria-label={t('commerce.listing.pagination')}>
      {/* No list reset ships with the storefront (no Preflight), so the list clears its own bullets. */}
      <ul className="m-0 flex list-none flex-wrap items-center justify-center gap-1.5 p-0">
        {hasPrevious ? (
          <li key="prev">
            <LocalizedLink href={href(page - 1) as never} rel="prev" className={STEP_LINK}>
              <ChevLeftIcon /> <span className="max-sm:sr-only">{t('pagination.previous')}</span>
            </LocalizedLink>
          </li>
        ) : null}
        {items}
        {hasNext ? (
          <li key="next">
            <LocalizedLink href={href(page + 1) as never} rel="next" className={STEP_LINK}>
              <span className="max-sm:sr-only">{t('pagination.next')}</span> <ChevRightIcon />
            </LocalizedLink>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}

function ChevLeftIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

function ChevRightIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}
