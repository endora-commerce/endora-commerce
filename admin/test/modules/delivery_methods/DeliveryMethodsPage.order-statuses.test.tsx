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
 * Issue #3976 — the delivery-method form names order statuses the way the shop
 * names them, in the admin's language, and offers the statuses the shop added.
 * A stored status the shop has since deleted is shown as deleted, with a
 * warning, and the list marks the method; when the status list cannot be read
 * the pickers are disabled and the stored codes are shown as they are.
 */

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): Record<string, string> =>
  JSON.parse(readFileSync(join(here, '../../../../packages/modules', path), 'utf8')) as Record<string, string>;
const bundle = (language: 'en' | 'pl') => ({
  core: read(`_i18n/i18n/${language}.json`),
  delivery_methods: read(`delivery_methods/i18n/${language}.json`),
});

const STATUSES = [
  { code: 'processing', name: { en: 'Processing', pl: 'Przetwarzanie' }, defaultName: 'Processing', isTerminal: false },
  { code: 'handed_to_carrier', name: { en: 'Handed to carrier', pl: 'Przekazane kurierowi' }, defaultName: 'Handed to carrier', isTerminal: false },
  { code: 'shipment_sent', name: { en: 'Shipment Sent', pl: 'Przesyłka wysłana' }, defaultName: 'Shipment Sent', isTerminal: false },
];

function row(code: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `id-${code}`,
    code,
    adapter: 'manual_courier',
    name: { en: `Method ${code}` },
    cost: { amount: 12, currency: 'PLN' },
    status: 'active' as const,
    statusOnSuccess: 'shipment_sent',
    statusOnFailure: 'processing',
    salesChannelIds: [],
    rendererKey: null,
    availability: { ownerModule: 'delivery_methods', available: true, ownerPresence: null },
    ...over,
  };
}

const list = vi.fn();
const orderStatuses = vi.fn();
const upsert = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: { ...actual.apiClient, get: vi.fn(async () => { throw new Error('offline'); }) } };
});

vi.mock('../../../../packages/modules/delivery_methods/src/admin/api/delivery-methods-client', () => ({
  deliveryMethodsClient: {
    list: (...args: unknown[]) => list(...args),
    orderStatuses: (...args: unknown[]) => orderStatuses(...args),
    adapters: vi.fn(async () => [{ key: 'manual_courier', ownerModule: 'delivery_methods' }]),
    upsert: (...args: unknown[]) => upsert(...args),
    remove: vi.fn(),
  },
}));

// The currency picker reads its dictionary over HTTP; a one-option stand-in
// keeps the required field valid without it.
vi.mock('@endora-commerce/admin-kit/components', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  CurrencyPicker: (props: Record<string, unknown>) => (
    <select {...props}>
      <option value="PLN">PLN</option>
    </select>
  ),
}));

async function mount(language: 'en' | 'pl' = 'en'): Promise<void> {
  const { DeliveryMethodsPage } = await import(
    '../../../../packages/modules/delivery_methods/src/admin/pages/DeliveryMethodsPage'
  );
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/delivery-methods']}>
        <DeliveryMethodsPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['delivery_methods:read', 'delivery_methods:write'] }),
        presence: modulePresence({ present: ['delivery_methods'] }),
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
  list.mockReset().mockResolvedValue([row('courier'), row('legacy', { statusOnSuccess: 'shipment_ready' })]);
  orderStatuses.mockReset().mockResolvedValue(STATUSES);
  upsert.mockReset().mockResolvedValue(row('courier'));
});

describe('delivery methods — order statuses by their names (#3976)', () => {
  it('offers every status the shop has, a status of its own included, in the admin’s language', async () => {
    await mount('pl');
    const dialog = await openEdit('courier');
    const success = within(dialog).getByLabelText('Status zamówienia po udanej wysyłce');
    expect(optionTexts(success)).toEqual(expect.arrayContaining(['Przetwarzanie', 'Przekazane kurierowi', 'Przesyłka wysłana']));
  });

  it('names the statuses in the list in the admin’s language', async () => {
    await mount('pl');
    await waitFor(() => expect(screen.getByText('courier')).toBeInTheDocument());
    expect(within(rowOf('courier')).getByText('Przesyłka wysłana / Przetwarzanie')).toBeInTheDocument();
  });

  it('says what the status fields do and do not trigger', async () => {
    await mount('en');
    const dialog = await openEdit('courier');
    expect(
      within(dialog).getByText(
        'Stock, credit and the withdrawal period follow the sent, completed and cancelled statuses, so a status of your own does not trigger them. To cancel an order, use the built-in Cancelled: your own status releases no stock or credit, and the customer can still be asked to pay.',
      ),
    ).toBeInTheDocument();
  });

  it('shows a stored status the shop deleted as deleted, with a warning, and marks the method in the list', async () => {
    await mount('en');
    await waitFor(() => expect(screen.getByText('legacy')).toBeInTheDocument());
    // In the first cell, which a narrow screen shows without scrolling the table.
    expect(within(within(rowOf('legacy')).getAllByRole('cell')[0]!).getByText('Uses a deleted order status')).toBeInTheDocument();
    expect(within(rowOf('courier')).queryByText('Uses a deleted order status')).toBeNull();

    const dialog = await openEdit('legacy');
    const success = within(dialog).getByLabelText('Order status on shipment success') as HTMLSelectElement;
    expect(success.value).toBe('shipment_ready');
    expect(within(success).getByRole('option', { selected: true })).toHaveTextContent('Deleted status (shipment_ready)');
    expect(within(dialog).getByText(/"shipment_ready" has been deleted/)).toBeInTheDocument();
  });

  it('disables the pickers and shows the stored codes when the status list cannot be read', async () => {
    orderStatuses.mockRejectedValue(
      new ApiError(503, { error: { code: 'ORDER_STATUSES_UNAVAILABLE', message: 'Unavailable.' } } as never),
    );
    await mount('en');
    await waitFor(() => expect(screen.getByText('legacy')).toBeInTheDocument());
    expect(screen.queryByText('Uses a deleted order status')).toBeNull();

    const dialog = await openEdit('legacy');
    const success = within(dialog).getByLabelText('Order status on shipment success') as HTMLSelectElement;
    expect(success).toBeDisabled();
    expect(success.value).toBe('shipment_ready');
    expect(within(success).getByRole('option', { selected: true })).toHaveTextContent('shipment_ready');
    expect(within(dialog).getByText(/cannot be read right now/)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(upsert).toHaveBeenCalledWith(
      'legacy',
      expect.objectContaining({ statusOnSuccess: 'shipment_ready', statusOnFailure: 'processing' }),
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
