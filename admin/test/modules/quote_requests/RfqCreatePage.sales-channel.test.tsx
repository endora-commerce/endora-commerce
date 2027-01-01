import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer, waitForContact } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * Feature 163 (FR-018, T155 finding §1.5c) — the operator names the sales
 * channel a quote request is raised on. The choices are exactly what the API
 * accepts (security review M1, `422 RFQ_SALES_CHANNEL_NOT_ALLOWED`): the
 * customer's Organization's own active channels — never another active channel,
 * nor the system default, when it has none. One is preselected when it is the
 * only one, else the operator must choose; with none, the screen says so and
 * nothing can be sent. The channel is sent as `salesChannelId`, and the lines
 * the answer warns about (`PRODUCT_UNAVAILABLE_IN_SCOPE`) are named before the
 * operator leaves the screen. When the Organization's channels cannot be read,
 * the screen says so with a retry and nothing can be sent: the server checks
 * the channel even when none is named (owner decision 2026-10-29 "A").
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
/** The quote-request creations posted (the price explanation posts too, feature 160). */
const creates = () => postSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/quote-requests');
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

const { RfqCreatePage } = await import(
  '../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage'
);

const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', type: 'simple', name: 'Widget' };

const BUNDLE = passthroughBundle('core', [
  'rfqCreate.submit',
  'rfq.list.title',
  'common.action.back',
  'rfqCreate.items.quickSearch',
  'rfqCreate.field.agreedUnitPrice',
  'rfqCreate.field.salesChannel',
  'rfqCreate.gate.missingChannel',
  'common.action.retry',
  'rfqCreate.warnings.title',
  'rfqCreate.warnings.open',
]);
// 199 FR-021 — the two sentences that carry the channel's currency, with their placeholders, so
// the test reads the code they were given.
// The buyer-channel warnings are this module's own sentences (owner manual test 2026-12-04): the
// shipped English is supplied, so the screen is seen saying them, not a missing-key placeholder.
const NO_CHANNEL = "This buyer has no active sales channel, so a quote request cannot be raised for it. Assign the buyer to an active sales channel first.";
const CHANNELS_FAILED = 'The sales channels of this buyer could not be loaded, so the quote request cannot be raised yet. Try again.';
BUNDLE['quote_requests'] = {
  'parties.create.noChannelWarning': NO_CHANNEL,
  'parties.create.channelsLoadError': CHANNELS_FAILED,
};
Object.assign(BUNDLE['core']!, {
  'rfqCreate.channelOption': '{code} · {currency}',
  'rfqCreate.hint.salesChannelCurrency': 'Priced in {currency}',
});

const B2B = '00000000-0000-4000-8000-0000000000c1';
const B2C = '00000000-0000-4000-8000-0000000000c2';
const INACTIVE = '00000000-0000-4000-8000-0000000000c3';
const OPTIONS = [
  { id: B2B, code: 'b2b', name: { 'en-US': 'Wholesale' }, active: true, systemDefault: true, defaultCurrency: 'EUR' },
  { id: B2C, code: 'b2c', name: { 'en-US': 'Retail', 'pl-PL': 'Detal' }, active: true, systemDefault: false, defaultCurrency: 'PLN' },
  { id: INACTIVE, code: 'old', name: { 'en-US': 'Outlet' }, active: false, systemDefault: false, defaultCurrency: 'USD' },
];
let assigned: string[] | null = [B2C];
let options: Array<Omit<(typeof OPTIONS)[number], 'defaultCurrency'> & { defaultCurrency?: string }> = OPTIONS;

beforeEach(() => {
  assigned = [B2C];
  options = OPTIONS;
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  getSpy.mockImplementation((path: string) => {
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === '/api/v1/admin/customers/00000000-0000-4000-8000-0000000c0001') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    if (path === `/api/v1/admin/organizations/${ORGANIZATION_ID}/sales-channels`) {
      return assigned === null
        ? Promise.reject(new Error('forbidden'))
        : Promise.resolve({ data: { organizationId: ORGANIZATION_ID, assignedSalesChannelIds: assigned, options } });
    }
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) =>
    Promise.resolve(
      path === '/api/v1/admin/price-books/resolve'
        ? answerEveryLine(body as ResolveBody, () => '10.00')
        : { data: { id: 'new-rfq-1' } },
    ),
  );
});

async function pick(comboLabel: string | HTMLElement, optionLabel: string): Promise<void> {
  await userEvent.click(typeof comboLabel === 'string' ? screen.getByLabelText(comboLabel) : comboLabel);
  await userEvent.click(await screen.findByRole('option', { name: new RegExp(optionLabel) }));
}

function page(params: Record<string, string>) {
  const query = new URLSearchParams(params).toString();
  return withSession(
    <MemoryRouter initialEntries={[`/quote-requests/new${query ? `?${query}` : ''}`]}>
      <RfqCreatePage />
    </MemoryRouter>,
    {
      session: adminSession({ permissions: ['*'] }),
      presence: modulePresence({ present: ['quote_requests'] }),
    },
  );
}

function renderPage(params: Record<string, string> = {}, language: 'en' | 'pl' = 'en'): void {
  renderWithI18n(page(params), BUNDLE, { language });
}

/** One priced line, added through the quick search (feature 145), then submit. */
async function addLineAndSubmit(): Promise<void> {
  const quick = screen.getByRole('combobox', { name: 'rfqCreate.items.quickSearch' });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'rfqCreate.field.agreedUnitPrice Widget' })).toHaveValue('10.00'),
  );
  const submit = screen.getByText('rfqCreate.submit');
  await waitFor(() => expect(submit).not.toBeDisabled());
  await userEvent.click(submit);
}

async function addLine(): Promise<void> {
  const quick = screen.getByRole('combobox', { name: 'rfqCreate.items.quickSearch' });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'rfqCreate.field.agreedUnitPrice Widget' })).toHaveValue('10.00'),
  );
}

/** The price-prefill questions asked so far. */
const resolves = () => postSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/price-books/resolve');

/**
 * One line added while no channel is settled: it stays unpriced, and no price is
 * asked without a channel (owner decision 2026-10-29 "A" — a channel-less
 * request is never sent, so a channel-less price would answer nothing).
 */
async function addUnpricedLine(): Promise<void> {
  const quick = screen.getByRole('combobox', { name: 'rfqCreate.items.quickSearch' });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
  const price = await screen.findByRole('textbox', { name: 'rfqCreate.field.agreedUnitPrice Widget' });
  expect(price).toHaveValue('');
  expect(resolves()).toHaveLength(0);
}

const priceOfWidget = () => screen.getByRole('textbox', { name: 'rfqCreate.field.agreedUnitPrice Widget' });

const openForCustomer = (): void => renderPage({ customerAccountId: '00000000-0000-4000-8000-0000000c0001', organizationId: ORGANIZATION_ID });

describe('RfqCreatePage — the sales channel', () => {
  it('preselects the Organization’s only channel and sends it', async () => {
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Retail'));
    await addLineAndSubmit();
    expect(creates()[0]?.[1]).toMatchObject({ salesChannelId: B2C });
  });

  it('prefills the agreed prices on the chosen channel', async () => {
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Retail'));
    await addLine();
    const resolves = postSpy.mock.calls.filter(([path]) => path === '/api/v1/admin/price-books/resolve');
    expect(resolves.at(-1)?.[1]).toMatchObject({ salesChannelId: B2C });
  });

  // `specs/192-quote-request-draft-share/` — two actions now: *Save without sharing* (this key)
  // and *Create and share*, the bar's primary, which the gate note describes.
  it('puts Create in the sticky save bar, described by why it is disabled (issue #1449, DS-19)', async () => {
    assigned = [B2B, B2C];
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue(''));
    await addUnpricedLine();
    const submit = screen.getByRole('button', { name: 'rfqCreate.submit' });
    const bar = submit.closest('[data-slot="sticky-form-actions"]');
    expect(bar).toHaveAttribute('data-desktop', 'sticky');
    expect(submit).toBeDisabled();
    const share = within(bar as HTMLElement).getByRole('button', { name: 'quote_requests.create.share' });
    expect(share).toHaveAccessibleDescription('rfqCreate.gate.missingChannel');
  });

  it('asks the operator to choose when the Organization shops on several channels', async () => {
    assigned = [B2B, B2C];
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue(''));
    await addUnpricedLine();
    const submit = screen.getByText('rfqCreate.submit');
    expect(submit).toBeDisabled();
    // The disabled action says why (the order create screen's gate hint).
    expect(screen.getByText('rfqCreate.gate.missingChannel')).toBeInTheDocument();
    await pick('rfqCreate.field.salesChannel', 'Wholesale');
    await waitFor(() => expect(priceOfWidget()).toHaveValue('10.00'));
    expect(resolves().every(([, body]) => (body as { salesChannelId?: string }).salesChannelId === B2B)).toBe(true);
    await waitFor(() => expect(submit).not.toBeDisabled());
    expect(screen.queryByText('rfqCreate.gate.missingChannel')).toBeNull();
    await userEvent.click(submit);
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]?.[1]).toMatchObject({ salesChannelId: B2B });
  });

  it('names the lines unavailable on the channel before leaving the screen', async () => {
    postSpy.mockImplementation((path: string, body?: unknown) =>
      Promise.resolve(
        path === '/api/v1/admin/price-books/resolve'
          ? answerEveryLine(body as ResolveBody, () => '10.00')
          : { data: { id: 'new-rfq-1' }, warnings: [{ productId: 'prod-1', code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }] },
      ),
    );
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Retail'));
    await addLineAndSubmit();
    // The save bar's own alert region stays empty (issue #1449); the warning is the one that speaks.
    const alert = (await screen.findByText('rfqCreate.warnings.title')).closest<HTMLElement>('[role="alert"]')!;
    expect(alert).toHaveTextContent('rfqCreate.warnings.title');
    expect(alert).toHaveTextContent('Widget');
    expect(navigateSpy).not.toHaveBeenCalled();
    // The request exists: it cannot be sent a second time.
    expect(screen.queryByText('rfqCreate.submit')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'rfqCreate.warnings.open' }));
    expect(navigateSpy).toHaveBeenCalledWith('/quote-requests/new-rfq-1');
  });

  it('offers only the Organization’s active channels: never an inactive one of its own', async () => {
    assigned = [INACTIVE, B2C];
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Retail'));
    await userEvent.click(screen.getByLabelText('rfqCreate.field.salesChannel'));
    const offered = (await screen.findAllByRole('option')).map((o) => o.textContent ?? '');
    expect(offered.some((label) => label.includes('Retail'))).toBe(true);
    expect(offered.some((label) => label.includes('Outlet') || label.includes('Wholesale'))).toBe(false);
  });

  it.each([
    ['no channel at all', [] as string[]],
    ['only an inactive channel', [INACTIVE]],
  ])(
    'says so, offers nothing and sends nothing when the Organization has %s — not even the system default',
    async (_what, channels) => {
      assigned = channels;
      openForCustomer();
      expect(await screen.findByText(NO_CHANNEL)).toBeInTheDocument();
      expect(screen.queryByLabelText('rfqCreate.field.salesChannel')).toBeNull();
      // Nothing to choose: the generic "choose a channel" hint would be wrong.
      expect(screen.queryByText('rfqCreate.gate.missingChannel')).toBeNull();
      await addUnpricedLine();
      const submit = screen.getByText('rfqCreate.submit');
      expect(submit).toBeDisabled();
      await userEvent.click(submit);
      expect(creates()).toHaveLength(0);
    },
  );

  it('shows the currency each channel implies beside it, and the chosen channel\'s under the field (199 FR-021)', async () => {
    assigned = [B2B, B2C];
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue(''));
    expect(screen.queryByText(/^Priced in/)).toBeNull();
    await userEvent.click(screen.getByLabelText('rfqCreate.field.salesChannel'));
    expect(await screen.findByRole('option', { name: /Wholesale.*b2b · EUR/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Retail.*b2c · PLN/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('option', { name: /Wholesale/ }));
    expect(await screen.findByText('Priced in EUR')).toBeInTheDocument();
  });

  it('shows the preselected only channel\'s currency, and only the code when an older backend sends none', async () => {
    openForCustomer();
    expect(await screen.findByText('Priced in PLN')).toBeInTheDocument();
    cleanup();
    options = OPTIONS.map(({ defaultCurrency: _currency, ...rest }) => rest);
    assigned = [B2B, B2C];
    openForCustomer();
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue(''));
    await userEvent.click(screen.getByLabelText('rfqCreate.field.salesChannel'));
    const option = await screen.findByRole('option', { name: /Wholesale/ });
    expect(option).toHaveTextContent(/b2b$/);
    await userEvent.click(option);
    expect(screen.queryByText(/^Priced in/)).toBeNull();
  });

  it('names the channel in the admin language', async () => {
    renderPage({ customerAccountId: '00000000-0000-4000-8000-0000000c0001', organizationId: ORGANIZATION_ID }, 'pl');
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Detal'));
  });

  it('keeps Create disabled while the Organization’s channels are still being read', async () => {
    let answer: (value: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => {
      answer = resolve;
    });
    const read = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === `/api/v1/admin/organizations/${ORGANIZATION_ID}/sales-channels` ? pending : read(path),
    );
    openForCustomer();
    await waitForContact(CUSTOMER.id);
    await addUnpricedLine();
    const submit = screen.getByText('rfqCreate.submit');
    expect(submit).toBeDisabled();
    await userEvent.click(submit);
    expect(creates()).toHaveLength(0);
    answer({ data: { organizationId: ORGANIZATION_ID, assignedSalesChannelIds: [B2C], options: OPTIONS } });
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Retail'));
    await waitFor(() => expect(priceOfWidget()).toHaveValue('10.00'));
    // Asked once, on the channel — never first without one.
    expect(resolves()).toHaveLength(1);
    expect(resolves()[0]?.[1]).toMatchObject({ salesChannelId: B2C });
    await waitFor(() => expect(submit).not.toBeDisabled());
    await userEvent.click(submit);
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]?.[1]).toMatchObject({ salesChannelId: B2C });
  });

  it('says the channels cannot be read, keeps Create disabled and offers a retry that recovers', async () => {
    // Owner decision 2026-10-29 "A": the server checks the channel either way, so
    // a request sent without one is refused unless the system default happens to
    // be the Organization's — the screen does not send one blind.
    assigned = null;
    openForCustomer();
    expect(await screen.findByText(CHANNELS_FAILED)).toBeInTheDocument();
    expect(screen.queryByLabelText('rfqCreate.field.salesChannel')).toBeNull();
    // Nothing to choose yet: the generic "choose a channel" hint would be wrong.
    expect(screen.queryByText('rfqCreate.gate.missingChannel')).toBeNull();
    await addUnpricedLine();
    const submit = screen.getByText('rfqCreate.submit');
    expect(submit).toBeDisabled();
    await userEvent.click(submit);
    expect(creates()).toHaveLength(0);

    // The retry is held open: the alert stays and its button goes inert meanwhile.
    let answer: (value: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => {
      answer = resolve;
    });
    const read = getSpy.getMockImplementation()!;
    getSpy.mockImplementation((path: string) =>
      path === `/api/v1/admin/organizations/${ORGANIZATION_ID}/sales-channels` ? pending : read(path),
    );
    const retry = screen.getByRole('button', { name: 'common.action.retry' });
    await userEvent.click(retry);
    await waitFor(() => expect(retry).toBeDisabled());
    expect(screen.getByText(CHANNELS_FAILED)).toBeInTheDocument();
    expect(submit).toBeDisabled();

    answer({ data: { organizationId: ORGANIZATION_ID, assignedSalesChannelIds: [B2C], options: OPTIONS } });
    await waitFor(() => expect(screen.getByLabelText('rfqCreate.field.salesChannel')).toHaveValue('Retail'));
    expect(screen.queryByText(CHANNELS_FAILED)).toBeNull();
    await waitFor(() => expect(priceOfWidget()).toHaveValue('10.00'));
    await waitFor(() => expect(submit).not.toBeDisabled());
    await userEvent.click(submit);
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]?.[1]).toMatchObject({ salesChannelId: B2C });
  });
});
