import type { ReactNode } from 'react';
import {
  buildQuickOrder,
  importQuickOrderCsv,
  importQuickOrderFile,
  searchProducts,
  type QuickOrderImportResponse,
} from '../../../lib/api/quick-order';
import { getRfqById } from '../../../lib/api/rfq';
import {
  reportMoreText,
  quickOrderBuildOutcome,
  quickOrderBuildRejectionText,
  quickOrderRejectionLabel,
} from '../../../lib/batchReport';
import { tForLocale } from '../../../lib/i18n/messages';
import { getSessionCookie } from '../../../lib/session';
import { getCommerceAbilitiesAction } from '../../../lib/actions/cart';
import type { CommerceAbilities } from '../../../lib/commerce-permissions';
import { getServerContext } from '../../../lib/server-context';
import { FileDropzone } from '../../../components/FileDropzone';
import { QuickOrderPasteField, QuickOrderResultQuantity } from '../../../components/quick-order/QuickOrderKeptFields';
import { QuickOrderImportForm } from '../../../components/quick-order/QuickOrderImportForm';
import { previewEmptyKey, previewOfImport, summarizeQuickOrderPreview } from '../../../lib/quick-order-preview';
import {
  buildOutcomeUnknown,
  buildReportCounts,
  buildStepIndices,
  keptNotFoundLine,
  previewAfterBuild,
  previewAfterStep,
} from '../../../lib/quick-order-after-build';
import {
  clearQuickOrderPreview,
  readQuickOrderPreview,
  writeQuickOrderPreview,
  type QuickOrderPreview as PreviewState,
} from '../../../lib/api/quick-order-preview';
import type { Metadata } from 'next';
import {
  LINE_QUANTITY_MAX,
  QUICK_ORDER_BUILD_MAX_ITEMS,
  QUICK_ORDER_PREVIEW_TTL_SECONDS,
  QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS,
} from '@endora-commerce/contracts';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { QUICK_ORDER_ERRORS } from '../../../lib/commerce-errors';
import { errorFiguresQuery, urlErrorText } from '../../../lib/url-error-figures';
import { LocalizedLink, LocalizedAnchor } from '../../../lib/i18n/localized-link';
import { TableScroll } from '../../../components/TableScroll';
import { formatCount } from '../../../lib/orderMinimum';
import { CartSubmitButton } from '../../../components/CartSubmitButton';
import { cartApprovalWithdrawnNotice } from '../../../components/CartApprovalWithdrawnNotice';
import { FocusOnMount } from '../../../components/account/FocusOnMount';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('quickOrder.page.heading'), robots: { index: false, follow: false } };
}

/**
 * The paste box's example: the import format itself — the `sku,quantity` header the backend
 * parser reads and two example SKUs — not copy, so it is the same in every language.
 */
const CSV_SAMPLE = ['sku,quantity', 'EXAMPLE-SIMPLE-001,10', 'EXAMPLE-BLUE-002,5'].join('\n');

/**
 * The longest search text the page reads from `?q=` — the type-ahead's own limit
 * (`quickOrderSearchQuerySchema`, 120). Issue #790: the query is the buyer's own input, the one
 * free-text value a URL may carry, and the page shows it only quoted or in the search field.
 */
const QUERY_MAX = 120;

/** A quote request's id — the only shape `?rfqId=` is looked up in. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Issue #3386 — a preview row's controls in the storefront's own classes, as the members and roles
 * rows have them (issue #663): a bordered field and outline buttons, each at the 44px touch floor
 * (Fitts's Law, WCAG 2.5.8), *Remove* in the error ink and in its own column, away from *Update*.
 * Issue #3706 — a search result's quantity and *Add* take the same (Law of Similarity).
 */
const ROW_QUANTITY_CLASS =
  'h-touch w-[5rem] rounded-sm border border-line bg-surface px-[10px] font-mono text-[13px] text-fg hover:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--brand-600)]';
const ROW_ACTION_CLASS = 'btn btn--outline btn--sm min-h-touch';
const ROW_DESTRUCTIVE_CLASS = `${ROW_ACTION_CLASS} border-bad text-bad`;

/** The id of the notice that says a preview is over the build limit; both build actions cite it. */
const BUILD_LIMIT_NOTICE_ID = 'quick-order-build-limit';

/**
 * Whether the preview has more lines a build would take than a cart build accepts
 * (`QUICK_ORDER_BUILD_MAX_ITEMS`, PO ruling of 2026-11-08 on PR #942, Q2). Rejected rows are
 * not built, so only recognised lines count.
 */
function overBuildLimit(preview: PreviewState): boolean {
  return preview.recognized.length > QUICK_ORDER_BUILD_MAX_ITEMS;
}

/**
 * Issue #943 — whether the preview has more lines than one quote request takes
 * (`QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS`). Up to that, *Send as quote request* sends them all.
 */
function overQuoteLimit(preview: PreviewState): boolean {
  return preview.recognized.length > QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS;
}

/** The id of the status a step of a cart build reports in; the focus moves to it (issue #943). */
const STEP_STATUS_ID = 'quick-order-step-status';

/**
 * Issue #943 — the step of a cart build the page offers past the build limit, as indexes into
 * `preview.recognized` (`buildStepIndices`): only to a member who may build a cart, and none when
 * every line left carries a verdict from an earlier build (the buyer corrects or removes those).
 */
function cartStepOf(preview: PreviewState, abilities: Pick<CommerceAbilities, 'editCart'>): number[] {
  return abilities.editCart && overBuildLimit(preview) ? buildStepIndices(preview) : [];
}

/**
 * Quick order (feature 039 / US1). Two-step flow:
 *   1. Paste a CSV with `sku,quantity` headers (plus optional variant
 *      attribute columns) OR drag-drop a CSV / Excel file; the importer
 *      returns recognized + rejected partitions and a summary.
 *   2. The page server-renders the partition; the buyer reviews, then
 *      chooses to build a Cart or a Quote Request from the recognized rows.
 *
 * The backend keeps the preview between the steps, one per buyer session
 * (`lib/api/quick-order-preview.ts`, issue #809 — never in the URL, where a
 * crafted link could put any text on the page (#790), and no longer in a cookie
 * the proxy's header budget held to a few dozen lines), so the page is fully
 * server-rendered; only the dropzone is a small client component. It expires an
 * hour after it was last written; an action that finds it gone asks the buyer
 * to paste the list again (`preview_expired`).
 *
 * `specs/170-organization-roles/` (owner ruling Q2(b), 2026-11-04): the page is
 * open to a member holding `carts.create` **or** `quote_requests.create`; each
 * target is offered only to the holder of its own code. A member with neither
 * is told why instead of being handed an import that would be refused.
 */

export default async function QuickOrderPage({
  searchParams,
}: {
  searchParams: Promise<{
    /**
     * A refusal — the page's own or the API's — as a code the page words in its language
     * (issue #745: never a sentence; an `?error=` is no longer read at all).
     */
    problem?: string;
    /** Issue #791 — the figures beside `problem`, typed values read through `lib/url-typed-values.ts`. */
    min?: string;
    sku?: string;
    minValue?: string;
    subtotal?: string;
    available?: string;
    total?: string;
    currency?: string;
    built?: string;
    /** Issue #790 — the quote request a build created; the page reads its reference. */
    rfqId?: string;
    q?: string;
    /** Feature 155 — how many lines the cart build sent. */
    sent?: string;
    /**
     * Feature 155 — how many of them the cart did not take. Issue #790: a count only; the
     * lines themselves are the preview's, each with its reason.
     */
    rejected?: string;
    /**
     * Issue #943 — how many of them the cart refused because it was full
     * (`CART_LINE_CAP_EXCEEDED`). They carry no verdict and stay in the list, to send again.
     */
    full?: string;
  }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/account/quick-order');
  const sp = await searchParams;
  const abilities = await getCommerceAbilitiesAction();

  const searchQuery = (sp.q ?? '').trim().slice(0, QUERY_MAX).trim();
  // Issue #174 — the type-ahead is channel-scoped on the backend now, so the
  // page has to say which channel the buyer is shopping. Resolved the same way
  // every other storefront page resolves it.
  const { ctx, locale } = await getServerContext();
  const t = tForLocale(locale);
  // A preview the backend cannot answer for just now is not shown; the import stays usable, and an
  // action on the preview says it could not be reached (`preview_unavailable`).
  const preview = await readQuickOrderPreview(session, ctx).catch(() => null);
  // A code this page does not know shows nothing: the address is the buyer's to edit.
  // Issue #791 — a minimum or credit-limit refusal names the figures beside it when they are in shape.
  const problemText =
    sp.problem && QUICK_ORDER_ERRORS.isCode(sp.problem) ? urlErrorText(QUICK_ORDER_ERRORS, sp.problem, sp, locale) : null;
  // Issue #790 — the quote reference is read from the request the id names, never carried; a
  // lookup that fails leaves the confirmation without one.
  const rfqRef =
    sp.built === 'quote' && sp.rfqId && UUID.test(sp.rfqId)
      ? await getRfqById(session, sp.rfqId)
          .then((rfq) => rfq.businessId ?? null)
          .catch(() => null)
      : null;
  // Feature 155 (FR-011 (b)), feature 194 — the lines the cart build left out. Issue #790: the URL
  // carries the counts; the lines are the preview's, each with why it was left out: a recognised
  // row with its verdict (below a minimum, or refused with a code), or an unrecognised row the
  // build reported as not found. Listed in the order they were sent (by preview line).
  // Issue #943 — `built=cart_step`: one step of a cart build past the build limit; the rest of the
  // list is still the preview.
  const stepDone = sp.built === 'cart_step';
  const sentCount = sp.built === 'cart' || stepDone ? Math.max(0, Number.parseInt(sp.sent ?? '', 10) || 0) : 0;
  const notAddedCount = Math.min(sentCount, Math.max(0, Number.parseInt(sp.rejected ?? '', 10) || 0));
  const cartFullCount = Math.min(sentCount - notAddedCount, Math.max(0, Number.parseInt(sp.full ?? '', 10) || 0));
  const notAdded = notAddedCount > 0 && preview && !stepDone ? keptLines(preview, locale).slice(0, notAddedCount) : [];
  const notAddedMore = notAddedCount - notAdded.length;
  if (!abilities.useQuickOrder) {
    return (
      <>
        <h1>{t('quickOrder.page.heading')}</h1>
        <p className="b2b-auth__hint" role="note">
          {t('commerce.quickOrder.notAllowed')}
        </p>
      </>
    );
  }
  // Issue #1253 — a build has used what the buyer typed: the kept paste and quantities go.
  const buildDone = sp.built === 'cart' || sp.built === 'quote' || stepDone;
  const step = preview ? cartStepOf(preview, abilities) : [];
  // A build that added every line carries no counts.
  const linesAdded =
    (sp.built === 'cart' || stepDone) && (sentCount === 0 || sentCount > notAddedCount + cartFullCount);
  const approvalNotice = linesAdded ? await cartApprovalWithdrawnNotice(session, locale, ctx) : null;
  const searchResults = searchQuery
    ? await searchProducts(session, searchQuery, ctx).catch(() => [])
    : [];

  return (
    <>
      <h1>{t('quickOrder.page.heading')}</h1>
      <p className="b2b-auth__hint">
        {t('quickOrder.page.introPrefix')}
        <code>sku,quantity</code>
        {t('quickOrder.page.introSuffix')}{' '}
        <LocalizedAnchor href="/quick-order-template.csv" download className="b2b-account__link">
          {t('quickOrder.page.template')}
        </LocalizedAnchor>
        .
      </p>

      {problemText ? (
        <p className="b2b-auth__error">
          {problemText}
          {/* Issue #943 — the lines may already be in the cart: the buyer looks before trying again. */}
          {sp.problem === 'build_unknown' ? <> <LocalizedLink href="/cart" className="b2b-account__link">{t('quickOrder.build.openCart')}</LocalizedLink></> : null}
        </p>
      ) : null}
      {sp.built === 'cart' && notAddedCount === 0 && cartFullCount === 0 ? (
        <p className="b2b-auth__success">
          {t('quickOrder.built.cart')} <LocalizedLink href="/cart" className="b2b-account__link">{t('quickOrder.build.openCart')}</LocalizedLink>
          {approvalNotice ? null : (
            <>
              {' ·'}{' '}
              <LocalizedLink href="/checkout" className="b2b-account__link">{t('quickOrder.built.goToCheckout')}</LocalizedLink>
            </>
          )}
          .
        </p>
      ) : null}
      {stepDone ? (
        <StepStatus
          preview={preview}
          sentCount={sentCount}
          notAddedCount={notAddedCount}
          cartFullCount={cartFullCount}
          locale={locale}
        />
      ) : null}
      {(notAddedCount > 0 || cartFullCount > 0) && !stepDone ? (
        // Feature 155 — a partial build is reported as one: what was added, and each line
        // that was not, with why (feature 194: below a minimum, refused, or not found). Checkout
        // is not offered from here — the cart is where the quantities are fixed; the lines left
        // out stay in the preview below, to correct and build again (issue #790). Issue #943: the
        // lines the full cart refused are not listed; the cart being full is said once.
        <section
          role="status"
          aria-labelledby={notAddedCount > 0 ? 'quick-order-not-added' : undefined}
          className="b2b-auth__warning my-[12px] rounded-md px-[16px] py-[12px] text-[14px]"
        >
          <p className="m-0 mb-1 font-semibold">{quickOrderBuildOutcome(sentCount, notAddedCount + cartFullCount, locale)}</p>
          {cartFullCount > 0 ? <CartFullNote preview={preview} locale={locale} /> : null}
          {notAddedCount > 0 ? (
            <>
              <h2 id="quick-order-not-added" className="m-0 mb-1 text-[14px] font-semibold">
                {t('quickOrder.build.rejectedHeading')}
              </h2>
              <ul className="m-0 mb-2 pl-5 text-[13px]">
                {notAdded.map((row) => (
                  <li key={row.line}>{row.text}</li>
                ))}
                {notAddedMore > 0 ? <li>{reportMoreText(notAddedMore, locale)}</li> : null}
              </ul>
            </>
          ) : null}
          {sentCount > notAddedCount ? <LocalizedLink href="/cart" className="b2b-account__link b2b-account__link--standalone">{t('quickOrder.build.openCart')}</LocalizedLink> : null}
        </section>
      ) : null}
      {approvalNotice}
      {sp.built === 'quote' ? (
        <p className="b2b-auth__success">
          {t('quickOrder.built.quote')}
          {rfqRef ? ` (#${rfqRef})` : ''}.{' '}
          <LocalizedLink href="/quote-requests" className="b2b-account__link">{t('quickOrder.built.viewQuotes')}</LocalizedLink>.
        </p>
      ) : null}

      {/* Issue #3729 — each import form measures its body before sending: past the server action
          budget it sends nothing, says so and keeps the file or the list. */}
      <QuickOrderImportForm action={importAction} className="b2b-auth__form" contentField="quickOrderFileContent" content="file" locale={locale}>
        <FileDropzone
          filenameField="quickOrderFilename"
          contentField="quickOrderFileContent"
          locale={locale}
          label={t('quickOrder.page.dropzone')}
        />
      </QuickOrderImportForm>

      <QuickOrderImportForm action={importAction} className="b2b-auth__form" contentField="csv" content="paste" locale={locale}>
        <div className="b2b-auth__field">
          <label htmlFor="csv">{t('quickOrder.page.pasteLabel')}</label>
          {/* Issue #1253 — kept across the reload a search or an Add causes. */}
          <QuickOrderPasteField id="csv" name="csv" rows={8} placeholder={CSV_SAMPLE} forget={buildDone} />
        </div>
        <div className="b2b-auth__actions">
          <button type="submit">{t('quickOrder.page.preview')}</button>
        </div>
      </QuickOrderImportForm>

      <h2>{t('quickOrder.search.heading')}</h2>
      <p className="b2b-auth__hint">{t('quickOrder.search.hint')}</p>
      <form action={searchAction} className="b2b-auth__form mb-4">
        <div className="b2b-auth__field">
          <input type="search" name="q" defaultValue={searchQuery} placeholder={t('quickOrder.search.placeholder')} />
        </div>
        <div className="b2b-auth__actions">
          <button type="submit">{t('common.searchAction')}</button>
        </div>
      </form>

      {searchQuery ? (
        <TableScroll label={t('quickOrder.search.heading')}>
          <table className="b2b-account__table">
            <thead>
              <tr>
                <th>{t('quickOrder.col.sku')}</th>
                <th>{t('quickOrder.col.name')}</th>
                <th>{t('quickOrder.col.qty')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {searchResults.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    {t('quickOrder.search.none').replace('{query}', () => searchQuery)}
                  </td>
                </tr>
              ) : (
                searchResults.flatMap((r) => [
                  <tr key={r.productId}>
                    <td>{r.sku}</td>
                    <td>{r.name}</td>
                    {r.variantRequired ? (
                      <td colSpan={2}>
                        <LocalizedAnchor href={`/p/${encodeURIComponent(r.slug)}#variants`} className="b2b-account__link" aria-label={`${t('card.chooseVariant')}: ${r.name}`}>
                          {t('card.chooseVariant')}
                        </LocalizedAnchor>
                      </td>
                    ) : (
                      <ResultAddCells productId={r.productId} variantId={null} sku={r.sku} addAction={addSearchResultAction} q={searchQuery} forget={buildDone} t={t} />
                    )}
                  </tr>,
                  ...(r.variants ?? []).map((variant) => (
                    <tr key={variant.variantId}>
                      <td>{variant.sku}</td>
                      <td>
                        {r.name}
                        {variant.label !== variant.sku ? <small className="block text-fg-soft [overflow-wrap:anywhere]">{variant.label}</small> : null}
                      </td>
                      <ResultAddCells productId={r.productId} variantId={variant.variantId} sku={variant.sku} addAction={addSearchResultAction} q={searchQuery} forget={buildDone} t={t} />
                    </tr>
                  )),
                ])
              )}
            </tbody>
          </table>
        </TableScroll>
      ) : null}

      {preview ? <PreviewPanel preview={preview} locale={locale} abilities={abilities} /> : null}

      {/* Feature 044 / US7 — sticky mobile bar: recognised summary + add-all.
          A spacer reserves room so it never covers the rejected-rows table. */}
      {preview && preview.recognized.length > 0 && abilities.editCart ? (
        <>
          <div className="h-[84px] md:hidden" aria-hidden="true" />
          <form action={step.length > 0 ? addNextStepAction : confirmAction} className="m-actionbar">
            <div className="mr-auto flex flex-col leading-tight">
              <span className="text-[11px] text-muted">{t('quickOrder.bar.recognised')}</span>
              <span className="font-mono text-[15px] font-semibold text-fg">
                {summarizeQuickOrderPreview(preview).recognised} ·{' '}
                {summarizeQuickOrderPreview(preview).units} {t('quickOrder.preview.units')}
              </span>
            </div>
            {step.length > 0 ? (
              // Issue #943 — past the build limit the bar offers the same step as the review step.
              <CartSubmitButton
                className="btn btn--dark"
                style={{ flex: '0 0 auto', height: 44 }}
                label={t('quickOrder.preview.addNextStep').replace('{count}', String(step.length))}
                pendingLabel={t('quickOrder.preview.addingStep')}
                describedBy={BUILD_LIMIT_NOTICE_ID}
              />
            ) : (
            <button
              type="submit"
              name="target"
              value="cart"
              className="btn btn--dark"
              style={{ flex: '0 0 auto', height: 44 }}
              {...(overBuildLimit(preview) ? { disabled: true, 'aria-describedby': BUILD_LIMIT_NOTICE_ID } : {})}
            >
              {t('quickOrder.bar.addToCart').replace('{count}', String(preview.recognized.length))}
            </button>
            )}
          </form>
        </>
      ) : null}
    </>
  );
}

/**
 * Feature 194 — the lines a basket build left out, as the preview keeps them: the recognised rows
 * with a verdict and the rows the build reported as not found, in the order they were sent. Issue
 * #943: `only` keeps the file lines one step gave a verdict (`stepVerdictLines`).
 */
function keptLines(preview: PreviewState, locale: string, only?: ReadonlySet<number>): Array<{ line: number; text: string }> {
  const lines: Array<{ line: number; text: string }> = [];
  for (const row of preview.recognized) {
    if (!row.notAdded || (only && !only.has(row.line))) continue;
    lines.push({ line: row.line, text: quickOrderBuildRejectionText({ sku: row.sku, quantity: row.quantity, ...row.notAdded }, locale) });
  }
  for (const row of preview.rejected) {
    if (only && !only.has(row.line)) continue;
    const kept = keptNotFoundLine(row);
    if (kept) lines.push({ line: row.line, text: quickOrderBuildRejectionText({ ...kept, reason: 'product_not_found' }, locale) });
  }
  return lines.sort((a, b) => a.line - b.line);
}

/**
 * Issue #943 — the report of one step of a cart build: how many of the lines it sent were added,
 * how many lines are still in the list, and each line this step did not take, with why — the lines
 * the preview marks as this step's (`stepVerdictLines`), never the import's own rejected rows or a
 * line an earlier step left out. As the last build's report, it lists at most the count the URL
 * carries (issue #790: counts only) and counts the lines it cannot name. A status the focus moves
 * to, so the buyer hears what happened and goes on from there.
 */
function StepStatus({
  preview,
  sentCount,
  notAddedCount,
  cartFullCount,
  locale,
}: {
  preview: PreviewState | null;
  sentCount: number;
  notAddedCount: number;
  cartFullCount: number;
  locale: string;
}): ReactNode {
  const t = tForLocale(locale);
  const notAdded = preview ? keptLines(preview, locale, new Set(preview.stepVerdictLines)).slice(0, notAddedCount) : [];
  const notAddedMore = notAddedCount - notAdded.length;
  return (
    <section
      id={STEP_STATUS_ID}
      role="status"
      tabIndex={-1}
      className={`${notAddedCount > 0 || cartFullCount > 0 ? 'b2b-auth__warning' : 'b2b-auth__success'} my-[12px] rounded-md px-[16px] py-[12px] text-[14px]`}
    >
      <p className="m-0 mb-1 font-semibold">{quickOrderBuildOutcome(sentCount, notAddedCount + cartFullCount, locale)}</p>
      {/* Issue #943 — the lines the full cart refused wait in the list; said once, never listed. */}
      {cartFullCount > 0 ? <p className="m-0 mb-1">{t('quickOrder.build.cartFull')}</p> : null}
      <p className="m-0 mb-1">
        {preview
          ? t('quickOrder.build.remaining').replace('{count}', () => String(preview.recognized.length))
          : t('quickOrder.build.remainingLost')}
        {preview && preview.recognized.length > 0 ? <> {keptForText(locale)}</> : null}
      </p>
      {notAddedCount > 0 ? (
        <>
          <h2 className="m-0 mb-1 text-[14px] font-semibold">{t('quickOrder.build.rejectedHeading')}</h2>
          <ul className="m-0 mb-2 pl-5 text-[13px]">
            {notAdded.map((row) => (
              <li key={row.line}>{row.text}</li>
            ))}
            {notAddedMore > 0 ? <li>{reportMoreText(notAddedMore, locale)}</li> : null}
          </ul>
        </>
      ) : null}
      {sentCount > notAddedCount ? (
        <LocalizedLink href="/cart" className="b2b-account__link b2b-account__link--standalone">
          {t('quickOrder.build.openCart')}
        </LocalizedLink>
      ) : null}
      <FocusOnMount targetId={STEP_STATUS_ID} />
    </section>
  );
}

/**
 * Issue #943 — how long the list is kept: the backend drops the preview
 * `QUICK_ORDER_PREVIEW_TTL_SECONDS` after its last write, and a buyer who goes to place the order
 * before adding the next lines needs to know it will not wait for ever.
 */
function keptForText(locale: string): string {
  return tForLocale(locale)('quickOrder.build.keptFor').replace('{minutes}', () =>
    formatCount(Math.round(QUICK_ORDER_PREVIEW_TTL_SECONDS / 60), locale),
  );
}

/** Issue #943 — the last build met a full cart: said once, with how long the rest of the list is kept. */
function CartFullNote({ preview, locale }: { preview: PreviewState | null; locale: string }): ReactNode {
  const t = tForLocale(locale);
  return (
    <p className="m-0 mb-1">
      {t('quickOrder.build.cartFull')}
      {preview && preview.recognized.length > 0 ? <> {keptForText(locale)}</> : null}
    </p>
  );
}

/** The quantity and *Add* of one search result: a product, or one of its variants (issue #3855). */
function ResultAddCells({
  productId,
  variantId,
  sku,
  addAction,
  q,
  forget,
  t,
}: {
  productId: string;
  variantId: string | null;
  sku: string;
  addAction: (formData: FormData) => Promise<void>;
  q: string;
  forget: boolean;
  t: ReturnType<typeof tForLocale>;
}): ReactNode {
  const rowId = variantId ?? productId;
  return (
    <>
      <td>
        <form action={addAction} id={`add-${rowId}`} noValidate>
          <input type="hidden" name="q" value={q} />
          <input type="hidden" name="productId" value={productId} />
          {variantId ? <input type="hidden" name="variantId" value={variantId} /> : null}
          <input type="hidden" name="sku" value={sku} />
          {/* Issue #1253 — the other rows' typed quantities outlive this row's Add. */}
          <QuickOrderResultQuantity
            rowId={rowId}
            ariaLabel={t('quickOrder.qtyFor').replace('{sku}', () => sku)}
            forget={forget}
            className={ROW_QUANTITY_CLASS}
          />
        </form>
      </td>
      <td>
        <button type="submit" form={`add-${rowId}`} className={ROW_ACTION_CLASS}>
          {t('quickOrder.search.add')}
        </button>
      </td>
    </>
  );
}

function PreviewPanel({
  preview,
  locale,
  abilities,
}: {
  preview: PreviewState;
  locale: string;
  abilities: Pick<CommerceAbilities, 'editCart' | 'requestQuote'>;
}): ReactNode {
  const totals = summarizeQuickOrderPreview(preview);
  const t = tForLocale(locale);
  // Issue #943 — the cart takes 200 lines a build, a quote request 1,000: each action is held back,
  // and described by the notice, past its own bound.
  const cartBlocked = overBuildLimit(preview);
  const quoteBlocked = overQuoteLimit(preview);
  const held = (isHeld: boolean) => (isHeld ? { disabled: true, 'aria-describedby': BUILD_LIMIT_NOTICE_ID } : {});
  const step = cartStepOf(preview, abilities);
  const fill = (text: string): string =>
    text
      .replace('{count}', () => String(preview.recognized.length))
      .replace(/\{max\}/g, () => String(QUICK_ORDER_BUILD_MAX_ITEMS))
      .replace(/\{quoteMax\}/g, () => String(QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS));
  // The notice is said when an action the member has is held back. With a step on offer it says how
  // to go on: in steps to the cart, and, past 1,000 lines, what a quote request still needs.
  // Otherwise it is PR #942's, or for a member who may only request quotes, the quote request's.
  const noticeShown = (abilities.editCart && cartBlocked) || (abilities.requestQuote && quoteBlocked);
  const notice =
    step.length > 0
      ? [
          fill(t('quickOrder.preview.overBuildLimitSteps')),
          ...(abilities.requestQuote && quoteBlocked ? [fill(t('quickOrder.preview.overBuildLimitQuote'))] : []),
        ].join(' ')
      : abilities.editCart
        ? fill(t('quickOrder.preview.overBuildLimit'))
        : fill(t('quickOrder.preview.overQuoteLimit'));
  return (
    <>
      <h2>{t('quickOrder.preview.heading')}</h2>
      {/* Feature 044 / US7 — at-a-glance recognised / invalid / units pills. */}
      <div className="mb-3 flex flex-wrap gap-2">
        <span className="inline-flex items-center gap-1 rounded-full border border-ok-soft bg-ok-soft px-[10px] py-[4px] text-[12px] font-medium text-ok">
          <strong className="font-mono">{totals.recognised}</strong> {t('quickOrder.preview.recognised')}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-bad-soft bg-bad-soft px-[10px] py-[4px] text-[12px] font-medium text-bad">
          <strong className="font-mono">{totals.invalid}</strong> {t('quickOrder.preview.invalid')}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-alt px-[10px] py-[4px] text-[12px] font-medium text-fg-soft">
          <strong className="font-mono">{totals.units}</strong> {t('quickOrder.preview.units')}
        </span>
      </div>
      {(preview.summary.overflowCount ?? 0) > 0 ? (
        // PO ruling of 2026-11-08 on PR #942 — the rows past the import's limit are one count.
        <p className="b2b-auth__error">
          {t('quickOrder.preview.overflow')
            .replace('{max}', () => String(preview.summary.rowLimit ?? preview.recognized.length + preview.rejected.length))
            .replace('{count}', () => String(preview.summary.overflowCount))}
        </p>
      ) : preview.summary.truncated ? (
        <p className="b2b-auth__error">{t('quickOrder.preview.truncated')}</p>
      ) : null}
      {preview.summary.mergedCount > 0 ? (
        <p className="muted">
          {t('quickOrder.preview.merged').replace('{count}', String(preview.summary.mergedCount))}
        </p>
      ) : null}

      {preview.recognized.length > 0 ? (
        <>
          <p className="b2b-auth__success">
            {t('quickOrder.preview.recognisedRows').replace('{count}', String(preview.recognized.length))}
          </p>
          <TableScroll label={t('quickOrder.preview.heading')}>
            <table className="b2b-account__table">
              <thead>
                <tr>
                  <th>{t('quickOrder.col.line')}</th>
                  <th>{t('quickOrder.col.sku')}</th>
                  <th>{t('quickOrder.col.variant')}</th>
                  <th>{t('common.quantity')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {preview.recognized.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{r.sku}</td>
                    <td>
                      {r.variantLabel ?? r.resolvedVariantSku ?? '—'}
                      {r.variantLabel && r.resolvedVariantSku && ![r.sku, r.variantLabel].includes(r.resolvedVariantSku) ? (
                        <small className="block text-fg-soft">{r.resolvedVariantSku}</small>
                      ) : null}
                    </td>
                    <td>
                      <form action={updateQuantityAction} id={`qty-${r.line}`} noValidate className="flex flex-nowrap items-center gap-2">
                        <input type="hidden" name="line" value={r.line} />
                        <input
                          type="number"
                          name="quantity"
                          min={1}
                          max={LINE_QUANTITY_MAX}
                          defaultValue={r.quantity}
                          className={ROW_QUANTITY_CLASS}
                          aria-label={t('quickOrder.qtyFor').replace('{sku}', () => r.sku)}
                        />
                        <button type="submit" className={ROW_ACTION_CLASS}>
                          {t('quickOrder.preview.update')}
                        </button>
                      </form>
                    </td>
                    <td>
                      <form action={removeRecognizedAction}>
                        <input type="hidden" name="line" value={r.line} />
                        <button type="submit" className={ROW_DESTRUCTIVE_CLASS}>
                          {t('quickOrder.preview.remove')}
                        </button>
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          {noticeShown ? (
            // PO ruling of 2026-11-08 on PR #942, Q2 — said before the buyer tries, not after.
            <p id={BUILD_LIMIT_NOTICE_ID} className="b2b-auth__error" role="note">
              {notice}
            </p>
          ) : null}
          {step.length > 0 ? (
            // Issue #943 — the step sends the first lines in preview order; the rest stay here.
            <div className="b2b-auth__actions">
              <form action={addNextStepAction}>
                <CartSubmitButton
                  label={t('quickOrder.preview.addNextStep').replace('{count}', String(step.length))}
                  pendingLabel={t('quickOrder.preview.addingStep')}
                  describedBy={BUILD_LIMIT_NOTICE_ID}
                />
              </form>
              {abilities.requestQuote ? (
                <form action={confirmAction}>
                  <button type="submit" name="target" value="quote_request" {...held(quoteBlocked)}>
                    {t('quickOrder.preview.sendAsQuote')}
                  </button>
                </form>
              ) : null}
            </div>
          ) : (
            <form action={confirmAction}>
              <div className="b2b-auth__actions">
                {abilities.editCart ? (
                  <button type="submit" name="target" value="cart" {...held(cartBlocked)}>
                    {t('quickOrder.preview.addAll')}
                  </button>
                ) : null}
                {abilities.requestQuote ? (
                  <button type="submit" name="target" value="quote_request" {...held(quoteBlocked)}>
                    {t('quickOrder.preview.sendAsQuote')}
                  </button>
                ) : null}
              </div>
            </form>
          )}
        </>
      ) : (
        <p className="muted" role="status">
          {t(previewEmptyKey(preview.summary))}
        </p>
      )}

      {preview.rejected.length > 0 ? (
        <>
          <h3>{t('quickOrder.preview.rejectedHeading')}</h3>
          <TableScroll label={t('quickOrder.preview.rejectedHeading')}>
            <table className="b2b-account__table">
              <thead>
                <tr>
                  <th>{t('quickOrder.col.line')}</th>
                  <th>{t('quickOrder.col.reason')}</th>
                  <th>{t('quickOrder.col.raw')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.rejected.map((r) => (
                  <tr key={r.line}>
                    <td>{r.line}</td>
                    <td>{quickOrderRejectionLabel(r, locale)}</td>
                    <td>
                      <code>{r.raw}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </>
      ) : null}
    </>
  );
}

async function searchAction(formData: FormData): Promise<void> {
  'use server';
  const q = ((formData.get('q') as string) ?? '').trim();
  // The preview stays where it is — on the backend — so the search carries only the query.
  return await localeRedirect(quickOrderHref(q));
}

/** The page, with the search text the buyer typed when there is one — and nothing else. */
function quickOrderHref(q: string): string {
  return q ? `/quick-order?${new URLSearchParams({ q }).toString()}` : '/quick-order';
}

/** Where an action goes when the backend could not read or write the preview (issue #809). */
async function previewUnreachable(err: unknown): Promise<never> {
  return await localeRedirect(`/quick-order?problem=${QUICK_ORDER_ERRORS.failureCode(err, 'preview_unavailable')}`);
}

/** The buyer session's preview, `null` when there is none, or a redirect when it cannot be read. */
async function loadPreview(session: string): Promise<PreviewState | null> {
  let preview: PreviewState | null;
  try {
    preview = await readQuickOrderPreview(session);
  } catch (err) {
    return await previewUnreachable(err);
  }
  return preview;
}

/**
 * Drops the preview once it has done its work. Best effort: the work is done and is reported as
 * done, and a preview the backend did not drop expires on its own within the hour.
 */
async function dropPreview(session: string): Promise<void> {
  await clearQuickOrderPreview(session).catch(() => undefined);
}

/**
 * Writes the preview and returns to the page (issues #790, #809). A preview over the backend's cap
 * (2 000 lines) is not written: an import is told to split the file (`preview_too_large`); an add,
 * whose preview stays as it was, to build what it has first (`preview_full`).
 */
async function returnWithPreview(
  session: string,
  preview: PreviewState,
  overflow: 'preview_too_large' | 'preview_full',
  q = '',
): Promise<void> {
  // Issue #943 — which lines the last step left out holds only until the list changes.
  delete preview.stepVerdictLines;
  let kept: boolean;
  try {
    kept = await writeQuickOrderPreview(session, preview);
  } catch (err) {
    return await previewUnreachable(err);
  }
  if (!kept) return await localeRedirect(`/quick-order?problem=${overflow}`);
  return await localeRedirect(quickOrderHref(q));
}

/**
 * The quantity a form typed, kept within 1…`LINE_QUANTITY_MAX`: below 1 (or not a number) is 1, as
 * it always was, and past the bound is the bound — a line the build would refuse (issue #351).
 */
function typedQuantity(formData: FormData): number {
  const typed = Number.parseInt((formData.get('quantity') as string) ?? '1', 10) || 1;
  return Math.min(LINE_QUANTITY_MAX, Math.max(1, typed));
}

async function addSearchResultAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');

  const productId = (formData.get('productId') as string) ?? '';
  const variantId = (formData.get('variantId') as string | null) || null;
  const sku = (formData.get('sku') as string) ?? '';
  const q = ((formData.get('q') as string) ?? '').trim();
  const quantity = typedQuantity(formData);

  const preview: PreviewState = (await loadPreview(session)) ?? {
    recognized: [],
    rejected: [],
    summary: { recognizedCount: 0, rejectedCount: 0, mergedCount: 0, truncated: false },
  };

  // If the product, or its variant, is already in the list, bump its quantity; else append.
  const existing = preview.recognized.find((r) => r.productId === productId && (r.variantId ?? null) === variantId);
  if (existing) {
    existing.quantity = Math.min(LINE_QUANTITY_MAX, existing.quantity + quantity);
  } else {
    const nextLine = preview.recognized.reduce((max, r) => Math.max(max, r.line), 0) + 1;
    preview.recognized.push({ line: nextLine, sku, productId, variantId, ...(variantId ? { resolvedVariantSku: sku } : {}), quantity });
  }
  preview.summary = { ...preview.summary, recognizedCount: preview.recognized.length };

  return await returnWithPreview(session, preview, 'preview_full', q);
}

async function updateQuantityAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const preview = await loadPreview(session);
  const line = Number.parseInt((formData.get('line') as string) ?? '', 10);
  const quantity = typedQuantity(formData);
  // The form was rendered from a preview, so one that is gone has expired (issue #809).
  if (!preview) return await localeRedirect('/quick-order?problem=preview_expired');

  const row = preview!.recognized.find((r) => r.line === line);
  if (row) {
    row.quantity = quantity;
    // The build's verdict was about the old quantity.
    delete row.notAdded;
  }
  return await returnWithPreview(session, preview!, 'preview_full');
}

async function removeRecognizedAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const preview = await loadPreview(session);
  const line = Number.parseInt((formData.get('line') as string) ?? '', 10);
  if (!preview) return await localeRedirect('/quick-order?problem=preview_expired');

  preview!.recognized = preview!.recognized.filter((r) => r.line !== line);
  preview!.summary = { ...preview!.summary, recognizedCount: preview!.recognized.length };
  return await returnWithPreview(session, preview!, 'preview_full');
}

async function importAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');

  const csv = ((formData.get('csv') as string) ?? '').trim();
  const filename = ((formData.get('quickOrderFilename') as string) ?? '').trim();
  const fileContent = ((formData.get('quickOrderFileContent') as string) ?? '').trim();

  // A new import replaces the last preview, whether or not it succeeds: a refusal is never shown
  // beside a preview of a different list.
  await dropPreview(session);
  if (!csv && !fileContent) return await localeRedirect('/quick-order?problem=no_input');

  let preview: QuickOrderImportResponse;
  try {
    preview = fileContent
      ? await importQuickOrderFile(session, filename || 'upload.csv', fileContent)
      : await importQuickOrderCsv(session, csv);
  } catch (err) {
    return await localeRedirect(`/quick-order?problem=${QUICK_ORDER_ERRORS.failureCode(err, 'import_failed')}${errorFiguresQuery(err)}`);
  }
  return await returnWithPreview(session, previewOfImport(preview!), 'preview_too_large');
}

async function confirmAction(formData: FormData): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');

  const target = (formData.get('target') as string) === 'quote_request' ? 'quote_request' : 'cart';
  const preview = await loadPreview(session);
  if (!preview) return await localeRedirect('/quick-order?problem=preview_expired');
  if (preview.recognized.length === 0) return await localeRedirect('/quick-order?problem=nothing_to_build');
  // Q2 of the PO ruling on PR #942 — the page disables each action past its limit (issue #943: 200
  // lines for the cart, 1,000 for a quote request); a post that arrives anyway sends no build
  // request and reads as the backend's own refusal would.
  if (target === 'quote_request' ? overQuoteLimit(preview) : overBuildLimit(preview)) {
    return await localeRedirect('/quick-order?problem=VALIDATION_FAILED.too_many_items');
  }
  return await buildWhole(session, target, preview!);
}

/**
 * Issue #943 — adds the next `QUICK_ORDER_BUILD_MAX_ITEMS` lines of a list past the build limit to
 * the cart: the first in preview order with no verdict from an earlier build (`buildStepIndices`).
 * The preview then holds the lines the step did not add, each with why, and every line it did not
 * send; the URL carries the counts only. A list that fits one build (the page was stale) is built
 * whole. The page never sends more than a build takes, and the backend still refuses it.
 */
async function addNextStepAction(): Promise<void> {
  'use server';
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login');
  const preview = await loadPreview(session);
  if (!preview) return await localeRedirect('/quick-order?problem=preview_expired');
  if (preview.recognized.length === 0) return await localeRedirect('/quick-order?problem=nothing_to_build');
  if (!overBuildLimit(preview)) return await buildWhole(session, 'cart', preview);
  const step = buildStepIndices(preview);
  if (step.length === 0) return await localeRedirect('/quick-order?problem=VALIDATION_FAILED.too_many_items');

  let rejected: unknown[] = [];
  try {
    const result = await buildQuickOrder(
      session,
      'cart',
      step.map((index) => {
        const row = preview.recognized[index]!;
        return { productId: row.productId, variantId: row.variantId, quantity: row.quantity };
      }),
    );
    rejected = result.rejected ?? [];
  } catch (err) {
    return await buildFailed(err, 'cart');
  }
  // The cart has the lines; should the backend not keep the rest, the report still says what was
  // added, and that the rest of the list was not kept — never the stale list, which would send the
  // added lines again.
  const kept = await writeQuickOrderPreview(session, previewAfterStep(preview, step, rejected)).catch(() => false);
  if (!kept) await dropPreview(session);
  // Issue #790: counts only — how many lines were sent, how many got a verdict, and (issue #943)
  // how many the full cart refused, when any.
  const counts = buildReportCounts(rejected, step.length);
  const params = new URLSearchParams({ built: 'cart_step', sent: String(step.length), rejected: String(counts.notAdded) });
  if (counts.cartFull > 0) params.set('full', String(counts.cartFull));
  return await localeRedirect(`/quick-order?${params.toString()}`);
}

/**
 * Where a build that failed goes. Issue #943: a cart build whose answer did not come back
 * (`buildOutcomeUnknown`) may have added the lines, and the preview is as it was, so a retry would
 * add them again — the page says they may already be in the cart (`build_unknown`). Issue #791: a
 * minimum refusal also carries the minimum, as a typed value. Issue #943: a quote request refused
 * `413` for its size says so (`QUOTE_REQUEST_TOO_LARGE`).
 */
async function buildFailed(err: unknown, target: 'cart' | 'quote_request'): Promise<never> {
  if (target === 'cart' && buildOutcomeUnknown(err)) return await localeRedirect('/quick-order?problem=build_unknown');
  // Issue #943 — a quote request refused for its size, whichever code the 413 carries: the
  // buyer is told to split it, and the preview stays as it was to split.
  if (target === 'quote_request' && (err as { status?: unknown } | null)?.status === 413) {
    return await localeRedirect('/quick-order?problem=QUOTE_REQUEST_TOO_LARGE');
  }
  return await localeRedirect(`/quick-order?problem=${QUICK_ORDER_ERRORS.failureCode(err, 'build_failed')}${errorFiguresQuery(err)}`);
}

/** Builds every recognised line of the preview into `target` and reports it (within the target's bound). */
async function buildWhole(session: string, target: 'cart' | 'quote_request', preview: PreviewState): Promise<void> {
  let rfqId: string | undefined;
  let rejected: unknown[] = [];
  try {
    const result = await buildQuickOrder(
      session,
      target,
      preview.recognized.map((r) => ({
        productId: r.productId,
        variantId: r.variantId,
        quantity: r.quantity,
      })),
    );
    rfqId = result.quoteRequestId;
    rejected = result.rejected ?? [];
  } catch (err) {
    return await buildFailed(err, target);
  }
  if (target === 'quote_request') {
    // Built: the preview has done its work, so it does not wait for the next visit.
    // Issue #790 — the request travels by id; the page reads its reference.
    await dropPreview(session);
    return await localeRedirect(rfqId ? `/quick-order?built=quote&rfqId=${encodeURIComponent(rfqId)}` : '/quick-order?built=quote');
  }
  const notTaken = previewAfterBuild(preview, rejected);
  if (notTaken.recognized.length === 0 && notTaken.rejected.length === 0) {
    await dropPreview(session);
    return await localeRedirect('/quick-order?built=cart');
  }
  // Feature 155 (FR-011 (b)), feature 194 — the build added every line it could. Issue #790: the
  // URL carries the counts only (`rejected` is every line the build reported); the preview keeps
  // exactly the lines the cart did not take, each with why, so the buyer can correct them and
  // build again. Should the backend not keep it, the counts still report: the cart was built, so
  // this is not the place to say the preview failed.
  const kept = await writeQuickOrderPreview(session, notTaken).catch(() => false);
  if (!kept) await dropPreview(session);
  const counts = buildReportCounts(rejected, preview.recognized.length);
  const params = new URLSearchParams({
    built: 'cart',
    sent: String(preview.recognized.length),
    rejected: String(counts.notAdded),
  });
  if (counts.cartFull > 0) params.set('full', String(counts.cartFull));
  return await localeRedirect(`/quick-order?${params.toString()}`);
}

