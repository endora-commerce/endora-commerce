import type { ReactNode } from 'react';
import { listRfqSection, type RfqSection, type RfqStatus, type RfqSummary } from '../../lib/api/rfq';
import { RFQ_SECTION_HREF } from '../../lib/quote-requests/sections';
import { getSessionCookie } from '../../lib/session';
import { getServerContext } from '../../lib/server-context';
import { amountLabel } from '../../lib/i18n/amount-label';
import { formatMoney } from '../../lib/i18n/money';
import { format } from '../../lib/i18n/format';
import { RfqValidityMeta } from './RfqValidityMeta';
import { localeRedirect } from '../../lib/i18n/navigation';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { quoteRequestStatusLabel } from '../../lib/account/labels';
import { TableScroll } from '../TableScroll';
import { formatDay } from '../../lib/i18n/moment';

/**
 * Customer Quote Requests list (feature 008 / T033), one section of it
 * (`specs/225-quote-decline-reasons/`, FR-038): *Current* at `/quote-requests`, *Closed* — every
 * *Canceled*, *Expired* and *Superseded* quote — at `/quote-requests/closed`. Each row shows status,
 * line count, total at the customer's price and a deep link to the detail page, which every closed
 * quote keeps (FR-039).
 *
 * The two sections are links rather than tabs: each has its own address, so it can be bookmarked,
 * shared and opened from history, and the open one carries `aria-current="page"`. Current comes
 * first, because those are the quotes a buyer still acts on (Serial Position); each link says how
 * many quotes are behind it, so an empty section is never a surprise (Visibility of System Status).
 * No pager, as before the sections (research R-12). An older backend knows no sections: it answers
 * every quote and no counts, and the page is then the one list it was, without the navigation.
 *
 * `RfqSummary.expiresAt` has been on the wire since feature 008 and was
 * rendered by nothing; !1137 turned it into a rule the buyer is refused by. It
 * now rides in the status cell rather than in a column of its own: most
 * requests carry no deadline at all, and a column would put a blank in every
 * one of their rows — which is exactly the "empty field where a date goes"
 * that an absent deadline must not be rendered as. As a line attached to the
 * status it is simply absent when there is nothing to say, and it sits with
 * the other fact about where this request stands (Law of Proximity).
 */
export async function quoteRequestListPage(section: RfqSection): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=${RFQ_SECTION_HREF[section]}`);
  const { locale, timeZone } = await getServerContext();
  const { data: rfqs, counts } = await listRfqSection(session, section, { locale });
  const t = tForLocale(locale);
  // One instant for the whole table, so two rows dated a millisecond apart
  // cannot be classified against two different "now"s.
  const now = new Date();
  const empty =
    section === 'closed'
      ? t('account.quoteRequests.emptyClosed')
      : counts && counts.closed > 0
        ? t('account.quoteRequests.emptyCurrent')
        : t('account.quoteRequests.empty');

  return (
    <div className="mx-auto max-w-[1360px] px-[24px]" style={{ paddingTop: 24, paddingBottom: 48 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'baseline',
          marginBottom: 18,
        }}
      >
        <h1>{t('account.quoteRequests.heading')}</h1>
        <LocalizedLink href="/catalog" className="btn btn--outline btn--sm">
          {t('account.common.browseCatalog')}
        </LocalizedLink>
      </div>

      {counts ? (
        <nav aria-label={t('account.quoteRequests.sections')} className="mb-4 flex flex-wrap gap-2 text-[13px]">
          {(['current', 'closed'] as const).map((key) => (
            <LocalizedLink
              key={key}
              href={RFQ_SECTION_HREF[key]}
              aria-current={key === section ? 'page' : undefined}
              className={`btn btn--sm min-h-touch ${key === section ? 'btn--outline border-fg font-semibold text-fg' : 'btn--ghost'}`}
            >
              {format(t(`account.quoteRequests.section.${key}`), { count: String(counts[key]) })}
            </LocalizedLink>
          ))}
        </nav>
      ) : null}

      {rfqs.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <div
          style={{
            background: 'var(--surface)',
            border: '1px solid var(--line)',
            borderRadius: 'var(--r-lg)',
            overflow: 'hidden',
          }}
        >
          <TableScroll label={t('account.quoteRequests.heading')}>
            <table className="industria-orders" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>{t('account.quoteRequests.col.number')}</th>
                  <th>{t('account.quoteRequests.col.date')}</th>
                  <th>{t('account.quoteRequests.col.lines')}</th>
                  <th>{amountLabel(t, 'account.quoteRequests.col.value', 'net')}</th>
                  <th>{t('account.common.status')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rfqs.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>#{r.businessId}</strong>
                    </td>
                    <td>{formatDay(r.createdAt, locale, timeZone)}</td>
                    <td>{r.lineCount}</td>
                    <td style={{ fontWeight: 600 }}>{formatTotal(r, locale)}</td>
                    <td>
                      <RfqStatusBadge
                        status={r.status}
                        awaiting={r.awaitingCustomerRevisionAcceptance}
                        locale={locale}
                      />
                      <RfqValidityMeta
                        expiresAt={r.expiresAt}
                        now={now}
                        locale={locale}
                        timeZone={timeZone}
                        display="block"
                      />
                    </td>
                    <td>
                      <LocalizedLink
                        href={`/quote-requests/${r.id}`}
                        className="btn btn--outline btn--sm"
                      >
                        {t('account.quoteRequests.details')}
                      </LocalizedLink>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      )}
    </div>
  );
}

function formatTotal(r: RfqSummary, locale: string): string {
  const total = r.totalAtAgreedPrice ?? r.totalAtCustomerPrice;
  if (total === null) return '—';
  return formatMoney(total, r.currency, locale);
}

function RfqStatusBadge({
  status,
  awaiting,
  locale,
}: {
  status: RfqStatus;
  awaiting: boolean;
  locale: string;
}): ReactNode {
  const t = tForLocale(locale);
  if (awaiting) {
    return (
      <span className="industria-status industria-status--processing">
        {t('account.quoteRequestStatus.awaitingAcceptance')}
      </span>
    );
  }
  const tone: Record<RfqStatus, string> = {
    Pending: 'industria-status--processing',
    'Created from admin': 'industria-status--processing',
    Approved: 'industria-status--paid',
    Completed: 'industria-status--delivered',
    Canceled: 'industria-status--draft',
    Expired: 'industria-status--draft',
    // `specs/219-quote-base-document/` (FR-050) — closed, as Canceled and Expired.
    Superseded: 'industria-status--draft',
  };
  const cls = tone[status] ?? 'industria-status--draft';
  return <span className={`industria-status ${cls}`}>{quoteRequestStatusLabel(t, status)}</span>;
}
