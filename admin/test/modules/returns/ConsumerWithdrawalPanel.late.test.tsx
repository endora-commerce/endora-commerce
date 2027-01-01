import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import type { ReturnCaseDetail } from '@endora-commerce/contracts';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { ConsumerWithdrawalPanel } from '../../../../packages/modules/returns/src/admin/pages/ConsumerWithdrawalPanel';
import en from '../../../../packages/modules/returns/i18n/en.json';
import core from '../../../../packages/modules/_i18n/i18n/en.json';
import { CASE_180 } from './return-detail-fixture';

/**
 * Issue #905 — a withdrawal sent after the statutory 14 days is accepted, and the operator judges it. The
 * panel says so, with the day they ended; the shop's own longer return period leaves nothing to refuse.
 */
const ENDED = '2026-12-10T22:59:59.999Z';

function show(own: { late?: boolean; inShopPeriod?: boolean; closed?: boolean } & Partial<ReturnCaseDetail> = {}): void {
  const { late = true, inShopPeriod = false, closed = false, ...rest } = own;
  const rc = {
    ...CASE_180,
    kind: 'return',
    submittedAt: '2026-12-14T10:00:00.000Z',
    consumerWithdrawal: true,
    freeReturnEligible: inShopPeriod,
    withdrawalStatement: { withinStatutoryPeriod: !late, periodEndsAt: ENDED },
    ...rest,
  } as unknown as ReturnCaseDetail;
  renderWithI18n(withSession(<ConsumerWithdrawalPanel rc={rc} closed={closed} onChanged={vi.fn()} />, { session: adminSession({ permissions: ['returns:read', 'returns:write'] }) }), { returns: en, core });
}
const said = (text: string) => text.replace('{date}', formatDateTime(ENDED, 'en'));
const AFTER = said(en['consent.late']);
const IN_SHOP_PERIOD = said(en['consent.lateInShopPeriod']);
function expectNothingSaid(): void {
  expect(screen.getByText(en['consent.panelTitle'])).toBeInTheDocument();
  expect(screen.queryByText(AFTER)).toBeNull();
  expect(screen.queryByText(IN_SHOP_PERIOD)).toBeNull();
}

describe('a withdrawal sent after the 14 days', () => {
  it('says when they ended, and to check the delivery before refusing', () => {
    show();
    expect(screen.getByText(AFTER)).toBeInTheDocument();
    expect(screen.queryByText(IN_SHOP_PERIOD)).toBeNull();
  });

  it('says that the shop’s own return period was still running, and nothing of refusing', () => {
    show({ inShopPeriod: true });
    expect(screen.getByText(IN_SHOP_PERIOD)).toBeInTheDocument();
    expect(IN_SHOP_PERIOD).not.toMatch(/refuse/i);
    expect(screen.queryByText(AFTER)).toBeNull();
  });

  it('names the zone the shop counts in, and what a public holiday changes', () => {
    show({ timeZone: 'Europe/Warsaw' });
    const sentence = screen.getByText(/after the 14 days/);
    expect(sentence).toHaveTextContent('Dec 10, 2026, 11:59 PM (Europe/Warsaw)');
    expect(sentence).toHaveTextContent('public holiday');
  });

  it('says nothing of one sent within them', () => {
    show({ late: false });
    expectNothingSaid();
  });

  it('says nothing when the operator recorded that it was received within them', () => {
    show({ reimbursement: { receivedAt: '2026-12-09T08:00:00.000Z' } as ReturnCaseDetail['reimbursement'] });
    expectNothingSaid();
  });

  it.each([
    ['the case is closed', { closed: true }],
    ['the case is settled', { resolutionType: 'refund' as const }],
    ['the case has no statement', { withdrawalStatement: null }],
    ['the case is no consumer withdrawal', { consumerWithdrawal: false }],
  ])('says nothing when %s', (_name, own) => {
    show(own);
    expectNothingSaid();
  });
});
