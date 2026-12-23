import type { ReactNode } from 'react';
import type { Translator } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';
import { LocalizedLink } from '../../lib/i18n/localized-link';

/** Plain *Previous* and *Next* links over numbered pages; nothing for a single page. */
export function ReviewsPagination({
  page,
  pageCount,
  hrefOf,
  t,
}: {
  page: number;
  pageCount: number;
  hrefOf: (page: number) => string;
  t: Translator;
}): ReactNode {
  if (pageCount <= 1) return null;
  const link = 'btn btn--outline btn--sm min-h-touch';
  return (
    <nav aria-label={t('reviews.pages')} className="mt-6 flex flex-wrap items-center gap-3">
      {page > 1 ? (
        <LocalizedLink href={hrefOf(Math.min(page - 1, pageCount))} className={link}>
          {t('reviews.previousPage')}
        </LocalizedLink>
      ) : null}
      <span className="text-[13px] text-muted">
        {format(t('reviews.pageOf'), { page: String(page), count: String(pageCount) })}
      </span>
      {page < pageCount ? (
        <LocalizedLink href={hrefOf(page + 1)} className={link}>
          {t('reviews.nextPage')}
        </LocalizedLink>
      ) : null}
    </nav>
  );
}
