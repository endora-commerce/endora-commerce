import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithI18n, passthroughBundle } from '../../helpers/render-with-i18n';
import { answerConfirm } from '../../helpers/confirm-dialog';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

const getSpy = vi.fn();
const patchSpy = vi.fn();
const postSpy = vi.fn();

// The **kit's** barrel, not `@/lib/api-client`. The screen is
// `@endora-commerce/mod-quote-requests/admin`'s since feature 091's batch 12
// and resolves `apiClient` there; the admin's own path is a re-export shim of
// the same binding, so mocking the shim left the real client mounted and every
// case below timed out waiting for a fetch that had gone to the network layer.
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
      patch: (...args: unknown[]) => patchSpy(...args),
      delete: vi.fn(),
    },
  };
});

// The Modify tab's product select and the overview's custom-field panel both
// pull their own data chains; neither is under test here. Both are the kit's —
// `CustomFieldValuesPanel` since P4e (a published component, not
// `custom_fields`' fragment: `admin-component-contribution.md` §9.1) and
// `ProductPicker` since P2 — so one mock over the kit's `components` barrel
// covers the pair. It used to be two, the second naming
// `@/modules/catalog/components/ProductPicker`, which the screen has not
// imported since P2 and which therefore stubbed nothing.
vi.mock('@endora-commerce/admin-kit/components', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/components')>(
    '@endora-commerce/admin-kit/components',
  );
  return { ...actual, CustomFieldValuesPanel: () => null, ProductPicker: () => null };
});

const { RfqDetail } = await import('../../../../packages/modules/quote_requests/src/admin/pages/RfqDetail');

const RFQ_ID = '00000000-0000-4000-8000-0000000000r1';
const PRODUCT_ID = '00000000-0000-4000-8000-0000000000p1';

const BUNDLE = passthroughBundle('core', [
  'rfq.list.title',
  'rfq.detail.title',
  'rfq.detail.approve',
  'rfq.detail.badge.validityEnded',
  'rfq.detail.cancelRfq',
  'rfq.detail.convert.placeOrder',
  'rfq.detail.convert.confirm',
  'rfq.detail.convert.success',
  'rfq.detail.copyHint',
  'rfq.detail.tabs.overview',
  'rfq.detail.tabs.modify',
  'rfq.detail.tabs.history',
  'rfq.detail.modify.saveRevision',
  'rfq.detail.validity.field',
  'rfq.detail.validity.lapsed.setNewDeadline',
]);

/**
 * The bundle above resolves each key to itself; these are the keys whose
 * *interpolated* text the assertions read, so they carry a template.
 */
const INTERPOLATED: Record<string, string> = {
  'rfq.detail.validity.lapsed.headline': 'validity ended on {date}',
  'rfq.detail.validity.lapsed.remedyEditable': 'remedy: set a new deadline under Modify',
  'rfq.detail.validity.lapsed.remedyLocked': 'remedy: ask the customer to resubmit',
  'rfq.detail.validity.help.keepNone': 'no deadline is set',
  'rfq.detail.validity.help.keepActive': 'keep the current deadline, {date}',
  'rfq.detail.validity.help.keepLapsed': 'keep the deadline that has passed, {date}',
  'rfq.detail.validity.help.preview': 'saving sets the deadline to {date}',
  'rfq.detail.validity.error.days': 'enter a whole number of days from 0 to 3650',
  'rfq.detail.meta.expires': 'expires {date}',
  'rfq.detail.meta.validityEnded': 'validity ended {date}',
  'rfq.detail.convert.successMerged': 'basket ready, matching lines merged; basket lines: {count}',
};

/** `specs/192-quote-request-draft-share/` — the module's own sentences about the days. */
const OWN: Record<string, string> = {
  'validity.unshared.field': 'valid for (days from sharing)',
  'validity.unshared.days.one': 'valid for {days} day from sharing',
  'validity.unshared.days.other': 'valid for {days} days from sharing',
  'validity.unshared.none': 'no deadline after sharing',
  'validity.previewNone': '0 days: saving removes the deadline',
  'share.badge.unshared': 'draft-badge',
  'share.meta.unshared': 'not shared yet',
  'share.meta.validityDays.one': 'valid {days} day from sharing',
  'share.meta.validityDays.other': 'valid {days} days from sharing',
};

const FULL_BUNDLE = { core: { ...BUNDLE['core'], ...INTERPOLATED }, quote_requests: OWN };

interface RfqOverrides {
  sharedWithCustomer?: boolean;
  shareValidityDays?: number | null;
  status?: string;
  expiresAt?: string | null;
  awaitingCustomerRevisionAcceptance?: boolean;
  /** The quote's line count; one line when omitted. */
  lineCount?: number;
}

function rfqPayload(overrides: RfqOverrides = {}): Record<string, unknown> {
  return {
    id: RFQ_ID,
    businessId: 'RFQ-0001',
    organizationId: '00000000-0000-4000-8000-0000000000a1',
    customerAccountId: '00000000-0000-4000-8000-0000000000c1',
    organization: null,
    customer: null,
    createdByAdminUserId: null,
    assignedAdminUserId: null,
    status: overrides.status ?? 'Pending',
    awaitingCustomerRevisionAcceptance: overrides.awaitingCustomerRevisionAcceptance ?? true,
    currentRevisionNumber: 2,
    headerNote: 'Bulk order',
    cancellationReason: null,
    customFieldValues: {},
    items: Array.from({ length: overrides.lineCount ?? 1 }, (_, i) => ({
      id: `00000000-0000-4000-8000-0000000000i${i + 1}`,
      productId: PRODUCT_ID,
      productName: 'Widget',
      productSlug: 'widget',
      variantLabel: null,
      quantity: 5,
      desiredUnitPrice: 9.5,
      agreedUnitPrice: 9,
      lineNote: null,
      lineCurrency: 'PLN',
      discountPercent: null,
    })),
    events: [],
    submittedAt: '2026-08-01T10:00:00.000Z',
    approvedAt: null,
    canceledAt: null,
    completedAt: null,
    expiredAt: null,
    expiresAt: overrides.expiresAt === undefined ? null : overrides.expiresAt,
    convertedOrderId: null,
    ...(overrides.sharedWithCustomer !== undefined ? { sharedWithCustomer: overrides.sharedWithCustomer } : {}),
    ...(overrides.shareValidityDays !== undefined ? { shareValidityDays: overrides.shareValidityDays } : {}),
    taxRate: 0,
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-01T10:00:00.000Z',
    version: 7,
  };
}

function renderDetail(overrides: RfqOverrides = {}): void {
  getSpy.mockImplementation((url: string) => {
    if (typeof url === 'string' && url.startsWith('/api/v1/admin/quote-requests/')) {
      return Promise.resolve({ data: rfqPayload(overrides) });
    }
    return Promise.resolve({ data: { resolvedPrice: { basePrice: null, salePrice: null } } });
  });
  renderWithI18n(
    // The screen ends with a zone other modules may contribute to, so it is
    // rendered under the session providers; nobody contributes here.
    withSession(
      <MemoryRouter initialEntries={[`/quote-requests/${RFQ_ID}`]}>
        <Routes>
          <Route path="/quote-requests/:id" element={<RfqDetail />} />
        </Routes>
      </MemoryRouter>,
      {
        session: adminSession({ permissions: ['rfqs:handle'] }),
        presence: modulePresence({ present: ['quote_requests'] }),
        contributions: [],
      },
    ),
    FULL_BUNDLE,
  );
}

/** A deadline comfortably behind and ahead of whatever "now" the run has. */
const LAPSED_AT = '2026-01-01T00:00:00.000Z';
const futureIso = (days: number): string =>
  new Date(Date.now() + days * 86_400_000).toISOString();

beforeEach(() => {
  getSpy.mockReset();
  patchSpy.mockReset();
  patchSpy.mockResolvedValue({ data: {} });
  postSpy.mockReset();
  vi.restoreAllMocks();
});

function lapsedBanner(): HTMLElement {
  const banner = screen.getByText(/validity ended on/).closest<HTMLElement>('[data-slot="alert"]');
  if (banner === null) throw new Error('the lapsed-validity banner is not rendered');
  return banner;
}

async function findLapsedBanner(): Promise<HTMLElement> {
  await screen.findByText(/validity ended on/);
  return lapsedBanner();
}

describe('RfqDetail — the operator sets and changes the validity deadline', () => {
  it('tells the operator a lapsed request is lapsed, and holds back the actions that can only be refused', async () => {
    renderDetail({ status: 'Pending', expiresAt: LAPSED_AT });

    expect(await screen.findByText('rfq.detail.badge.validityEnded')).toBeInTheDocument();
    // A static banner of the record's state: shown, not announced as an interruption (#1484).
    expect(lapsedBanner()).not.toHaveAttribute('role');
    expect(lapsedBanner()).toHaveTextContent('validity ended on');
    expect(lapsedBanner()).toHaveTextContent(
      'remedy: set a new deadline under Modify',
    );
    // The header no longer promises a date the platform has stopped honouring:
    // the same field renders through a different sentence once it is behind us.
    const meta = document.querySelector('header p')?.textContent ?? '';
    expect(meta).toContain('validity ended');
    expect(meta).not.toContain('expires');

    expect(screen.getByRole('button', { name: /rfq\.detail\.approve/ })).toBeDisabled();
  });

  it('says nothing about validity on a request the operator never dated', async () => {
    renderDetail({ status: 'Pending', expiresAt: null });

    await screen.findByText('rfq.detail.tabs.overview');
    expect(screen.queryByText('rfq.detail.badge.validityEnded')).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="alert"]')).toBeNull();
    expect(screen.getByRole('button', { name: /rfq\.detail\.approve/ })).toBeEnabled();
  });

  it('an empty field on an undated request reads as "no deadline set", not as an empty box', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: null });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    expect(field).toHaveValue(null);
    expect(
      document.getElementById(field.getAttribute('aria-describedby') ?? ''),
    ).toHaveTextContent('no deadline is set');
  });

  it('an empty field on a dated request says which deadline staying empty keeps', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: futureIso(7) });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    expect(
      document.getElementById(field.getAttribute('aria-describedby') ?? ''),
    ).toHaveTextContent('keep the current deadline');
    // The header shows the same date as a promise still standing.
    expect(document.querySelector('header p')?.textContent ?? '').toContain('expires');
  });

  it('shows the resulting date before it is saved', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: LAPSED_AT });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    await user.type(field, '14');

    const help = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    // The kit's medium date in the admin language (#1776); the time is left out of the match.
    const expected = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(Date.now() + 14 * 86_400_000));
    expect(help).toHaveTextContent('saving sets the deadline to');
    expect(help?.textContent ?? '').toContain(expected);
  });

  // `specs/192-quote-request-draft-share/` FR-032 (owner decision of 2026-11-24,
  // server since b4e3b74fe): 0 days removes the deadline; it never ends validity now.
  it('says a zero-day revision removes the deadline, and sends the zero', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: futureIso(7) });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    await user.type(field, '0');

    const help = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(help).toHaveTextContent('0 days: saving removes the deadline');
    expect(field).not.toHaveAttribute('aria-invalid');

    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect((patchSpy.mock.calls[0] as [string, Record<string, unknown>])[1]).toMatchObject({ expiresInDays: 0 });
  });

  it('refuses more days than the contract allows (3650), and sends nothing', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: null });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    expect(field).toHaveAttribute('max', '3650');
    await user.type(field, '3651');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')).toHaveTextContent(
      'from 0 to 3650',
    );

    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));
    expect(patchSpy).not.toHaveBeenCalled();
  });

  it('refuses a deadline the contract would refuse, and sends nothing', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: LAPSED_AT });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    await user.type(field, '2.5');
    expect(field).toHaveAttribute('aria-invalid', 'true');

    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));
    expect(patchSpy).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // The loop
  // ---------------------------------------------------------------------------

  it('re-dates a lapsed request with the same call the API-level loop proves', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: LAPSED_AT });

    // The operator meets the lapse on the overview and takes the remedy the
    // banner offers, rather than having to know that "Modify" is where dates
    // live.
    const banner = await findLapsedBanner();
    await user.click(
      within(banner).getByRole('button', { name: /rfq\.detail\.validity\.lapsed\.setNewDeadline/ }),
    );

    const field = screen.getByLabelText(/rfq\.detail\.validity\.field/);
    await waitFor(() => expect(field).toHaveFocus());

    await user.type(field, '14');
    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    const [url, body, options] = patchSpy.mock.calls[0] as [
      string,
      Record<string, unknown>,
      { headers: Record<string, string> },
    ];

    // Byte-for-byte the request the contract test
    // `backend/test/contract/quote_requests/expiry-enforcement.test.ts`
    // ("lets the operator re-date a lapsed request, after which the customer
    // can accept") makes on the operator's behalf.
    expect(url).toBe(`/api/v1/admin/quote-requests/${RFQ_ID}`);
    expect(body).toMatchObject({
      items: [{ productId: PRODUCT_ID, quantity: 5, agreedUnitPrice: 9 }],
      expiresInDays: 14,
    });
    expect(options.headers['If-Match']).toBe('"7"');
  });

  it('leaves the deadline untouched when the operator saves a revision without typing one', async () => {
    const user = userEvent.setup();
    renderDetail({ status: 'Pending', expiresAt: futureIso(7) });

    await user.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    const body = (patchSpy.mock.calls[0] as [string, Record<string, unknown>])[1];
    expect(body).not.toHaveProperty('expiresInDays');
  });

  // ---------------------------------------------------------------------------
  // The state the operator cannot repair
  // ---------------------------------------------------------------------------

  it('does not offer a re-date on an approved request, because `modify` refuses one', async () => {
    renderDetail({ status: 'Approved', expiresAt: LAPSED_AT, awaitingCustomerRevisionAcceptance: false });

    const banner = await findLapsedBanner();
    expect(banner).toHaveTextContent('remedy: ask the customer to resubmit');
    expect(
      within(banner).queryByRole('button', {
        name: /rfq\.detail\.validity\.lapsed\.setNewDeadline/,
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /rfq\.detail\.convert\.placeOrder/ }),
    ).toBeDisabled();
  });

  it('stays quiet on a request that is closed for another reason', async () => {
    renderDetail({ status: 'Canceled', expiresAt: LAPSED_AT, awaitingCustomerRevisionAcceptance: false });

    await screen.findByText('rfq.detail.tabs.overview');
    expect(screen.queryByText('rfq.detail.badge.validityEnded')).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="alert"]')).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Issue #170 — the order action on an approved request
  // -------------------------------------------------------------------------

  it('prepares the customer\'s basket through the admin endpoint, after confirming', async () => {
    const VALID_UNTIL = new Date(Date.now() + 30 * 86_400_000).toISOString();
    postSpy.mockResolvedValue({
      data: { cartId: '00000000-0000-4000-8000-0000000000c1', customerAccountId: 'cust-1', itemCount: 1 },
    });
    renderDetail({ status: 'Approved', expiresAt: VALID_UNTIL, awaitingCustomerRevisionAcceptance: false });

    await userEvent.click(await screen.findByRole('button', { name: /rfq\.detail\.convert\.placeOrder/ }));

    const dialog = await answerConfirm(true);
    expect(dialog).toHaveTextContent('rfq.detail.convert.confirm');
    // Not the storefront's `convert-to-order`: that route is customer-only and
    // answers an administrator with 401, which signs the operator out.
    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith(
        `/api/v1/admin/quote-requests/${RFQ_ID}/prepare-customer-basket`,
        {},
      ),
    );
    expect(await screen.findByText('rfq.detail.convert.success')).toBeInTheDocument();
  });

  // `specs/205-quote-conversion-line-consolidation/` — fewer basket lines than quote lines means
  // matching lines were merged (the setting was on for the basket's channel); the operator is told.
  it('says matching quote lines were merged when the basket has fewer lines than the quote', async () => {
    const VALID_UNTIL = new Date(Date.now() + 30 * 86_400_000).toISOString();
    postSpy.mockResolvedValue({
      data: { cartId: '00000000-0000-4000-8000-0000000000c1', customerAccountId: 'cust-1', itemCount: 1 },
    });
    renderDetail({ status: 'Approved', expiresAt: VALID_UNTIL, awaitingCustomerRevisionAcceptance: false, lineCount: 2 });

    await userEvent.click(await screen.findByRole('button', { name: /rfq\.detail\.convert\.placeOrder/ }));
    await answerConfirm(true);

    expect(await screen.findByText('basket ready, matching lines merged; basket lines: 1')).toBeInTheDocument();
    expect(screen.queryByText('rfq.detail.convert.success')).not.toBeInTheDocument();
  });

  it('keeps the plain message when every quote line is its own basket line', async () => {
    const VALID_UNTIL = new Date(Date.now() + 30 * 86_400_000).toISOString();
    postSpy.mockResolvedValue({
      data: { cartId: '00000000-0000-4000-8000-0000000000c1', customerAccountId: 'cust-1', itemCount: 2 },
    });
    renderDetail({ status: 'Approved', expiresAt: VALID_UNTIL, awaitingCustomerRevisionAcceptance: false, lineCount: 2 });

    await userEvent.click(await screen.findByRole('button', { name: /rfq\.detail\.convert\.placeOrder/ }));
    await answerConfirm(true);

    expect(await screen.findByText('rfq.detail.convert.success')).toBeInTheDocument();
    expect(screen.queryByText(/matching lines merged/)).not.toBeInTheDocument();
  });

  it('says a refused basket in the server words: a head-office contact needs a branch contact first (199 fallback B)', async () => {
    const { ApiError } = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
    const VALID_UNTIL = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const message = 'The contact is not a member of this branch. Change the contact to a branch account first.';
    postSpy.mockImplementation((path: string) =>
      path.endsWith('/prepare-customer-basket')
        ? Promise.reject(
            new ApiError(409, {
              error: { code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', message, details: { code: 'head_office_contact_basket' } },
            } as never),
          )
        : Promise.resolve({ data: {} }),
    );
    renderDetail({ status: 'Approved', expiresAt: VALID_UNTIL, awaitingCustomerRevisionAcceptance: false });

    await userEvent.click(await screen.findByRole('button', { name: /rfq\.detail\.convert\.placeOrder/ }));
    await answerConfirm(true);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('rfq.detail.convert.success')).not.toBeInTheDocument();
    expect(screen.queryByText('head_office_contact_basket')).not.toBeInTheDocument();
  });

  it('sends nothing when the operator does not confirm', async () => {
    const VALID_UNTIL = new Date(Date.now() + 30 * 86_400_000).toISOString();
    renderDetail({ status: 'Approved', expiresAt: VALID_UNTIL, awaitingCustomerRevisionAcceptance: false });

    await userEvent.click(await screen.findByRole('button', { name: /rfq\.detail\.convert\.placeOrder/ }));
    await answerConfirm(false);

    // Only the basket endpoint: the reference-price probe is itself a POST
    // (`/price-books/resolve`, feature 160), and it is a read, not a send.
    expect(postSpy).not.toHaveBeenCalledWith(
      `/api/v1/admin/quote-requests/${RFQ_ID}/prepare-customer-basket`,
      expect.anything(),
    );
  });
});

describe('RfqDetail — the days of a quote not shared yet (specs/192-quote-request-draft-share/, US3)', () => {
  const unshared = (days: number | null): RfqOverrides => ({
    status: 'Created from admin',
    sharedWithCustomer: false,
    shareValidityDays: days,
    expiresAt: null,
  });

  async function openModify(): Promise<HTMLElement> {
    await userEvent.click(await screen.findByRole('tab', { name: /rfq\.detail\.tabs\.modify/ }));
    return screen.getByLabelText('valid for (days from sharing)');
  }

  function helpOf(field: HTMLElement): HTMLElement | null {
    return document.getElementById(field.getAttribute('aria-describedby') ?? '');
  }

  it('shows the days and that they count from sharing — and no date', async () => {
    renderDetail(unshared(30));

    const field = await openModify();
    expect(field).toHaveValue(30);
    expect(helpOf(field)).toHaveTextContent('valid for 30 days from sharing');
    const meta = document.querySelector('header p')?.textContent ?? '';
    expect(meta).toContain('not shared yet');
    expect(meta).toContain('valid 30 days from sharing');
    expect(meta).not.toContain('expires');
  });

  it('says no deadline for no days, and for zero', async () => {
    const user = userEvent.setup();
    renderDetail(unshared(null));

    const field = await openModify();
    expect(field).toHaveValue(null);
    expect(helpOf(field)).toHaveTextContent('no deadline after sharing');
    await user.type(field, '0');
    expect(helpOf(field)).toHaveTextContent('no deadline after sharing');
  });

  it('is not an unsaved change when it opens holding the quote\'s days', async () => {
    renderDetail(unshared(30));

    await openModify();
    // The tab's unsaved marker is absent and Save sends nothing about the days.
    expect(screen.getByRole('tab', { name: /rfq\.detail\.tabs\.modify/ })).not.toHaveAccessibleName(/unsaved/i);
    await userEvent.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));
    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect((patchSpy.mock.calls[0] as [string, Record<string, unknown>])[1]).not.toHaveProperty('expiresInDays');
  });

  it('sends the typed number', async () => {
    const user = userEvent.setup();
    renderDetail(unshared(30));

    const field = await openModify();
    await user.clear(field);
    await user.type(field, '45');
    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect((patchSpy.mock.calls[0] as [string, Record<string, unknown>])[1]).toMatchObject({ expiresInDays: 45 });
  });

  it('sends null once the operator empties the field — no deadline', async () => {
    const user = userEvent.setup();
    renderDetail(unshared(30));

    const field = await openModify();
    await user.clear(field);
    expect(helpOf(field)).toHaveTextContent('no deadline after sharing');
    await user.click(screen.getByRole('button', { name: 'rfq.detail.modify.saveRevision' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect((patchSpy.mock.calls[0] as [string, Record<string, unknown>])[1]).toMatchObject({ expiresInDays: null });
  });
});
