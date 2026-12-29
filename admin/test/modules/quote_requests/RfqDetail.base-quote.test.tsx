import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { expectNoAxeViolations } from '../../helpers/axe';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * `specs/219-quote-base-document/` T041 (FR-001, FR-011, FR-012, FR-014, FR-053 – FR-055;
 * contracts/ui.md §1 "Quote screen", §2, §3) — the quote screen of a quote in a base-document
 * chain: the *New quote based on this one* action, the base and derived links, the out-of-reach
 * sentence, the choice on a draft and its conflicts, the share confirmation's outcome for the base,
 * and a *Superseded* quote. The bundles are the shipped English ones.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();
const putSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: (...args: unknown[]) => putSpy(...args),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>('@endora-commerce/admin-kit/components');
  return { ...actual, CustomFieldValuesPanel: () => null, ProductPicker: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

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

const RFQ_ID = '00000000-0000-4000-8000-0000000000b0';
const BASE_ID = '00000000-0000-4000-8000-0000000000a0';
const DERIVED_NEW = '00000000-0000-4000-8000-0000000000c2';
const DERIVED_OLD = '00000000-0000-4000-8000-0000000000c1';
const DETAIL = `/api/v1/admin/quote-requests/${RFQ_ID}`;
const SHARE = `${DETAIL}/share`;
const CHOICE = `${DETAIL}/base-quote-choice`;
const BASE = { id: BASE_ID, businessId: 'QR-000010', status: 'Pending' };

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const shared = (overrides['sharedWithCustomer'] as boolean | undefined) ?? false;
  return {
    id: RFQ_ID,
    businessId: 'QR-000011',
    organizationId: '00000000-0000-4000-8000-0000000000e1',
    customerAccountId: '00000000-0000-4000-8000-0000000000e2',
    organization: null,
    customer: { id: '00000000-0000-4000-8000-0000000000e2', firstName: 'Anna', lastName: 'Nowak', email: 'anna@example.test' },
    createdByAdminUserId: null,
    assignedAdminUserId: null,
    status: 'Created from admin',
    awaitingCustomerRevisionAcceptance: false,
    currentRevisionNumber: 1,
    headerNote: null,
    cancellationReason: null,
    customFieldValues: {},
    items: [],
    events: [],
    submittedAt: null,
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: null,
    convertedOrderId: null,
    sharedWithCustomer: shared,
    sharedAt: null,
    shareValidityDays: null,
    taxRate: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    version: 4,
    baseQuote: BASE,
    baseQuoteOutOfReach: false,
    baseQuoteOnShare: 'close',
    derivedQuotes: [],
    derivedQuotesOutOfReach: false,
    ...overrides,
  };
}

/** Each read of the quote answers the next payload; the last one repeats. */
function serve(...payloads: Array<Record<string, unknown>>): void {
  const queue = [...payloads];
  getSpy.mockImplementation((url: string) => {
    if (url === DETAIL) return Promise.resolve({ data: queue.length > 1 ? queue.shift()! : queue[0]! });
    return Promise.resolve({ data: [] });
  });
}

function NewQuotePage(): React.ReactNode {
  const location = useLocation();
  return <p data-testid="opened">{`${location.pathname}${location.search}`}</p>;
}

function renderDetail(present: string[] = ['quote_requests', 'document_templates', 'transactional_emails']): ReturnType<typeof renderWithI18n> {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}`]}>
        <Routes>
          <Route path="/quote-requests/:id" element={<RfqDetail />} />
          <Route path="/quote-requests/new" element={<NewQuotePage />} />
        </Routes>
      </MemoryRouter>,
      { session: adminSession({ permissions: ['rfqs:handle'] }), presence: modulePresence({ present }), contributions: [] },
    ),
    { core: CORE_EN, quote_requests: QUOTE_EN },
  );
}

function refusal(status: number, code: string, message: string, details?: unknown): ApiError {
  return new ApiError(status, { error: { code, message, ...(details !== undefined ? { details } : {}) } } as never);
}

const more = (): HTMLElement => screen.getByRole('button', { name: core('common.action.more') });
const panel = async (): Promise<HTMLElement> => screen.findByRole('region', { name: quote('base.panel.title') });
const closeRadio = (): HTMLElement => screen.getByRole('radio', { name: quote('base.choice.close', { id: BASE.businessId }) });
const keepRadio = (): HTMLElement => screen.getByRole('radio', { name: quote('base.choice.keep', { id: BASE.businessId }) });
const shareButton = (): Promise<HTMLElement> => screen.findByRole('button', { name: quote('share.action') });
const pageAlert = (): HTMLElement => {
  const alert = document.querySelector<HTMLElement>('[data-slot="alert"]');
  if (alert === null) throw new Error('no banner above the tabs');
  return alert;
};

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  putSpy.mockReset();
  postSpy.mockResolvedValue({ data: {} });
});

describe('RfqDetail — New quote based on this one (T041, T042)', () => {
  it.each([
    ['an unshared draft', { status: 'Created from admin' }, ['quote_requests', 'document_templates', 'transactional_emails']],
    ['a pending quote, PDFs off', { status: 'Pending', sharedWithCustomer: true }, ['quote_requests']],
    ['a completed quote', { status: 'Completed', sharedWithCustomer: true }, ['quote_requests', 'document_templates']],
    ['a superseded quote, PDFs off', { status: 'Superseded', sharedWithCustomer: true }, ['quote_requests']],
  ] as const)('%s: it is the first item of More, and More never starts or doubles a separator', async (_name, overrides, present) => {
    const user = userEvent.setup();
    serve(payload(overrides));
    renderDetail([...present]);
    await screen.findByRole('tablist');
    await user.click(more());
    const menu = await screen.findByRole('menu');
    const children = [...menu.children].filter((child) => child.getAttribute('role') !== null);
    expect(children[0]).toHaveAccessibleName(quote('base.action'));
    const roles = children.map((child) => child.getAttribute('role'));
    expect(roles.at(-1)).not.toBe('separator');
    expect(roles.join(',')).not.toContain('separator,separator');
  });

  it('opens the create screen with this quote as the base, writing nothing', async () => {
    const user = userEvent.setup();
    serve(payload({ status: 'Pending', sharedWithCustomer: true }));
    renderDetail();
    await screen.findByRole('tablist');
    await user.click(more());
    await user.click(await screen.findByRole('menuitem', { name: quote('base.action') }));
    expect(await screen.findByTestId('opened')).toHaveTextContent(`/quote-requests/new?baseQuoteId=${RFQ_ID}`);
    expect(postSpy).not.toHaveBeenCalled();
    expect(putSpy).not.toHaveBeenCalled();
  });

  it('a Superseded quote offers no transition: no primary, no Cancel, no Modify tab', async () => {
    const user = userEvent.setup();
    serve(payload({ status: 'Superseded', sharedWithCustomer: true }));
    renderDetail();
    await screen.findByRole('tablist');
    expect(screen.queryByRole('tab', { name: core('rfq.detail.tabs.modify') })).toBeNull();
    const group = document.querySelector<HTMLElement>('[data-slot="detail-header-actions"]')!;
    expect(within(group).getAllByRole('button').map((button) => button.textContent?.trim())).toEqual([core('common.action.more')]);
    await user.click(more());
    expect(within(await screen.findByRole('menu')).queryByRole('menuitem', { name: core('rfq.detail.cancelRfq') })).toBeNull();
    expect(screen.getAllByText(core('rfq.status.superseded')).length).toBeGreaterThan(0);
  });
});

describe('RfqDetail — the base quote panel (T041, T042)', () => {
  it('links the base and the derived quotes by number, newest first, each with its status', async () => {
    serve(
      payload({
        status: 'Pending',
        sharedWithCustomer: true,
        baseQuoteOnShare: null,
        derivedQuotes: [
          { id: DERIVED_NEW, businessId: 'QR-000013', status: 'Created from admin' },
          { id: DERIVED_OLD, businessId: 'QR-000012', status: 'Canceled' },
        ],
      }),
    );
    renderDetail();
    const region = await panel();
    expect(within(region).getByRole('link', { name: 'QR-000010' })).toHaveAttribute('href', `/quote-requests/${BASE_ID}`);
    const derived = within(within(region).getByRole('list')).getAllByRole('listitem');
    expect(derived.map((item) => within(item).getByRole('link').textContent)).toEqual(['QR-000013', 'QR-000012']);
    expect(derived[1]).toHaveTextContent(core('rfq.status.canceled'));
    expect(region).toHaveTextContent(core('rfq.status.pending'));
  });

  it.each([
    ['the closing quote readable: names it with a link', { supersededByRfqId: DERIVED_NEW }, true],
    ['the closing quote out of reach (its id withheld): says nothing of it', {}, false],
  ] as const)('a Superseded quote, %s', async (_name, closure, named) => {
    serve(
      payload({
        status: 'Superseded',
        sharedWithCustomer: true,
        baseQuote: null,
        baseQuoteOnShare: null,
        derivedQuotes: [
          { id: DERIVED_NEW, businessId: 'QR-000013', status: 'Pending' },
          { id: DERIVED_OLD, businessId: 'QR-000012', status: 'Canceled' },
        ],
        events: [
          {
            id: '00000000-0000-4000-8000-0000000000f9',
            eventType: 'superseded',
            actorAdminUserId: null,
            actorCustomerAccountId: null,
            actorRoleLabel: null,
            payload: { type: 'superseded', ...closure },
            revisionId: null,
            createdAt: '2026-12-02T10:00:00.000Z',
          },
        ],
      }),
    );
    renderDetail();
    const region = await panel();
    const line = within(region).queryByText(quote('base.panel.supersededBy'));
    if (named) {
      expect(within(line!.closest('div')!).getByRole('link', { name: 'QR-000013' })).toHaveAttribute('href', `/quote-requests/${DERIVED_NEW}`);
      // Fix round 3: named once, under *Replaced by*; the other derived quote stays listed.
      expect(within(region).getAllByRole('link', { name: 'QR-000013' })).toHaveLength(1);
      expect(within(within(region).getByRole('list')).getAllByRole('link').map((link) => link.textContent)).toEqual(['QR-000012']);
    } else {
      expect(line).toBeNull();
      // Control: the derived quotes are still listed.
      expect(within(region).getByRole('link', { name: 'QR-000013' })).toBeInTheDocument();
    }
  });

  it('a Superseded quote whose only derived quote replaced it: no Derived quotes heading left empty', async () => {
    serve(
      payload({
        status: 'Superseded',
        sharedWithCustomer: true,
        baseQuote: null,
        baseQuoteOnShare: null,
        derivedQuotes: [{ id: DERIVED_NEW, businessId: 'QR-000013', status: 'Pending' }],
        events: [
          {
            id: '00000000-0000-4000-8000-0000000000f9',
            eventType: 'superseded',
            actorAdminUserId: null,
            actorCustomerAccountId: null,
            actorRoleLabel: null,
            payload: { type: 'superseded', supersededByRfqId: DERIVED_NEW },
            revisionId: null,
            createdAt: '2026-12-02T10:00:00.000Z',
          },
        ],
      }),
    );
    renderDetail();
    const region = await panel();
    expect(within(region).getAllByRole('link', { name: 'QR-000013' })).toHaveLength(1);
    expect(within(region).getByText(quote('base.panel.supersededBy'))).toBeInTheDocument();
    expect(within(region).queryByText(quote('base.panel.derived'))).toBeNull();
  });

  it('a related quote out of reach: one sentence, no number, no count, no choice; the share names no outcome', async () => {
    serve(payload({ baseQuote: null, baseQuoteOutOfReach: true, baseQuoteOnShare: null, derivedQuotesOutOfReach: true }));
    renderDetail();
    const region = await panel();
    expect(within(region).getAllByText(quote('base.panel.outOfReach'))).toHaveLength(2);
    expect(within(region).queryByRole('link')).toBeNull();
    expect(region.textContent).not.toMatch(/\d/);
    expect(screen.queryByRole('radio')).toBeNull();
    await userEvent.click(await shareButton());
    const dialog = await screen.findByRole('dialog');
    for (const key of ['base.share.closes', 'base.share.keeps']) expect(dialog.textContent).not.toContain(quote(key, { id: '' }).trim().slice(0, 12));
    await answerConfirm(true);
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(SHARE, {}, expect.anything()));
  });

  it('nothing to show: no panel', async () => {
    serve(payload({ baseQuote: null, baseQuoteOnShare: null }));
    renderDetail();
    await screen.findByRole('tablist');
    expect(screen.queryByRole('region', { name: quote('base.panel.title') })).toBeNull();
  });

  it.each([
    ['closed the base', 'close', 'Superseded', 'base.choice.closedByShare'],
    ['kept the base open', 'keep_open', 'Pending', 'base.choice.keptOpenAtShare'],
    ['found the base already closed', null, 'Superseded', 'base.choice.closedBeforeShare'],
  ] as const)('a shared quote whose share %s says what happened, with no choice', async (_name, outcome, baseStatus, key) => {
    serve(payload({ status: 'Pending', sharedWithCustomer: true, baseQuote: { ...BASE, status: baseStatus }, baseQuoteOnShare: outcome }));
    renderDetail();
    const region = await panel();
    expect(within(region).queryByRole('radio')).toBeNull();
    expect(region).toHaveTextContent(quote(key, { id: BASE.businessId, status: core('rfq.status.superseded') }));
    // Not the draft's question, in the future tense.
    expect(region).not.toHaveTextContent(quote('base.choice.close', { id: BASE.businessId }));
    expect(region).not.toHaveTextContent(quote('base.choice.keep', { id: BASE.businessId }));
  });

  it('an unshared draft whose base was closed meanwhile offers no choice, and its share says nothing of closing it', async () => {
    // Owner walk: B1 and B2 from one A; B1's share closed A while B2 still held *close*.
    serve(payload({ baseQuote: { ...BASE, status: 'Superseded' }, baseQuoteOnShare: 'close' }));
    renderDetail();
    const region = await panel();
    const closed = quote('base.choice.closed', { id: BASE.businessId, status: core('rfq.status.superseded') });
    expect(within(region).queryByRole('radio')).toBeNull();
    expect(region).toHaveTextContent(closed);
    await userEvent.click(await shareButton());
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(closed);
    expect(dialog).not.toHaveTextContent(quote('base.share.closes', { id: BASE.businessId }));
  });

  it('a change saves at once with If-Match, the group busy meanwhile, and says it was saved', async () => {
    let answer!: (value: unknown) => void;
    putSpy.mockReturnValue(new Promise((done) => (answer = done)));
    serve(payload(), payload({ baseQuoteOnShare: 'keep_open', version: 5 }));
    renderDetail();
    await panel();
    await userEvent.click(keepRadio());
    expect(putSpy).toHaveBeenCalledWith(CHOICE, { onShare: 'keep_open' }, { headers: { 'If-Match': '"4"' } });
    expect(keepRadio().closest('fieldset')).toHaveAttribute('aria-busy', 'true');
    answer({ data: payload({ baseQuoteOnShare: 'keep_open', version: 5 }) });
    expect(await screen.findByText(quote('base.choice.saved'))).toHaveAttribute('role', 'status');
    expect(keepRadio()).toBeChecked();
  });

  it('the arrow keys keep the focus on the chosen radio while it saves; a change meanwhile is sent after, on the new version', async () => {
    const answers: Array<(value: unknown) => void> = [];
    putSpy.mockImplementation(() => new Promise((done) => answers.push(done)));
    serve(payload(), payload({ baseQuoteOnShare: 'keep_open', version: 5 }), payload({ baseQuoteOnShare: 'close', version: 6 }));
    renderDetail();
    await panel();
    closeRadio().focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(keepRadio()).toHaveFocus();
    expect(keepRadio()).toBeEnabled();
    await userEvent.keyboard('{ArrowUp}');
    expect(closeRadio()).toHaveFocus();
    expect(closeRadio()).toBeChecked();
    expect(putSpy).toHaveBeenCalledTimes(1);
    answers[0]!({ data: payload({ baseQuoteOnShare: 'keep_open', version: 5 }) });
    await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(2));
    expect(putSpy.mock.calls[1]).toEqual([CHOICE, { onShare: 'close' }, { headers: { 'If-Match': '"5"' } }]);
    answers[1]!({ data: payload({ baseQuoteOnShare: 'close', version: 6 }) });
    await screen.findByText(quote('base.choice.saved'));
    expect(closeRadio()).toBeChecked();
    expect(closeRadio()).toHaveFocus();
  });
});

describe('RfqDetail — conflicts on the choice and the share (T041, T043)', () => {
  it.each([
    ['the choice', async (): Promise<void> => userEvent.click(keepRadio())],
    [
      'the share',
      async (): Promise<void> => {
        await userEvent.click(await shareButton());
        await answerConfirm(true);
      },
    ],
  ] as const)('VERSION_CONFLICT on %s: re-read, the stored choice shown, the message in the page alert with focus', async (_name, act) => {
    const conflict = refusal(409, 'VERSION_CONFLICT', 'Quote Request was updated concurrently.');
    putSpy.mockRejectedValue(conflict);
    postSpy.mockRejectedValue(conflict);
    serve(payload(), payload({ baseQuoteOnShare: 'keep_open', version: 6 }));
    renderDetail();
    await panel();
    await act();
    await waitFor(() => expect(pageAlert()).toHaveTextContent('Quote Request was updated concurrently.'));
    await waitFor(() => expect(keepRadio()).toBeChecked());
    await waitFor(() => expect(pageAlert().contains(document.activeElement)).toBe(true));
  });

  it('RFQ_BASE_QUOTE_ACCEPTED: nothing shared, the quote re-read and the question asked again with the base now accepted', async () => {
    postSpy
      .mockRejectedValueOnce(refusal(409, 'RFQ_BASE_QUOTE_ACCEPTED', 'The customer accepted the base quote in the meantime.', { status: 'Approved' }))
      .mockResolvedValue({ data: {} });
    const accepted = { ...BASE, status: 'Approved' };
    serve(payload(), payload({ baseQuote: accepted }));
    renderDetail();
    await userEvent.click(await shareButton());
    await answerConfirm(true);
    const again = await screen.findByRole('dialog');
    // Review round 4: the second question says why it is asked again.
    expect(again).toHaveTextContent(quote('base.share.acceptedMeanwhile', { id: BASE.businessId }));
    expect(again).toHaveTextContent(quote('base.share.closes', { id: BASE.businessId }));
    await answerConfirm(true);
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(2));
    expect(postSpy.mock.calls.map(([, body]) => body)).toEqual([{ confirmedBaseQuoteStatus: 'Pending' }, { confirmedBaseQuoteStatus: 'Approved' }]);
    expect(closeRadio()).toBeEnabled();
  });

  it('RFQ_BASE_QUOTE_ACCEPTED and the re-read fails: the refusal is said in the page alert, nothing asked again', async () => {
    postSpy.mockRejectedValueOnce(
      refusal(409, 'RFQ_BASE_QUOTE_ACCEPTED', 'The customer accepted the base quote in the meantime.', { status: 'Approved' }),
    );
    let reads = 0;
    getSpy.mockImplementation((url: string) => {
      if (url !== DETAIL) return Promise.resolve({ data: [] });
      reads += 1;
      return reads === 1 ? Promise.resolve({ data: payload() }) : Promise.reject(new Error('network down'));
    });
    renderDetail();
    await userEvent.click(await shareButton());
    await answerConfirm(true);
    await waitFor(() => expect(pageAlert()).toHaveTextContent('The customer accepted the base quote in the meantime.'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['closes', 'close', BASE, (): string => quote('base.share.closes', { id: BASE.businessId })],
    ['stays open', 'keep_open', BASE, (): string => quote('base.share.keeps', { id: BASE.businessId })],
    ['is already closed', null, { ...BASE, status: 'Canceled' }, (): string =>
      quote('base.choice.closed', { id: BASE.businessId, status: core('rfq.status.canceled') })],
  ] as const)('the share confirmation says the base %s and sends the status it showed', async (_name, choice, base, sentence) => {
    serve(payload({ baseQuoteOnShare: choice, baseQuote: base }));
    renderDetail();
    await userEvent.click(await shareButton());
    const dialog = await answerConfirm(true);
    // Its own paragraph, apart from who is told and the validity (final review, item 4).
    expect(within(dialog).getByText(sentence()).tagName).toBe('P');
    await waitFor(() => expect(postSpy).toHaveBeenCalledWith(SHARE, { confirmedBaseQuoteStatus: base.status }, expect.anything()));
  });
});

describe('RfqDetail — base quote accessibility (T041; ui.md §3)', () => {
  it('passes axe with the panel, the choice and the open menu', async () => {
    const user = userEvent.setup();
    serve(payload({ derivedQuotes: [{ id: DERIVED_NEW, businessId: 'QR-000013', status: 'Pending' }] }));
    const { container } = renderDetail();
    await panel();
    await expectNoAxeViolations(container);
    await user.click(more());
    await expectNoAxeViolations(await screen.findByRole('menu'));
  });

  it('menu, choice and confirmation work by keyboard, and focus returns to the trigger', async () => {
    const user = userEvent.setup();
    putSpy.mockResolvedValue({ data: payload({ baseQuoteOnShare: 'keep_open', version: 5 }) });
    serve(payload());
    renderDetail();
    await panel();
    closeRadio().focus();
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(putSpy).toHaveBeenCalledWith(CHOICE, { onShare: 'keep_open' }, expect.anything()));
    const share = await shareButton();
    share.focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(share).toHaveFocus();
    more().focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await waitFor(() => expect(screen.getByRole('menuitem', { name: quote('base.action') })).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('opened')).toHaveTextContent(`baseQuoteId=${RFQ_ID}`);
  });
});
