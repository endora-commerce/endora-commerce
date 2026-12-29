import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { partyCandidatesAnswer } from '../../helpers/party-candidates';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { expectNoAxeViolations } from '../../helpers/axe';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import { answerEveryLine, type ResolveBody } from './price-resolve-answer';

/**
 * `specs/219-quote-base-document/` T038, T040 (FR-002, FR-004, FR-009, FR-010, FR-052, FR-053,
 * FR-055; contracts/ui.md §1 "Create screen", §2, §3) — the create screen opened with
 * `?baseQuoteId=`: what the derivation draft prefills, the states of its read, the base's choice
 * and the *Create and share* confirmation. The bundles are the shipped English ones.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const navigateSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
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
  return JSON.parse(readFileSync(resolve(process.cwd(), `../packages/modules/${module}/i18n/en.json`), 'utf8')) as Record<string, string>;
}
const CORE_EN = bundle('_i18n');
const QUOTE_EN = bundle('quote_requests');
const fill = (value: string | undefined, key: string, params: Record<string, string | number>): string => {
  if (value === undefined) throw new Error(`no key ${key}`);
  return value.replace(/\{(\w+)\}/g, (_m, name: string) => String(params[name] ?? `{${name}}`));
};
const core = (key: string, params: Record<string, string | number> = {}): string => fill(CORE_EN[key], key, params);
const quote = (key: string, params: Record<string, string | number> = {}): string => fill(QUOTE_EN[key], key, params);

const BASE_ID = '00000000-0000-4000-8000-0000000000aa';
const BASE_NUMBER = 'QR-000007';
const NEW_ID = '00000000-0000-4000-8000-0000000000bb';
const ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000a1';
const PLN_CHANNEL = '00000000-0000-4000-8000-00000000ccc1';
const EUR_CHANNEL = '00000000-0000-4000-8000-00000000ccc2';
const DRAFT = `/api/v1/admin/quote-requests/${BASE_ID}/derivation-draft`;
const CREATE = '/api/v1/admin/quote-requests';
const SHARE = `/api/v1/admin/quote-requests/${NEW_ID}/share`;
const CUSTOMER = {
  id: '00000000-0000-4000-8000-0000000c0001',
  email: 'jan@acme.test',
  firstName: 'Jan',
  lastName: 'Kowalski',
  organizationId: ORGANIZATION_ID,
  organizationName: 'Acme',
};
const WIDGET_LINE = '00000000-0000-4000-8000-00000000b101';
const GADGET_LINE = '00000000-0000-4000-8000-00000000b102';

function draft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    baseQuote: { id: BASE_ID, businessId: BASE_NUMBER, status: 'Pending' },
    organizationId: ORGANIZATION_ID,
    customerAccountId: CUSTOMER.id,
    payerOrganizationId: ORGANIZATION_ID,
    salesChannelId: PLN_CHANNEL,
    currency: 'PLN',
    headerNote: 'As discussed with the buyer',
    customFieldValues: {},
    groups: [],
    lines: [
      {
        baseLineId: WIDGET_LINE,
        productId: '00000000-0000-4000-8000-00000000f001',
        productName: 'Widget',
        variantId: '00000000-0000-4000-8000-00000000e001',
        variantLabel: 'Red',
        packagingUnitName: 'Box',
        packagingUnitBaseQuantity: 12,
        quantity: 3,
        agreedUnitPrice: 8,
        lineNote: 'Deliver in May',
        lineDescription: 'Painted on request',
        groupKey: null,
      },
      {
        baseLineId: GADGET_LINE,
        productId: '00000000-0000-4000-8000-00000000f002',
        productName: 'Gadget',
        variantId: null,
        variantLabel: null,
        packagingUnitName: null,
        packagingUnitBaseQuantity: null,
        quantity: 2,
        agreedUnitPrice: 5,
        lineNote: null,
        lineDescription: null,
        groupKey: null,
      },
    ],
    separators: [{ title: 'Accessories', groupKey: null, lineIndex: 1 }],
    leftOutLines: [{ productName: 'Old part', variantLabel: null }],
    baseQuoteOnShareDefault: 'close',
    ...overrides,
  };
}

/** What the next draft read answers: a reply, an error to throw, or a promise the test settles. */
let draftAnswer: unknown;
let channels: Array<{ id: string; name: string; currency: string }>;
let shareAnswer: unknown;

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  navigateSpy.mockReset();
  draftAnswer = { data: draft() };
  channels = [{ id: PLN_CHANNEL, name: 'Wholesale', currency: 'PLN' }];
  shareAnswer = { data: { id: NEW_ID, sharedWithCustomer: true, version: 2 } };
  getSpy.mockImplementation((path: string) => {
    if (path === DRAFT) {
      if (draftAnswer instanceof Error) return Promise.reject(draftAnswer);
      return draftAnswer instanceof Promise ? draftAnswer : Promise.resolve(draftAnswer);
    }
    if (path === '/api/v1/admin/quote-requests/create-defaults') return Promise.resolve({ data: { validityDays: 30 } });
    if (/\/api\/v1\/admin\/organizations\/[^/]+\/sales-channels$/.test(path)) {
      return Promise.resolve({
        data: {
          organizationId: ORGANIZATION_ID,
          assignedSalesChannelIds: channels.map((c) => c.id),
          options: channels.map((c) => ({ id: c.id, code: c.name.toLowerCase(), name: { 'en-US': c.name }, active: true, systemDefault: false, defaultCurrency: c.currency })),
        },
      });
    }
    const parties = partyCandidatesAnswer(path, [CUSTOMER]);
    if (parties) return parties;
    return Promise.resolve({ data: [] });
  });
  postSpy.mockImplementation((path: string, body?: unknown) => {
    if (path === '/api/v1/admin/price-books/resolve') return Promise.resolve(answerEveryLine(body as ResolveBody, () => null));
    if (path === CREATE) return Promise.resolve({ data: { id: NEW_ID, businessId: 'QR-000008', version: 1 } });
    if (path === SHARE) return shareAnswer instanceof Error ? Promise.reject(shareAnswer) : Promise.resolve(shareAnswer);
    return Promise.resolve({ data: {} });
  });
});

function renderPage(): ReturnType<typeof renderWithI18n> {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/new?baseQuoteId=${BASE_ID}`]}>
        <RfqCreatePage />
      </MemoryRouter>,
      { session: adminSession({ permissions: ['*'] }), presence: modulePresence({ present: ['quote_requests'] }) },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
}

const saveButton = (): HTMLElement => screen.getByRole('button', { name: core('rfqCreate.submit') });
const shareButton = (): HTMLElement => screen.getByRole('button', { name: quote('create.share') });
const priceOf = (name: string): HTMLInputElement =>
  screen.getByRole('textbox', { name: `${core('rfqCreate.field.agreedUnitPrice')} ${name}` }) as HTMLInputElement;
const creates = (): Array<Record<string, unknown>> =>
  postSpy.mock.calls.filter(([path]) => path === CREATE).map(([, body]) => body as Record<string, unknown>);
const closeRadio = (): HTMLElement => screen.getByRole('radio', { name: quote('base.choice.close', { id: BASE_NUMBER }) });
const keepRadio = (): HTMLElement => screen.getByRole('radio', { name: quote('base.choice.keep', { id: BASE_NUMBER }) });

async function opened(): Promise<void> {
  renderPage();
  await screen.findByRole('heading', { name: quote('base.create.title', { id: BASE_NUMBER }) });
  await waitFor(() => expect(saveButton()).toBeEnabled());
}

describe('RfqCreatePage — a quote based on another one: the prefill (T038, T039)', () => {
  it('prefills every carried field: lines with quantity and agreed price, variant, packaging, note, description, separator, header note', async () => {
    await opened();
    expect(priceOf('Widget')).toHaveValue('8');
    expect(priceOf('Gadget')).toHaveValue('5');
    expect(screen.getByRole('textbox', { name: `${core('rfqCreate.field.quantity')} Widget` })).toHaveValue('3');
    const widget = screen.getByText('Widget', { selector: '[data-line-name]' }).closest('tr') as HTMLElement;
    expect(widget).toHaveTextContent('Red');
    expect(widget).toHaveTextContent(quote('base.create.packaging', { name: 'Box', quantity: 12 }));
    expect(widget).toHaveTextContent('Deliver in May');
    expect(widget).toHaveTextContent('Painted on request');
    // The separator sits before the line it was anchored to, Gadget.
    const gadget = screen.getByText('Gadget', { selector: '[data-line-name]' }).closest('tr') as HTMLElement;
    expect(within(gadget).getByText('Accessories')).toBeInTheDocument();
    expect(screen.getByLabelText(core('rfqCreate.field.headerNote'))).toHaveValue('As discussed with the buyer');
  });

  it('names the base as a link, names the left-out lines, and writes nothing until saved', async () => {
    await opened();
    const link = screen.getByRole('link', { name: BASE_NUMBER });
    expect(link).toHaveAttribute('href', `/quote-requests/${BASE_ID}`);
    expect(link.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText(quote('base.create.leftOut', { names: 'Old part' })).closest('[role="status"]')).not.toBeNull();
    expect(postSpy.mock.calls.filter(([path]) => path !== '/api/v1/admin/price-books/resolve')).toEqual([]);
  });

  it('locks the branch to the base’s Organization and says why beside it, as a hint, not an error', async () => {
    await opened();
    const branch = screen.getByLabelText(quote('parties.branch'));
    expect(branch).toBeDisabled();
    // Review round 4: a neutral hint; the refusal's sentence is for a refusal.
    expect(branch).toHaveAccessibleDescription(quote('base.create.buyerFromBase'));
  });

  it('a contact and a channel the draft dropped are left for the operator to choose', async () => {
    draftAnswer = { data: draft({ customerAccountId: null, salesChannelId: null }) };
    channels = [
      { id: PLN_CHANNEL, name: 'Wholesale', currency: 'PLN' },
      { id: EUR_CHANNEL, name: 'Export', currency: 'EUR' },
    ];
    renderPage();
    await screen.findByRole('heading', { name: quote('base.create.title', { id: BASE_NUMBER }) });
    await waitFor(() => expect(screen.getByLabelText(core('rfqCreate.field.salesChannel'))).toHaveValue(''));
    expect(screen.getByLabelText(quote('parties.contact'))).toHaveValue('');
    expect(saveButton()).toBeDisabled();
  });

  it('a channel of another currency clears the copied prices and says so; the base’s currency keeps them', async () => {
    channels = [
      { id: PLN_CHANNEL, name: 'Wholesale', currency: 'PLN' },
      { id: EUR_CHANNEL, name: 'Export', currency: 'EUR' },
    ];
    renderPage();
    await waitFor(() => expect(screen.getByLabelText(core('rfqCreate.field.salesChannel'))).toHaveValue('Wholesale'));
    // Control: on the base's channel the copied prices stand, and nothing is said.
    expect(priceOf('Widget')).toHaveValue('8');
    expect(screen.queryByText(quote('base.create.pricesCleared'))).toBeNull();
    await userEvent.click(screen.getByLabelText(core('rfqCreate.field.salesChannel')));
    await userEvent.click(await screen.findByRole('option', { name: /Export/ }));
    await waitFor(() => expect(priceOf('Widget')).toHaveValue(''));
    expect(priceOf('Gadget')).toHaveValue('');
    expect(screen.getByText(quote('base.create.pricesCleared'))).toHaveAttribute('role', 'status');
  });

  it('on the base’s own channel the copied prices hold even when that channel’s default currency is another', async () => {
    // The server keeps the base's currency on the base's channel (research R-08).
    draftAnswer = { data: draft({ currency: 'EUR' }) };
    renderPage();
    await waitFor(() => expect(screen.getByLabelText(core('rfqCreate.field.salesChannel'))).toHaveValue('Wholesale'));
    await waitFor(() => expect(saveButton()).toBeEnabled());
    expect(priceOf('Widget')).toHaveValue('8');
    expect(priceOf('Gadget')).toHaveValue('5');
    expect(screen.queryByText(quote('base.create.pricesCleared'))).toBeNull();
  });

  it('an unknown or unreachable base: one alert, no form', async () => {
    draftAnswer = new ApiError(404, { error: { code: 'NOT_FOUND', message: 'Quote Request not found.' } });
    renderPage();
    expect(await screen.findByText(quote('base.create.notFound'))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: core('rfqCreate.submit') })).toBeNull();
    expect(screen.queryByLabelText(quote('parties.branch'))).toBeNull();
  });

  it('while the base loads: a loading status, Save disabled, no banner yet', async () => {
    draftAnswer = new Promise(() => undefined);
    renderPage();
    expect(await screen.findByText(core('rfqCreate.loading'), { selector: '[role="status"]' })).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(screen.queryByRole('link', { name: BASE_NUMBER })).toBeNull();
  });

  it('while the base loads the form takes no input, so nothing typed early is overwritten or sent unseen', async () => {
    // Review round 4: the arriving draft replaced early edits, and early custom field values were
    // sent though the remounted panel showed the base's.
    let settle!: (value: unknown) => void;
    draftAnswer = new Promise((done) => (settle = done));
    renderPage();
    await screen.findByText(core('rfqCreate.loading'), { selector: '[role="status"]' });
    const note = screen.getByLabelText(core('rfqCreate.field.headerNote'));
    expect(note).toBeDisabled();
    const pickers = screen.getAllByRole('combobox');
    expect(pickers.length).toBeGreaterThan(0);
    for (const picker of pickers) expect(picker).toBeDisabled();
    // Control: once the base is in, the form takes input, filled from it.
    settle({ data: draft() });
    await waitFor(() => expect(screen.getByLabelText(core('rfqCreate.field.headerNote'))).toBeEnabled());
    expect(screen.getByLabelText(core('rfqCreate.field.headerNote'))).toHaveValue('As discussed with the buyer');
  });

  it('a failed read: the load error with Retry, Save disabled; Retry loads the base', async () => {
    draftAnswer = new TypeError('Failed to fetch');
    renderPage();
    const retry = await screen.findByRole('button', { name: core('rfq.detail.history.retry') });
    expect(screen.getByText(core('rfq.detail.error.load'))).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    draftAnswer = { data: draft() };
    await userEvent.click(retry);
    expect(await screen.findByRole('heading', { name: quote('base.create.title', { id: BASE_NUMBER }) })).toBeInTheDocument();
    await waitFor(() => expect(saveButton()).toBeEnabled());
  });
});

describe('RfqCreatePage — the base’s choice and the save (T040)', () => {
  it('saves the base, the chosen outcome and every carried line by its base line', async () => {
    await opened();
    expect(closeRadio()).toBeChecked();
    await userEvent.click(keepRadio());
    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).toMatchObject({
      organizationId: ORGANIZATION_ID,
      customerAccountId: CUSTOMER.id,
      salesChannelId: PLN_CHANNEL,
      headerNote: 'As discussed with the buyer',
      baseQuoteRequestId: BASE_ID,
      baseQuoteOnShare: 'keep_open',
      separators: [{ title: 'Accessories', groupKey: null, lineIndex: 1 }],
    });
    expect(creates()[0]!['items']).toEqual([
      expect.objectContaining({ baseLineId: WIDGET_LINE, quantity: 3, agreedUnitPrice: 8, lineNote: 'Deliver in May', lineDescription: 'Painted on request' }),
      expect.objectContaining({ baseLineId: GADGET_LINE, quantity: 2, agreedUnitPrice: 5 }),
    ]);
  });

  it('below 1024 px the page ends with room for the fixed action bar, as tall as the bar is now', async () => {
    // Round-2 finding: at 320 px the two stacked buttons covered *Keep open*, so a tap could not
    // choose it. jsdom lays nothing out: the bar's height and its resizes are given here; that
    // the room really clears the option is checked in a browser at 320 px.
    let barHeight = 129;
    const observed: Array<() => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly report: () => void) {}
        observe(): void {
          observed.push(() => this.report());
        }
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const height = this.dataset['slot'] === 'sticky-form-actions' ? barHeight : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: height, width: 0, height, toJSON: () => ({}) } as DOMRect;
    });
    try {
      await opened();
      const bar = document.querySelector('[data-slot="sticky-form-actions"]') as HTMLElement;
      const room = document.querySelector('[data-slot="sticky-form-actions-room"]') as HTMLElement;
      // The room comes after the choice and after the bar, so nothing of the form scrolls below it.
      expect(keepRadio().compareDocumentPosition(room) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(bar.compareDocumentPosition(room) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(room.style.height).toBe('129px');
      barHeight = 171; // a refusal or a note makes the bar taller
      act(() => observed.forEach((report) => report()));
      expect(room.style.height).toBe('171px');
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('the banner says what sharing will do to the base, following the choice below', async () => {
    await opened();
    expect(screen.getByText(quote('base.create.onShare.close', { id: BASE_NUMBER }))).toBeInTheDocument();
    await userEvent.click(keepRadio());
    expect(screen.getByText(quote('base.create.onShare.keep', { id: BASE_NUMBER }))).toBeInTheDocument();
    expect(screen.queryByText(quote('base.create.onShare.close', { id: BASE_NUMBER }))).toBeNull();
  });

  it('a base already closed offers no choice: one sentence with its status, and no choice is sent', async () => {
    draftAnswer = { data: draft({ baseQuote: { id: BASE_ID, businessId: BASE_NUMBER, status: 'Canceled' }, baseQuoteOnShareDefault: null }) };
    await opened();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText(quote('base.choice.closed', { id: BASE_NUMBER, status: core('rfq.status.canceled') }))).toBeInTheDocument();
    await userEvent.click(saveButton());
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect(creates()[0]).not.toHaveProperty('baseQuoteOnShare');
  });

  it.each([
    ['closes', 'close', 'Pending', (): string => quote('base.share.closes', { id: BASE_NUMBER })],
    ['stays open', 'keep_open', 'Pending', (): string => quote('base.share.keeps', { id: BASE_NUMBER })],
    ['is already closed', null, 'Expired', (): string => quote('base.choice.closed', { id: BASE_NUMBER, status: core('rfq.status.expired') })],
  ] as const)('Create and share: the confirmation says the base %s, and the share sends the status it showed', async (_name, choice, status, sentence) => {
    draftAnswer = { data: draft({ baseQuote: { id: BASE_ID, businessId: BASE_NUMBER, status }, baseQuoteOnShareDefault: choice }) };
    await opened();
    await userEvent.click(shareButton());
    const dialog = await answerConfirm(true);
    // Its own paragraph, apart from who is told and the validity (final review, item 4).
    expect(within(dialog).getByText(sentence()).tagName).toBe('P');
    await waitFor(() => expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`));
    const share = postSpy.mock.calls.find(([path]) => path === SHARE);
    expect(share?.[1]).toEqual({ confirmedBaseQuoteStatus: status });
  });

  it('an open base the share will not close (no choice offered) is not called closed', async () => {
    // Review round 4: rare (two Organizations half-way through a merge), but it needs its own sentence.
    draftAnswer = { data: draft({ baseQuoteOnShareDefault: null }) };
    await opened();
    const unchanged = quote('base.share.unchanged', { id: BASE_NUMBER });
    expect(screen.getAllByText(unchanged)).toHaveLength(2);
    expect(screen.queryByText(quote('base.create.onShare.closed', { id: BASE_NUMBER }))).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('a share refused because the base was accepted meanwhile lands on the new draft with the reason', async () => {
    shareAnswer = new ApiError(409, {
      error: { code: 'RFQ_BASE_QUOTE_ACCEPTED', message: 'The customer accepted the base quote in the meantime.', details: { status: 'Approved' } },
    });
    await opened();
    await userEvent.click(shareButton());
    await answerConfirm(true);
    await waitFor(() =>
      expect(navigateSpy).toHaveBeenCalledWith(`/quote-requests/${NEW_ID}`, {
        state: expect.objectContaining({ shareRefusal: expect.objectContaining({ code: 'RFQ_BASE_QUOTE_ACCEPTED' }), afterCreate: true }),
      }),
    );
  });
});

describe('RfqCreatePage — a quote based on another one: accessibility (T038, T040; ui.md §3)', () => {
  it('the choice is a radio group walked with the arrow keys, each option described by its hint', async () => {
    await opened();
    expect(screen.getByRole('group', { name: quote('base.choice.legend', { id: BASE_NUMBER }) })).toContainElement(closeRadio());
    expect(closeRadio()).toHaveAccessibleDescription(quote('base.choice.closeHint'));
    expect(keepRadio()).toHaveAccessibleDescription(quote('base.choice.keepHint'));
    closeRadio().focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(keepRadio()).toBeChecked();
    expect(keepRadio()).toHaveFocus();
  });

  it('the whole form is reached by keyboard: Tab goes from the top to Create and share through the choice', async () => {
    await opened();
    const reached = new Set<Element>();
    for (let step = 0; step < 80 && document.activeElement !== shareButton(); step += 1) {
      await userEvent.tab();
      if (document.activeElement) reached.add(document.activeElement);
    }
    expect(shareButton()).toHaveFocus();
    expect(reached.has(closeRadio())).toBe(true);
    expect(reached.has(priceOf('Widget'))).toBe(true);
  });

  it('passes axe with the base, the choice and the share confirmation open', async () => {
    const { container } = renderPage();
    await screen.findByRole('heading', { name: quote('base.create.title', { id: BASE_NUMBER }) });
    await waitFor(() => expect(saveButton()).toBeEnabled());
    await expectNoAxeViolations(container);
    await userEvent.click(shareButton());
    await expectNoAxeViolations(await screen.findByRole('dialog'));
  });
});
