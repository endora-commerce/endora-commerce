import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToString } from 'react-dom/server';
import { CreditLimitWidget } from '../../components/CreditLimitWidget';
import type { CreditLimitView } from '../../lib/api/credit-limit';

/**
 * Issue #3383 — on a payer's credit-limit table, an order a related buyer placed shows its number,
 * and opens under *Orders we pay for* for a member who may read those; the payer cannot open it
 * under `/orders`. An own order keeps its link to `/orders`.
 */
const OWN = 'aaaaaaaa-0000-4000-8000-000000000001';
const PAID = 'aaaaaaaa-0000-4000-8000-000000000002';

const LIMIT: CreditLimitView = {
  organizationId: 'aaaaaaaa-0000-4000-8000-0000000000aa',
  organizationName: null,
  grantedAmount: 1000,
  availableAmount: 650,
  currency: 'PLN',
  activeReservationCount: 2,
  activeReservations: [
    { orderId: OWN, orderBusinessId: 'ORD-0001-2026', placedByOrganizationName: null, amount: 100, createdAt: '2026-10-01T00:00:00.000Z' },
    { orderId: PAID, orderBusinessId: '93', placedByOrganizationName: 'Buyer X', amount: 250, createdAt: '2026-10-01T00:00:00.000Z' },
  ],
  grantedAt: '2026-08-17T10:00:00.000Z',
};

function render(paidOrdersLinked: boolean): string {
  return renderToString(
    <CreditLimitWidget limit={LIMIT} locale="en-US" showReservations paidOrdersLinked={paidOrdersLinked} />,
  ).replaceAll('<!-- -->', '');
}

describe('CreditLimitWidget — orders a related buyer placed on the limit (issue #3383)', () => {
  it('links a paid order to Orders we pay for, by its number, and names its buyer', () => {
    const html = render(true);
    expect(html).toMatch(new RegExp(`href="/paid-orders/${PAID}"[^>]*>93</a>`));
    expect(html).toContain('Buyer X');
    expect(html).not.toContain(`href="/orders/${PAID}"`);
    expect(html).not.toContain(PAID.slice(0, 8) + '<');
  });

  it('shows the number unlinked to a member who may not open Orders we pay for', () => {
    const html = render(false);
    expect(html).toContain('>93<');
    expect(html).not.toContain(`/paid-orders/${PAID}`);
    expect(html).not.toContain(`href="/orders/${PAID}"`);
  });

  it('keeps an own order’s link to /orders', () => {
    expect(render(true)).toMatch(new RegExp(`href="/orders/${OWN}"[^>]*>ORD-0001-2026</a>`));
  });

  it('the account page decides the link with the rule Orders we pay for is shown by', () => {
    const page = readFileSync(resolve(__dirname, '../../app/(account)/account/page.tsx'), 'utf8');
    expect(page).toMatch(/<CreditLimitWidget[^>]*paidOrdersLinked=\{showsPaidOrders\(me, modules\)\}/);
  });
});
