import type { ReactNode } from 'react';
import { listMyReturns } from '../../../lib/api/returns';
import { getSessionCookie } from '../../../lib/session';
import { formatMoney } from '../../../lib/i18n/money';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import { codeLabel } from '../../../lib/account/labels';
import { format } from '../../../lib/i18n/format';
import { getMe } from '../../../lib/api/account';
import { memberSession } from '../../../lib/commerce-permissions';
import { filedByColleague, mayStartReturn } from '../../../lib/returns/returnForm';
import { signedOutReturnsTarget } from '../../../lib/returns/guest';
import { getGuestAvailability } from '../../../lib/api/returns-guest';
import { TableScroll } from '../../../components/TableScroll';
import { NoAmount } from '../../../components/returns/NoAmount';
import { formatDay } from '../../../lib/i18n/moment';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.returns.heading'), robots: { index: false, follow: false } };
}

/**
 * Returns / RMA history (feature 046, US1). The backend decides the reach: the
 * cases the member filed, or — for a role holding `returns.view_organization`
 * — every case of the Organization (feature 170, FR-053), a colleague's marked
 * as such. *Start a new return* is offered only with `returns.create` (FR-052,
 * FR-057); a session that cannot be read keeps today's page.
 */
export default async function ReturnsListPage(): Promise<ReactNode> {
  const session = await getSessionCookie();
  // 181 FR-010 — a signed-out visitor is offered the guest path while it is in effect.
  if (!session) {
    const { ctx } = await getServerContext();
    return await localeRedirect(signedOutReturnsTarget('/returns', await getGuestAvailability({ ctx })));
  }
  const { locale, ctx, timeZone } = await getServerContext();
  const [cases, me] = await Promise.all([listMyReturns(session, ctx), getMe(session).catch(() => null)]);
  const viewerId = me?.customerAccount.id;
  const mayStart = mayStartReturn(memberSession(me));
  const t = tForLocale(locale);

  return (
    <div className="b2b-auth max-w-[720px]">
      <h1>{t('account.returns.heading')}</h1>
      {mayStart ? (
        <p>
          <LocalizedLink href="/returns/new" className="b2b-account__link b2b-account__link--standalone">{t('account.returns.startNew')}</LocalizedLink>
        </p>
      ) : null}
      {cases.length === 0 ? (
        <p>{t('account.returns.empty')}</p>
      ) : (
        <TableScroll label={t('account.returns.heading')}>
          {/* The roles are written out: on a phone the rows are drawn as blocks, which takes the
              table's own semantics away in some browsers. */}
          <table role="table" className="b2b-account__table b2b-return-list">
            <thead role="rowgroup">
              <tr role="row">
                <th role="columnheader">{t('account.returns.col.submitted')}</th>
                <th role="columnheader">{t('returns.list.case')}</th>
                <th role="columnheader">{t('returns.list.product')}</th>
                <th role="columnheader">{t('account.returns.col.kind')}</th>
                <th role="columnheader">{t('account.common.status')}</th>
                <th role="columnheader" className="text-right">{t('account.returns.col.refund')}</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {cases.map((c) => (
                <tr key={c.id} role="row">
                  <td role="cell" data-label={t('account.returns.col.submitted')}>{formatDay(c.submittedAt, locale, timeZone)}</td>
                  <td role="cell" data-label={t('returns.list.case')}>
                    {/* 180 D-4, R-3.7 — the reference names the case, never a dash. */}
                    <LocalizedLink href={`/returns/${c.id}`} className="b2b-account__link">{c.reference ?? c.rmaNumber ?? t('account.common.open')}</LocalizedLink>
                    {filedByColleague(c.customerAccountId, viewerId) ? (
                      <span className="block text-[12px] text-muted">{t('account.returns.filedByColleague')}</span>
                    ) : null}
                  </td>
                  <td role="cell" data-label={t('returns.list.product')} data-wide>
                    {c.productLabel ?? '—'}
                    {(c.lineCount ?? 1) > 1 ? ` ${format(t('returns.list.more'), { count: String((c.lineCount ?? 1) - 1) })}` : ''}
                    {c.offPlatform ? (
                      <span className="block text-[12px] text-muted">
                        {t('returns.boughtElsewhere')}
                        {c.purchaseDate
                          ? ` · ${format(t('returns.list.purchased'), {
                              date: new Date(`${c.purchaseDate}T00:00:00Z`).toLocaleDateString(locale, { timeZone: 'UTC' }),
                            })}`
                          : ''}
                      </span>
                    ) : null}
                  </td>
                  <td role="cell" data-label={t('account.returns.col.kind')}>{codeLabel(t, 'returns.new.kind', c.kind)}</td>
                  <td role="cell" data-label={t('account.common.status')}>{c.statusLabel}</td>
                  <td role="cell" data-label={t('account.returns.col.refund')} data-wide className="min-[641px]:text-right">
                    {c.offPlatform ? (
                      // No order, no money (FR-B36).
                      <NoAmount words={t('returns.list.notApplicable')} />
                    ) : c.nothingOwed ? (
                      t('returns.list.nothingOwed')
                    ) : c.expectedRefundAmount !== undefined ? (
                      format(t('returns.list.expected'), { amount: formatMoney(c.expectedRefundAmount, c.currency, locale) })
                    ) : c.resolutionType === null ? (
                      <NoAmount words={t('returns.list.noAmount')} />
                    ) : c.refundLowered?.givenBack === 0 ? (
                      format(t(`returns.list.lowered.${c.refundLowered.what}`), {
                        amount: formatMoney(c.refundLowered.amount, c.currency, locale),
                      })
                    ) : (
                      formatMoney(c.refundLowered?.givenBack ?? c.totalRefundAmount, c.currency, locale)
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </div>
  );
}
