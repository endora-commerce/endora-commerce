import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `payments` contributes the order detail's Payment tab (feature 091, P7d;
 * FR-007).
 *
 * ## The coupling this replaces
 *
 * `orders`' `OrderDetail.tsx` imported `./OrderPaymentsTab` — its own file
 * serving this module's route — and gated it on
 * `isVisible({ module: 'payments', requiredPermission: 'payments:read' })`,
 * the `visibility-gate` key in
 * `backend/scripts/ledgers/foreign-module-ids.ts` whose recorded retiring
 * condition is this contribution. The panel is
 * `@endora-commerce/mod-payments/admin`'s now and the host counts the zone.
 *
 * ## The permission is `payments:read`, measured
 *
 * §9.3: the code is read off the route in this merge request rather than
 * copied. `packages/modules/payments/src/backend/routes.ts` gates
 * `GET /api/v1/admin/orders/:id/payments` with `requireAdmin('payments:read')`,
 * which is what §10.6 declared and what `orders`' own gate named. This is the
 * P7 row where the contract's code held — P7b's did not.
 *
 * ## No `match`
 *
 * One host, one mount (Z13), so `match` would narrow nothing. Asserted absent
 * so a later author cannot add one quietly.
 *
 * ## Four cases, because this module has both axes
 *
 * `payments` declares `activation.settingCode`, so it has a real off state:
 * present, switched off, permission withheld, restored.
 *
 * ## The mock is `@endora-commerce/admin-kit/lib`, and that is not a detail
 *
 * The panel imports `apiClient` from the kit. `admin/src/lib/api-client.ts` is
 * a re-export shim, so a `vi.mock` at that path would leave this subject
 * talking to a real `fetch` while the file read as covered.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const payments = await import('@endora-commerce/mod-payments/admin');
const { manifest } = await import('@endora-commerce/mod-payments');

const ORDER_ID = '00000000-0000-4000-8000-0000000000f1';

const REGISTRY = [{ moduleId: 'payments', contributions: payments.contributions }];

const BUNDLE = {
  ...passthroughBundle('core', [
    'common.state.loading',
    'common.state.error',
    'orderDetail.payments.title',
    'orderDetail.payments.empty',
    'orderDetail.invoices.title',
    'orderDetail.invoices.empty',
  ]),
  payments: {
    'orderPayments.settlementMismatch': 'differs: {notified} vs {expected}',
    'orderPayments.outside.paid': 'order paid',
    'orderPayments.outside.paidOn': 'order paid on {date}',
    'orderPayments.outside.refunded': 'order refunded',
    'orderPayments.outside.refundedOn': 'order refunded on {date}',
    'orderPayments.outside.attempts': 'attempts unchanged',
    'orderPayments.paidMoreThanOnce': 'paid more than once: {paid} for {due}, owed {owed}',
    'orderPayments.paidByHandToo_open': 'by hand and {paid} at the gateway',
    'orderPayments.paidByHandToo_refunded': 'gateway gave back {paid}',
    'orderPayments.closed': 'closed on {date}',
    'orderPayments.close.action': 'Close',
    'orderPayments.close.actionLabel': 'Close attempt {attempt}',
    'orderPayments.close.title': 'Close attempt {attempt}?',
    'orderPayments.close.message': 'they may still finish it',
    'orderPayments.close.error': 'not closed',
    'orderPayments.close.done': 'attempt {attempt} is closed',
  },
};

function renderZone(options: {
  readonly permissions?: readonly string[];
  readonly present?: readonly string[];
}): HTMLElement {
  const { container } = renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/x']}>
        <AdminZone name="order.detail.payment" props={{ orderId: ORDER_ID }} />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: [...(options.permissions ?? ['payments:read'])] }),
        presence: modulePresence({ present: [...(options.present ?? ['payments'])] }),
        contributions: REGISTRY,
      },
    ),
    BUNDLE,
  );
  return container;
}

describe('payments contributes the order detail payment zone', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith(`/api/v1/admin/orders/${ORDER_ID}/payments`)) return { data: [] };
      if (url.startsWith('/api/v1/admin/invoices')) return { data: [] };
      throw new Error(`unexpected url ${url}`);
    });
  });

  it('declares exactly the one member P7d adds, with no match', () => {
    const zones = payments.contributions.zones ?? [];
    expect(zones.map((zone) => zone.zone)).toEqual(['order.detail.payment']);
    // `match` narrows the *mounts of one place* (Z13). This place has one host
    // and one mount, so a `match` could only ever hide the panel.
    expect(zones[0]?.match).toBeUndefined();
    // The code the panel's own route enforces, so the tab never advertises a
    // 403 — read off `routes.ts` in this merge request.
    expect(zones[0]?.requiredPermission).toBe('payments:read');
    // FR-013: the chunk sits behind a factory the renderer reaches only after
    // it has decided presence and permission.
    expect(typeof zones[0]?.component).toBe('function');
  });

  it('declares no route and no nav entry', () => {
    // This module has never had a screen of its own — its operator surface is
    // a tab on someone else's screen, which is what made it an FR-007 case.
    // `check:admin-registrations` therefore does not move for P7d.
    expect(payments.contributions.routes).toBeUndefined();
    expect(payments.contributions.nav).toBeUndefined();
  });

  it('renders the payment ledger and the order’s invoices', async () => {
    const container = renderZone({});
    await waitFor(() => expect(container.textContent).toContain('orderDetail.payments.title'));
    expect(container.textContent).toContain('orderDetail.invoices.title');
    expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/orders/${ORDER_ID}/payments`);
    expect(getSpy).toHaveBeenCalledWith(`/api/v1/admin/invoices?filter[orderId]=${ORDER_ID}`);
  });

  it('links a ready invoice to the admin PDF route, not the buyer route (issue #1341)', async () => {
    const INVOICE_ID = '00000000-0000-4000-8000-0000000000f2';
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith(`/api/v1/admin/orders/${ORDER_ID}/payments`)) return { data: [] };
      if (url.startsWith('/api/v1/admin/invoices')) {
        return {
          data: [
            {
              id: INVOICE_ID,
              kind: 'invoice',
              number: 'FV 1/2026',
              issuedAt: '2026-11-17T10:00:00.000Z',
              currency: 'PLN',
              total: 123,
              status: 'ready',
              pdfReady: true,
            },
          ],
        };
      }
      throw new Error(`unexpected url ${url}`);
    });
    const container = renderZone({});
    await waitFor(() => expect(container.querySelector('a[href]')).not.toBeNull());
    const href = container.querySelector('a[href]')?.getAttribute('href') ?? '';
    // The operator's session is an admin one: the customer-only
    // `/api/v1/orders/:id/invoice` refuses it, and it may not be this row.
    expect(href.endsWith(`/api/v1/admin/invoices/${INVOICE_ID}/pdf`)).toBe(true);
    expect(href).not.toContain(`/api/v1/orders/${ORDER_ID}/invoice`);
  });

  /**
   * A settlement whose amount or currency differs from what was owed leaves the
   * attempt pending; the ledger says so on that attempt, with both amounts as
   * their exact decimal text (a reported 100.004 must not read as 100.00).
   */
  it('shows a settlement difference on a pending attempt, and not once the attempt is paid', async () => {
    const row = {
      id: 'pay-1',
      status: 'awaiting_payment',
      amount: 100,
      refundedAmount: 0,
      currency: 'PLN',
      paidAt: null,
      refundedAt: null,
      updatedAt: null,
      externalReference: null,
      refundReference: null,
      failureReason: null,
      attemptNo: 1,
      settlementMismatches: ['40.00', '100.004'].map((notifiedAmount) => ({
        expectedAmount: '100.00',
        expectedCurrency: 'PLN',
        notifiedAmount,
        notifiedCurrency: 'PLN',
      })),
    };
    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith(`/api/v1/admin/orders/${ORDER_ID}/payments`)) return { data: [row] };
      if (url.startsWith('/api/v1/admin/invoices')) return { data: [] };
      throw new Error(`unexpected url ${url}`);
    });
    const container = renderZone({});
    await waitFor(() => expect(container.textContent).toContain('differs: 100.004 PLN vs 100.00 PLN'));
    // Issue #3765 — an earlier one is still there.
    expect(container.textContent).toContain('differs: 40.00 PLN vs 100.00 PLN');

    getSpy.mockImplementation(async (url: string) => {
      if (url.startsWith(`/api/v1/admin/orders/${ORDER_ID}/payments`)) {
        return { data: [{ ...row, status: 'paid', paidAt: '2026-12-07T10:00:00.000Z' }] };
      }
      if (url.startsWith('/api/v1/admin/invoices')) return { data: [] };
      throw new Error(`unexpected url ${url}`);
    });
    const paid = renderZone({});
    await waitFor(() => expect(paid.textContent).toContain('orderDetail.payments.title'));
    expect(paid.textContent).not.toContain('differs:');
  });

  /** Issue #3838 — marking an order paid changes the order and none of its attempts. */
  it('says that the order was marked as paid when no attempt records a payment', async () => {
    const attempt = {
      id: 'pay-1',
      status: 'awaiting_payment',
      amount: 100,
      refundedAmount: 0,
      currency: 'PLN',
      paidAt: null as string | null,
      refundedAt: null,
      updatedAt: null,
      externalReference: null,
      refundReference: null,
      failureReason: null,
      settlementMismatches: [],
      attemptNo: 1,
    };
    const answer = (body: unknown): void => {
      getSpy.mockImplementation(async (url: string) =>
        url.startsWith(`/api/v1/admin/orders/${ORDER_ID}/payments`) ? body : { data: [] },
      );
    };
    answer({ data: [attempt], order: { paymentStatus: 'paid', changedAt: '2026-12-07T10:00:00.000Z' } });
    const marked = renderZone({});
    await waitFor(() => expect(marked.textContent).toMatch(/order paid on .*2026/));
    expect(marked.textContent).toContain('attempts unchanged');

    // The record of the change is gone: the status is still said, without a date.
    answer({ data: [], order: { paymentStatus: 'paid', changedAt: null } });
    const undated = renderZone({});
    await waitFor(() => expect(undated.textContent).toContain('order paid'));
    expect(undated.textContent).not.toContain('attempts unchanged');

    // An attempt that records the payment, and an order that is not paid, need no sentence.
    for (const body of [
      { data: [{ ...attempt, status: 'paid', paidAt: '2026-12-07T10:00:00.000Z' }], order: { paymentStatus: 'paid', changedAt: null } },
      { data: [attempt], order: { paymentStatus: 'awaiting_payment', changedAt: null } },
    ]) {
      answer(body);
      const plain = renderZone({});
      await waitFor(() => expect(plain.textContent).toContain('orderDetail.payments.title'));
      await waitFor(() => expect(plain.querySelector('table')).not.toBeNull());
      expect(plain.textContent).not.toContain('order paid');
    }
  });

  describe('an attempt with no result (issue #3807)', () => {
    const attempt = {
      id: 'pay-1',
      status: 'awaiting_payment',
      amount: 100,
      refundedAmount: 0,
      currency: 'PLN',
      paidAt: null as string | null,
      refundedAt: null,
      updatedAt: null,
      externalReference: null,
      refundReference: null,
      failureReason: null,
      settlementMismatches: [],
      attemptNo: 1,
      closedAt: null as string | null,
      closable: true,
    };
    const CLOSED = { ...attempt, status: 'failed', closable: false, closedAt: '2026-12-31T10:00:00.000Z' };
    const answer = (...data: object[]): void => {
      getSpy.mockImplementation(async (url: string) =>
        url.startsWith(`/api/v1/admin/orders/${ORDER_ID}/payments`)
          ? { data, order: { paymentStatus: 'awaiting_payment', changedAt: null } }
          : { data: [] },
      );
    };
    const WRITER = { permissions: ['payments:read', 'payments:write'] };

    it('is closed after a question that says the buyer may still pay, and the table says so', async () => {
      answer(attempt);
      postSpy.mockImplementation(async () => {
        answer(CLOSED);
        return { data: CLOSED };
      });
      const container = renderZone(WRITER);
      fireEvent.click(await screen.findByRole('button', { name: 'Close attempt 1' }));
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain('Close attempt 1?');
      expect(dialog.textContent).toContain('they may still finish it');
      expect(postSpy).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.getByRole('status').textContent).toBe('attempt 1 is closed'));
      expect(postSpy).toHaveBeenCalledWith(`/api/v1/admin/orders/${ORDER_ID}/payments/pay-1/close`, {});
      expect(container.textContent).toMatch(/closed on .*2026/);
      expect(screen.queryByRole('button', { name: 'Close attempt 1' })).toBeNull();
    });

    it('offers no button without payments:write, nor for an attempt that cannot be closed', async () => {
      answer(attempt);
      const reader = renderZone({});
      await waitFor(() => expect(reader.querySelector('table')).not.toBeNull());
      expect(within(reader).queryByRole('button')).toBeNull();
      answer({ ...attempt, closable: false });
      const transfer = renderZone(WRITER);
      await waitFor(() => expect(transfer.querySelector('table')).not.toBeNull());
      expect(within(transfer).queryByRole('button')).toBeNull();
    });

    it('says that the order was paid more than once, with the sums, while the server says money is owed', async () => {
      const paid = { ...attempt, status: 'paid', closable: false, paidAt: '2026-12-31T10:00:00.000Z' };
      const data = [paid, { ...paid, id: 'pay-2', attemptNo: 2 }];
      const reply = (extra: object): void => {
        getSpy.mockImplementation(async (url: string) => (url.includes('/payments') ? { data, ...extra } : { data: [] }));
      };
      reply({ secondPayment: { paid: 200, due: 100, owed: 100 } });
      const twice = renderZone({});
      await waitFor(() => expect(twice.textContent).toMatch(/paid more than once: .*200.* for .*100.*, owed .*100/));
      reply({});
      const settled = renderZone({});
      await waitFor(() => expect(settled.querySelector('table')).not.toBeNull());
      expect(settled.textContent).not.toContain('paid more than once');
    });

    it('says that the order was marked as paid by hand too, until that is settled (#3952)', async () => {
      const data = [{ ...attempt, status: 'paid', closable: false, paidAt: '2026-12-31T10:00:00.000Z' }];
      const shown = async (state: string): Promise<string> => {
        getSpy.mockImplementation(async (url: string) =>
          url.includes('/payments') ? { data, paidByHandToo: { paid: 100, state } } : { data: [] },
        );
        const zone = renderZone({});
        await waitFor(() => expect(zone.querySelector('table')).not.toBeNull());
        return zone.textContent ?? '';
      };
      expect(await shown('open')).toMatch(/by hand and .*100.* at the gateway/);
      expect(await shown('refunded')).toMatch(/gateway gave back .*100/);
      expect(await shown('returned')).not.toMatch(/gateway/);
    });
  });

  it('renders nothing while the module is switched off, and fetches no chunk', async () => {
    const container = renderZone({ present: [] });
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('renders nothing without payments:read, and fetches no chunk', async () => {
    const container = renderZone({ permissions: ['orders:read'] });
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('restores the panel when the module comes back', async () => {
    const container = renderZone({ present: ['payments'] });
    await waitFor(() => expect(container.textContent).toContain('orderDetail.payments.title'));
  });

  it('is switchable, which is what makes the off-state case above real', () => {
    expect(manifest.activation).toEqual(
      expect.objectContaining({ settingCode: 'payments.enabled' }),
    );
  });
});
