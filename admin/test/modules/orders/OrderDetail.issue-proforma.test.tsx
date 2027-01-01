import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3448 — *Issue proforma* in the order's "More" menu: offered while a proforma can be asked
 * for, and only after a question that says a number is used and whether the customer gets an e-mail.
 */
const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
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

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const { OrderDetail } = await import('../../../../packages/modules/orders/src/admin/pages/OrderDetail');

const bundle = (module: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8')) as Record<string, string>;
const CORE_EN = bundle('_i18n');
const ORDERS_EN = bundle('orders');
const text = (key: string): string => ORDERS_EN[`detail.issueProforma.${key}`]!;
const LIST = '/api/v1/admin/invoices?filter[orderId]=o1';

const ORDER = {
  id: 'o1',
  businessId: 'ORD-0001',
  organizationId: '00000000-0000-4000-8000-0000000000a1',
  placedByCustomerAccountId: '00000000-0000-4000-8000-0000000000c1',
  status: 'new',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  billingAddress: { street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
  deliveryMethod: { code: 'dm', name: { en: 'DM' }, cost: 0 },
  paymentMethod: { code: 'pm', name: { en: 'PM' }, kind: 'bank_transfer' },
  items: [],
  subtotal: 10,
  taxTotal: 0,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 10,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-05-22T12:00:00Z',
};
const document = (kind: string) => ({ id: kind, kind, number: `${kind} 1`, status: 'ready', pdfReady: true, issuedAt: '2026-05-23T12:00:00Z' });

interface Scene {
  invoices?: unknown[] | 'refused';
  status?: string;
  permissions?: string[];
  email?: boolean;
}

async function openMore(scene: Scene = {}) {
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/orders/o1') return Promise.resolve({ data: { ...ORDER, status: scene.status ?? 'new' } });
    if (path === '/api/v1/admin/orders/statuses') return Promise.resolve({ data: { statuses: [], transitions: [] } });
    if (path === LIST) return scene.invoices === 'refused' ? Promise.reject(new Error('off')) : Promise.resolve({ data: scene.invoices ?? [] });
    if (path === '/api/v1/admin/orders/o1/invoices/email-on-issue') return Promise.resolve({ data: { enabled: scene.email ?? false } });
    return Promise.resolve({ data: [] });
  });
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/orders/o1']}>
        <Routes>
          <Route path="/orders/:id" element={<OrderDetail />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: scene.permissions ?? ['*'] }), presence: modulePresence({ present: ['orders', 'payments', 'invoices'] }) },
    ),
    { core: CORE_EN, orders: ORDERS_EN },
  );
  const user = userEvent.setup();
  const more = await screen.findByRole('button', { name: CORE_EN['common.action.more']! });
  await waitFor(() => expect(getSpy).toHaveBeenCalledWith(LIST));
  await new Promise((done) => setTimeout(done, 0));
  await user.click(more);
  return { user, menu: await screen.findByRole('menu') };
}
const item = (menu: HTMLElement) => within(menu).queryByRole('menuitem', { name: text('action') });

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});

describe('OrderDetail — Issue proforma (#3448)', () => {
  it.each<[string, Scene, boolean]>([
    ['an order without documents', {}, true],
    ['an order with a VAT invoice', { invoices: [document('invoice')] }, false],
    ['an order with its proforma', { invoices: [document('proforma')] }, false],
    ['a cancelled order', { status: 'cancelled' }, false],
    ['an operator who may not issue invoices', { permissions: ['orders:read', 'orders:write', 'invoices:read'] }, false],
    ['a list of invoices that did not load', { invoices: 'refused' }, false],
  ])('%s', async (_name, scene, offered) => {
    const { menu } = await openMore(scene);
    expect(item(menu) !== null).toBe(offered);
  });

  it.each([
    ['the proforma after the invoice', ['proforma', 'invoice'], ['invoice', 'proforma']],
    ['the invoice after the proforma', ['invoice', 'proforma'], ['invoice', 'proforma']],
    ['the proforma alone', ['proforma'], [null, 'proforma']],
    ['a correction after the invoice', ['correction', 'invoice'], ['invoice', null]],
  ])('opens each document under its own name: %s', async (_name, newestFirst, [invoice, proforma]) => {
    const { menu } = await openMore({ invoices: newestFirst.map(document) });
    const pdf = (name: string) => within(menu).queryByRole('menuitem', { name })?.getAttribute('href') ?? null;
    const address = (id: string | null) => (id ? expect.stringContaining(`/api/v1/admin/invoices/${id}/pdf`) : null);
    expect(pdf(CORE_EN['orderDetail.invoicePdf']!)).toEqual(address(invoice!));
    expect(pdf(ORDERS_EN['detail.proformaPdf']!)).toEqual(address(proforma!));
  });

  it.each([
    [true, 'confirmEmail'],
    [false, 'confirmNoEmail'],
  ])('asks first, and says whether an e-mail goes out (%s)', async (email, sentence) => {
    const { user, menu } = await openMore({ email });
    await user.click(item(menu)!);
    const dialog = await screen.findByRole('dialog', { name: text('title') });
    expect(dialog).toHaveTextContent(text(sentence));
    await user.click(within(dialog).getByRole('button', { name: CORE_EN['common.action.cancel']! }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('issues it, says what happened and reads the documents again', async () => {
    postSpy.mockResolvedValue({ data: document('proforma'), email: { status: 'sent' } });
    const { user, menu } = await openMore({ email: true });
    await user.click(item(menu)!);
    const reads = () => getSpy.mock.calls.filter(([path]) => path === LIST).length;
    const before = reads();
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: text('action') }));
    expect(await screen.findByText(text('doneEmailSent'))).toBeInTheDocument();
    expect(postSpy).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/orders/o1/invoices', { kind: 'proforma' });
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it('shows a refusal in the dialog, which stays open', async () => {
    postSpy.mockRejectedValue(
      new ApiError(409, { error: { code: 'PROFORMA_ALREADY_ISSUED', message: 'Proforma PRO 7 is already issued.' } } as never),
    );
    const { user, menu } = await openMore();
    await user.click(item(menu)!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: text('action') }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Proforma PRO 7 is already issued.'));
  });
});
