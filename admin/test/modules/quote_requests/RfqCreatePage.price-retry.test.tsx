import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer } from '../../helpers/party-candidates';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';

/**
 * Issue #3742 (part 1) — a line whose price request failed says so, distinct from "no price
 * yet", and offers *Try again* for that line. *Create and share* stays disabled while any line
 * has no price, and its reason names the prices that could not be loaded. The bundles are the
 * shipped English ones.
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
  return { ...actual, useNavigate: () => vi.fn() };
});

const { RfqCreatePage } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqCreatePage');

function bundle(module: string): Record<string, string> {
  return JSON.parse(
    readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8'),
  ) as Record<string, string>;
}
const CORE_EN = bundle('_i18n');
const QUOTE_EN = bundle('quote_requests');
const core = (key: string): string => {
  const value = CORE_EN[key];
  if (value === undefined) throw new Error(`no core key ${key}`);
  return value;
};
const quote = (key: string, params: Record<string, string | number> = {}): string => {
  const value = QUOTE_EN[key];
  if (value === undefined) throw new Error(`no quote_requests key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
};

const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const DEFAULTS = '/api/v1/admin/quote-requests/create-defaults';
const RESOLVE = '/api/v1/admin/price-books/resolve';
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', type: 'simple', name: 'Widget' };

const envelope = (code: string): never => ({ error: { code, message: code, requestId: 'r' } }) as never;
/** What the price requests answer, in order; past the end, `'10.00'`. */
let priceAnswers: Array<string | null | Error> = [];

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  priceAnswers = [];
  getSpy.mockImplementation((path: string) => {
    if (path === DEFAULTS) return Promise.resolve({ data: { validityDays: 30 } });
    const channels = organizationSalesChannelsAnswer(path);
    if (channels) return channels;
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === `/api/v1/admin/customers/${CUSTOMER.id}`) return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string) => {
    if (path === RESOLVE) {
      const answer = priceAnswers.length > 0 ? priceAnswers.shift()! : '10.00';
      if (answer instanceof Error) return Promise.reject(answer);
      return Promise.resolve({
        data: [{ key: 'line', price: answer === null ? null : { amount: answer, currency: 'PLN', source: 'base' } }],
      });
    }
    return Promise.resolve({ data: {} });
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function renderPage(): void {
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/new?customerAccountId=${CUSTOMER.id}`]}>
        <RfqCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['quote_requests'] }) },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
}

const saveButton = (): HTMLElement => screen.getByRole('button', { name: core('rfqCreate.submit') });
const shareButton = (): HTMLElement => screen.getByRole('button', { name: quote('create.share') });
const retryButton = (): HTMLElement | null => screen.queryByRole('button', { name: `${quote('create.line.priceRetry')} Widget` });
const priceInput = (): HTMLInputElement =>
  screen.getByRole('spinbutton', { name: `${core('rfqCreate.field.agreedUnitPrice')} Widget` }) as HTMLInputElement;
const resolves = (): number => postSpy.mock.calls.filter(([path]) => path === RESOLVE).length;

async function addLine(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const quick = await screen.findByRole('combobox', { name: core('rfqCreate.items.quickSearch') });
  await user.type(quick, 'Wid');
  await user.click(await screen.findByRole('option', { name: /Widget/ }));
  await screen.findByText('Widget', { selector: '[data-line-name]' });
}

describe('RfqCreatePage — a price that could not be loaded (issue #3742)', () => {
  it('says the price could not be loaded, keeps sharing disabled with that reason, and Try again fills it', async () => {
    priceAnswers = [new ApiError(400, envelope('VALIDATION_FAILED'))];
    const user = userEvent.setup();
    renderPage();
    await addLine(user);

    await waitFor(() => expect(retryButton()).not.toBeNull());
    expect(resolves()).toBe(1);
    // Distinct from "no price yet": its own sentence, tied to the price field.
    expect(priceInput()).toHaveAccessibleDescription(quote('create.line.priceFailed'));
    expect(screen.queryByText(core('rfqCreate.line.priceMissing'))).toBeNull();
    // Said once more, politely, in a status region beneath the lines.
    const status = screen
      .getAllByRole('status')
      .find((node) => node.textContent === quote('create.line.pricesFailed.one', { count: 1 }));
    expect(status).toBeDefined();
    // Saving without a price stays possible (FR-013); sharing waits, and says why.
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(shareButton()).toBeDisabled();
    expect(shareButton()).toHaveAccessibleDescription(quote('create.gate.pricesFailed'));

    await user.click(retryButton()!);
    // The button is gone once the line asks again; focus stays on the line, at its price.
    expect(priceInput()).toHaveFocus();
    await waitFor(() => expect(priceInput()).toHaveValue(10));
    expect(resolves()).toBe(2);
    expect(retryButton()).toBeNull();
    expect(screen.queryByText(quote('create.line.priceFailed'))).toBeNull();
    await waitFor(() => expect(shareButton()).toBeEnabled());
  });

  it('a line with no price at all still says "no price yet", not that loading failed', async () => {
    priceAnswers = [null];
    const user = userEvent.setup();
    renderPage();
    await addLine(user);
    await waitFor(() => expect(priceInput()).toHaveAccessibleDescription(core('rfqCreate.line.priceMissing')));
    expect(retryButton()).toBeNull();
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(shareButton()).toHaveAccessibleDescription(quote('create.gate.prices'));
  });

  it('a refused request (429) is retried after its Retry-After, and the line is priced', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    priceAnswers = [new ApiError(429, envelope('RATE_LIMITED'), new Headers({ 'Retry-After': '20' }))];
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderPage();
    await addLine(user);

    await waitFor(() => expect(resolves()).toBe(1));
    // Still loading while it waits: neither "no price yet" nor "could not be loaded".
    expect(screen.getByText(core('rfqCreate.loading'))).toBeTruthy();
    expect(retryButton()).toBeNull();
    expect(priceInput()).toHaveValue(null);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    await waitFor(() => expect(priceInput()).toHaveValue(10));
    expect(resolves()).toBe(2);
    expect(retryButton()).toBeNull();
  });

  it('a typed price drops the failure: the line is the operator\'s', async () => {
    priceAnswers = [new ApiError(400, envelope('VALIDATION_FAILED'))];
    const user = userEvent.setup();
    renderPage();
    await addLine(user);
    await waitFor(() => expect(retryButton()).not.toBeNull());

    await user.type(priceInput(), '12');
    expect(retryButton()).toBeNull();
    expect(screen.queryByText(quote('create.line.priceFailed'))).toBeNull();
    await waitFor(() => expect(shareButton()).toBeEnabled());
  });
});
