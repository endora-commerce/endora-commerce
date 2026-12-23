import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, type InitialEntry } from 'react-router-dom';
import type { Bundle } from '@endora-commerce/admin-kit/i18n';
import en from '../../../../packages/modules/filter_landing_pages/i18n/en.json' with { type: 'json' };
import pl from '../../../../packages/modules/filter_landing_pages/i18n/pl.json' with { type: 'json' };
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, withSession } from '../../helpers/render-with-session';
import { setMobileViewport } from '../../setup';
import { DRILLS, PAGE_1, PAGE_2, PAGE_3, RETAIL, WHOLESALE, listItem, version } from './fixtures';

/**
 * `specs/218-filter-landing-pages/` T030 (US5, FR-040, FR-041; `contracts/admin-api.md` §2, §5) —
 * the landing page list at `/filter-landing-pages`: the kit's list page over
 * `GET /filter-landing-pages` with its filters (channel, category, state, active, a language with no
 * version, the search), one row per page with its category and filters by name, its channel, its
 * address per language and its state with the reasons it is not served. A read-only operator sees
 * the list without any write control. With the empty bundle every string renders as its
 * `filter_landing_pages.<key>` placeholder; the Polish case renders the module's own bundle.
 */

const MODULE = 'filter_landing_pages';
const k = (key: string): string => `${MODULE}.${key}`;

const ROWS = [
  listItem(),
  listItem({
    id: PAGE_2,
    code: 'drills-makita',
    filters: [{ attributeKey: 'brand', values: ['makita', 'festool'] }],
    state: 'needs_attention',
    stateReasons: ['value_missing'],
    languages: [version({ slug: 'makita', heading: 'Wiertarki Makita', path: null, servable: false })],
  }),
  listItem({ id: PAGE_3, code: 'saws-cordless', salesChannelId: WHOLESALE, isActive: false, state: 'inactive', stateReasons: ['inactive'], filters: [{ attributeKey: 'cordless', values: ['true'] }], languages: [] }),
];

const state = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; url: string }>,
  rows: [] as unknown[],
  failReads: false,
  holdReads: null as Promise<void> | null,
}));

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
  const fixtures = await import('./fixtures');
  return {
    ...actual,
    apiClient: {
      get: async (url: string) => {
        state.calls.push({ method: 'GET', url });
        if (/sales-channels\?|catalog\/categories|filterable-attributes/.test(url)) {
          if (state.holdReads !== null) await state.holdReads;
          if (state.failReads) throw new Error('no answer');
        }
        if (url.startsWith('/api/v1/admin/filter-landing-pages/filterable-attributes')) return { data: fixtures.ATTRIBUTES };
        if (url.startsWith('/api/v1/admin/filter-landing-pages')) return { data: state.rows, pagination: { cursor: null, hasMore: false, limit: 50 } };
        if (url.startsWith('/api/v1/admin/sales-channels/')) {
          const code = decodeURIComponent(url.split('/').pop()!.split('?')[0]!);
          const channel = fixtures.CHANNELS.find((c) => c.code === code)!;
          return { ...channel, languages: fixtures.CHANNEL_LANGUAGES[code] };
        }
        if (url.startsWith('/api/v1/admin/sales-channels')) return { items: fixtures.CHANNELS, page: 1, pageSize: 200, total: 2 };
        if (url.startsWith('/api/v1/admin/catalog/categories')) return { data: fixtures.CATEGORIES };
        return { data: null };
      },
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { FilterLandingPagesList } = await import('../../../../packages/modules/filter_landing_pages/src/admin/pages/FilterLandingPagesList');

const WRITE = ['filter_landing_pages:read', 'filter_landing_pages:write', 'catalog:read', 'sales_channels:read'];
const READ = ['filter_landing_pages:read', 'catalog:read', 'sales_channels:read'];

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function render(options: { permissions?: readonly string[]; entry?: InitialEntry; bundle?: Bundle; language?: 'en' | 'pl' } = {}) {
  return renderWithI18n(
    withSession(
      <MemoryRouter initialEntries={[options.entry ?? '/filter-landing-pages']}>
        <FilterLandingPagesList />
        <LocationProbe />
      </MemoryRouter>,
      { session: adminSession({ permissions: options.permissions ?? WRITE }) },
    ),
    options.bundle ?? {},
    { language: options.language ?? 'en' },
  );
}

const listGets = (): string[] =>
  state.calls.filter((c) => c.url.startsWith('/api/v1/admin/filter-landing-pages?')).map((c) => c.url);
const lastListQuery = (): URLSearchParams => new URLSearchParams(listGets().at(-1)?.split('?')[1] ?? '');
const rowOf = (text: string): HTMLElement => screen.getByText(text).closest('tr') as HTMLElement;

describe('FilterLandingPagesList (218 T030)', () => {
  beforeEach(() => {
    setMobileViewport(false);
    state.calls.length = 0;
    state.rows = ROWS;
    state.failReads = false;
    state.holdReads = null;
  });
  afterEach(() => cleanup());

  it('keeps a name that is loading, one that could not be read and one that is missing apart', async () => {
    const bundle = { [MODULE]: en as Record<string, string>, core: {} };
    let release: () => void = () => undefined;
    state.holdReads = new Promise((done) => {
      release = done;
    });
    state.failReads = true;
    render({ bundle });
    await screen.findByText('drills-makita');
    const row = (): HTMLElement => rowOf('drills-makita');
    expect(row().textContent).not.toMatch(/Unknown channel|not found|could not be read|makita, festool/);
    release();
    await waitFor(() => expect(row().textContent).toContain('brand: makita, festool (name could not be read)'));
    expect(row().textContent).toContain(`${RETAIL} (name could not be read)`);
    expect(row().textContent).toContain(`${DRILLS} (name could not be read)`);
    expect(row().textContent).not.toMatch(/Unknown channel|Category not found/);
  });

  it('lists each page with its category and filters by name, its channel, its addresses and its state', async () => {
    render();
    await screen.findByText('drills-bosch');
    const first = rowOf('drills-bosch');
    // The editor is handed the list as the operator left it, to come back to.
    expect(within(first).getByRole('link', { name: 'drills-bosch' }).getAttribute('href')).toBe(`/filter-landing-pages/${PAGE_1}?returnTo=%2Ffilter-landing-pages`);
    await waitFor(() => expect(within(first).getByText('Drills')).toBeInTheDocument());
    await waitFor(() => expect(within(first).getByText(/Brand: Bosch/)).toBeInTheDocument());
    await waitFor(() => expect(within(first).getByText('Retail shop')).toBeInTheDocument());
    expect(within(first).getByText('/c/wiertarki/bosch')).toBeInTheDocument();
    expect(within(first).getByText('/en/c/drills/bosch')).toBeInTheDocument();
    expect(within(first).getByText(k('state.ok'))).toBeInTheDocument();
  });

  it('says why a page is not served, and names a stored value that is no longer an option as itself', async () => {
    render();
    await screen.findByText('drills-makita');
    const attention = rowOf('drills-makita');
    expect(within(attention).getByText(k('state.needs_attention'))).toBeInTheDocument();
    expect(within(attention).getByText(k('stateReason.value_missing'))).toBeInTheDocument();
    await waitFor(() => expect(within(attention).getByText(/Brand: Makita, festool/)).toBeInTheDocument());
    // No address while the version is not served.
    expect(within(attention).getByText(k('list.notServed'))).toBeInTheDocument();
    const inactive = rowOf('saws-cordless');
    expect(within(inactive).getByText(k('state.inactive'))).toBeInTheDocument();
    expect(within(inactive).getByText(k('list.noVersion'))).toBeInTheDocument();
  });

  it('filters by channel, state, active and a language with no version, keeping them in the address', async () => {
    render();
    await screen.findByText('drills-bosch');
    fireEvent.change(screen.getByLabelText(k('list.filter.channel')), { target: { value: RETAIL } });
    await waitFor(() => expect(lastListQuery().get('salesChannelId')).toBe(RETAIL));
    fireEvent.change(screen.getByLabelText(k('list.filter.state')), { target: { value: 'needs_attention' } });
    await waitFor(() => expect(lastListQuery().get('state')).toBe('needs_attention'));
    fireEvent.click(screen.getByRole('button', { name: /common\.listToolbar\.moreFilters/ }));
    fireEvent.change(await screen.findByLabelText(k('list.filter.active')), { target: { value: 'false' } });
    await waitFor(() => expect(lastListQuery().get('isActive')).toBe('false'));
    const missing = screen.getByLabelText(k('list.filter.languageMissing'));
    await waitFor(() => expect(missing.querySelector('option[value="en-US"]')).not.toBeNull());
    fireEvent.change(missing, { target: { value: 'en-US' } });
    await waitFor(() => expect(lastListQuery().get('languageMissing')).toBe('en-US'));
    expect(screen.getByTestId('location').textContent).toContain('languageMissing=en-US');
    expect(screen.getByTestId('location').textContent).toContain(`salesChannelId=${RETAIL}`);
  });

  it('reads the category and the search from its address, and sends the search once typing pauses', async () => {
    render({ entry: `/filter-landing-pages?categoryId=${DRILLS}&q=bosch` });
    await screen.findByText('drills-bosch');
    expect(lastListQuery().get('categoryId')).toBe(DRILLS);
    expect(lastListQuery().get('q')).toBe('bosch');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'makita' } });
    await waitFor(() => expect(lastListQuery().get('q')).toBe('makita'), { timeout: 2000 });
  });

  it('offers New to a writer and nothing that writes to a reader', async () => {
    render();
    await screen.findByText('drills-bosch');
    expect(screen.getByRole('link', { name: k('list.new') }).getAttribute('href')).toBe('/filter-landing-pages/new?returnTo=%2Ffilter-landing-pages');
    cleanup();
    render({ permissions: READ });
    await screen.findByText('drills-bosch');
    expect(screen.queryByRole('link', { name: k('list.new') })).toBeNull();
    // A reader still opens a page — read-only there.
    expect(screen.getByRole('link', { name: 'drills-bosch' })).toBeInTheDocument();
  });

  it('shows the empty state with one action when there is no landing page, and none to a reader', async () => {
    state.rows = [];
    render();
    expect(await screen.findByText(k('list.empty.title'))).toBeInTheDocument();
    expect(screen.getByText(k('list.empty.body'))).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: k('list.new') }).length).toBeGreaterThanOrEqual(1);
    cleanup();
    render({ permissions: READ });
    expect(await screen.findByText(k('list.empty.title'))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: k('list.new') })).toBeNull();
  });

  it('says that nothing matches the filters, with a way to clear them', async () => {
    state.rows = [];
    render({ entry: '/filter-landing-pages?state=needs_attention' });
    expect(await screen.findByText(k('list.empty.filtered'))).toBeInTheDocument();
    expect(screen.queryByText(k('list.empty.title'))).toBeNull();
  });

  it('says what the editor saved', async () => {
    render({ entry: { pathname: '/filter-landing-pages', state: { filterLandingPageNotice: { kind: 'saved', code: 'drills-bosch' } } } });
    await waitFor(() => expect(screen.getByText(k('list.saved'))).toBeInTheDocument());
  });

  it('shows the heading a search matches, and a search box with a visible prompt (T038 S11)', async () => {
    render();
    await screen.findByText('drills-bosch');
    // The heading in the operator's language where the page has one, under the code.
    expect(within(rowOf('drills-bosch')).getByText('Bosch drills')).toBeInTheDocument();
    expect(screen.getByRole('searchbox').getAttribute('placeholder')).toBe(k('list.search.placeholder'));
  });

  it('names the channel of each page on a phone, where the channel column is hidden (T038 S11)', async () => {
    setMobileViewport(true);
    render();
    await screen.findByText('saws-cordless');
    const card = screen.getByText('saws-cordless').closest('.b2b-responsive-card') as HTMLElement;
    await waitFor(() => expect(within(card).getByText('Wholesale')).toBeInTheDocument());
  });

  it('is entirely Polish for a Polish operator', async () => {
    render({ bundle: { [MODULE]: pl as Record<string, string>, core: {} }, language: 'pl' });
    await screen.findByText('drills-bosch');
    await waitFor(() => expect(screen.getAllByText('Wiertarki').length).toBeGreaterThan(0));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe((pl as Record<string, string>)['pages.list.title']);
    expect(document.body.textContent).not.toContain(`${MODULE}.`);
    expect(Object.keys(pl).sort()).toEqual(Object.keys(en).sort());
  });
});

