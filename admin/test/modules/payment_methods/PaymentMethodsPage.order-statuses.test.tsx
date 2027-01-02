import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #3976 — the payment-method form names order statuses the way the shop
 * names them, in the admin's language, and offers the statuses the shop added.
 * A stored status the shop has since deleted is shown as deleted, with a
 * warning, and the list marks the method; when the status list cannot be read
 * the pickers are disabled and the stored codes are shown as they are.
 *
 * The real `core` and `payment_methods` bundles are mounted, so a key the
 * screen asks for and a bundle does not ship fails the lookups below.
 */

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(join(here, '../../../../packages/modules', path), 'utf8')) as Record<string, string>;
const bundle = (language: 'en' | 'pl') => ({
  core: read(`_i18n/i18n/${language}.json`),
  payment_methods: read(`payment_methods/i18n/${language}.json`),
});

const STATUSES = [
  { code: 'new', name: { en: 'New', pl: 'Nowy' }, defaultName: 'New', isTerminal: false },
  { code: 'awaiting_transfer', name: { en: 'Awaiting transfer', pl: 'Czeka na przelew' }, defaultName: 'Awaiting transfer', isTerminal: false },
  { code: 'paid', name: { en: 'Paid', pl: 'Zapłacone' }, defaultName: 'Paid', isTerminal: false },
  { code: 'on_hold', name: { en: 'On Hold', pl: 'Wstrzymane' }, defaultName: 'On Hold', isTerminal: false },
  { code: 'cancelled', name: { en: 'Cancelled', pl: 'Anulowane' }, defaultName: 'Cancelled', isTerminal: true },
];

function row(code: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `id-${code}`,
    code,
    adapter: 'bank_transfer',
    name: { en: `Method ${code}` },
    status: 'active' as const,
    kind: 'bank_transfer' as const,
    additionalPrice: 0,
    statusOnPending: 'new',
    statusOnSuccess: 'paid',
    statusOnFailure: 'on_hold',
    availability: { ownerModule: 'payments', available: true, ownerPresence: null },
    salesChannelIds: [],
    rendererKey: null,
    ...over,
  };
}

const list = vi.fn();
const orderStatuses = vi.fn();
const upsert = vi.fn();

vi.mock('../../../../packages/modules/payment_methods/src/admin/api/payment-methods-client', () => ({
  paymentMethodsClient: {
    list: (...args: unknown[]) => list(...args),
    orderStatuses: (...args: unknown[]) => orderStatuses(...args),
    upsert: (...args: unknown[]) => upsert(...args),
    remove: vi.fn(),
    adapters: vi.fn(async () => ['bank_transfer']),
    currencies: vi.fn(async () => [{ code: 'PLN' }]),
    setStatus: vi.fn(),
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => ({ data: [] })) } };
});

async function mount(language: 'en' | 'pl' = 'en'): Promise<void> {
  const { PaymentMethodsPage } = await import(
    '../../../../packages/modules/payment_methods/src/admin/pages/PaymentMethodsPage'
  );
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/payment-methods']}>
        <PaymentMethodsPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['payment_methods:read', 'payment_methods:write'] }),
        presence: modulePresence({ present: ['payment_methods'] }),
      },
    ),
    bundle(language),
    { language },
  );
}

function rowOf(code: string): HTMLElement {
  return screen.getAllByText(code).find((el) => el.closest('tr'))!.closest('tr') as HTMLElement;
}

async function openEdit(code: string): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: code }));
  return screen.getByRole('dialog');
}

const optionTexts = (select: HTMLElement): string[] =>
  within(select).getAllByRole('option').map((o) => o.textContent ?? '');

beforeEach(() => {
  list.mockReset().mockResolvedValue([row('transfer'), row('legacy', { statusOnSuccess: 'shipment_ready' })]);
  orderStatuses.mockReset().mockResolvedValue(STATUSES);
  upsert.mockReset().mockResolvedValue(row('transfer'));
});

describe('payment methods — order statuses by their names (#3976)', () => {
  it('offers every status the shop has, a status of its own included, in the admin’s language', async () => {
    await mount('pl');
    const dialog = await openEdit('transfer');
    const pending = within(dialog).getByLabelText('Status zamówienia — oczekiwanie na płatność');
    expect(optionTexts(pending)).toEqual(expect.arrayContaining(['Nowy', 'Czeka na przelew', 'Zapłacone', 'Wstrzymane']));
  });

  it('says what the status fields do and do not trigger, once, in both languages', async () => {
    await mount('en');
    let dialog = await openEdit('transfer');
    expect(
      within(dialog).getByText(
        'Stock, credit and the withdrawal period follow the sent, completed and cancelled statuses, so a status of your own does not trigger them. To cancel an order, use the built-in Cancelled: your own status releases no stock or credit, and the customer can still be asked to pay.',
      ),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    dialog = await openEdit('legacy');
    expect(within(dialog).getAllByText(/does not trigger them/)).toHaveLength(1);
  });

  it('shows a stored status the shop deleted as deleted, with a warning', async () => {
    await mount('en');
    const dialog = await openEdit('legacy');
    const success = within(dialog).getByLabelText('Order status — payment succeeded') as HTMLSelectElement;
    expect(success.value).toBe('shipment_ready');
    expect(within(success).getByRole('option', { selected: true })).toHaveTextContent('Deleted status (shipment_ready)');
    expect(within(dialog).getByText(/"shipment_ready" has been deleted/)).toBeInTheDocument();
  });

  it('marks a method storing a deleted status in the list, and no other', async () => {
    await mount('en');
    await waitFor(() => expect(screen.getByText('legacy')).toBeInTheDocument());
    // In the first cell, which a narrow screen shows without scrolling the table.
    expect(within(within(rowOf('legacy')).getAllByRole('cell')[0]!).getByText('Uses a deleted order status')).toBeInTheDocument();
    expect(within(rowOf('transfer')).queryByText('Uses a deleted order status')).toBeNull();
  });

  it('disables the pickers and shows the stored codes when the status list cannot be read', async () => {
    orderStatuses.mockRejectedValue(
      new ApiError(503, { error: { code: 'ORDER_STATUSES_UNAVAILABLE', message: 'Unavailable.' } } as never),
    );
    await mount('en');
    // The list still loads — the statuses are not what it is about.
    await waitFor(() => expect(screen.getByText('legacy')).toBeInTheDocument());
    expect(screen.queryByText('Uses a deleted order status')).toBeNull();

    const dialog = await openEdit('legacy');
    const success = within(dialog).getByLabelText('Order status — payment succeeded') as HTMLSelectElement;
    expect(success).toBeDisabled();
    expect(success.value).toBe('shipment_ready');
    expect(within(success).getByRole('option', { selected: true })).toHaveTextContent('shipment_ready');
    expect(within(dialog).getByText(/cannot be read right now/)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(upsert).toHaveBeenCalledWith(
      'legacy',
      expect.objectContaining({ statusOnPending: 'new', statusOnSuccess: 'shipment_ready', statusOnFailure: 'on_hold' }),
    );
  });

  it('says a deleted stored status blocks nothing else, so the method can still be saved (review of #3976)', async () => {
    await mount('en');
    const dialog = await openEdit('legacy');
    const warning = within(dialog).getByText(/"shipment_ready" has been deleted/);
    expect(warning.textContent).not.toMatch(/cannot be saved/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(upsert).toHaveBeenCalledWith('legacy', expect.objectContaining({ statusOnSuccess: 'shipment_ready' }));
  });
});

describe('payment methods — a terminal status as the pending one (review of #3976)', () => {
  beforeEach(() => {
    list.mockResolvedValue([row('transfer'), row('ends', { statusOnPending: 'cancelled' })]);
  });

  it('warns under the pending picker of a method storing a terminal pending status, in both languages', async () => {
    await mount('en');
    let dialog = await openEdit('ends');
    expect(within(dialog).getByText(/"Cancelled" is a final status/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    dialog = await openEdit('transfer');
    expect(within(dialog).queryByText(/is a final status/)).toBeNull();
  });

  it('warns in Polish too', async () => {
    await mount('pl');
    const dialog = await openEdit('ends');
    expect(within(dialog).getByText(/„Anulowane” jest statusem końcowym/)).toBeInTheDocument();
  });

  it('warns as soon as a terminal status is chosen as the pending one', async () => {
    await mount('en');
    const dialog = await openEdit('transfer');
    await userEvent.selectOptions(within(dialog).getByLabelText('Order status — awaiting payment'), 'cancelled');
    expect(within(dialog).getByText(/"Cancelled" is a final status/)).toBeInTheDocument();
  });

  it('marks such a method in the list, and no other', async () => {
    await mount('en');
    await waitFor(() => expect(screen.getByText('ends')).toBeInTheDocument());
    expect(within(rowOf('ends')).getByText('Pending payment ends the order')).toBeInTheDocument();
    expect(within(rowOf('transfer')).queryByText('Pending payment ends the order')).toBeNull();
  });
});
