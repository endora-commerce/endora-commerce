import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { branchSearchAnswer, partyCandidatesAnswer } from '../../helpers/party-candidates';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { ORGANIZATION_CHANNEL_ID, organizationSalesChannelsAnswer } from '../../helpers/organization-sales-channels';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * `specs/192-quote-request-draft-share/` T041, T042 (US2, US3; FR-013, FR-020,
 * FR-031) — the create screen makes a quote the customer cannot see yet.
 * *Save without sharing* creates it; *Create and share* creates it and then shares it
 * with `If-Match` = the version the create answered, and stops before sharing
 * when the create warns. The validity field is prefilled from the store's
 * default, counted from sharing. The bundles are the shipped English ones.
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
const COUNTED_HINT = quote('create.validity.hint', { max: 3650 });
const STORE_DEFAULT_HINT = quote('create.validity.storeDefault.hint', { max: 3650 });

const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const NEW_ID = '00000000-0000-4000-8000-0000000000n1';
const CREATE = '/api/v1/admin/quote-requests';
const DEFAULTS = '/api/v1/admin/quote-requests/create-defaults';
const SHARE = `/api/v1/admin/quote-requests/${NEW_ID}/share`;
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const PRODUCT = { id: 'prod-1', sku: 'SKU-1', slug: 'p1', status: 'active', type: 'simple', name: 'Widget' };

/** What the next defaults read answers: days, `null`, a failure, or a promise the test settles. */
let defaults: { validityDays: number | null } | 'fail' | Promise<unknown> = { validityDays: 30 };
/** The price the customer's price book answers for a new line; `null` = none. */
let resolvedPrice: string | null = '10.00';
/** What the create answers. */
let createAnswer: Record<string, unknown> = { data: { id: NEW_ID, version: 1 } };
/** What the share answers: a reply, or an error to throw. */
let shareAnswer: unknown = { data: { id: NEW_ID, sharedWithCustomer: true, version: 2 } };

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  defaults = { validityDays: 30 };
  resolvedPrice = '10.00';
  createAnswer = { data: { id: NEW_ID, version: 1 } };
  shareAnswer = { data: { id: NEW_ID, sharedWithCustomer: true, version: 2 } };
  getSpy.mockImplementation((path: string) => {
    if (path === DEFAULTS) {
      if (defaults instanceof Promise) return defaults;
      return defaults === 'fail' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ data: defaults });
    }
    const channels = organizationSalesChannelsAnswer(path);
    if (channels) return channels;
    const parties = partyCandidatesAnswer(path, [CUSTOMER]) ?? branchSearchAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    if (path === '/api/v1/admin/customers/00000000-0000-4000-8000-0000000c0001') return Promise.resolve({ data: CUSTOMER });
    if (path.startsWith('/api/v1/admin/customers')) return Promise.resolve({ data: [CUSTOMER] });
    if (path.startsWith('/api/v1/admin/catalog/products')) return Promise.resolve({ data: [PRODUCT] });
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) => {
    if (path === '/api/v1/admin/price-books/resolve') {
      return Promise.resolve(answerEveryLine(body as ResolveBody, () => resolvedPrice));
    }
    if (path === CREATE) return Promise.resolve(createAnswer);
    if (path === SHARE) return shareAnswer instanceof Error ? Promise.reject(shareAnswer) : Promise.resolve(shareAnswer);
    return Promise.resolve({ data: {} });
  });
});

function renderPage(params: Record<string, string> = { customerAccountId: '00000000-0000-4000-8000-0000000c0001' }): void {
  const query = new URLSearchParams(params).toString();
  renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/new${query ? `?${query}` : ''}`]}>
        <RfqCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['quote_requests'] }) },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
}

const daysField = (): HTMLInputElement => screen.getByLabelText(quote('validity.unshared.field')) as HTMLInputElement;
const saveButton = (): HTMLElement => screen.getByRole('button', { name: core('rfqCreate.submit') });
const shareButton = (): HTMLElement => screen.getByRole('button', { name: quote('create.share') });
const priceInput = (): HTMLInputElement =>
  screen.getByRole('textbox', { name: `${core('rfqCreate.field.agreedUnitPrice')} Widget` }) as HTMLInputElement;
const creates = (): Array<Record<string, unknown>> =>
  postSpy.mock.calls.filter(([path]) => path === CREATE).map(([, body]) => body as Record<string, unknown>);
const shares = (): unknown[][] => postSpy.mock.calls.filter(([path]) => path === SHARE);

async function addLine(): Promise<void> {
  const quick = await screen.findByRole('combobox', { name: core('rfqCreate.items.quickSearch') });
  await userEvent.type(quick, 'Wid');
  await userEvent.click(await screen.findByRole('option', { name: /Widget/ }));
  await screen.findByText('Widget', { selector: '[data-line-name]' });
  if (resolvedPrice !== null) await waitFor(() => expect(priceInput()).toHaveValue(Number(resolvedPrice).toFixed(2)));
}

async function ready(): Promise<void> {
  renderPage();
  await addLine();
  await waitFor(() => expect(saveButton()).toBeEnabled());
}

describe('RfqCreatePage — validity from the store default (T041, FR-031)', () => {
  it('prefills the default days and says they count from sharing; untouched sends them', async () => {
    await ready();
    await waitFor(() => expect(daysField()).toHaveValue(30));
    expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT);

    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ expiresInDays: 30 });
  });

  it.each([[null], [0]])(
    'a store default of no deadline (%s): empty field, "no deadline" said, asked and sent as 0',
    async (validityDays) => {
      defaults = { validityDays };
      await ready();
      await waitFor(() => expect(getSpy).toHaveBeenCalledWith(DEFAULTS));
      await waitFor(() => expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT));
      expect(daysField()).toHaveValue(null);
      expect(daysField()).toHaveAttribute('placeholder', core('rfqCreate.placeholder.expiresInDays'));

      await userEvent.click(shareButton());
      const dialog = await answerConfirm(true);
      expect(dialog).toHaveTextContent(quote('share.confirm.validityNone'));
      await waitFor(() => expect(creates()).toHaveLength(1));
      expect(creates()[0]).toMatchObject({ expiresInDays: 0 });
    },
  );

  it('sends 0 (no deadline) once the operator clears the prefilled days, and asks so', async () => {
    await ready();
    await waitFor(() => expect(daysField()).toHaveValue(30));
    await userEvent.clear(daysField());
    expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT);

    await userEvent.click(shareButton());
    const dialog = await answerConfirm(true);
    expect(dialog).toHaveTextContent(quote('share.confirm.validityNone'));
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ expiresInDays: 0 });
  });

  it('while the default loads: the store default is said, Create and share waits and says why, Save without sharing sends nothing', async () => {
    let answer: (value: unknown) => void = () => undefined;
    defaults = new Promise((done) => (answer = done));
    await ready();

    expect(daysField()).toHaveValue(null);
    expect(daysField()).toHaveAttribute('aria-busy', 'true');
    expect(daysField()).toHaveAttribute('placeholder', quote('create.validity.storeDefault.placeholder'));
    expect(daysField()).toHaveAccessibleDescription(STORE_DEFAULT_HINT);
    expect(shareButton()).toBeDisabled();
    expect(shareButton()).toHaveAccessibleDescription(quote('create.gate.defaults'));

    answer({ data: { validityDays: 30 } });
    await waitFor(() => expect(daysField()).toHaveValue(30));
    expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT);
    expect(shareButton()).toBeEnabled();
  });

  it('while the default loads, Save without sharing leaves the default to the server', async () => {
    defaults = new Promise(() => undefined);
    await ready();

    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty('expiresInDays');
  });

  it('days typed while the default loads are kept when it arrives, and Create and share is offered', async () => {
    let answer: (value: unknown) => void = () => undefined;
    defaults = new Promise((done) => (answer = done));
    await ready();
    await userEvent.type(daysField(), '7');
    expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT);
    expect(shareButton()).toBeEnabled();

    answer({ data: { validityDays: 30 } });
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith(DEFAULTS));
    await new Promise((done) => setTimeout(done, 0));
    expect(daysField()).toHaveValue(7);
  });

  it('sends the days the operator typed', async () => {
    await ready();
    await waitFor(() => expect(daysField()).toHaveValue(30));
    await userEvent.clear(daysField());
    await userEvent.type(daysField(), '45');

    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ expiresInDays: 45 });
  });

  it('a failed defaults read leaves the field empty, worded and asked as the store default the server applies', async () => {
    defaults = 'fail';
    await ready();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    expect(daysField()).toHaveValue(null);
    expect(daysField()).toHaveAttribute('placeholder', quote('create.validity.storeDefault.placeholder'));
    expect(daysField()).toHaveAccessibleDescription(STORE_DEFAULT_HINT);

    await userEvent.click(shareButton());
    const dialog = await answerConfirm(true);
    expect(dialog).toHaveTextContent(quote('share.confirm.validityDefault'));
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty('expiresInDays');
  });

  it('a defaults reply the contract does not describe is worded as the store default, and sends nothing', async () => {
    defaults = {} as { validityDays: number | null };
    await ready();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    expect(daysField()).toHaveAccessibleDescription(STORE_DEFAULT_HINT);

    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty('expiresInDays');
  });

  it('after a failed defaults read, a typed 0 or emptied field is no deadline, said and sent', async () => {
    defaults = 'fail';
    await ready();
    await userEvent.type(daysField(), '0');
    expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT);
    await userEvent.clear(daysField());
    expect(daysField()).toHaveAccessibleDescription(COUNTED_HINT);

    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ expiresInDays: 0 });
  });

  it('refuses more days than 3650, said at the field, and sends nothing', async () => {
    await ready();
    await waitFor(() => expect(daysField()).toHaveValue(30));
    await userEvent.clear(daysField());
    await userEvent.type(daysField(), '3651');

    expect(daysField()).toHaveAttribute('aria-invalid', 'true');
    expect(daysField()).toHaveAccessibleDescription(core('rfq.detail.validity.error.days'));
    expect(saveButton()).toBeDisabled();
    expect(shareButton()).toBeDisabled();
  });
});

describe('RfqCreatePage — Save without sharing and Create and share (T042, FR-020)', () => {
  it('Save without sharing creates and lands on the quote, sharing nothing', async () => {
    await ready();
    await userEvent.click(saveButton());

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`));
    expect(shares()).toHaveLength(0);
  });

  it('Create and share asks first, naming the customer and the validity; No creates nothing', async () => {
    await ready();
    await waitFor(() => expect(daysField()).toHaveValue(30));
    await userEvent.click(shareButton());

    const dialog = await answerConfirm(false);
    expect(dialog).toHaveTextContent('Jan Kowalski');
    expect(dialog).toHaveTextContent('valid for 30 days');
    expect(creates()).toHaveLength(0);
  });

  it('Create and share creates, shares with If-Match = the created version, and lands on the shared quote', async () => {
    await ready();
    await userEvent.click(shareButton());
    await answerConfirm(true);

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`));
    expect(creates()).toHaveLength(1);
    expect(shares()).toEqual([[SHARE, {}, { headers: { 'If-Match': '"1"' } }]]);
    // Create first, then share.
    const order = postSpy.mock.calls.map(([path]) => path).filter((path) => path === CREATE || path === SHARE);
    expect(order).toEqual([CREATE, SHARE]);
  });

  it('keeps the opener\'s way back after a successful share', async () => {
    const RETURN_TO = '/crm/opportunities/00000000-0000-4000-8000-0000000000b1';
    renderPage({ customerAccountId: '00000000-0000-4000-8000-0000000c0001', returnTo: RETURN_TO });
    await addLine();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    await userEvent.click(shareButton());
    await answerConfirm(true);

    await waitFor(() =>
      expect(navigateSpy).toHaveBeenCalledWith(RETURN_TO, { state: { createdDocument: { id: NEW_ID } } }),
    );
  });

  it('a refused share lands on the unshared quote with the refusal, keeping the way back (US2 #7)', async () => {
    const RETURN_TO = '/crm/opportunities/00000000-0000-4000-8000-0000000000b1';
    shareAnswer = new ApiError(409, {
      error: { code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', message: "This quote cannot be shared: its customer's account is blocked.", details: { code: 'blocked' } },
    } as never);
    renderPage({ customerAccountId: '00000000-0000-4000-8000-0000000c0001', returnTo: RETURN_TO });
    await addLine();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    await userEvent.click(shareButton());
    await answerConfirm(true);

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1));
    const [target, options] = navigateSpy.mock.calls[0] as [string, { state: unknown }];
    expect(target).toBe(`/quote-requests/${NEW_ID}?returnTo=${encodeURIComponent(RETURN_TO)}`);
    expect(options.state).toEqual({
      shareRefusal: {
        code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE',
        message: "This quote cannot be shared: its customer's account is blocked.",
        lines: [],
      },
      // The detail says the quote was created but not shared before the refusal.
      afterCreate: true,
    });
    // One create: a refused share never creates a second quote.
    expect(creates()).toHaveLength(1);
  });

  it('create warnings stop before the share: the quote stays unshared, the warnings are shown with Open quote and Share (US2 #8)', async () => {
    createAnswer = {
      data: { id: NEW_ID, version: 1 },
      warnings: [{ productId: 'prod-1', code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }],
    };
    await ready();
    await userEvent.click(shareButton());
    await answerConfirm(true);

    const alert = (await screen.findByText(core('rfqCreate.warnings.title'))).closest<HTMLElement>('[role="alert"]')!;
    expect(alert).toHaveTextContent(quote('create.warnings.notShared'));
    expect(within(alert).getByText('Widget')).toBeInTheDocument();
    expect(shares()).toHaveLength(0);
    expect(navigateSpy).not.toHaveBeenCalled();
    // Neither create action is offered again: the quote exists.
    expect(screen.queryByRole('button', { name: core('rfqCreate.submit') })).toBeNull();
    expect(screen.queryByRole('button', { name: quote('create.share') })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: core('rfqCreate.warnings.open') }));
    expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`);
  });

  it('after warnings, Share with customer shares the created quote once confirmed', async () => {
    createAnswer = {
      data: { id: NEW_ID, version: 1 },
      warnings: [{ productId: 'prod-1', code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }],
    };
    await ready();
    await userEvent.click(shareButton());
    await answerConfirm(true);
    await screen.findByText(core('rfqCreate.warnings.title'));

    await userEvent.click(screen.getByRole('button', { name: quote('share.action') }));
    // The quote exists now: the question is about sharing it, not creating it.
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveTextContent(quote('create.confirm.title'));
    expect(within(dialog).getByRole('button', { name: quote('share.action') })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: quote('create.share') })).toBeNull();
    await answerConfirm(true);
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`));
    expect(shares()).toEqual([[SHARE, {}, { headers: { 'If-Match': '"1"' } }]]);
    expect(creates()).toHaveLength(1);
  });

  it('a line with no price: Save without sharing sends it without a price; Create and share is disabled and says why (FR-013)', async () => {
    resolvedPrice = null;
    renderPage();
    await addLine();
    await waitFor(() => expect(saveButton()).toBeEnabled());

    expect(priceInput()).toHaveValue('');
    expect(priceInput()).not.toHaveAttribute('aria-invalid');
    expect(shareButton()).toBeDisabled();
    expect(shareButton()).toHaveAccessibleDescription(quote('create.gate.prices'));

    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    const items = creates()[0]!['items'] as Array<Record<string, unknown>>;
    expect(items).toEqual([{ productId: 'prod-1', quantity: 1 }]);
  });

  it('a price that is not one blocks both actions', async () => {
    await ready();
    await userEvent.clear(priceInput());
    await userEvent.type(priceInput(), '-1');
    await userEvent.tab();

    expect(priceInput()).toHaveAttribute('aria-invalid', 'true');
    expect(priceInput()).toHaveAccessibleDescription('Write 0 or more.');
    expect(saveButton()).toBeDisabled();
    expect(shareButton()).toBeDisabled();
  });

  it('an empty quantity still blocks both actions', async () => {
    await ready();
    const qty = screen.getByRole('textbox', { name: `${core('rfqCreate.field.quantity')} Widget` });
    await userEvent.clear(qty);

    expect(saveButton()).toBeDisabled();
    expect(shareButton()).toBeDisabled();
  });

  it('both actions are disabled while one is in flight', async () => {
    let finish: (value: unknown) => void = () => undefined;
    postSpy.mockImplementation((path: string, body?: unknown) => {
      if (path === '/api/v1/admin/price-books/resolve') {
        return Promise.resolve(answerEveryLine(body as ResolveBody, () => '10.00'));
      }
      if (path === CREATE) return new Promise((done) => (finish = done));
      return Promise.resolve({ data: {} });
    });
    await ready();
    await userEvent.click(saveButton());

    await waitFor(() => expect(creates()).toHaveLength(1));
    const save = screen.getByRole('button', { name: core('rfqCreate.submitting') });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    expect(shareButton()).toBeDisabled();
    finish({ data: { id: NEW_ID, version: 1 } });
    await waitFor(() => expect(navigateSpy).toHaveBeenCalled());
  });

  it('a share that fails without an answer (network) still lands on the created quote, with a readable sentence', async () => {
    shareAnswer = new TypeError('Failed to fetch');
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await ready();
    await userEvent.click(shareButton());
    await answerConfirm(true);

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledTimes(1));
    const [target, options] = navigateSpy.mock.calls[0] as [
      string,
      { state: { shareRefusal: { code: string; message: string }; afterCreate?: boolean } },
    ];
    expect(target).toBe(`/quote-requests/${NEW_ID}`);
    expect(options.state.shareRefusal.message).toBe(quote('share.error'));
    expect(options.state.afterCreate).toBe(true);
    expect(creates()).toHaveLength(1);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('share after create failed'), expect.objectContaining({ error: shareAnswer }));
    logged.mockRestore();
  });

  it('0 typed on Create and share is no deadline: the question says so and the create sends 0', async () => {
    await ready();
    await waitFor(() => expect(daysField()).toHaveValue(30));
    await userEvent.clear(daysField());
    await userEvent.type(daysField(), '0');
    await userEvent.click(shareButton());

    const dialog = await answerConfirm(true);
    expect(dialog).toHaveTextContent(quote('share.confirm.validityNone'));
    expect(dialog).not.toHaveTextContent('immediately');
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ expiresInDays: 0 });
  });

  it('two rapid clicks on Create and share ask once, create once and share once', async () => {
    await ready();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    const button = shareButton();
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findAllByRole('dialog')).toHaveLength(1);
    await answerConfirm(true);

    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`));
    expect(creates()).toHaveLength(1);
    expect(shares()).toHaveLength(1);
  });

  it('after No to Create and share, the action asks again', async () => {
    await ready();
    await waitFor(() => expect(shareButton()).toBeEnabled());
    await userEvent.click(shareButton());
    await answerConfirm(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.click(shareButton());
    await answerConfirm(true);
    await waitFor(() => expect(creates()).toHaveLength(1));
  });

  it('sends the channel it was given', async () => {
    await ready();
    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({ salesChannelId: ORGANIZATION_CHANNEL_ID });
  });
});
