import type { ReactNode } from 'react';
import { tForLocale, type Translator } from '../../lib/i18n/messages';
import type { QuoteCommitmentRefusal } from '../../lib/api/orders';
import { LocalizedLink } from '../../lib/i18n/localized-link';

const LINK_CLASS =
  'inline-flex min-h-[44px] items-center rounded-sm border border-line-strong bg-surface px-[14px] text-[14px] font-medium text-fg no-underline hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/**
 * Issue #167 — the basket is priced at a quote that no longer binds (the checkout preview's
 * `quoteCommitmentRefusal`), so placement will refuse it with `410 QUOTE_VALIDITY_ENDED`. Says
 * which refusal it is and what to do, above the Place Order button it describes while blocked.
 *
 * Server component, static, rendered like `BelowMinimumSummary` beside it. A lapsed, withdrawn or
 * superseded (`specs/219-quote-base-document/`, FR-054) quote leads to the buyer's quote requests,
 * where a new one is asked for or the newer one is; while quote prices
 * cannot be confirmed at all (the quote desk is switched off) that page is not there to lead to,
 * so only the basket is offered. Renders nothing without a refusal.
 *
 * Nor is it while `quote_requests` is switched off (issue #672, Principle XVII item 5): the page
 * answers not-found, so the notice offers the basket alone whatever the refusal says.
 */
export function QuoteValidityNotice({
  id,
  refusal,
  locale,
  quoteRequestsPresent,
  t: providedTranslator,
}: {
  /** The id the blocked Place Order button points at with `aria-describedby`. */
  id: string;
  refusal: QuoteCommitmentRefusal | null;
  locale: string;
  /** The caller's translator, with shipped wording as the server-render fallback. */
  t?: Translator;
  /** `quote_requests` is present for this request (`getServerContext().modules`). */
  quoteRequestsPresent: boolean;
}): ReactNode {
  if (refusal === null) return null;
  const t = providedTranslator ?? tForLocale(locale);
  const headingId = `${id}-heading`;
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className="b2b-auth__warning my-[16px] rounded-md px-[16px] py-[14px] text-[14px]"
    >
      <h3 id={headingId} className="m-0 mb-1 flex items-center gap-2 text-[15px] font-semibold">
        <svg
          viewBox="0 0 24 24"
          width={16}
          height={16}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="shrink-0 text-warn"
          aria-hidden="true"
          focusable="false"
        >
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        {t(`checkout.quoteEnded.heading.${refusal}`)}
      </h3>
      {/* The warning ink, named: inside checkout's `.b2b-auth` the paragraph rule would make it muted (4.3:1). */}
      <p className="m-0 mb-3 text-[13px] text-warn">{t(`checkout.quoteEnded.body.${refusal}`)}</p>
      <div className="flex flex-wrap gap-2">
        {refusal !== 'unavailable' && quoteRequestsPresent ? (
          <LocalizedLink href="/quote-requests" className={LINK_CLASS}>
            {t('checkout.quoteEnded.toQuotes')}
          </LocalizedLink>
        ) : null}
        <LocalizedLink href="/cart" className={LINK_CLASS}>
          ← {t('checkout.quoteEnded.toCart')}
        </LocalizedLink>
      </div>
    </section>
  );
}
