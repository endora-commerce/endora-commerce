import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { normalizeBankAccountNumber } from '@endora-commerce/contracts';
import { ReturnCostSentence } from '../../../../../../components/returns/ReturnShipping';
import { WithdrawalNotYours } from '../../../../../../components/returns/WithdrawalNotYours';
import { format } from '../../../../../../lib/i18n/format';
import { LocalizedForm, LocalizedLink } from '../../../../../../lib/i18n/localized-link';
import { tForLocale } from '../../../../../../lib/i18n/messages';
import { localeRedirect } from '../../../../../../lib/i18n/navigation';
import { WITHDRAWAL_ERRORS_ID, chosenLines, withdrawalHref } from '../../../../../../lib/returns/withdrawal';
import { withdrawalPage } from '../../../../../../lib/returns/withdrawal-page';
import { getServerContext } from '../../../../../../lib/server-context';
import { pageTitle } from '../../../../../../lib/seo/page-title';

/** Not indexed: a signed-in, transactional surface. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.withdraw.review.heading'), robots: { index: false, follow: false } };
}

/**
 * The review: everything the statement will say, and the one button that sends it (Directive
 * 2011/83 art. 11a(3)). The form posts what is shown, so nothing chosen in another tab is confirmed.
 */
export default async function WithdrawReviewPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactNode> {
  const { id } = await params;
  const { availability, draft } = await withdrawalPage(id);
  const { locale } = await getServerContext();
  if (!availability) return <WithdrawalNotYours locale={locale} />;
  const chosen = draft ? chosenLines(draft, availability) : [];
  // A lost answer may have been a success: the same id, sent again, names the statement received.
  const waitMinutes = draft?.errors.find((code) => code.startsWith('rate_limited:'))?.split(':')[1];
  const retrying = waitMinutes !== undefined || draft?.errors.includes('failed') === true;
  if (!draft || (!retrying && (!availability.available || chosen.length === 0))) return await localeRedirect(withdrawalHref(id));

  const t = tForLocale(locale);
  const wrongAccount = draft.accountNumber !== '' && normalizeBankAccountNumber(draft.accountNumber) === null;
  return (
    <div className="b2b-auth b2b-stacked max-w-[720px]">
      <h1>{t('account.withdraw.review.heading')}</h1>
      {retrying ? <p id={WITHDRAWAL_ERRORS_ID} tabIndex={-1} role="alert" className="b2b-auth__error">{waitMinutes === undefined ? t('account.withdraw.error.failed') : format(t('account.withdraw.error.rateLimited'), { minutes: waitMinutes })}</p> : null}
      <p>{t('account.withdraw.review.statement')}</p>
      <section className="b2b-stacked__card">
        <dl className="b2b-stacked__dl">
          <dt>{t('account.withdraw.orderNumber')}</dt>
          <dd>{availability.prefill.orderNumber}</dd>
          <dt>{t('account.withdraw.what')}</dt>
          <dd>
            {chosen.length === 0 ? t('account.withdraw.scope.wholeOrder') : (
              <ul className="b2b-withdraw__chosen">
                {chosen.map(({ line, quantity }) => (
                  <li key={line.orderItemId}>{line.name} × {quantity.toLocaleString(locale)}</li>
                ))}
              </ul>
            )}
          </dd>
          <dt>{t('account.withdraw.name')}</dt>
          <dd>{draft.consumerName}</dd>
          <dt>{t('account.withdraw.email')}</dt>
          <dd>{draft.confirmationEmail}</dd>
          {draft.accountNumber ? (
            <>
              <dt>{t('account.withdraw.refund.number')}</dt>
              <dd>{draft.accountNumber}</dd>
            </>
          ) : null}
          {draft.transferConsent ? (
            <>
              <dt>{t('account.withdraw.refund.heading')}</dt>
              <dd>{t('account.withdraw.refund.consentGiven')}</dd>
            </>
          ) : null}
        </dl>
        {wrongAccount ? (
          <p role="alert" className="b2b-auth__notice">
            {t('account.withdraw.refund.wrong')}{' '}
            <LocalizedLink href={`${withdrawalHref(id)}#accountNumber`} className="b2b-account__link">{t('account.withdraw.refund.correct')}</LocalizedLink>
          </p>
        ) : null}
      </section>
      {/* Issue #3896 — who pays for sending the goods back, as the case will state it. */}
      <ReturnCostSentence bearer={availability.returnCostBearer} t={t} />
      <LocalizedForm method="post" action={`${withdrawalHref(id)}/submit`} className="mt-4">
        <input type="hidden" name="step" value="confirm" />
        <input type="hidden" name="submissionId" value={draft.submissionId} />
        <input type="hidden" name="consumerName" value={draft.consumerName} />
        <input type="hidden" name="confirmationEmail" value={draft.confirmationEmail} />
        <input type="hidden" name="scope" value={draft.scope} />
        {draft.accountNumber ? <input type="hidden" name="accountNumber" value={draft.accountNumber} /> : null}
        {draft.transferConsent ? <input type="hidden" name="transferConsent" value="on" /> : null}
        {draft.scope === 'lines'
          ? (retrying ? draft.lines : chosen.map(({ line, quantity }) => ({ orderItemId: line.orderItemId, quantity }))).flatMap((l) => [
              <input key={`i-${l.orderItemId}`} type="hidden" name={`include_${l.orderItemId}`} value="on" />,
              <input key={`q-${l.orderItemId}`} type="hidden" name={`qty_${l.orderItemId}`} value={l.quantity} />,
            ])
          : null}
        <div className="b2b-stacked__actions">
          <button type="submit" className="btn btn--primary btn--lg">{t('account.withdraw.confirm')}</button>
          <LocalizedLink href={withdrawalHref(id)} className="btn btn--ghost btn--lg">{t('account.withdraw.review.change')}</LocalizedLink>
        </div>
      </LocalizedForm>
    </div>
  );
}
