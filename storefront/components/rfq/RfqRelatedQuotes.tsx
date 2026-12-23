import type { ReactNode } from 'react';
import { tForLocale } from '../../lib/i18n/messages';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { quoteRequestStatusLabel } from '../../lib/account/labels';
import type { RelatedQuote, RfqStatus } from '../../lib/api/rfq';

/**
 * `specs/219-quote-base-document/` (FR-021 – FR-023, FR-050, DR-9; contracts/ui.md §1, §3) — the
 * other quotes of the chain on the customer's quote page, under its meta line: *Based on quote*
 * (`baseQuote`) and *Newer quote* (`derivedQuotes`, newest first as the API sends them), each its
 * number as a real link and its status as text.
 *
 * The reply names only quotes this user may open and carries no flag for the others, so nothing
 * here can say that another quote exists: no reply field, no output. The one exception is the
 * status itself — every *Superseded* quote says it was replaced, in one note (`role="note"`, as the
 * outside-Organization note beside the actions), whether or not the newer quote is linked below.
 *
 * Server-rendered and static; colours through the account link and the semantic tokens only.
 */
export function RfqRelatedQuotes({
  status,
  baseQuote,
  derivedQuotes,
  locale,
  replacedNotice = true,
}: {
  status: RfqStatus;
  baseQuote?: RelatedQuote | null | undefined;
  derivedQuotes?: readonly RelatedQuote[] | undefined;
  locale: string;
  /**
   * `false` when the page already says the sentence in its alert for an action refused for it
   * (`?error=RFQ_SUPERSEDED`): it is said once, and the alert keeps its role.
   */
  replacedNotice?: boolean;
}): ReactNode {
  const superseded = status === 'Superseded' && replacedNotice;
  const newer = derivedQuotes ?? [];
  const base = baseQuote ?? null;
  if (!superseded && base === null && newer.length === 0) return null;
  const t = tForLocale(locale);

  return (
    <div className="mb-[18px] text-[13px]">
      {superseded ? (
        <p
          id="rfq-superseded-notice"
          role="note"
          className="m-0 mb-[12px] rounded-sm border border-line bg-surface px-[12px] py-[10px] text-fg"
        >
          {t('account.quoteRequest.error.RFQ_SUPERSEDED')}
        </p>
      ) : null}
      {base !== null || newer.length > 0 ? (
        <dl className="m-0 flex flex-wrap gap-x-[24px] gap-y-[4px]">
          {base !== null ? (
            <div>
              <dt className="text-muted">{t('account.quoteRequest.basedOn')}</dt>
              <dd className="m-0">
                <RelatedQuoteEntry quote={base} t={t} />
              </dd>
            </div>
          ) : null}
          {newer.length > 0 ? (
            <div>
              <dt className="text-muted">{t('account.quoteRequest.newerQuote')}</dt>
              <dd className="m-0">
                {newer.length === 1 ? (
                  <RelatedQuoteEntry quote={newer[0]!} t={t} />
                ) : (
                  <ul className="m-0 list-none p-0">
                    {newer.map((quote) => (
                      <li key={quote.id}>
                        <RelatedQuoteEntry quote={quote} t={t} />
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}

/** A related quote's number as a link to its page — the link's name is the number (ui.md §3). */
export function RelatedQuoteLink({ quote, standalone = false }: { quote: RelatedQuote; standalone?: boolean }): ReactNode {
  return (
    <LocalizedLink
      href={`/quote-requests/${quote.id}`}
      className={standalone ? 'b2b-account__link b2b-account__link--standalone' : 'b2b-account__link'}
    >
      #{quote.businessId}
    </LocalizedLink>
  );
}

function RelatedQuoteEntry({ quote, t }: { quote: RelatedQuote; t: ReturnType<typeof tForLocale> }): ReactNode {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-[8px]">
      <RelatedQuoteLink quote={quote} standalone />
      <span className="text-muted">{quoteRequestStatusLabel(t, quote.status)}</span>
    </span>
  );
}
