import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Issue #1543 (UX audit 2026-11-17, SALES-18): the payment-methods screen drew
 * a "New / update method" form open above the list, and *Edit* on a row loaded
 * the row into that form at the top of the page, far from the row it came
 * from. The list comes first now; *New method* in the header and *Edit* in the
 * row's menu open the same form in a dialog, and *Delete* is the menu's last
 * entry, confirmed.
 *
 * The real `core` bundle is mounted, so a key the screen asks for and the
 * bundle does not ship shows as a raw key and fails the lookups below.
 */

const here = dirname(fileURLToPath(import.meta.url));
const core = JSON.parse(
  readFileSync(join(here, '../../../../packages/modules/_i18n/i18n/en.json'), 'utf8'),
) as Record<string, string>;
const BUNDLE = { core };

function row(code: string): Record<string, unknown> {
  return {
    id: `id-${code}`,
    code,
    adapter: 'bank_transfer',
    name: { 'en-US': `Method ${code}` },
    status: 'active' as const,
    kind: 'bank_transfer' as const,
    additionalPrice: 0,
    statusOnPending: '',
    statusOnSuccess: '',
    statusOnFailure: '',
    availability: { ownerModule: 'payments', available: true, ownerPresence: null },
    salesChannelIds: [],
    rendererKey: null,
  };
}

const list = vi.fn();
const upsert = vi.fn();
const apiGet = vi.fn();
const remove = vi.fn();
const currencies = vi.fn<() => Promise<Array<{ code: string }>>>();

vi.mock('../../../../packages/modules/payment_methods/src/admin/api/payment-methods-client', () => ({
  paymentMethodsClient: {
    list: (...args: unknown[]) => list(...args),
    orderStatuses: vi.fn(async () => []),
    upsert: (...args: unknown[]) => upsert(...args),
    remove: (...args: unknown[]) => remove(...args),
    adapters: vi.fn(async () => ['bank_transfer']),
    currencies: () => currencies(),
    setStatus: vi.fn(),
  },
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => apiGet(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

async function mount(permissions: string[] = ['payment_methods:read', 'payment_methods:write'], language: 'en' | 'pl' = 'en'): Promise<void> {
  const { PaymentMethodsPage } = await import(
    '../../../../packages/modules/payment_methods/src/admin/pages/PaymentMethodsPage'
  );
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/payment-methods']}>
        <PaymentMethodsPage />
      </MemoryRouter>,
      {
        session: adminSession({ permissions }),
        presence: modulePresence({ present: ['payment_methods'] }),
      },
    ),
    language === 'en' ? BUNDLE : {
      core: JSON.parse(readFileSync(join(here, '../../../../packages/modules/_i18n/i18n/pl.json'), 'utf8')) as Record<string, string>,
    },
    { language },
  );
}

function rowOf(code: string): HTMLElement {
  return screen.getAllByText(code).find((el) => el.closest('tr'))!.closest('tr') as HTMLElement;
}

async function openRowMenu(code: string): Promise<void> {
  await userEvent.click(within(rowOf(code)).getByRole('button', { name: `Actions for ${code}` }));
}

beforeEach(() => {
  list.mockReset().mockResolvedValue([row('transfer'), row('cash')]);
  upsert.mockReset().mockResolvedValue(row('transfer'));
  remove.mockReset().mockResolvedValue(undefined);
  apiGet.mockReset().mockResolvedValue({ data: [] });
  currencies.mockReset().mockResolvedValue([{ code: 'PLN' }, { code: 'EUR' }]);
});

describe('payment methods — independent currency options (#2467)', () => {
  it('shows the list while currency options are pending', async () => {
    currencies.mockReturnValue(new Promise(() => {}));
    await mount();
    expect(await screen.findByText('transfer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New method' })).toBeEnabled();
  });

  it('lists, creates and edits free methods when the currency lookup fails', async () => {
    currencies.mockRejectedValue(new Error('503'));
    const user = userEvent.setup();
    await mount();
    expect(await screen.findByText('transfer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New method' }));
    let dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'free_probe');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(upsert).toHaveBeenNthCalledWith(1, 'free_probe', expect.objectContaining({ additionalPrice: 0, currency: null }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await openRowMenu('cash');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    dialog = screen.getByRole('dialog');
    await user.type(await within(dialog).findByLabelText('Name — English (United States)'), ' revised');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(upsert).toHaveBeenNthCalledWith(2, 'cash', expect.objectContaining({
      name: { 'en-US': 'Method cash revised' }, additionalPrice: 0, currency: null,
    }));
  });

  it.each([
    ['en', 'New method', 'Code', 'Additional price', 'Save', 'Retry', 'Could not load surcharge currencies. Retry or set the surcharge to zero.'],
    ['pl', 'Nowa metoda', 'Kod', 'Dodatkowa opłata', 'Zapisz', 'Ponów', 'Nie udało się wczytać walut dopłaty. Ponów próbę lub ustaw dopłatę na zero.'],
  ] as const)('recovers a paid draft without reloading the list (%s)', async (language, create, code, price, save, retry, message) => {
    currencies.mockRejectedValueOnce(new Error('503'));
    const user = userEvent.setup();
    await mount(undefined, language);
    expect(await screen.findByText('transfer')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: create }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText(code), 'paid_probe');
    await user.clear(within(dialog).getByLabelText(price));
    await user.type(within(dialog).getByLabelText(price), '10');
    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    const saveButton = within(dialog).getByRole('button', { name: save });
    expect(saveButton).toBeDisabled();
    fireEvent.submit(dialog.querySelector('form')!);
    expect(upsert).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: retry }));
    const eur = await within(dialog).findByRole('option', { name: 'EUR' });
    expect(list).toHaveBeenCalledTimes(1);
    expect(saveButton).toBeDisabled();
    await user.selectOptions(eur.closest('select')!, eur);
    await user.click(saveButton);
    expect(upsert).toHaveBeenCalledWith('paid_probe', expect.objectContaining({ additionalPrice: 10, currency: 'EUR' }));
  });

  it('does not allow a stored denomination absent from the current options to be resubmitted', async () => {
    list.mockResolvedValue([{ ...row('transfer'), additionalPrice: 10, currency: 'USD' }]);
    await mount();
    await screen.findByText('transfer');
    await openRowMenu('transfer');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByRole('option', { name: 'EUR' });
    expect(within(dialog).getByRole('combobox', { name: /currency/i })).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.submit(dialog.querySelector('form')!);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe('payment methods — the list comes first (SALES-18)', () => {
  it('shows a required currency selector only after a positive surcharge is entered (#2467)', async () => {
    const user = userEvent.setup();
    await mount();
    await screen.findByText('transfer');
    await user.click(screen.getByRole('button', { name: 'New method' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).queryByRole('combobox', { name: /currency/i })).toBeNull();
    await user.clear(within(dialog).getByLabelText('Additional price'));
    await user.type(within(dialog).getByLabelText('Additional price'), '10');
    expect(within(dialog).getByRole('combobox', { name: /currency/i })).toBeRequired();
  });

  it('does not submit a positive surcharge without selecting currency (#2467)', async () => {
    const user = userEvent.setup();
    await mount();
    await screen.findByText('transfer');
    await user.click(screen.getByRole('button', { name: 'New method' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Code'), 'paid_probe');
    await user.clear(within(dialog).getByLabelText('Additional price'));
    await user.type(within(dialog).getByLabelText('Additional price'), '10');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(upsert).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('hydrates the configured surcharge currency when editing (#2467)', async () => {
    list.mockResolvedValue([{ ...row('transfer'), additionalPrice: 10, currency: 'EUR' }]);
    await mount();
    await screen.findByText('transfer');
    await openRowMenu('transfer');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: /currency/i })).toHaveValue('EUR');
  });

  it('clears a paid method currency when the operator changes its surcharge to zero (#2467)', async () => {
    const user = userEvent.setup();
    list.mockResolvedValue([{ ...row('transfer'), additionalPrice: 10, currency: 'EUR' }]);
    await mount();
    await screen.findByText('transfer');
    await openRowMenu('transfer');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog');
    await user.clear(within(dialog).getByLabelText('Additional price'));
    await user.type(within(dialog).getByLabelText('Additional price'), '0');
    expect(within(dialog).queryByRole('combobox', { name: /currency/i })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(upsert).toHaveBeenCalledTimes(1));
    expect(upsert.mock.calls[0]![1]).toMatchObject({ additionalPrice: 0, currency: null });
  });

  it('draws no form until the operator asks for one', async () => {
    await mount();
    await waitFor(() => expect(screen.getByText('transfer')).toBeInTheDocument());

    expect(document.querySelector('form')).toBeNull();
    expect(screen.queryByText('New / update method')).toBeNull();
    expect(screen.getByRole('button', { name: 'New method' })).toBeInTheDocument();
  });

  it('opens a blank create dialog from the header and saves it', async () => {
    const user = userEvent.setup();
    await mount();
    await waitFor(() => expect(screen.getByText('transfer')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'New method' }));
    const dialog = screen.getByRole('dialog', { name: 'New payment method' });
    expect(within(dialog).getByLabelText('Code')).toHaveValue('');

    await user.type(within(dialog).getByLabelText('Code'), 'card');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(upsert).toHaveBeenCalledTimes(1));
    expect(upsert.mock.calls[0]![0]).toBe('card');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // The result is said beside the header action the dialog returned focus to.
    expect(screen.getByText('Saved card.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="alert"][data-variant="success"]')).toBeNull();
  });

  it('opens the row in an edit dialog from its menu, seeded with the row', async () => {
    const user = userEvent.setup();
    await mount();
    await waitFor(() => expect(screen.getByText('cash')).toBeInTheDocument());

    await openRowMenu('cash');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit method cash' });
    expect(within(dialog).getByLabelText('Code')).toHaveValue('cash');
    expect(within(dialog).getByLabelText('Code')).toBeDisabled();
    expect(within(dialog).getByLabelText('Name — English (United States)')).toHaveValue('Method cash');
  });

  it('keeps the dialog open and says why when the save is refused', async () => {
    const user = userEvent.setup();
    upsert.mockRejectedValueOnce(
      new ApiError(409, { error: { code: 'CONFLICT', message: 'Code already taken.' } } as never),
    );
    await mount();
    await waitFor(() => expect(screen.getByText('transfer')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'New method' }));
    const dialog = screen.getByRole('dialog', { name: 'New payment method' });
    await user.type(within(dialog).getByLabelText('Code'), 'transfer');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText('Code already taken.')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'New payment method' })).toBeInTheDocument();
  });

  it('puts Delete last in the row menu, after a separator, and asks before deleting', async () => {
    const user = userEvent.setup();
    await mount();
    await waitFor(() => expect(screen.getByText('cash')).toBeInTheDocument());

    await openRowMenu('cash');
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Edit', 'Delete']);
    expect(screen.getByRole('separator')).toBeInTheDocument();

    await user.click(items[1]!);
    const confirm = await screen.findByRole('dialog');
    expect(confirm).toHaveTextContent('Delete this payment method?');
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith('id-cash'));
    await waitFor(() => expect(screen.queryByText('cash')).toBeNull());
    expect(screen.getByText('transfer')).toBeInTheDocument();
  });

  it('offers an operator who may only read neither New, nor Edit, nor Delete', async () => {
    await mount(['payment_methods:read']);
    await waitFor(() => expect(screen.getByText('transfer')).toBeInTheDocument());

    expect(screen.queryByRole('button', { name: 'New method' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for transfer' })).toBeNull();
  });

  it('carries the one create action in the empty state while there is no method', async () => {
    list.mockResolvedValue([]);
    await mount();

    await waitFor(() => expect(screen.getByText('No payment methods yet.')).toBeInTheDocument());
    // One "New method", in the empty state, not a second one in the header (Von Restorff).
    expect(screen.getAllByRole('button', { name: 'New method' })).toHaveLength(1);
  });

  it('says a failed load and offers a retry', async () => {
    const user = userEvent.setup();
    list.mockRejectedValueOnce(new Error('503'));
    await mount();

    const retry = await screen.findByRole('button', { name: 'Retry' });
    await user.click(retry);
    await waitFor(() => expect(screen.getByText('transfer')).toBeInTheDocument());
  });

  it('names a method in every language the sales channels offer, and keeps a stored one on save (#2600)', async () => {
    const user = userEvent.setup();
    apiGet.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/v1/admin/sales-channels?')) return { items: [{ code: 'de', defaultLanguage: 'de-DE' }] };
      if (url.startsWith('/api/v1/admin/sales-channels/')) return { code: 'de', languages: ['de-DE', 'en-US'] };
      return { data: [] };
    });
    list.mockResolvedValue([{ ...row('cash'), name: { 'en-US': 'Cash', 'fr-FR': 'Espèces' } }]);
    await mount();
    await waitFor(() => expect(screen.getByText('cash')).toBeInTheDocument());

    await openRowMenu('cash');
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit method cash' });
    const german = await within(dialog).findByLabelText('Name — German (Germany)');
    expect(within(dialog).queryByLabelText('Name — Polish (Poland)')).toBeNull();
    expect(within(dialog).getByLabelText('Name — French (France)')).toHaveAttribute('readonly');

    await user.type(german, 'Barzahlung');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(upsert).toHaveBeenCalledTimes(1));
    expect((upsert.mock.calls[0]![1] as { name: Record<string, string> }).name).toEqual({
      'en-US': 'Cash',
      'fr-FR': 'Espèces',
      'de-DE': 'Barzahlung',
    });
  });
});
