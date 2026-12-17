import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer, waitForContact } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';

/**
 * `specs/202-product-visibility-rules/` T086 (FR-040, FR-043, Q3, US3-3, OQ-12) — the
 * "no fixed price" marker on **Create quote request**.
 *
 * A restricted administrator's catalogue answers `noFixedPrice: true` on a product they see
 * only through a "≥ 0" condition met at price 0. The screen shows the owner's fixed text in the
 * quick search, in the browser and on the line; on the line only while it has no agreed price
 * above 0 (Q3). It is not the unpriced note (`rfqCreate.line.priceMissing`): another element,
 * another text. It never decides whether the quote can be shared.
 *
 * The bundles are the shipped ones, in English and Polish, so the texts asserted are the ones
 * an operator reads.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const navigateSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...a: unknown[]) => getSpy(...a),
      post: (...a: unknown[]) => postSpy(...a),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateSpy };
});

const { RfqCreatePage } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage');

type Language = 'en' | 'pl';
function bundle(module: string, language: Language): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/${language}.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE = { en: bundle('_i18n', 'en'), pl: bundle('_i18n', 'pl') };
const QUOTE = { en: bundle('quote_requests', 'en'), pl: bundle('quote_requests', 'pl') };
const core = (key: string, language: Language = 'en'): string => {
  const value = CORE[language][key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};
const quote = (key: string): string => {
  const value = QUOTE.en[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value;
};

/** The owner's fixed wording (FR-043, N7), never read from the bundle under test. */
const MARKER = { en: 'no fixed price', pl: 'brak ustalonej ceny' } as const;

const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const ZERO = { id: 'p-zero', sku: 'ZERO-1', slug: 'zero', status: 'active', type: 'simple', name: 'Zero widget', noFixedPrice: true };
const PLAIN = { id: 'p-plain', sku: 'PLAIN-1', slug: 'plain', status: 'active', type: 'simple', name: 'Plain widget' };
const LIST_PATH = '/api/v1/admin/catalog/products';

/** What the customer's price book answers per product; `null` = no price. */
let prices: Record<string, string | null> = {};
/** The rows the catalogue answers. */
let rows: Array<Record<string, unknown>> = [ZERO, PLAIN];

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  prices = { 'p-zero': null, 'p-plain': null };
  rows = [ZERO, PLAIN];
  getSpy.mockImplementation((path: string) => {
    if (path === '/api/v1/admin/quote-requests/create-defaults') return Promise.resolve({ data: { validityDays: 30 } });
    const channels = organizationSalesChannelsAnswer(path);
    if (channels) return channels;
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === '/api/v1/admin/customers/00000000-0000-4000-8000-0000000c0001') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith(`${LIST_PATH}?`)) {
      const q = (new URLSearchParams(path.split('?')[1]).get('q') ?? '').toLowerCase();
      const data = rows.filter((row) => String(row['name']).toLowerCase().includes(q));
      return Promise.resolve({
        data,
        pagination: { page: 0, pageSize: 20, total: data.length },
        counts: { all: data.length, active: data.length, inactive: 0, archived: 0 },
      });
    }
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body: { lines?: Array<{ productId: string }> }) => {
    if (path === '/api/v1/admin/price-books/resolve') {
      const amount = prices[body.lines?.[0]?.productId ?? ''] ?? null;
      return Promise.resolve({
        data: [{ key: 'line', price: amount === null ? null : { amount, currency: 'PLN', source: 'base' } }],
      });
    }
    return Promise.resolve({ data: { id: 'new', version: 1 } });
  });
});

function renderPage(language: Language = 'en'): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={['/quote-requests/new?customerAccountId=00000000-0000-4000-8000-0000000c0001']}>
        <RfqCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['quote_requests'] }) },
    ),
    { core: CORE[language], quote_requests: QUOTE[language] },
    { language },
  );
}

type User = ReturnType<typeof userEvent.setup>;

function lineRow(name: string): HTMLElement {
  const row = screen.getByText(name, { selector: '[data-line-name]' }).closest('tr');
  if (!row) throw new Error(`no line row for ${name}`);
  return row as HTMLElement;
}
const priceInput = (name: string): HTMLInputElement =>
  screen.getByRole('spinbutton', { name: `${core('rfqCreate.field.agreedUnitPrice')} ${name}` }) as HTMLInputElement;
const shareButton = (): HTMLElement => screen.getByRole('button', { name: quote('create.share') });
const saveButton = (): HTMLElement => screen.getByRole('button', { name: core('rfqCreate.submit') });

/** Adds `name` through the quick search; returns the option it showed before the pick. */
async function addByQuickSearch(user: User, name: string, language: Language = 'en'): Promise<HTMLElement> {
  const quick = await screen.findByRole('combobox', { name: core('rfqCreate.items.quickSearch', language) });
  await waitForContact(CUSTOMER.id);
  await user.clear(quick);
  await user.type(quick, name.split(' ')[0]!);
  const option = await screen.findByRole('option', { name: new RegExp(name) });
  const shown = option.cloneNode(true) as HTMLElement;
  await user.click(option);
  await screen.findByText(name, { selector: '[data-line-name]' });
  return shown;
}

async function retype(user: User, input: HTMLElement, value: string): Promise<void> {
  await user.clear(input);
  if (value !== '') await user.type(input, value);
}

describe('RfqCreatePage — the "no fixed price" marker (FR-043)', () => {
  it('shows the fixed text in the quick search and on the line of a marked product, and nowhere for another', async () => {
    const user = userEvent.setup();
    renderPage();
    const option = await addByQuickSearch(user, 'Zero widget');
    expect(within(option).getByText(MARKER.en)).toBeDefined();
    expect(within(lineRow('Zero widget')).getByText(MARKER.en)).toBeDefined();

    await addByQuickSearch(user, 'Plain widget');
    expect(within(lineRow('Plain widget')).queryByText(MARKER.en)).toBeNull();
  });

  it('says it in Polish to a Polish admin', async () => {
    const user = userEvent.setup();
    renderPage('pl');
    await addByQuickSearch(user, 'Zero widget', 'pl');
    expect(within(lineRow('Zero widget')).getByText(MARKER.pl)).toBeDefined();
  });

  it('shows it in the browser on the marked row', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('button', { name: core('productBrowser.trigger') }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByText('Zero widget')).toBeDefined());
    expect(within(within(dialog).getByText('Zero widget').closest('tr')!).getByText(MARKER.en)).toBeDefined();
    expect(within(within(dialog).getByText('Plain widget').closest('tr')!).queryByText(MARKER.en)).toBeNull();
  });

  it('is not the unpriced note: another element and another text, both on an unpriced marked line', async () => {
    const user = userEvent.setup();
    renderPage();
    await addByQuickSearch(user, 'Zero widget');
    const row = lineRow('Zero widget');
    await waitFor(() => expect(within(row).getByText(core('rfqCreate.line.priceMissing'))).toBeDefined());
    const marker = within(row).getByText(MARKER.en);
    const unpriced = within(row).getByText(core('rfqCreate.line.priceMissing'));
    expect(marker).not.toBe(unpriced);
    expect(marker.contains(unpriced) || unpriced.contains(marker)).toBe(false);
    expect(core('rfqCreate.line.priceMissing')).not.toContain(MARKER.en);
    // The marker sits with the product, not under the price field.
    expect(marker.closest('td')).toBe(screen.getByText('Zero widget', { selector: '[data-line-name]' }).closest('td'));
    expect(priceInput('Zero widget')).not.toHaveAccessibleDescription(MARKER.en);
  });

  it('stays while the line has no agreed price above 0, and hides once one is typed (Q3)', async () => {
    const user = userEvent.setup();
    renderPage();
    await addByQuickSearch(user, 'Zero widget');
    const row = lineRow('Zero widget');
    const input = priceInput('Zero widget');

    expect(within(row).getByText(MARKER.en)).toBeDefined();
    await retype(user, input, '0');
    expect(within(row).getByText(MARKER.en)).toBeDefined();
    await retype(user, input, '0.01');
    expect(within(row).queryByText(MARKER.en)).toBeNull();
    await retype(user, input, '');
    expect(within(row).getByText(MARKER.en)).toBeDefined();
    await retype(user, input, '12');
    expect(within(row).queryByText(MARKER.en)).toBeNull();
  });

  it('a price prefilled above 0 hides it; one prefilled at 0 keeps it (Q3)', async () => {
    prices = { 'p-zero': '0.00', 'p-plain': null };
    const user = userEvent.setup();
    renderPage();
    await addByQuickSearch(user, 'Zero widget');
    await waitFor(() => expect(priceInput('Zero widget')).toHaveValue(0));
    expect(within(lineRow('Zero widget')).getByText(MARKER.en)).toBeDefined();
  });

  it('a price prefilled above 0 hides it (Q3)', async () => {
    prices = { 'p-zero': '15.00', 'p-plain': null };
    const user = userEvent.setup();
    renderPage();
    await addByQuickSearch(user, 'Zero widget');
    await waitFor(() => expect(priceInput('Zero widget')).toHaveValue(15));
    expect(within(lineRow('Zero widget')).queryByText(MARKER.en)).toBeNull();
  });

  it('never decides the share: the actions are enabled alike with and without the marker', async () => {
    // A marked and an unmarked product, both answered at price 0: both lines are priced.
    prices = { 'p-zero': '0.00', 'p-plain': '0.00' };
    const user = userEvent.setup();
    renderPage();
    await addByQuickSearch(user, 'Plain widget');
    await waitFor(() => expect(priceInput('Plain widget')).toHaveValue(0));
    await waitFor(() => expect(shareButton()).toBeEnabled());
    const withoutMarker = { share: (shareButton() as HTMLButtonElement).disabled, save: (saveButton() as HTMLButtonElement).disabled };

    await addByQuickSearch(user, 'Zero widget');
    await waitFor(() => expect(priceInput('Zero widget')).toHaveValue(0));
    expect(within(lineRow('Zero widget')).getByText(MARKER.en)).toBeDefined();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    expect({ share: (shareButton() as HTMLButtonElement).disabled, save: (saveButton() as HTMLButtonElement).disabled }).toEqual(withoutMarker);
    expect(shareButton()).not.toHaveAccessibleDescription(MARKER.en);
  });

  it('an unpriced marked line blocks the share for its missing price only, as an unpriced unmarked one does', async () => {
    const user = userEvent.setup();
    renderPage();
    await addByQuickSearch(user, 'Plain widget');
    await waitFor(() => expect(saveButton()).toBeEnabled());
    const unmarked = (shareButton() as HTMLButtonElement).disabled;
    expect(unmarked).toBe(true);
    await user.click(within(lineRow('Plain widget')).getByRole('button', { name: `${core('common.action.delete')} Plain widget` }));
    await addByQuickSearch(user, 'Zero widget');
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect((shareButton() as HTMLButtonElement).disabled).toBe(unmarked);
  });

  it('an unrestricted answer carries no flag, so no line is marked (OQ-12)', async () => {
    rows = [{ ...PLAIN }, (({ noFixedPrice: _flag, ...row }) => row)(ZERO)];
    const user = userEvent.setup();
    renderPage();
    const option = await addByQuickSearch(user, 'Zero widget');
    expect(within(option).queryByText(MARKER.en)).toBeNull();
    expect(within(lineRow('Zero widget')).queryByText(MARKER.en)).toBeNull();
  });
});
