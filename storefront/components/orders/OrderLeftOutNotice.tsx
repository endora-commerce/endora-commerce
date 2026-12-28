import type { ReactNode } from 'react';
import type { CarriedReport } from '../../lib/batchReport';
import { reportMoreText } from '../../lib/batchReport';
import { tForLocale } from '../../lib/i18n/messages';
import { LocalizedAnchor, LocalizedLink } from '../../lib/i18n/localized-link';
import type { LeftOutView } from '../../lib/orders/left-out';

/**
 * Issue #3558 — ordering again left products out: which ones, why, and the way on. The buyer reads
 * it before the checkout, not after the delivery.
 */
export function OrderLeftOutNotice(props: {
  report: CarriedReport<LeftOutView>;
  /** Where the rest went; `null` when nothing was left to add. */
  next: { href: string; label: string } | null;
  locale: string;
}): ReactNode {
  const { report, next, locale } = props;
  if (report.lines.length === 0) return null;
  const t = tForLocale(locale);
  return (
    <div role="alert" className="b2b-auth__warning mb-4 px-4 py-3 text-[14px]">
      <h2 className="m-0 mb-2 text-[0.95rem]">{t('commerce.cart.dropped.heading')}</h2>
      <p className="m-0 mb-2">{t('commerce.cart.dropped.intro')}</p>
      <ul className="m-0 pl-5">
        {report.lines.map((line, index) => (
          <li key={index}>
            {line.slug ? (
              <LocalizedAnchor href={`/p/${encodeURIComponent(line.slug)}`} className="b2b-account__link">
                <strong>{line.name}</strong>
              </LocalizedAnchor>
            ) : (
              <strong>{line.name}</strong>
            )}
            {' — '}
            <span className="text-warn">{t(line.reasonKey)}</span>
          </li>
        ))}
        {report.more > 0 ? <li>{reportMoreText(report.more, locale)}</li> : null}
      </ul>
      {next ? (
        <LocalizedLink href={next.href} className="btn btn--dark btn--sm mt-3">
          {next.label}
        </LocalizedLink>
      ) : (
        <p className="m-0 mt-2">{t('account.order.leftOut.nothingAdded')}</p>
      )}
    </div>
  );
}
