import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PriceBookSummary, SavedListView } from '@endora-commerce/contracts';
import { expectNoAxeViolations } from '../../helpers/axe';
import { BOOKS, CATALOG, IDS, PLATFORM_ADMIN, PRICING_READER, summaryOf } from '../../helpers/price-book-fixtures';

/**
 * The price-book list (feature 161, T050; US1 scenarios 1, 5 and 6; FR-001,
 * FR-005, FR-032, FR-034 with OQ-2 = B: the filters live in the URL).
 */

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() }));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  return { ...actual, apiClient: api };
});

const { mountScreen, currentParams, primaryActions, apiError } = await import('../../helpers/price-book-screen');

const B = '/api/v1/admin/price-books';

const NOWHERE: PriceBookSummary = {
  ...summaryOf(BOOKS.L3),
  id: '00000000-0000-4000-8000-000000161d09',
  name: 'Gold draft',
  status: 'draft',
  channelCount: 0,
  memberCount: 0,
  appliesNowhere: true,
  appliesToNoOne: true,
};

const ALL: PriceBookSummary[] = [summaryOf(BOOKS.base), summaryOf(BOOKS.L1), summaryOf(BOOKS.L2), summaryOf(BOOKS.L4), NOWHERE];

let books: PriceBookSummary[] = ALL;
let failList = false;
let views: SavedListView[] = [];

function listAnswer(): unknown {
  return {
    data: books,
    meta: { page: 1, pageSize: 20, totalCount: books.length, creatableAudienceKinds: ['everyone', 'customer_groups', 'organizations'] },
  };
}

function route(url: string): unknown {
  const [path] = url.split('?');
  if (path === B) {
    if (failList) throw new Error('unreachable');
    return listAnswer();
  }
  if (path === `${B}/list-views`) return { data: views };
  if (path === `${B}/targets/currencies`) return { data: { items: [{ code: 'EUR', exposedByChannels: ['b2b_eu'] }, { code: 'PLN', exposedByChannels: ['b2b_pl'] }] } };
  if (path === `${B}/targets/sales-channels`) return { data: { items: [CATALOG.channel] } };
  if (path === `${B}/targets/customer-groups`) return { data: { items: CATALOG.customerGroups } };
  if (path === `${B}/targets/organizations`) {
    const params = new URLSearchParams(url.split('?')[1] ?? '');
    const ids = params.get('ids')?.split(',') ?? null;
    const search = (params.get('search') ?? '').toLowerCase();
    const items = CATALOG.organizations.filter((o) => (ids ? ids.includes(o.id) : o.name.toLowerCase().includes(search)));
    return { data: { items } };
  }
  throw new Error(`unexpected GET ${url}`);
}

/** The list requests made, as query parameters. */
const listRequests = (): URLSearchParams[] =>
  api.get.mock.calls
    .map(([url]) => url as string)
    .filter((url) => url.split('?')[0] === B)
    .map((url) => new URLSearchParams(url.split('?')[1] ?? ''));

beforeEach(() => {
  books = ALL;
  failList = false;
  views = [];
  for (const fn of Object.values(api)) fn.mockReset();
  api.get.mockImplementation(async (url: string) => {
    if (failList && url.split('?')[0] === B) {
      throw await apiError(500, 'INTERNAL', 'boom');
    }
    return route(url);
  });
});

const table = async (): Promise<HTMLElement> => screen.findByRole('table');
const rowOf = async (name: RegExp | string): Promise<HTMLElement> =>
  (await within(await table()).findByRole('link', { name })).closest('tr')!;

describe('price-book list — columns and base books', () => {
  it('lists every book with its type, status, currency, channels, audience, priority, rows and flags', async () => {
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    const acme = await rowOf('Acme screws');
    expect(within(acme).getByText('Regular prices')).toBeInTheDocument();
    expect(within(acme).getByText('Active')).toBeInTheDocument();
    expect(within(acme).getByText('PLN')).toBeInTheDocument();
    expect(within(acme).getByText('Organizations · 1')).toBeInTheDocument();
    expect(within(acme).getByRole('link', { name: 'Acme screws' })).toHaveAttribute('href', `/price-lists/${IDS.books.L2}`);
    const draft = await rowOf('Gold draft');
    expect(within(draft).getByText('Applies nowhere')).toBeInTheDocument();
    expect(within(draft).getByText('Applies to no one')).toBeInTheDocument();
    expect(within(draft).getByText('Draft')).toBeInTheDocument();
    const headers = within(await table()).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(expect.arrayContaining(['Name', 'Type', 'Status', 'Currency', 'Channels', 'Audience', 'Priority', 'Price rows']));
  });

  it('marks the base book once per currency and offers it no delete', async () => {
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    const base = await rowOf('Base prices PLN');
    expect(within(base).getByText('Base prices — PLN')).toBeInTheDocument();
    expect(within(base).queryByRole('button', { name: /Actions for/ })).toBeNull();
    const acme = await rowOf('Acme screws');
    await userEvent.setup().click(within(acme).getByRole('button', { name: 'Actions for Acme screws' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('asks before deleting, naming the book and its row count, then removes it', async () => {
    const user = userEvent.setup();
    api.delete.mockResolvedValue(undefined);
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    await user.click(within(await rowOf('Acme screws')).getByRole('button', { name: 'Actions for Acme screws' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete price book?' });
    expect(dialog).toHaveTextContent('“Acme screws” and its 2 price rows will be deleted.');
    books = ALL.filter((b) => b.id !== IDS.books.L2);
    await user.click(within(dialog).getByRole('button', { name: 'Delete price book' }));
    expect(api.delete).toHaveBeenCalledWith(`${B}/${IDS.books.L2}`);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Acme screws' })).toBeNull());
  });

  it('offers a reader neither the create action nor a delete', async () => {
    mountScreen({ path: '/price-lists', session: PRICING_READER });
    await rowOf('Acme screws');
    expect(screen.queryByRole('link', { name: 'New price book' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
  });

  it('offers nothing to change on a book the caller may not write', async () => {
    books = ALL.map((b) => ({ ...b, writable: b.id === IDS.books.L2 }));
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    expect(within(await rowOf('Acme screws')).getByRole('button', { name: 'Actions for Acme screws' })).toBeInTheDocument();
    expect(within(await rowOf('Acme contract')).queryByRole('button', { name: /Actions for/ })).toBeNull();
  });
});

describe('price-book list — filters in the URL', () => {
  it('reads the filters from the address, asks the API with them and labels the member', async () => {
    mountScreen({
      path: `/price-lists?currency=PLN&audienceKind=organizations&memberId=${IDS.orgs.Acme}`,
      session: PLATFORM_ADMIN,
    });
    await table();
    const asked = listRequests().at(-1)!;
    expect(asked.get('currency')).toBe('PLN');
    expect(asked.get('audienceKind')).toBe('organizations');
    expect(asked.get('memberId')).toBe(IDS.orgs.Acme);
    // G12: the member chip is the organization's name, not its id.
    expect(await screen.findByText('Acme B2B (demo)')).toBeInTheDocument();
  });

  it('writes a changed filter to the address and asks again', async () => {
    const user = userEvent.setup();
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    await table();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'sale');
    await waitFor(() => expect(currentParams().get('type')).toBe('sale'));
    await waitFor(() => expect(listRequests().at(-1)!.getAll('type')).toEqual(['sale']));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'draft');
    await waitFor(() => expect(currentParams().get('status')).toBe('draft'));
    await user.click(screen.getByRole('button', { name: 'More filters' }));
    await user.selectOptions(screen.getByLabelText('Audience'), 'customer_groups');
    await user.selectOptions(await screen.findByLabelText('Member'), IDS.group.VIP);
    await waitFor(() => expect(currentParams().get('memberId')).toBe(IDS.group.VIP));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Currency' }), 'EUR');
    await user.selectOptions(screen.getByLabelText('Sales channel'), IDS.channel);
    await waitFor(() => expect(currentParams().get('channelId')).toBe(IDS.channel));
    expect(listRequests().at(-1)!.get('currency')).toBe('EUR');
  });

  it('keeps search and three filters in view and folds the rest behind More filters (Hick, #1440)', async () => {
    const user = userEvent.setup();
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    await table();
    const toolbar = screen.getByRole('search', { name: 'Filter price books' });
    expect(within(toolbar).getByRole('searchbox', { name: 'Search by name' })).toBeInTheDocument();
    for (const name of ['Type', 'Status', 'Currency']) {
      expect(within(toolbar).getByRole('combobox', { name })).toBeInTheDocument();
    }
    // A primary filter has no visible label, so its "no filter" choice names what it filters.
    expect(within(toolbar).getByRole('combobox', { name: 'Type' })).toHaveDisplayValue('All types');
    expect(within(toolbar).getByRole('combobox', { name: 'Status' })).toHaveDisplayValue('All statuses');
    expect(within(toolbar).getByRole('combobox', { name: 'Currency' })).toHaveDisplayValue('All currencies');
    expect(within(toolbar).queryByLabelText('Sales channel')).toBeNull();
    expect(within(toolbar).queryByLabelText('Audience')).toBeNull();
    const more = within(toolbar).getByRole('button', { name: 'More filters' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(more).toHaveAttribute('aria-expanded', 'true');
    expect(within(toolbar).getByLabelText('Sales channel')).toBeInTheDocument();
    expect(within(toolbar).getByLabelText('Audience')).toBeInTheDocument();
    // No filter is in use, so there is nothing to clear.
    expect(within(toolbar).queryByRole('button', { name: 'Clear all filters' })).toBeNull();
  });

  it('opens the folded filters when the address uses one, and counts them once folded', async () => {
    const user = userEvent.setup();
    mountScreen({
      path: `/price-lists?channelId=${IDS.channel}&audienceKind=customer_groups&memberId=${IDS.group.VIP}`,
      session: PLATFORM_ADMIN,
    });
    await table();
    // A shared link shows what narrows it.
    expect(await screen.findByLabelText('Sales channel')).toHaveValue(IDS.channel);
    await user.click(screen.getByRole('button', { name: 'Fewer filters' }));
    expect(screen.getByRole('button', { name: 'More filters (3)' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByLabelText('Sales channel')).toBeNull();
  });

  it('does not count the primary filters or the search as folded', async () => {
    mountScreen({ path: '/price-lists?type=sale&status=draft&currency=EUR&search=acme', session: PLATFORM_ADMIN });
    await table();
    expect(screen.getByRole('button', { name: 'More filters' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('searches by name from the address and clears every filter at once', async () => {
    const user = userEvent.setup();
    mountScreen({ path: '/price-lists?status=active', session: PLATFORM_ADMIN });
    await table();
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'acme');
    await waitFor(() => expect(currentParams().get('search')).toBe('acme'));
    await waitFor(() => expect(listRequests().at(-1)!.get('search')).toBe('acme'));
    await user.click(screen.getByRole('button', { name: 'Clear all filters' }));
    await waitFor(() => expect([...currentParams().keys()]).toEqual([]));
    // The button goes with the filters; focus moves to the search box (WCAG 2.4.3).
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search by name' }));
  });

  it('searches members through the scope-filtered targets', async () => {
    const user = userEvent.setup();
    mountScreen({ path: '/price-lists?audienceKind=organizations', session: PLATFORM_ADMIN });
    await table();
    await user.type(await screen.findByRole('combobox', { name: 'Member' }), 'Beta');
    await waitFor(() =>
      expect(api.get.mock.calls.some(([url]) => (url as string).startsWith(`${B}/targets/organizations?search=Beta`))).toBe(true),
    );
    await user.click(await screen.findByRole('option', { name: /Beta/ }));
    await waitFor(() => expect(currentParams().get('memberId')).toBe(IDS.orgs.Beta));
    expect(api.get.mock.calls.some(([url]) => (url as string).startsWith(`${B}/targets/organizations?search=Beta`))).toBe(true);
  });
});

/**
 * Issue #408 — the kit's saved views (feature 147). The page owns only the
 * mapping: *Save view* stores the address's filters; choosing a view replaces
 * every filter. The control itself is `admin/test/components/SavedViewsControl*.test.tsx`.
 */
describe('price-book list — saved views (#408)', () => {
  const VIEW: SavedListView = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Acme drafts',
    shared: true,
    ownerAdminUserId: '00000000-0000-4000-8000-0000000000b1',
    ownedByCaller: false,
    canModify: false,
    filters: { search: 'acme', status: 'draft', audienceKind: 'organizations', memberId: IDS.orgs.Acme },
    sort: null,
    visibleColumns: null,
  };
  const savedViews = async (): Promise<HTMLSelectElement> => {
    const select = (await screen.findByRole('combobox', { name: 'Saved views' })) as HTMLSelectElement;
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(1 + views.length));
    return select;
  };

  it('saves the filters in the address, and not the page or a value the list does not take', async () => {
    const user = userEvent.setup();
    api.post.mockResolvedValue({ data: { ...VIEW, name: 'PLN sales' } });
    mountScreen({ path: `/price-lists?type=sale&currency=PLN&status=gone&channelId=${IDS.channel}&page=2`, session: PLATFORM_ADMIN });
    await table();
    await user.click(screen.getByRole('button', { name: 'Save view' }));
    const dialog = await screen.findByRole('dialog', { name: 'Save view' });
    await user.type(within(dialog).getByLabelText('Name'), 'PLN sales{Enter}');
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const [path, body] = api.post.mock.calls[0] as [string, { name: string; filters: unknown }];
    expect(path).toBe(`${B}/list-views`);
    expect(body.name).toBe('PLN sales');
    expect(body.filters).toEqual({ type: 'sale', currency: 'PLN', channelId: IDS.channel });
  });

  it('lets the address decide until a view is chosen: a saved view changes nothing on its own', async () => {
    views = [VIEW];
    mountScreen({ path: '/price-lists?type=sale', session: PLATFORM_ADMIN });
    expect((await savedViews()).value).toBe('');
    expect([...currentParams().entries()]).toEqual([['type', 'sale']]);
    expect(listRequests().every((asked) => asked.get('type') === 'sale' && asked.get('status') === null)).toBe(true);
  });

  it('applies a view: every filter replaced, the search box and the page with them', async () => {
    const user = userEvent.setup();
    views = [VIEW];
    mountScreen({ path: '/price-lists?type=sale&search=gold&page=3', session: PLATFORM_ADMIN });
    await user.selectOptions(await savedViews(), VIEW.id);
    await waitFor(() => expect(Object.fromEntries(currentParams())).toEqual(VIEW.filters));
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('acme');
    await waitFor(() => expect(listRequests().at(-1)!.get('memberId')).toBe(IDS.orgs.Acme));
    expect(listRequests().at(-1)!.get('page')).toBe('1');
  });

  it('applies a view over a search still being typed, which does not come back', async () => {
    const user = userEvent.setup();
    views = [{ ...VIEW, filters: { type: 'sale' } }];
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    const select = await savedViews();
    await user.type(screen.getByRole('searchbox', { name: 'Search by name' }), 'gold');
    await user.selectOptions(select, VIEW.id);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(Object.fromEntries(currentParams())).toEqual({ type: 'sale' });
    expect(screen.getByRole('searchbox', { name: 'Search by name' })).toHaveValue('');
  });

  it('drops what the list no longer takes from an applied view', async () => {
    const user = userEvent.setup();
    views = [
      {
        ...VIEW,
        filters: { type: 'regular', status: 'gone', currency: 'zł', channelId: 'b2b_pl', memberId: IDS.orgs.Acme, colour: 'red', page: '4', search: 7 },
      },
    ];
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    await user.selectOptions(await savedViews(), VIEW.id);
    await waitFor(() => expect(Object.fromEntries(currentParams())).toEqual({ type: 'regular' }));
  });

  it('says that the views could not be loaded and still lists the books', async () => {
    api.get.mockImplementation(async (url: string) => {
      if (url === `${B}/list-views`) throw await apiError(500, 'INTERNAL', 'The views are away.');
      return route(url);
    });
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    await rowOf('Acme screws');
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('is there for a reader too, who may keep views of their own', async () => {
    mountScreen({ path: '/price-lists', session: PRICING_READER });
    await savedViews();
    expect(screen.getByRole('button', { name: 'Save view' })).toBeInTheDocument();
  });
});

describe('price-book list — states', () => {
  it('shows a loading state with a polite status while the list is on its way', async () => {
    api.get.mockImplementation(async (url: string) => (url.split('?')[0] === B ? new Promise(() => undefined) : route(url)));
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    // The kit ListPage (#1749): the skeleton in a busy results region, loading said in the count's live region.
    const skeleton = await screen.findByTestId('list-page-skeleton');
    expect(skeleton.closest('[aria-busy="true"]')).not.toBeNull();
    expect(screen.getAllByRole('status').some((region) => region.textContent === 'Loading…')).toBe(true);
  });

  it('shows the empty state with one action to create the first book', async () => {
    books = [];
    const { container } = mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    expect(await screen.findByText('No price books yet')).toBeInTheDocument();
    const create = screen.getAllByRole('link', { name: 'New price book' });
    expect(create[0]).toHaveAttribute('href', '/price-lists/new');
    expect(primaryActions(container)).toHaveLength(1);
  });

  it('says when the filters match nothing, and offers to clear them', async () => {
    books = [];
    mountScreen({ path: '/price-lists?currency=EUR', session: PLATFORM_ADMIN });
    expect(await screen.findByText('No price book matches these filters')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear all filters' })).toBeInTheDocument();
    // Clearing from the empty state puts focus on the search box, not <body> (WCAG 2.4.3).
    const block = document.querySelector<HTMLElement>('[data-empty-state="no-results"]')!;
    await userEvent.click(within(block).getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Search by name')));
    await waitFor(() => expect([...currentParams().keys()]).toEqual([]));
  });

  it('has no axe violations with the folded filters open', async () => {
    const { container } = mountScreen({ path: '/price-lists?audienceKind=organizations', session: PLATFORM_ADMIN });
    await rowOf('Acme screws');
    await screen.findByRole('combobox', { name: 'Member' });
    await expectNoAxeViolations(container);
  });

  it('says the list could not be loaded and tries again on request', async () => {
    failList = true;
    const user = userEvent.setup();
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    expect(await screen.findByText('The price books could not be loaded.')).toBeInTheDocument();
    failList = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await rowOf('Acme screws');
  });

  it('has one primary action and no axe violations', async () => {
    const { container } = mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN });
    await rowOf('Acme screws');
    expect(primaryActions(container).map((e) => e.textContent)).toEqual(['New price book']);
    await expectNoAxeViolations(container);
  });

  it('speaks Polish', async () => {
    mountScreen({ path: '/price-lists', session: PLATFORM_ADMIN, language: 'pl' });
    expect(await screen.findByRole('heading', { name: 'Cenniki' })).toBeInTheDocument();
    const base = (await within(await table()).findByRole('link', { name: 'Base prices PLN' })).closest('tr')!;
    expect(within(base).getByText('Ceny bazowe — PLN')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Nowy cennik' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Typ' })).toHaveDisplayValue('Wszystkie typy');
    expect(screen.getByRole('combobox', { name: 'Stan' })).toHaveDisplayValue('Wszystkie stany');
    expect(screen.getByRole('combobox', { name: 'Waluta' })).toHaveDisplayValue('Wszystkie waluty');
  });
});
