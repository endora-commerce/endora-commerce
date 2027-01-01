import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { AdminZone } from '@endora-commerce/admin-kit/zones';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';
import {
  ADMIN_ID,
  CORE_BUNDLE_EN,
  CRM_BUNDLE_EN,
  OPPORTUNITY_ID,
  ORDER_ID,
  ORGANIZATION_ID,
  core,
  en,
  summary,
} from './crm-fixtures';

/**
 * CRM's panel on the Order screen (`specs/143-crm-sales-opportunities/`, User
 * Story 17 — task T173; `contracts/admin-surfaces.md` §5).
 *
 * `orders` mounts `order.detail.sidebar` and names nobody. CRM contributes one
 * panel: the Opportunity the Order is linked to — number, title, status,
 * assignee, value, a link — or, for an Order linked to none, the two ways to
 * give it one. The zone renderer applies both presence axes and `crm:read`
 * before the chunk is fetched; the two write actions are `crm:write`'s.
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
      get: (...args: unknown[]) => getSpy(...args),
      post: (...args: unknown[]) => postSpy(...args),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { ApiError } = await import('@endora-commerce/admin-kit/lib');
const crm = await import('@endora-commerce/mod-crm/admin');
const REGISTRY = [{ moduleId: 'crm', contributions: crm.contributions }];

const DOCUMENT_URL = `/api/v1/admin/crm/documents/order/${ORDER_ID}/opportunity`;
const ORDER_URL = `/api/v1/admin/orders/${ORDER_ID}`;
const OPEN_URL = `/api/v1/admin/crm/opportunities?state=open&organizationId=${ORGANIZATION_ID}&limit=100`;
const SECOND_ID = '00000000-0000-4000-8000-0000000000b2';

const LINKED = summary({
  number: 'OPP-000042',
  assignee: { id: ADMIN_ID, name: 'Anna Nowak', active: true },
  status: { code: 'proposal', name: 'Proposal', color: '#8b5cf6', kind: 'open' },
});

let linked: unknown = null;

function renderZone(
  options: { readonly permissions?: readonly string[]; readonly present?: readonly string[] } = {},
): HTMLElement {
  const { container } = renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
        <MemoryRouter initialEntries={[`/orders/${ORDER_ID}`]}>
          <AdminZone name="order.detail.sidebar" props={{ orderId: ORDER_ID }} />
        </MemoryRouter>
      </AppLanguageContext.Provider>,
      {
        session: adminSession({
          permissions: [...(options.permissions ?? ['crm:read', 'crm:write', 'orders:read'])],
        }),
        presence: modulePresence({ present: [...(options.present ?? ['crm', 'orders'])] }),
        contributions: REGISTRY,
      },
    ),
    { crm: CRM_BUNDLE_EN },
  );
  return container;
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
  linked = null;
  getSpy.mockImplementation((path: string) => {
    if (path === DOCUMENT_URL) return Promise.resolve({ data: linked });
    if (path === ORDER_URL) return Promise.resolve({ data: { id: ORDER_ID, organizationId: ORGANIZATION_ID } });
    if (path === OPEN_URL) {
      return Promise.resolve({
        data: [summary(), summary({ id: SECOND_ID, number: 'OPP-000002', title: 'Spare parts' })],
        pagination: { cursor: null, hasMore: false, limit: 100 },
      });
    }
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

describe('crm contributes the order detail zone', () => {
  it('declares the contribution on crm:read, behind a dynamic import', () => {
    const zone = (crm.contributions.zones ?? []).find((entry) => entry.zone === 'order.detail.sidebar');
    expect(zone?.requiredPermission).toBe('crm:read');
    expect(zone?.weight).toBe(600);
    expect(zone?.match).toBeUndefined();
    expect(typeof zone?.component).toBe('function');
  });

  it('shows the linked opportunity: number, title, status, assignee, value, and a link to it', async () => {
    linked = LINKED;
    renderZone();
    const heading = await screen.findByRole('heading', { name: en('orderPanel.title') });
    const panel = heading.closest('section') as HTMLElement;
    const link = await within(panel).findByRole('link', { name: /OPP-000042/ });
    expect(link).toHaveAttribute('href', `/crm/opportunities/${OPPORTUNITY_ID}`);
    expect(within(panel).getByText('Fleet renewal')).toBeTruthy();
    expect(within(panel).getByText('Proposal')).toBeTruthy();
    expect(within(panel).getByText('Anna Nowak')).toBeTruthy();
    expect(within(panel).getByText(/12[,\s.]?500/)).toBeTruthy();
    // Linked: nothing to link or create, and the Order itself is not read.
    expect(within(panel).queryByRole('button', { name: en('orderPanel.link') })).toBeNull();
    expect(within(panel).queryByRole('link', { name: en('orderPanel.create') })).toBeNull();
    expect(getSpy.mock.calls.map(([path]) => path)).toEqual([DOCUMENT_URL]);
  });

  it("names a quote's Opportunity by its number and opens the quote — plain text without rfqs:handle (A-4)", async () => {
    const QUOTE = '00000000-0000-4000-8000-0000000009a7';
    linked = { ...LINKED, title: 'Q-2026-0042 — Acme', quoteRequest: { id: QUOTE, businessId: 'Q-2026-0042' } };
    renderZone({ permissions: ['crm:read', 'orders:read', 'rfqs:handle'] });
    expect(await screen.findByRole('link', { name: 'Quote #Q-2026-0042' })).toHaveAttribute('href', `/quote-requests/${QUOTE}`);
    // The number once: the title CRM gave the Opportunity starts with it too.
    expect(screen.getByText('Acme')).toBeTruthy();
    cleanup();
    linked = { ...LINKED, quoteRequest: { businessId: 'Q-2026-0042' } };
    renderZone({ permissions: ['crm:read', 'orders:read'] });
    expect(await screen.findByText('Quote #Q-2026-0042')).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Q-2026-0042/ })).toBeNull();
  });

  it('offers "Create opportunity" for an unlinked order, carrying the organization and the order', async () => {
    renderZone();
    expect(await screen.findByText(en('orderPanel.none'))).toBeTruthy();
    const create = await screen.findByRole('link', { name: en('orderPanel.create') });
    expect(create).toHaveAttribute(
      'href',
      `/crm/opportunities/new?organizationId=${ORGANIZATION_ID}&linkDocumentKind=order&linkDocumentId=${ORDER_ID}`,
    );
  });

  it('links an unlinked order to an open opportunity of its organization, then shows it', async () => {
    postSpy.mockImplementation(() => {
      linked = summary({ id: SECOND_ID, number: 'OPP-000002', title: 'Spare parts' });
      return Promise.resolve({ data: { id: 'link-1' } });
    });
    renderZone();
    await userEvent.click(await screen.findByRole('button', { name: en('orderPanel.link') }));

    const picker = await screen.findByLabelText(en('orderPanel.pick.label'));
    await waitFor(() => expect(picker.querySelector(`option[value="${SECOND_ID}"]`)).not.toBeNull());
    expect(getSpy.mock.calls.map(([path]) => path)).toContain(OPEN_URL);
    const confirm = screen.getByRole('button', { name: en('orderPanel.pick.confirm') });
    expect(confirm).toBeDisabled();
    await userEvent.selectOptions(picker, SECOND_ID);
    await userEvent.click(confirm);

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0]).toEqual([
      `/api/v1/admin/crm/opportunities/${SECOND_ID}/links`,
      { documentKind: 'order', documentId: ORDER_ID },
    ]);
    const link = await screen.findByRole('link', { name: /OPP-000002/ });
    expect(link).toHaveAttribute('href', `/crm/opportunities/${SECOND_ID}`);
    expect(screen.queryByText(en('orderPanel.none'))).toBeNull();
  });

  it('shows the server’s sentence when the link is refused, and stays unlinked', async () => {
    postSpy.mockRejectedValue(
      new ApiError(409, {
        error: { code: 'CRM_DOCUMENT_ALREADY_LINKED', message: 'This order is already linked.', requestId: 'r' },
      } as never),
    );
    renderZone();
    await userEvent.click(await screen.findByRole('button', { name: en('orderPanel.link') }));
    const picker = await screen.findByLabelText(en('orderPanel.pick.label'));
    await waitFor(() => expect(picker.querySelector(`option[value="${SECOND_ID}"]`)).not.toBeNull());
    await userEvent.selectOptions(picker, SECOND_ID);
    await userEvent.click(screen.getByRole('button', { name: en('orderPanel.pick.confirm') }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This order is already linked.');
    expect(screen.getByText(en('orderPanel.none'))).toBeTruthy();
  });

  it('shows the state and neither action to somebody who may only read', async () => {
    renderZone({ permissions: ['crm:read', 'orders:read'] });
    expect(await screen.findByText(en('orderPanel.none'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: en('orderPanel.link') })).toBeNull();
    expect(screen.queryByRole('link', { name: en('orderPanel.create') })).toBeNull();
    expect(getSpy.mock.calls.map(([path]) => path)).toEqual([DOCUMENT_URL]);
  });

  it('renders nothing and asks nothing without crm:read', async () => {
    const container = renderZone({ permissions: ['orders:read'] });
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(container.innerHTML).toBe('');
    expect(getSpy).not.toHaveBeenCalled();
  });

  it('renders nothing and asks nothing while crm is not in the enabled set', async () => {
    const container = renderZone({ present: ['orders'] });
    await waitFor(() => expect(container.textContent).toBe(''));
    expect(container.innerHTML).toBe('');
    expect(getSpy).not.toHaveBeenCalled();
  });
});

/**
 * `specs/209-quote-led-crm/` T063, T064 (US2 5, 7, 8; FR-023, FR-024, FR-016) — in quote-led
 * mode the quote page's sidebar shows the quote's own sales record: stage, owner, value, the
 * payer when set, its tags and custom fields — and no link, create or open. Without a record it
 * says so, never why. With the mode off the panel is the classic one.
 */
describe('crm on the quote page sidebar, in quote-led mode', () => {
  // A quote of its own per test: the page's callers share one pairing answer for a few seconds.
  let quoteNumber = 0;
  let QUOTE_ID = '';
  let PAIRING_URL = '';
  let QUOTE_DOCUMENT_URL = '';
  const DETAIL_URL = `/api/v1/admin/crm/opportunities/${OPPORTUNITY_ID}`;
  let pairingAnswer: unknown;
  let payer: { id: string; name: string } | undefined;
  // FR-023: what the quote does not set — a tag and an operator-defined field on its record.
  const KEY_ACCOUNT = { id: '00000000-0000-4000-8000-0000000007a1', name: 'Key account', color: '#0ea5e9' };
  const COMPETITOR = {
    id: '00000000-0000-4000-8000-00000000d102',
    entityType: 'opportunity',
    key: 'competitor',
    label: { en: 'Competitor' },
    labelDefault: 'Competitor',
    valueType: 'text',
    required: false,
    sortOrder: 0,
    config: {},
    options: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  let recordTags: unknown[] = [];
  let recordFields: Record<string, unknown> = {};
  let definitions: unknown[] = [];
  /** What CRM changed on the record since the first read. */
  let record: Record<string, unknown> = {};

  beforeEach(() => {
    quoteNumber += 1;
    QUOTE_ID = `00000000-0000-4000-8000-${String(quoteNumber).padStart(12, '0')}`;
    PAIRING_URL = `/api/v1/admin/crm/quote-requests/${QUOTE_ID}/pairing`;
    QUOTE_DOCUMENT_URL = `/api/v1/admin/crm/documents/quote_request/${QUOTE_ID}/opportunity`;
    pairingAnswer = { state: 'created', opportunityId: OPPORTUNITY_ID };
    payer = { id: '00000000-0000-4000-8000-0000000000a9', name: 'Acme Holding' };
    recordTags = [];
    recordFields = {};
    definitions = [];
    record = {};
    getSpy.mockReset();
    getSpy.mockImplementation((url: string) => {
      if (url === PAIRING_URL) return Promise.resolve({ data: pairingAnswer });
      if (url === DETAIL_URL) {
        return Promise.resolve({
          data: {
            ...LINKED,
            value: '1200.00',
            links: [],
            noteCount: 0,
            unreadMessageCount: 0,
            attachmentCount: 0,
            upcomingEventCount: 0,
            quoteRequest: { id: QUOTE_ID, businessId: 'RFQ-0042' },
            quoteLed: true,
            tags: recordTags,
            customFieldValues: recordFields,
            ...(payer === undefined ? {} : { payerOrganization: payer }),
            ...record,
          },
        });
      }
      if (url === QUOTE_DOCUMENT_URL) return Promise.resolve({ data: null });
      if (url.startsWith('/api/v1/admin/crm/tags')) return Promise.resolve({ data: [{ ...KEY_ACCOUNT, usageCount: 1 }] });
      if (url.startsWith('/api/v1/admin/custom-fields')) return Promise.resolve({ data: definitions });
      return Promise.reject(new Error(`unexpected GET ${url}`));
    });
  });

  function renderQuoteZone(options: { mode?: boolean; permissions?: readonly string[]; state?: unknown } = {}): {
    /** The quote page after the quote was written: the same zone, its next version. */
    quoteAt: (version: number) => void;
  } {
    const zone = (version: number): ReactElement =>
      withSession(
        <AppLanguageContext.Provider value={{ language: 'en', setLanguage: (): void => {} }}>
          <MemoryRouter initialEntries={[{ pathname: `/quote-requests/${QUOTE_ID}`, state: options.state }]}>
            <AdminZone name="quote_request.detail.sidebar" props={{ quoteRequestId: QUOTE_ID, quoteRequestVersion: version }} />
          </MemoryRouter>
        </AppLanguageContext.Provider>,
        {
          session: adminSession({
            permissions: [...(options.permissions ?? ['crm:read', 'crm:write', 'rfqs:handle'])],
          }),
          presence: modulePresence({
            present: ['crm', 'quote_requests'],
            surfaceFlags: { 'crm.quote_led_mode': options.mode ?? true },
          }),
          contributions: REGISTRY,
        },
      );
    const { rerender } = renderWithI18n(zone(1), { core: CORE_BUNDLE_EN, crm: CRM_BUNDLE_EN });
    return { quoteAt: (version) => rerender(zone(version)) };
  }

  it('shows the record CRM makes only after the quote is written, and keeps it over an older answer', async () => {
    const paired = pairingAnswer;
    pairingAnswer = null;
    const { quoteAt } = renderQuoteZone();
    const panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    await within(panel).findByText(en('quoteTabs.none'));
    pairingAnswer = paired;
    record = { version: 9 };
    quoteAt(2);
    await within(panel).findByText('Proposal', undefined, { timeout: 3_000 });

    // The reads that follow answer an older record: what is shown stays.
    record = { version: 8, status: { code: 'old', name: 'Older stage', color: '#8b5cf6', kind: 'open' } };
    const before = getSpy.mock.calls.length;
    await waitFor(() => expect(getSpy.mock.calls.length).toBeGreaterThan(before), { timeout: 5_000 });
    expect(within(panel).queryByText('Older stage')).toBeNull();
    expect(within(panel).getByText('Proposal')).toBeTruthy();
  }, 15_000);

  it('follows the quote after it is shared: the stage CRM sets a moment later, and a value alone, appear without a reload', async () => {
    const { quoteAt } = renderQuoteZone();
    const panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    await within(panel).findByText('Proposal');
    const reads = (): number => getSpy.mock.calls.filter(([url]) => url === DETAIL_URL).length;
    expect(reads()).toBe(1);

    vi.useFakeTimers();
    try {
      quoteAt(2);
      // CRM has not handled the share yet when the panel first reads again.
      await act(() => vi.advanceTimersByTimeAsync(500));
      expect(reads()).toBe(2);
      expect(within(panel).getByText('Proposal')).toBeTruthy();
      record = { version: 9, status: { code: 'shared', name: 'Quote shared', color: '#8b5cf6', kind: 'open' } };
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(within(panel).getByText('Quote shared')).toBeTruthy();
      expect(within(panel).queryByText('Proposal')).toBeNull();

      // A recalculated value leaves the Opportunity's version as it was.
      record = { ...record, value: '7777.00' };
      quoteAt(3);
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(within(panel).getByText(/7[,\s.]?777/)).toBeTruthy();
      const after = reads();
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(reads()).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says, once, that the reader was led here from the Opportunity's own address", async () => {
    renderQuoteZone({ state: { quoteLedNotice: 'opportunity' } });
    const panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    expect(within(panel).getByText(en('quoteLed.opportunityNotice'))).toBeTruthy();
    await userEvent.click(within(panel).getByRole('button', { name: /close/i }));
    expect(within(panel).queryByText(en('quoteLed.opportunityNotice'))).toBeNull();
  });

  it('shows stage, owner, value and payer, with no link, create or open', async () => {
    renderQuoteZone();
    const panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    await within(panel).findByText('Proposal');
    expect(within(panel).getByText('Anna Nowak')).toBeTruthy();
    expect(within(panel).getByText(en('opportunity.field.payer'))).toBeTruthy();
    expect(within(panel).getByText('Acme Holding')).toBeTruthy();
    expect(within(panel).queryByRole('link')).toBeNull();
    expect(within(panel).queryByText(en('orderPanel.link'))).toBeNull();
    expect(within(panel).queryByText(en('orderPanel.create'))).toBeNull();
    expect(within(panel).queryByText('OPP-000042')).toBeNull();
  });

  it('leaves the payer out when none is set (FR-016)', async () => {
    payer = undefined;
    renderQuoteZone();
    const panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    await within(panel).findByText('Proposal');
    expect(within(panel).queryByText(en('opportunity.field.payer'))).toBeNull();
  });

  it('lets a crm:write holder change the tags and custom fields, and a reader only see them (FR-023)', async () => {
    recordTags = [KEY_ACCOUNT];
    recordFields = { competitor: 'Globex' };
    definitions = [COMPETITOR];

    renderQuoteZone({ permissions: ['crm:read', 'crm:write', 'rfqs:handle', 'custom_fields:read'] });
    let panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    let tags = await within(panel).findByRole('group', { name: en('tags.section') });
    // The chip, and the picker naming its selection.
    expect(within(tags).getAllByText('Key account').length).toBeGreaterThan(0);
    expect(within(tags).getByRole('button', { name: en('tags.change') })).toBeTruthy();
    expect(await within(panel).findByLabelText('Competitor')).toHaveValue('Globex');
    expect(within(panel).getByRole('button', { name: core('customFields.save') })).toBeTruthy();

    cleanup();
    renderQuoteZone({ permissions: ['crm:read', 'rfqs:handle', 'custom_fields:read'] });
    panel = await screen.findByRole('region', { name: en('quotePanel.title') });
    tags = await within(panel).findByRole('group', { name: en('tags.section') });
    expect(within(tags).getByText('Key account')).toBeTruthy();
    expect(within(tags).queryByRole('button', { name: en('tags.change') })).toBeNull();
    expect(await within(panel).findByText('Globex')).toBeTruthy();
    expect(within(panel).getByText('Competitor')).toBeTruthy();
    expect(within(panel).queryByLabelText('Competitor')).toBeNull();
    expect(within(panel).queryByRole('button', { name: core('customFields.save') })).toBeNull();
  });

  it.each(['pending', 'failed', 'skipped', 'abandoned', 'detached', 'none'])(
    'says "no sales record" for a %s pairing, and nothing about why',
    async (state) => {
      pairingAnswer = { state };
      renderQuoteZone();
      const panel = await screen.findByRole('region', { name: en('quotePanel.title') });
      await within(panel).findByText(en('quoteTabs.none'));
      expect(within(panel).queryByRole('button')).toBeNull();
      expect(within(panel).queryByRole('link')).toBeNull();
    },
  );

  it('shows the classic panel with the mode off', async () => {
    renderQuoteZone({ mode: false });
    await screen.findByText(en('orderPanel.noneQuoteRequest'));
    expect(screen.queryByRole('region', { name: en('quotePanel.title') })).toBeNull();
    expect(getSpy).not.toHaveBeenCalledWith(PAIRING_URL, undefined);
  });
});
