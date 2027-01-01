import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ReturnCostSentence } from '../../../../../../components/returns/ReturnShipping';
import { WithdrawalNotYours } from '../../../../../../components/returns/WithdrawalNotYours';
import { StorefrontApiError } from '../../../../../../lib/api/client';
import { getMyReturn } from '../../../../../../lib/api/returns';
import { format } from '../../../../../../lib/i18n/format';
import { LocalizedLink } from '../../../../../../lib/i18n/localized-link';
import { tForLocale } from '../../../../../../lib/i18n/messages';
import { localeRedirect } from '../../../../../../lib/i18n/navigation';
import { isRecordId } from '../../../../../../lib/record-id';
import { withdrawalDate, withdrawalHref } from '../../../../../../lib/returns/withdrawal';
import { withdrawalPage } from '../../../../../../lib/returns/withdrawal-page';
import { getServerContext } from '../../../../../../lib/server-context';
import { pageTitle } from '../../../../../../lib/seo/page-title';

/** Not indexed: a signed-in, transactional surface. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.withdraw.received.heading'), robots: { index: false, follow: false } };
}

/** The receipt: the statement as the shop has it, with the server's date and time (issue #905). */
export default async function WithdrawReceivedPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ case?: string }>;
}): Promise<ReactNode> {
  const [{ id }, { case: caseId = '' }] = await Promise.all([params, searchParams]);
  const { session, availability } = await withdrawalPage(id);
  const { locale, ctx } = await getServerContext();
  const filed = availability && isRecordId(caseId)
    ? await getMyReturn(session, caseId, ctx).catch((err: unknown) => {
        if (err instanceof StorefrontApiError && err.status === 404) return null;
        throw err;
      })
    : null;
  const statement = filed?.withdrawalStatement;
  if (!availability) return <WithdrawalNotYours locale={locale} />;
  // An address that names no statement of this order: the form says how the order stands.
  if (!statement || statement.orderId !== id) return await localeRedirect(withdrawalHref(id));

  const t = tForLocale(locale);
  return (
    <div className="b2b-auth b2b-stacked max-w-[720px]">
      <h1>{t('account.withdraw.received.heading')}</h1>
      <p role="status" className="b2b-auth__success">
        {statement.confirmationEmail
          ? format(t('account.withdraw.received.email'), { email: statement.confirmationEmail })
          : t('account.withdraw.received.noEmail')}
      </p>
      <section className="b2b-stacked__card">
        <dl className="b2b-stacked__dl">
          <dt>{t('account.withdraw.received.at')}</dt>
          <dd>{withdrawalDate(statement.submittedAt, locale, availability.timeZone, true)}</dd>
          <dt>{t('account.withdraw.received.reference')}</dt>
          <dd>{filed.reference}</dd>
          <dt>{t('account.withdraw.orderNumber')}</dt>
          <dd>{statement.orderNumber}</dd>
          <dt>{t('account.withdraw.what')}</dt>
          <dd>
            <ul className="b2b-withdraw__chosen">
              {statement.lines.map((line) => (
                <li key={line.orderItemId}>{line.productName} × {line.quantity.toLocaleString(locale)}</li>
              ))}
            </ul>
          </dd>
          {statement.notIncludedLines.length > 0 ? (
            <>
              <dt>{t('account.withdraw.received.notIncluded')}</dt>
              <dd>
                <ul className="b2b-withdraw__chosen">
                  {statement.notIncludedLines.map((line) => (
                    <li key={line.orderItemId}>{line.productName} × {line.quantity.toLocaleString(locale)}</li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
          {statement.consumerName ? (
            <>
              <dt>{t('account.withdraw.name')}</dt>
              <dd>{statement.consumerName}</dd>
            </>
          ) : null}
          {filed.refundAccount?.accountNumberMasked ? (
            <>
              <dt>{t('account.withdraw.refund.number')}</dt>
              <dd>{filed.refundAccount.accountNumberMasked}</dd>
            </>
          ) : null}
        </dl>
        {filed.refundAccount?.accountNumberRejected ? (
          <p role="note" className="b2b-auth__notice">{t('account.withdraw.refund.rejected')}</p>
        ) : null}
      </section>
      {/* Issue #3896 — who pays for sending the goods back, as the case stated it. */}
      <ReturnCostSentence bearer={filed.returnShipping?.costBearer} t={t} />
      <p className="mt-4">{t('account.withdraw.received.next')}</p>
      <p className="mt-3 flex flex-wrap gap-2">
        <LocalizedLink href={`/returns/${filed.id}`} className="btn btn--primary">{t('account.withdraw.received.toCase')}</LocalizedLink>
        <LocalizedLink href={`/orders/${id}`} className="btn btn--ghost">{t('account.withdraw.backToOrder')}</LocalizedLink>
      </p>
    </div>
  );
}
