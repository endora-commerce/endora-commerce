import type { ReactNode } from 'react';
import {
  acceptRevision,
  convertRfqToOrder,
  getRfqById,
  rejectRevision,
  resubmitRfq,
  type RfqDetail,
  type RfqStatus,
} from '../../../../lib/api/rfq';
import { getSessionCookie } from '../../../../lib/session';
import { getCommerceViewerAction } from '../../../../lib/actions/cart';
import { getServerContext } from '../../../../lib/server-context';
import { StorefrontApiError } from '../../../../lib/api/client';
import { isRecordId } from '../../../../lib/record-id';
import { amountLabel } from '../../../../lib/i18n/amount-label';
import { formatMoney } from '../../../../lib/i18n/money';
import { rfqValidity, rfqValidityGate } from '../../../../lib/quote-requests/validity';
import { RfqValidityMeta } from '../../../../components/rfq/RfqValidityMeta';
import { RfqDetailActions } from '../../../../components/rfq/RfqDetailActions';
import { RfqParties } from '../../../../components/rfq/RfqParties';
import { RelatedQuoteLink, RfqRelatedQuotes } from '../../../../components/rfq/RfqRelatedQuotes';
import { FocusOnMount } from '../../../../components/account/FocusOnMount';
import { convertQuoteToOrder } from '../../../../lib/quote-requests/convert-action';
import { getSalesChannelAccess } from '../../../../lib/api/sales-channel';
import { redirect } from 'next/navigation';
import { lineAmountHalfUp } from '@endora-commerce/contracts';
import { GroupedLineRows, quoteSectionTotals } from '../../../../components/line-groups/GroupedLineRows';
import { rfqSectionHref } from '../../../../lib/quote-requests/sections';
import { quoteRequestHistory } from '../../../../lib/quote-requests/history';
import { describeRfqDiff } from '../../../../lib/quote-requests/describe-diff';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { QUOTE_REQUEST_ERRORS } from '../../../../lib/quote-requests/quote-request-errors';
import { quoteRequestErrorText } from '../../../../lib/quote-requests/error-notice';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { tForLocale } from '../../../../lib/i18n/messages';
import { format } from '../../../../lib/i18n/format';
import {
  quoteRequestActorRoleLabel,
  quoteRequestEventLabel,
  quoteRequestStatusLabel,
} from '../../../../lib/account/labels';
import { FOLDED_WHEN_NARROW, FoldingTable, SHOWN_WHEN_FOLDED } from '../../../../components/account/FoldingTable';
import { TableScroll } from '../../../../components/TableScroll';
import { formatDayAndTime } from '../../../../lib/i18n/moment';
import { recordTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await recordTitle(async () => {
    const session = await getSessionCookie();
    if (!session || !isRecordId(id)) return null;
    return ['account.quoteRequest.heading', { number: (await getRfqById(session, id)).businessId }];
  }, 'account.quoteRequests.heading');
  return { title, robots: { index: false, follow: false } };
}

/** A cell that stays when the table is narrow: less padding, so that the amounts fit on the smallest phone. */
const CELL = '@max-[600px]:px-2 @max-[600px]:text-[12px]';

/**
 * Customer Quote Request detail (feature 008 / T034). Mode-driven UI:
 *   - Pending without revision flag → read-only summary + "Submit again".
 *   - Pending or Created from admin with awaiting flag → comparison
 *     view + Accept / Reject revision buttons.
 *   - Approved / Completed / Canceled / Expired / Superseded → read-only summary.
 *
 * Approve-revision and reject-revision are server actions that hand
 * the request to `/api/v1/quote-requests/:id/{accept,reject}-revision`
 * with `expectedRevisionNumber`.
 *
 * Since !1137 the operator's per-request validity deadline is a rule: past
 * `expiresAt`, accept-revision answers 410 `RFQ_EXPIRED` and convert-to-order
 * 410 `QUOTE_VALIDITY_ENDED`. Nothing here rendered `expiresAt` at all, so the
 * buyer's first sight of the deadline was the refusal. The date now renders
 * first — in the header meta, unconditionally, whatever the status — and only
 * then do the two controls it binds refuse to be pressed, with the reason and
 * the remedy in text beside them.
 *
 * The classification runs on the **server's** clock, because this is a Server
 * Component and there is no client boundary here that could substitute the
 * buyer's. See `lib/quote-requests/validity.ts`.
 */
export default async function QuoteRequestDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  const { id } = await params;
  if (!session) return await localeRedirect(`/login?next=/quote-requests/${id}`);

  const { locale, timeZone } = await getServerContext();
  const t = tForLocale(locale);

  const notFound = (
    <div className="mx-auto max-w-[1360px] px-[24px]" style={{ paddingTop: 24, paddingBottom: 48 }}>
      <p className="muted">{t('account.quoteRequest.notFound')}</p>
      <LocalizedLink href="/quote-requests" className="btn btn--outline btn--sm">
        {t('account.quoteRequest.backToList')}
      </LocalizedLink>
    </div>
  );
  // Issue #749 — an id that cannot name a request is not asked for: the API answers it 500.
  if (!isRecordId(id)) return notFound;

  let rfq: RfqDetail;
  try {
    rfq = await getRfqById(session, id);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 404) return notFound;
    throw err;
  }
  const sp = await searchParams;
  // `specs/199-quote-request-parties/` FR-024 — the code from the URL; a store's name only from the quote.
  const errorText = quoteRequestErrorText(sp, rfq, locale);
  // 170 (FR-030, FR-040, FR-057) — "place order" fills the basket (`carts.create`);
  // "resubmit" raises a new quote request (`quote_requests.create`).
  const viewer = await getCommerceViewerAction();
  const abilities = viewer.abilities;
  // `specs/199-quote-request-parties/` checkpoint B D-8 (FR-009b) — the server converts only for the
  // quote's own Organization (`head_office_contact`); a viewer of another one is told so up front.
  // An unknown viewer keeps the button: the server's refusal stays the safety net.
  const outsideOrganization = viewer.organizationId !== null && viewer.organizationId !== rfq.organizationId;
  const convertRefusal = outsideOrganization ? ('head_office_contact' as const) : null;
  // The server's clock, taken once so the meta sentence and the gate below it
  // cannot disagree about which side of the deadline this render is on.
  const now = new Date();
  const validity = rfqValidity(rfq.expiresAt, now);
  const gate = rfqValidityGate({
    status: rfq.status,
    awaitingCustomerRevisionAcceptance: rfq.awaitingCustomerRevisionAcceptance,
    validity,
  });

  // `specs/199-quote-request-parties/` (FR-023) — the quote's own currency; an older reply's first line's.
  const currency = rfq.currency ?? rfq.items[0]?.lineCurrency ?? 'PLN';
  // Quote prices are net; surface VAT + gross. The rates are resolved
  // server-side: the organization's present one, or its order's own once the
  // quote became one (issue #3166); no VAT is shown when they are not known. The
  // section rule, for the whole quote: agreed prices on every line, else desired
  // prices on every line, VAT per rate — exact (issue #417).
  const totals = quoteSectionTotals(rfq.items, rfq);
  const total = totals.net;
  const vatRows = totals.vatRows;
  const grossTotal = totals.gross;
  const fmt = (n: number): string => formatMoney(n, currency, locale);
  // A unit price as money like the totals (issue #2000): its significant places,
  // up to four (owner ruling of 2026-10-25).
  const fmtUnit = (n: number, lineCurrency: string): string =>
    formatMoney(n, lineCurrency, locale, { unitPrice: true });

  return (
    <div className="mx-auto max-w-[1360px] px-[24px]" style={{ paddingTop: 24, paddingBottom: 48 }}>
      <LocalizedLink href={rfqSectionHref(rfq.status)} className="btn btn--ghost btn--sm" style={{ marginBottom: 8 }}>
        {t('account.quoteRequest.backToList')}
      </LocalizedLink>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 4 }}>
        <h1>{format(t('account.quoteRequest.heading'), { number: rfq.businessId })}</h1>
        <RfqStatusBadge
          status={rfq.status}
          awaiting={rfq.awaitingCustomerRevisionAcceptance}
          locale={locale}
        />
      </div>
      <p className="muted" style={{ fontSize: 13, marginBottom: 18 }}>
        {format(t('account.quoteRequest.created'), { date: formatDayAndTime(rfq.createdAt, locale, timeZone) })}
        {rfq.submittedAt
          ? ` · ${format(t('account.quoteRequest.submitted'), { date: formatDayAndTime(rfq.submittedAt, locale, timeZone) })}`
          : null}
        {/*
          The deadline reads as a third instant of the same kind, beside the two
          the buyer already looks here for (Law of Proximity), and it renders on
          every status — a Completed or Canceled request still carries the date
          it was dated to, and hiding it would make the field look like one this
          page cannot show. It renders *nothing* when there is none: an absent
          `expiresAt` means the operator set no deadline and nothing refuses
          this buyer, and a blank where a date goes cannot be told apart from a
          date that failed to load.
        */}
        <RfqValidityMeta expiresAt={rfq.expiresAt} now={now} locale={locale} timeZone={timeZone} />
        {` · ${format(t('account.quoteRequest.currency'), { currency })}`}
      </p>

      {/*
        `specs/219-quote-base-document/` (FR-021, FR-022, DR-9) — the quotes of the chain this user
        may open, and on every Superseded quote the note that a newer one replaced it.
      */}
      <RfqRelatedQuotes
        status={rfq.status}
        baseQuote={rfq.baseQuote}
        derivedQuotes={rfq.derivedQuotes}
        locale={locale}
        // The alert below already says it for an action refused for that reason: said once.
        replacedNotice={!(errorText !== null && sp.error === 'RFQ_SUPERSEDED')}
      />

      {/*
        Checkpoint B D-9 — a refused action is said first, above the parties block, and announced.
        Issue #2371 — `tabIndex={-1}` + FocusOnMount so a keyboard user lands on the banner after
        the redirect (WCAG 3.3.1 / 4.1.3); an alert present only at first paint is otherwise easy
        to miss.
      */}
      {errorText !== null ? (
        <>
          <FocusOnMount targetId="rfq-error-banner" />
          <p
            id="rfq-error-banner"
            role="alert"
            tabIndex={-1}
            style={{
              background: 'var(--bad-50)',
              color: 'var(--bad-700)',
              padding: 10,
              borderRadius: 'var(--r-sm)',
              border: '1px solid var(--bad-100)',
              marginBottom: 18,
            }}
          >
            {errorText}
          </p>
        </>
      ) : null}

      {/* `specs/199-quote-request-parties/` (FR-007) — who the quote is for, before what it holds. */}
      <RfqParties parties={rfq.parties} locale={locale} />

      {rfq.cancellationReason ? (
        <p
          style={{
            background: 'var(--bad-50)',
            color: 'var(--bad-700)',
            padding: 10,
            borderRadius: 'var(--r-sm)',
            border: '1px solid var(--bad-100)',
            marginBottom: 18,
            fontSize: 13,
          }}
        >
          <strong>{t('account.quoteRequest.cancellationReason')} </strong>
          {rfq.cancellationReason}
        </p>
      ) : null}

      {rfq.headerNote ? (
        <p style={{ fontSize: 13, color: 'var(--ink-700)', marginBottom: 18 }}>
          <strong>{t('account.quoteRequest.notes')} </strong>
          {rfq.headerNote}
        </p>
      ) : null}

      {rfq.awaitingCustomerRevisionAcceptance && rfq.comparisonAgainstLastSeen ? (
        <ComparisonBlock comparison={rfq.comparisonAgainstLastSeen} locale={locale} currency={currency} />
      ) : null}

      <div
        style={{
          background: 'var(--surface)',
          border: '1px solid var(--line)',
          borderRadius: 'var(--r-lg)',
          overflow: 'hidden',
          marginBottom: 18,
        }}
      >
        <FoldingTable>
          <TableScroll label={t('account.common.items')}>
            <table className="industria-orders" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th className={CELL}>{t('account.common.product')}</th>
                  <th className={FOLDED_WHEN_NARROW}>{t('account.quoteRequest.col.quantity')}</th>
                  <th className={FOLDED_WHEN_NARROW}>{amountLabel(t, 'account.quoteRequest.col.requestedPrice', 'net')}</th>
                  <th className={FOLDED_WHEN_NARROW}>{amountLabel(t, 'account.quoteRequest.col.agreedPrice', 'net')}</th>
                  <th className={CELL}>{amountLabel(t, 'account.common.total', 'net')}</th>
                </tr>
              </thead>
              <tbody>
                {/*
                  Feature 159 — the groups the representative arranged, each headed
                  and summarised by this page's own totals rule; a quote with no
                  group renders exactly these rows.
                */}
                <GroupedLineRows
                  groups={rfq.itemGroups ?? []}
                  lines={rfq.items}
                  separators={rfq.separators ?? []}
                  columnCount={5}
                  locale={locale}
                  currency={currency}
                  moneyLocale={locale}
                  taxRates={rfq}
                  renderRow={(it) => {
                    const lineTotal =
                      it.agreedUnitPrice !== null
                        ? Number(lineAmountHalfUp(it.agreedUnitPrice, it.quantity))
                        : it.desiredUnitPrice !== null
                          ? Number(lineAmountHalfUp(it.desiredUnitPrice, it.quantity))
                          : null;
                    return (
                      <tr key={it.id}>
                        <td className={`${CELL} [overflow-wrap:anywhere]`}>
                          <strong>{it.productName}</strong>
                          {it.variantLabel ? <small className="block">{it.variantLabel}</small> : null}
                          {/* Issue #3339 — the three middle columns, while the table is too narrow for them. */}
                          <small aria-hidden="true" className={SHOWN_WHEN_FOLDED}>
                            {it.agreedUnitPrice !== null
                              ? `${it.quantity} × ${format(t('commerce.checkout.lineAmountNet'), { amount: fmtUnit(it.agreedUnitPrice, it.lineCurrency) })}`
                              : `${t('account.quoteRequest.col.quantity')}: ${it.quantity}`}
                            {it.desiredUnitPrice !== null ? (
                              <span className="block">
                                {`${amountLabel(t, 'account.quoteRequest.col.requestedPrice', 'net')}: ${fmtUnit(it.desiredUnitPrice, it.lineCurrency)}`}
                              </span>
                            ) : null}
                          </small>
                          {it.needsVariant ? (
                            <div style={{ fontSize: 12, fontWeight: 500 }}>{t('account.quoteRequest.line.needsVariant')}</div>
                          ) : null}
                          {it.lineNote ? <div className="muted" style={{ fontSize: 11 }}>{it.lineNote}</div> : null}
                          {/* Spec 208 (FR-002) — the representative's description, after the customer's note. */}
                          {it.lineDescription ? (
                            <div className="line-description text-xs text-fg-soft whitespace-pre-line [overflow-wrap:anywhere]">
                              <span className="text-muted">{t('account.quote.lineDescriptionLabel')}</span> {it.lineDescription}
                            </div>
                          ) : null}
                        </td>
                        <td className={FOLDED_WHEN_NARROW}>{it.quantity}</td>
                        <td className={FOLDED_WHEN_NARROW}>{it.desiredUnitPrice !== null ? fmtUnit(it.desiredUnitPrice, it.lineCurrency) : '—'}</td>
                        <td className={FOLDED_WHEN_NARROW}>{it.agreedUnitPrice !== null ? fmtUnit(it.agreedUnitPrice, it.lineCurrency) : '—'}</td>
                        <td className={CELL} style={{ fontWeight: 600 }}>
                          {lineTotal !== null ? formatMoney(lineTotal, it.lineCurrency, locale) : '—'}
                        </td>
                      </tr>
                    );
                  }}
                />
              </tbody>
              {total !== null ? (
                <tfoot>
                  {vatRows.length > 0 ? (
                    <>
                      <tr>
                        <td colSpan={4} className={CELL} style={{ textAlign: 'right' }}>
                          {t('account.quoteRequest.totals.net')}
                        </td>
                        <td className={CELL}>
                          {fmt(total)}
                        </td>
                      </tr>
                      {vatRows.map((row) => (
                        <tr key={row.rate}>
                          <td colSpan={4} className={CELL} style={{ textAlign: 'right' }}>
                            {format(t('account.quoteRequest.totals.vat'), { rate: (row.rate * 100).toFixed(0) })}
                          </td>
                          <td className={CELL}>
                            {fmt(row.vat)}
                          </td>
                        </tr>
                      ))}
                    </>
                  ) : null}
                  <tr>
                    <th colSpan={4} className={CELL} style={{ textAlign: 'right' }}>
                      {t(grossTotal === null ? 'account.quoteRequest.totals.net' : 'account.quoteRequest.totals.gross')}
                    </th>
                    {/* A cell, not a heading: a heading is set in capitals, which wrote "219,85 ZŁ". */}
                    <td className={CELL} style={{ fontWeight: 600 }}>
                      {fmt(grossTotal ?? total)}
                    </td>
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </TableScroll>
        </FoldingTable>
        {/* Issue #3309 — the order's own VAT once it is one; until then that of the payer the quote shows, else the buyer's. */}
        {vatRows.length > 0 && rfq.status !== 'Completed' ? (
          <p className="mt-2 text-[13px] text-muted">
            {t(
              rfq.parties?.payer && rfq.parties.payer.organizationId !== rfq.parties.branch.organizationId
                ? 'account.quoteRequest.totals.vatOfPayer'
                : 'account.quoteRequest.totals.vatMayChange',
            )}
          </p>
        ) : null}
      </div>

      {/*
        The action row is a component so that the one thing this change decides
        — which controls refuse to be pressed, and whether the reason is on
        screen beside them — is assertable from rendered markup. This page is an
        async Server Component that reads a session and calls the API; the
        storefront harness is SSR-only.
      */}
      <RfqDetailActions
        rfqId={rfq.id}
        status={rfq.status}
        currentRevisionNumber={rfq.currentRevisionNumber}
        awaitingCustomerRevisionAcceptance={rfq.awaitingCustomerRevisionAcceptance}
        gate={gate}
        locale={locale}
        acceptAction={acceptAction}
        rejectAction={rejectAction}
        convertAction={convertAction}
        resubmitAction={resubmitAction}
        canConvert={abilities.editCart}
        convertRefusal={convertRefusal}
        awaitingSeller={rfq.awaitingSeller === true}
        // Issue #2371 — outside-org still receives canResubmit when the role allows it; the
        // actions row shows a disabled *Submit again* tied to the same note as *Place order*,
        // instead of dropping the control with no explanation. The server stays the safety net.
        canResubmit={abilities.requestQuote}
      />

      {rfq.events.length > 0 ? (
        <section style={{ marginTop: 32 }}>
          <h2>{t('account.quoteRequest.history')}</h2>
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: '12px 0 0',
              borderLeft: '2px solid var(--line)',
            }}
          >
            {quoteRequestHistory(rfq.events).map((e) => (
              <li
                key={e.id}
                style={{ padding: '10px 0 10px 16px', borderBottom: '1px dashed var(--line)' }}
              >
                <div style={{ fontSize: 12, color: 'var(--ink-500)' }}>
                  {formatDayAndTime(e.createdAt, locale, timeZone)}
                  {e.actorRoleLabel ? ` · ${quoteRequestActorRoleLabel(t, e.actorRoleLabel)}` : null}
                </div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>{quoteRequestEventLabel(t, e.eventType)}</div>
                {/*
                  `specs/219-quote-base-document/` (customer-api.md §2) — the quote this entry names,
                  as a link, when this user may open it; `null` says nothing more (a link-less
                  `superseded` entry still reads "Replaced by a newer quote").
                */}
                {e.relatedQuote ? (
                  <div style={{ fontSize: 13 }}>
                    {BASED_ON_ENTRIES.has(e.eventType) ? `${t('account.quoteRequest.event.createdBasedOn')} ` : null}
                    <RelatedQuoteLink quote={e.relatedQuote} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/**
 * The entries with which a quote's history starts on the customer's side (`created` for a quote
 * that started shared, `shared` for an operator's); when one names a quote, it is the base quote.
 */
const BASED_ON_ENTRIES: ReadonlySet<string> = new Set(['created', 'shared']);

function ComparisonBlock({
  comparison,
  locale,
  currency,
}: {
  comparison: NonNullable<RfqDetail['comparisonAgainstLastSeen']>;
  locale: string;
  currency: string;
}): ReactNode {
  if (comparison.diff.length === 0) return null;
  return (
    <div
      style={{
        background: 'var(--brand-50)',
        border: '1px solid var(--brand-100)',
        borderRadius: 'var(--r-md)',
        padding: 16,
        marginBottom: 18,
      }}
    >
      <strong style={{ display: 'block', marginBottom: 8 }}>
        {tForLocale(locale)('account.quoteRequest.changesSinceLastVisit')}
      </strong>
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
        {comparison.diff.map((d, i) => (
          <li key={i}>{describeRfqDiff(d, locale, currency)}</li>
        ))}
      </ul>
    </div>
  );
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
    Superseded: 'industria-status--draft',
  };
  const cls = tone[status] ?? 'industria-status--draft';
  return <span className={`industria-status ${cls}`}>{quoteRequestStatusLabel(t, status)}</span>;
}

async function acceptAction(formData: FormData): Promise<void> {
  'use server';
  const rfqId = formData.get('rfqId') as string;
  const expectedRevisionNumber = Number(formData.get('expectedRevisionNumber'));
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  try {
    await acceptRevision(session, rfqId, expectedRevisionNumber);
  } catch (err) {
    return await localeRedirect(`/quote-requests/${rfqId}?error=${QUOTE_REQUEST_ERRORS.failureCode(err, 'ACCEPT_FAILED')}`);
  }
  return await localeRedirect(`/quote-requests/${rfqId}`);
}

async function rejectAction(formData: FormData): Promise<void> {
  'use server';
  const rfqId = formData.get('rfqId') as string;
  const expectedRevisionNumber = Number(formData.get('expectedRevisionNumber'));
  const reason = (formData.get('reason') as string | null) ?? undefined;
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  try {
    await rejectRevision(session, rfqId, expectedRevisionNumber, reason || undefined);
  } catch (err) {
    return await localeRedirect(`/quote-requests/${rfqId}?error=${QUOTE_REQUEST_ERRORS.failureCode(err, 'REJECT_FAILED')}`);
  }
  return await localeRedirect(`/quote-requests/${rfqId}`);
}

async function convertAction(formData: FormData): Promise<void> {
  'use server';
  const rfqId = formData.get('rfqId') as string;
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  // `specs/199-quote-request-parties/` T049 (FR-024) — an absolute checkout address is followed
  // only when it is one of the buyer's storefronts' checkouts, rebuilt; see `convertQuoteToOrder`.
  const { ctx } = await getServerContext();
  return await convertQuoteToOrder(rfqId, {
    convert: (id) => convertRfqToOrder(session, id),
    storefrontAddresses: async () => {
      const access = await getSalesChannelAccess({ ...ctx, viewerSession: session });
      return access === null ? null : access.permittedChannels.map((channel) => channel.storefrontUrl);
    },
    ownAddresses: [process.env['NEXT_PUBLIC_SITE_URL']],
    allowHttp: process.env['NODE_ENV'] !== 'production',
    localeRedirect,
    redirect: (url) => redirect(url),
  });
}

async function resubmitAction(formData: FormData): Promise<void> {
  'use server';
  const rfqId = formData.get('rfqId') as string;
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  let createdId: string;
  try {
    createdId = (await resubmitRfq(session, rfqId)).id;
  } catch (err) {
    return await localeRedirect(`/quote-requests/${rfqId}?error=${QUOTE_REQUEST_ERRORS.failureCode(err, 'RESUBMIT_FAILED')}`);
  }
  return await localeRedirect(`/quote-requests/${createdId}`);
}
