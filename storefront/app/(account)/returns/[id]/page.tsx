import type { ReactNode } from 'react';
import { withdrawalHref } from '../../../../lib/returns/withdrawal';
import { revalidatePath } from 'next/cache';
import { addReturnComment, getMyReturn, getReturnFormConfig } from '../../../../lib/api/returns';
import { RETURN_ATTACHMENT_TYPES, RETURN_FORM_LIMITS, acceptAttribute } from '../../../../lib/returns/attachments';
import { getSessionCookie } from '../../../../lib/session';
import { StorefrontApiError } from '../../../../lib/api/client';
import { isRecordId } from '../../../../lib/record-id';
import type { Metadata } from 'next';
import { localeRedirect, localizedPath } from '../../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { getServerContext } from '../../../../lib/server-context';
import { tForLocale } from '../../../../lib/i18n/messages';
import { formatMoney } from '../../../../lib/i18n/money';
import { format } from '../../../../lib/i18n/format';
import { codeLabel, richText } from '../../../../lib/account/labels';
import { getMe } from '../../../../lib/api/account';
import { filedByColleague } from '../../../../lib/returns/returnForm';
import { FilePicker } from '../../../../components/returns/FilePicker';
import { CaseConversation, CaseFiles, CaseItems, CaseItemFacts, CasePurchaseContact } from '../../../../components/returns/CaseSections';
import { ReturnShippingNotice } from '../../../../components/returns/ReturnShipping';
import { CaseSettlement } from '../../../../components/returns/CaseSettlement';
import { NoAmount } from '../../../../components/returns/NoAmount';
import { settlementDocuments } from '../../../../lib/returns/settlementDocuments';
import { caseViewOfDetail } from '../../../../lib/returns/caseView';
import { TableScroll } from '../../../../components/TableScroll';
import { formatDay } from '../../../../lib/i18n/moment';
import { recordTitle } from '../../../../lib/seo/page-title';
import { cancelReturnAction } from '../../../../lib/actions/returns';
import { CancelReturnButton } from '../../../../components/returns/CancelReturnButton';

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
    const { kind, rmaNumber, reference } = await getMyReturn(session, id, (await getServerContext()).ctx);
    const number = rmaNumber ?? reference;
    return number ? [`returns.case.title.${kind}`, { reference: number }] : null;
  }, 'account.returns.heading');
  return { title, robots: { index: false, follow: false } };
}

/**
 * Return / RMA case detail + conversation (feature 046, US1/US4).
 *
 * Feature 170 (FR-053, Q-R2 = A): a holder of `returns.view_organization` also
 * opens a colleague's case. It is read-only — the follow-up actions stay the
 * filer's and the API answers them `404` to anyone else — so the page offers
 * none of them and says why in one line, and the filer's messages are not
 * credited to the reader.
 */
export default async function ReturnDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ submitted?: string; attachment?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  const { id } = await params;
  const query = (await searchParams) ?? {};
  if (!session) return await localeRedirect(`/login?next=/returns/${id}`);
  // Issue #749 — an id that cannot name a case goes where an unknown one does, unasked.
  if (!isRecordId(id)) return await localeRedirect('/returns');

  const { locale, ctx, timeZone } = await getServerContext();
  let detail;
  let me;
  try {
    [detail, me] = await Promise.all([getMyReturn(session, id, ctx), getMe(session).catch(() => null)]);
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 404) return await localeRedirect('/returns');
    throw err;
  }

  async function addComment(formData: FormData): Promise<void> {
    'use server';
    const s = await getSessionCookie();
    if (!s) return await localeRedirect(`/login?next=/returns/${id}`);
    const body = String(formData.get('body') ?? '').trim();
    if (body) {
      await addReturnComment(s, id, body);
      revalidatePath(`/returns/${id}`);
    }
  }

  const isTerminal = ['rejected', 'closed', 'cancelled'].includes(detail.statusCode);
  const isColleaguesCase = filedByColleague(detail.customerAccountId, me?.customerAccount.id);
  const t = tForLocale(locale);
  // Of a case closed without a settlement, or of an order nothing was received for, nothing is refunded.
  const charges = detail.resolutionType || (!isTerminal && !detail.nothingOwed) ? detail.chargeRefunds : undefined;
  const money = (amount: number): string => formatMoney(amount, detail.currency, locale);
  const offPlatform = detail.offPlatform === true;
  const attachments = detail.attachments ?? [];
  const clauses = detail.acceptedClauses ?? [];
  const mayAdd = !isTerminal && !isColleaguesCase;
  // 180 FR-B37, D-11 — the confirmation promised only while the e-mail is on; no processing time.
  const config = query.submitted === '1' ? await getReturnFormConfig(session, {}, ctx).catch(() => null) : null;
  const kindWord = t(`returns.case.kind.${detail.kind}`);
  const showAttachments = offPlatform || attachments.length > 0;
  // The route handlers behind the download links, the previews and the add form, in the shop's language path.
  const caseBase = showAttachments ? await localizedPath(`/returns/${detail.id}`) : '';
  const title = detail.rmaNumber
    ? detail.rmaNumber
    : detail.reference
      ? format(t(`returns.case.title.${detail.kind}`), { reference: detail.reference })
      : t('account.return.fallbackTitle');
  // Issue #3395 — of an order on a credit limit, only what was paid for it is paid out.
  const resolution = detail.resolutionType === 'credit' ? 'credit' : 'refund';
  const debt = detail.resolutionType === resolution ? detail.creditDebt : undefined;
  const debtLeaves = debt?.restOutstanding ? 'outstanding' : debt && debt.rest > 0 ? 'rest' : 'none';
  const creditDebtSentence = !debt
    ? null
    : debt.lowered === 0
      ? // No debt either: a credit for an organization without a limit is the shop's to settle.
        format(t('returns.settlement.creditOutstanding'), { amount: money(debt.rest) })
      : format(t(`account.return.creditDebt.${resolution}.${debtLeaves}`), {
          lowered: money(debt.lowered),
          rest: money(debt.rest),
        });
  // Issue #3284 — of a parcel that was not collected, one fixed sentence: the shop's words are not sent here.
  const withheld = detail.items.flatMap((it) =>
    it.deduction
      ? [{
          key: it.id,
          productName: it.productName,
          kind: it.deduction.kind,
          amount: money(it.deduction.amount),
          reason: detail.deliveryRefused ? t('returns.settlement.withheld.notCollected') : it.deduction.reason,
        }]
      : [],
  );
  // 181 design review F-12 — the case's sections, shared with the guest's tracking page.
  const view = caseViewOfDetail(detail, caseBase, (kind) =>
    codeLabel(t, 'account.returnAuthor', isColleaguesCase && kind === 'customer' ? 'colleague' : kind),
  );
  return (
    <div className="b2b-auth b2b-stacked max-w-[720px]">
      <p className="text-[13px]">
        <LocalizedLink href="/returns" className="b2b-account__link b2b-account__link--standalone">{t('returns.new.backToReturns')}</LocalizedLink>
      </p>
      {query.submitted === '1' ? (
        // The end of the submission (Peak-End): what happened, where the e-mail went, where next.
        <div role="status" className="b2b-auth__success mb-4">
          <p className="m-0 font-semibold text-ok">
            {format(t('returns.case.received'), { kind: kindWord, reference: detail.reference ?? detail.rmaNumber ?? '' })}
          </p>
          {config?.confirmationEmailEnabled && (detail.contact?.email ?? me?.customerAccount.email) ? (
            <p className="m-0 mt-1 text-ok">{format(t('returns.case.confirmationOnItsWay'), { email: detail.contact?.email ?? me?.customerAccount.email ?? '' })}</p>
          ) : null}
        </div>
      ) : null}
      {query.submitted === 'already' ? (
        <div role="status" className="b2b-auth__success mb-4">
          <p className="m-0 text-ok">
            {format(t('returns.case.alreadyReceived'), { kind: kindWord, reference: detail.reference ?? detail.rmaNumber ?? '' })}
          </p>
        </div>
      ) : null}
      <h1 className="mb-2">{title}</h1>
      <p className="b2b-stacked__meta">
        <span className="b2b-stacked__status">
          {richText(t('account.return.status'), { status: <strong>{detail.statusLabel}</strong> })}
        </span>
        <span>{codeLabel(t, 'returns.new.kind', detail.kind)}</span>
        {offPlatform ? <span className="b2b-badge">{t('returns.boughtElsewhere')}</span> : null}
      </p>
      {detail.rejectionReason ? (
        <p className="b2b-auth__notice">{format(t('account.return.rejectionReason'), { reason: detail.rejectionReason })}</p>
      ) : null}

      {detail.nothingToSendBack ? <p className="b2b-auth__notice">{t('returns.case.nothingToSendBack')}</p> : null}
      {detail.nothingOwed ? <p className="b2b-auth__notice">{t('returns.case.nothingOwed')}</p> : null}
      {/* Issues #3777, #3896 — where to send the goods back, and who pays, as the case says it. */}
      <ReturnShippingNotice shipping={detail.returnShipping} t={t} locale={locale} />
      {/* Issue #905 — exactly while the API takes the cancel; the page derives nothing itself. */}
      {detail.customerCancellable === true ? (
        <div className="mb-4">
          <CancelReturnButton
            caseId={detail.id}
            withdrawal={detail.consumerWithdrawal === true}
            locale={locale}
            cancelAction={cancelReturnAction}
          />
        </div>
      ) : null}

      <section className="b2b-stacked__card">
      <h2>{t('account.common.items')}</h2>
      {offPlatform ? (
        // 180 R-3 — no order, no money: each line as typed, without a refund column, with its photos.
        <CaseItems view={view} t={t} locale={locale} />
      ) : (
      <TableScroll label={t('account.common.items')}>
        <table className="b2b-account__table">
          <thead>
            <tr>
              <th>{t('account.common.product')}</th>
              <th>{t('account.common.quantity')}</th>
              <th className="text-right">
                {t(!detail.resolutionType && !isTerminal ? 'returns.case.col.expectedRefund' : 'account.returns.col.refund')}
              </th>
            </tr>
          </thead>
          <tbody>
            {detail.items.map((it) => (
              <tr key={it.id}>
                <td>
                  {it.productName}
                  <div className="mt-2">
                    <CaseItemFacts item={it} t={t} />
                  </div>
                </td>
                <td>{it.quantity}</td>
                <td className="text-right">
                  {!detail.resolutionType && (isTerminal || detail.nothingOwed || it.approvedRefundAmount === 0) ? (
                    // Issue #3800 — not decided yet, or closed without a settlement: no amount to give.
                    <NoAmount words={t('returns.list.noAmount')} />
                  ) : (
                    <>
                      {money(it.approvedRefundAmount)}
                      {it.earlierComplaints ? (
                        <span className="block text-[12px] text-muted">
                          {format(t(`returns.case.afterComplaint.${it.earlierComplaints.references.length === 1 ? 'one' : 'more'}`), {
                            full: money(it.defaultRefundAmount),
                            amount: money(it.earlierComplaints.amount),
                            references: it.earlierComplaints.references.join(', '),
                          })}
                        </span>
                      ) : null}
                    </>
                  )}
                </td>
              </tr>
            ))}
            {/* Issue #876 — what a withdrawal from the whole order refunds beside the goods. */}
            {charges && charges.delivery > 0 ? (
              <tr>
                <td colSpan={2}>{t('account.return.deliveryRefund')}</td>
                <td className="text-right">{money(charges.delivery)}</td>
              </tr>
            ) : null}
            {charges && charges.surcharge > 0 ? (
              <tr>
                <td colSpan={2}>{t('account.return.surchargeRefund')}</td>
                <td className="text-right">{money(charges.surcharge)}</td>
              </tr>
            ) : null}
          </tbody>
          {/* Issue #3285 — the amount the list shows: the settled one, before that the expected one (#905). */}
          {detail.resolutionType || detail.expectedRefundAmount !== undefined ? (
            <tfoot>
              <tr>
                <th scope="row" colSpan={2} className="text-right"><strong>{t(detail.resolutionType ? 'account.common.total' : 'returns.case.expectedTotal')}</strong></th>
                <td className="text-right"><strong>{money(detail.resolutionType ? detail.totalRefundAmount : (detail.expectedRefundAmount ?? 0))}</strong></td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </TableScroll>
      )}
      </section>

      {detail.resolutionType ? (
        <CaseSettlement
          resolution={detail.resolutionType}
          amount={money(detail.totalRefundAmount)}
          debt={
            detail.amountDueLowered !== undefined
              ? format(t('account.return.amountDueLowered'), { amount: money(detail.amountDueLowered) })
              : creditDebtSentence
          }
          withheld={withheld}
          documents={await settlementDocuments(session, detail, t)}
          t={t}
        />
      ) : null}
      {/* Issue #905 — the account the refund goes to, masked as on the receipt, while the shop keeps it. */}
      {detail.refundAccount?.accountNumberMasked && !isColleaguesCase ? (
        <dl className="b2b-stacked__dl mt-3">
          <dt>{t('account.withdraw.refund.number')}</dt>
          <dd>{detail.refundAccount.accountNumberMasked}</dd>
        </dl>
      ) : null}
      {detail.withdrawalStatement && !isColleaguesCase ? (
        <p className="mt-3">
          <LocalizedLink
            href={`${withdrawalHref(detail.withdrawalStatement.orderId)}/received?case=${detail.id}`}
            className="b2b-account__link b2b-account__link--standalone"
          >
            {t('account.withdraw.statementLink')}
          </LocalizedLink>
        </p>
      ) : null}

      <CasePurchaseContact view={view} t={t} locale={locale} />

      {showAttachments ? (
        <section className="b2b-stacked__card">
          <h2>{t('returns.attachments.heading')}</h2>
          {query.attachment ? (
            <p role="status" className={query.attachment === 'added' ? 'b2b-auth__success' : 'b2b-auth__notice'}>
              {t(
                query.attachment === 'added'
                  ? 'returns.attachments.added'
                  : query.attachment === 'too_many'
                    ? 'returns.attachments.full'
                    : 'returns.attachments.caseRefused',
              )}
            </p>
          ) : null}
          <CaseFiles view={view} t={t} locale={locale} />
          <p className="text-[13px] text-muted">
            {format(t('returns.attachments.caseBudget'), { count: String(attachments.length), max: String(RETURN_FORM_LIMITS.maxFilesPerCase) })}
          </p>
          {mayAdd && attachments.length < RETURN_FORM_LIMITS.maxFilesPerCase ? (
            <form method="post" action={`${caseBase}/attachments`} encType="multipart/form-data" className="b2b-stacked__add-file">
              <h3>{t('returns.attachments.add')}</h3>
              <div className="b2b-auth__row">
                {offPlatform && detail.items.length > 0 ? (
                  <div className="b2b-auth__field">
                    <label htmlFor="attachment-item">{t('returns.attachments.concerns')}</label>
                    <select id="attachment-item" name="item" defaultValue="">
                      <option value="">{t('returns.attachments.wholeCase')}</option>
                      {detail.items.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.productName}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="b2b-auth__field">
                  <label htmlFor="attachment-type">{t('returns.attachments.type')}</label>
                  <select id="attachment-type" name="type" defaultValue="photo">
                    {RETURN_ATTACHMENT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {codeLabel(t, 'returns.attachments.type', type)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="b2b-auth__field">
                <label htmlFor="attachment-file">{t('returns.attachments.file')}</label>
                <FilePicker
                  id="attachment-file"
                  name="file"
                  required
                  accept={acceptAttribute()}
                  describedBy="attachment-hint"
                  chooseLabel={t('returns.attachments.chooseOne')}
                  noneLabel={t('returns.attachments.noFile')}
                />
                <p id="attachment-hint" className="text-[12px] text-muted">{t('returns.attachments.hint')}</p>
              </div>
              <div>
                <button type="submit" className="btn btn--outline">{t('returns.attachments.upload')}</button>
              </div>
            </form>
          ) : mayAdd ? (
            <p className="text-[13px] text-muted">{t('returns.attachments.full')}</p>
          ) : null}
        </section>
      ) : null}

      {clauses.length > 0 ? (
        <section className="b2b-stacked__card">
          <h2>{t('returns.clauses.heading')}</h2>
          {clauses.map((c) => (
            <details key={`${c.clauseId}:${c.revision}`} className="b2b-stacked__clause">
              <summary>
                {c.label}
                {detail.clausesAcceptedAt && c.mode === 'must_accept'
                  ? ` · ${formatDay(detail.clausesAcceptedAt, locale, timeZone)}`
                  : ''}
              </summary>
              <p className="whitespace-pre-line text-[13px] text-fg-soft">{c.text}</p>
              {c.linkUrl ? (
                <p className="text-[13px]">
                  <a href={c.linkUrl} target="_blank" rel="noopener noreferrer" className="b2b-account__link">
                    {t('returns.clauses.fullTerms')}
                  </a>
                </p>
              ) : null}
            </details>
          ))}
        </section>
      ) : null}

      <section className="b2b-stacked__card">
        <h2>{t('account.return.conversation')}</h2>
        <CaseConversation view={view} t={t} locale={locale} timeZone={timeZone} authorLabel={(author) => author} />

        {isTerminal ? (
          <p className="text-[13px] text-muted">{t('account.return.closed')}</p>
        ) : isColleaguesCase ? (
          <p role="note" className="text-[13px] text-muted">{t('account.return.colleagueReadOnly')}</p>
        ) : (
          <form action={addComment} className="b2b-stacked__add-file">
            <div className="b2b-auth__field">
              <label htmlFor="body">{t('account.return.addMessage')}</label>
              <textarea id="body" name="body" required maxLength={2000} />
            </div>
            <div>
              <button type="submit" className="btn btn--primary">{t('account.return.send')}</button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
