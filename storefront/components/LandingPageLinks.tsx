import type { ReactNode } from 'react';
import type { CategoryLandingPage } from '../lib/api/filter-landing-pages';
import { LocalizedLink } from '../lib/i18n/localized-link';
import { tForLocale } from '../lib/i18n/messages';

/** At most this many links (`specs/218-filter-landing-pages/` FR-016): the first ones in the operator's order that list a product. */
export const LANDING_PAGE_LINKS_MAX = 24;

/**
 * "Popular selections": links to a category's filter landing pages, by heading. A phone shows them in
 * one row that scrolls sideways, so the products stay in sight. A page known to list no product is left
 * out: it is `noindex`, and a visitor would find nothing there. Nothing is rendered without a page.
 */
export function LandingPageLinks({ pages, locale }: { pages: readonly CategoryLandingPage[]; locale: string }): ReactNode {
  const listed = pages.filter((page) => page.hasProducts !== false).slice(0, LANDING_PAGE_LINKS_MAX);
  if (listed.length === 0) return null;
  const t = tForLocale(locale);
  return (
    <nav aria-labelledby="popular-selections" className="mt-4 mb-6">
      <h2 id="popular-selections" className="mb-[10px] text-[14px]">
        {t('commerce.listing.popularSelections')}
      </h2>
      <ul className="m-0 flex list-none gap-2 p-0 max-md:overflow-x-auto max-md:py-1 md:flex-wrap">
        {listed.map((page) => (
          <li key={page.id} className="max-w-full max-md:shrink-0">
            <LocalizedLink
              href={page.path}
              className="btn btn--outline btn--sm max-w-full whitespace-normal [overflow-wrap:anywhere] max-md:min-h-touch max-md:max-w-[240px]"
            >
              {page.heading}
            </LocalizedLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
