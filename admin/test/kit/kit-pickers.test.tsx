import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, type ReactElement, type ReactNode } from 'react';
import { AppLanguageContext, TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { renderWithI18n } from '../helpers/render-with-i18n';
import { shippedCoreBundle } from '../helpers/core-bundle';
import { adminSession } from '../helpers/render-with-session';

/**
 * The three data-fetching pickers build their **own** requests (feature 091, P2).
 *
 * Before P2 each of them imported another module's admin API client —
 * `salesChannelsClient`, `cmsClient`, `organizationsPickerClient` — which is
 * why `backend/scripts/ledgers/cross-module-imports/host.ts` carried seven keys
 * for four files and why `admin-kit-surface.md` R6 refused to publish them: a
 * kit component that imports module code puts module knowledge in the kit.
 *
 * The exit P2 takes is the one batches three and five took for a module screen:
 * the caller rebuilds the request from the published `apiClient` and the
 * owner's **contract** types. So these tests assert the request, not a client
 * call — there is no client left to spy on, and the URL is now the whole of
 * what the picker knows about the module whose data it shows.
 *
 * The mock is keyed on `@endora-commerce/admin-kit/lib`, the barrel the moved
 * components import `apiClient` from. That is deliberate and is the seam every
 * packaged screen's test already uses (`admin/test/modules/carts/CartsList.test.tsx`
 * says so in its own comment): `vi.mock` keys on a resolved module id, and a
 * component importing `../../lib/api-client.js` from inside the package would
 * resolve to a module this mock does not name.
 */

const getSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>(
    '@endora-commerce/admin-kit/lib',
  );
  return {
    ...actual,
    apiClient: {
      get: (...args: unknown[]) => getSpy(...args),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { CmsBlockPicker, CmsPagePicker, ProductPicker, SalesChannelPicker } = await import(
  '@endora-commerce/admin-kit/components'
);
const { AuthProvider } = await import('@endora-commerce/admin-kit/lib');

/**
 * `<Combobox>` calls `useTranslation`, so every picker needs the translation
 * provider, which also carries the admin language `SalesChannelPicker` names
 * channels in (#2597). The app-language context is set beside it, as `App.tsx`
 * sets both.
 */
function withLanguage(ui: ReactElement, language: 'en' | 'pl' = 'en'): ReactElement {
  const node = ((): ReactNode => ui)();
  return (
    <AppLanguageContext.Provider value={{ language, setLanguage: (): void => {} }}>
      <>{node}</>
    </AppLanguageContext.Provider>
  );
}

/**
 * A German admin (#2597): the admin language is any enabled language, so the
 * translation context and the app-language context both say `de`. The copy is
 * the shipped English `core` bundle, standing in as the fallback a German
 * admin reads for a key no German bundle carries.
 */
function renderInGerman(ui: ReactElement): ReturnType<typeof render> {
  const bundle = shippedCoreBundle('en');
  return render(
    <TranslationProvider language="de" initialBundle={bundle} initialFallbackBundle={bundle}>
      <AppLanguageContext.Provider value={{ language: 'de', setLanguage: (): void => {} }}>
        {ui}
      </AppLanguageContext.Provider>
    </TranslationProvider>,
  );
}

beforeEach(() => {
  getSpy.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('SalesChannelPicker', () => {
  it('asks the sales-channels list endpoint itself, with the picker page size', async () => {
    getSpy.mockResolvedValue({
      items: [
        {
          id: 'ch-1',
          code: 'web',
          name: { 'en-US': 'Web store', 'pl-PL': 'Sklep' },
          active: true,
        },
      ],
      page: 1,
      pageSize: 200,
      total: 1,
    });

    const user = userEvent.setup();
    renderWithI18n(withLanguage(<SalesChannelPicker value={null} onChange={vi.fn()} />));

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/sales-channels?pageSize=200&activeOnly=false');
    });

    await user.click(screen.getByRole('combobox'));
    await waitFor(() => {
      expect(screen.getByText('Web store')).toBeDefined();
    });
  });

  it('labels the channels in the admin language (#562)', async () => {
    // Channel names are keyed by locale (`pl-PL`), the admin language by its
    // short code (`pl`); indexing one by the other matched nothing, so a Polish
    // admin saw every channel under its English name.
    getSpy.mockResolvedValue({
      items: [
        { id: 'ch-1', code: 'web', name: { 'en-US': 'Web store', 'pl-PL': 'Sklep' }, active: true },
        { id: 'ch-2', code: 'b2b', name: { 'en-US': 'Wholesale' }, active: true },
      ],
      page: 1,
      pageSize: 200,
      total: 2,
    });

    // The admin language is the translation context's, as `App.tsx` wires it:
    // both contexts carry the same language.
    renderWithI18n(withLanguage(<SalesChannelPicker value={null} onChange={vi.fn()} />, 'pl'), {}, { language: 'pl' });
    await userEvent.setup().click(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Sklepweb', 'Wholesaleb2b']);
  });

  it('labels the channels for an admin language other than English or Polish (#2597)', async () => {
    // A German admin used to be read as an English one, so `de-DE` was never
    // tried. A channel with no German name shows English first, then any name.
    getSpy.mockResolvedValue({
      items: [
        { id: 'ch-1', code: 'web', name: { 'en-US': 'Web store', 'de-DE': 'Webshop' }, active: true },
        { id: 'ch-2', code: 'pl', name: { 'pl-PL': 'Sklep' }, active: true },
        { id: 'ch-3', code: 'b2b', name: { 'pl-PL': 'Hurt', 'en-US': 'Wholesale' }, active: true },
      ],
      page: 1,
      pageSize: 200,
      total: 3,
    });

    renderInGerman(<SalesChannelPicker value={null} onChange={vi.fn()} />);
    await userEvent.setup().click(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Webshopweb', 'Skleppl', 'Wholesaleb2b']);
  });

  it('speaks Polish to a Polish admin, and an inactive channel says so', async () => {
    getSpy.mockResolvedValue({
      items: [{ id: 'ch-3', code: 'old', name: { 'pl-PL': 'Stary sklep' }, active: false }],
      page: 1,
      pageSize: 200,
      total: 1,
    });
    renderWithI18n(
      withLanguage(<SalesChannelPicker value={null} onChange={vi.fn()} />, 'pl'),
      shippedCoreBundle('pl'),
      { language: 'pl' },
    );

    const input = screen.getByRole('combobox', { name: 'Wybierz kanał sprzedaży' });
    expect(input.getAttribute('placeholder')).toBe('Wybierz kanał sprzedaży…');
    await userEvent.setup().click(input);
    const [option] = await screen.findAllByRole('option');
    expect(option!.textContent).toBe('Stary sklepold · nieaktywny');
  });

  it('shows a failed load even when the caller passes an empty message', async () => {
    getSpy.mockRejectedValue(new TypeError('Failed to fetch'));
    renderWithI18n(
      withLanguage(
        <SalesChannelPicker value={null} onChange={vi.fn()} emptyMessage="Create a channel first." />,
        'pl',
      ),
      shippedCoreBundle('pl'),
      { language: 'pl' },
    );

    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Wybierz kanał sprzedaży' }));
    await waitFor(() => {
      expect(screen.getByRole('listbox').textContent).toBe(
        'Nie udało się wczytać kanałów sprzedaży.',
      );
    });
  });

  it('reports a response with no channel list as a failed load, not a crash', async () => {
    // A body of another endpoint's shape (`{ data: [] }`) used to fail inside
    // the load's own `.then` and land in its `.catch`; holding `undefined` in
    // state instead throws at render, outside every handler.
    getSpy.mockResolvedValue({ data: [], meta: { limit: 20, nextCursor: null } });
    renderWithI18n(
      withLanguage(<SalesChannelPicker value={null} onChange={vi.fn()} />),
      shippedCoreBundle('en'),
    );

    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Select sales channel' }));
    await waitFor(() => {
      expect(screen.getByRole('listbox').textContent).toBe('Failed to load channels.');
    });
  });

  it('reads the channels from the caller’s loader instead, when one is given (spec 206 FR-022)', async () => {
    // A screen whose readers hold no `sales_channels:read` serves the list from
    // its own route; the picker then asks the sales-channels endpoint nothing.
    const loadChannels = vi.fn().mockResolvedValue([
      { id: 'ch-1', code: 'web', name: { 'en-US': 'Web store' }, active: true },
      { id: 'ch-3', code: 'old', name: { 'en-US': 'Old store' }, active: false },
    ]);
    renderWithI18n(
      withLanguage(<SalesChannelPicker value={null} onChange={vi.fn()} loadChannels={loadChannels} activeOnly />),
      shippedCoreBundle('en'),
    );

    await userEvent.setup().click(screen.getByRole('combobox', { name: 'Select sales channel' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Web storeweb']);
    expect(loadChannels).toHaveBeenCalledTimes(1);
    expect(getSpy).not.toHaveBeenCalled();
  });

  describe('with activeOnly (#912)', () => {
    // The CRM's `SalesChannelSelect` rule: the list is read whole and narrowed
    // here, so a value already stored stays selectable, active or not, while
    // every other inactive channel stays out of the choices.
    const CHANNELS = {
      items: [
        { id: 'ch-1', code: 'web', name: { 'en-US': 'Web store' }, active: true },
        { id: 'ch-3', code: 'old', name: { 'en-US': 'Old store' }, active: false },
        { id: 'ch-4', code: 'gone', name: { 'en-US': 'Gone store' }, active: false },
      ],
      page: 1,
      pageSize: 200,
      total: 3,
    };
    // Answers as the endpoint does: `activeOnly=true` leaves inactive rows out.
    const serveChannels = (path: string): Promise<typeof CHANNELS> => {
      const items = path.includes('activeOnly=true')
        ? CHANNELS.items.filter((ch) => ch.active)
        : CHANNELS.items;
      return Promise.resolve({ ...CHANNELS, items, total: items.length });
    };

    it('offers only the active channels as new choices', async () => {
      getSpy.mockImplementation(serveChannels);
      renderWithI18n(
        withLanguage(<SalesChannelPicker value={null} onChange={vi.fn()} activeOnly />),
        shippedCoreBundle('en'),
      );
      await userEvent.setup().click(screen.getByRole('combobox', { name: 'Select sales channel' }));
      const options = await screen.findAllByRole('option');
      expect(options.map((o) => o.textContent)).toEqual(['Web storeweb']);
    });

    it('keeps a stored inactive channel visible, marked inactive, and clearable', async () => {
      getSpy.mockImplementation(serveChannels);
      const onChange = vi.fn();
      const user = userEvent.setup();
      renderWithI18n(
        withLanguage(<SalesChannelPicker value="ch-3" onChange={onChange} activeOnly />),
        shippedCoreBundle('en'),
      );

      const input = screen.getByRole('combobox', { name: 'Select sales channel' });
      await waitFor(() => {
        expect((input as HTMLInputElement).value).toBe('Old store');
      });

      await user.click(input);
      const options = await screen.findAllByRole('option');
      expect(options.map((o) => o.textContent)).toEqual(['Web storeweb', 'Old storeold · inactive']);

      await user.click(screen.getByRole('button', { name: 'Clear selection' }));
      expect(onChange).toHaveBeenCalledWith(null);
    });

    it('lets a stored inactive channel be replaced by an active one', async () => {
      getSpy.mockImplementation(serveChannels);
      const onChange = vi.fn();
      const user = userEvent.setup();
      renderWithI18n(
        withLanguage(<SalesChannelPicker value="ch-3" onChange={onChange} activeOnly />),
        shippedCoreBundle('en'),
      );

      await user.click(screen.getByRole('combobox', { name: 'Select sales channel' }));
      await user.click(await screen.findByRole('option', { name: /Web store/ }));
      expect(onChange).toHaveBeenCalledWith('ch-1');
    });
  });
});

describe('CmsBlockPicker', () => {
  it('asks the CMS blocks endpoint itself', async () => {
    getSpy.mockResolvedValue({
      data: [{ id: 'blk-1', code: 'promo', name: 'Promo banner' }],
      nextCursor: null,
    });

    const user = userEvent.setup();
    renderWithI18n(<CmsBlockPicker value={null} onChange={vi.fn()} />);

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/cms/blocks');
    });

    await user.click(screen.getByRole('combobox'));
    await waitFor(() => {
      expect(screen.getByText('Promo banner')).toBeDefined();
    });
  });
});

describe('CmsPagePicker', () => {
  it('asks the CMS pages endpoint itself, carrying the typed query', async () => {
    getSpy.mockResolvedValue({
      data: [{ id: 'pg-1', slug: 'about', name: 'About us', status: 'published' }],
      nextCursor: null,
    });

    const user = userEvent.setup();
    renderWithI18n(<CmsPagePicker value={null} onChange={vi.fn()} />);

    const input = screen.getByRole('combobox');
    await user.click(input);
    await user.type(input, 'abo');

    await waitFor(() => {
      const last = getSpy.mock.calls.at(-1)?.[0] as string | undefined;
      expect(last).toBe('/api/v1/admin/cms/pages?q=abo&limit=20');
    });

    await waitFor(() => {
      expect(screen.getByText('About us')).toBeDefined();
    });
  });
});

/**
 * `ProductPicker`'s additive props (feature 145, research R-5, contract B12).
 *
 * The quick single-product search beside **Browse products** applies the same
 * `productSelectability` as the table, so a product a host refuses is shown and
 * disabled with its reason rather than hidden. The `catalog:read` gate is
 * **opt-in**: it applies only when the host passes `rules`, so the consumers that
 * pass none (`seo`'s `SeoPage`, `quote_requests`' `RfqDetail`, `catalog`'s
 * `ProductEditor`) keep exactly today's behaviour — the last case here renders
 * the picker with no `AuthProvider` at all, which a gate would throw on.
 */
describe('ProductPicker — rules, alreadyAddedIds, onPickProduct', () => {
  const REPO_ROOT = resolve(process.cwd(), '..');
  const CORE = {
    core: JSON.parse(
      readFileSync(join(REPO_ROOT, 'packages/modules/_i18n/i18n/en.json'), 'utf8'),
    ) as Record<string, string>,
  };

  const ROWS = [
    { id: 'p-group', sku: 'GRP-1', slug: 'grp', name: 'Grouped set', status: 'active', type: 'grouped' },
    { id: 'p-off', sku: 'OFF-1', slug: 'off', name: 'Paused widget', status: 'inactive', type: 'simple' },
    // Feature 163 (FR-019) — archived whatever its status: refused for being archived.
    {
      id: 'p-archived',
      sku: 'ARC-1',
      slug: 'arc',
      name: 'Retired widget',
      status: 'active',
      type: 'simple',
      archivedAt: '2026-10-20T00:00:00.000Z',
    },
    { id: 'p-added', sku: 'ADD-1', slug: 'add', name: 'Added widget', status: 'active', type: 'simple' },
    { id: 'p-ok', sku: 'OK-1', slug: 'ok', name: 'Plain widget', status: 'active', type: 'simple' },
  ];

  const ORDER_RULES = {
    initialStatus: 'active' as const,
    blockedTypes: ['grouped', 'bundle'] as const,
    blockedStatuses: ['inactive'] as const,
    blockArchived: true,
  };

  function withSession(ui: ReactElement, permissions: readonly string[]): ReactElement {
    return <AuthProvider initial={adminSession({ permissions })}>{ui}</AuthProvider>;
  }

  it('renders refused products disabled with their translated reason, and hands over the full summary', async () => {
    getSpy.mockResolvedValue({ data: ROWS });
    const onChange = vi.fn();
    const onPickProduct = vi.fn();
    const user = userEvent.setup();
    renderWithI18n(
      withSession(
        <ProductPicker
          mode="select"
          value={null}
          onChange={onChange}
          includeArchived
          rules={ORDER_RULES}
          alreadyAddedIds={['p-added']}
          onPickProduct={onPickProduct}
        />,
        ['catalog:read'],
      ),
      CORE,
    );

    await user.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByRole('option', { name: /Plain widget/ })).toBeDefined());

    const group = screen.getByRole('option', { name: /Grouped set/ });
    expect(group.getAttribute('aria-disabled')).toBe('true');
    expect(group.textContent).toContain('Product group — pick its individual products');
    const off = screen.getByRole('option', { name: /Paused widget/ });
    expect(off.getAttribute('aria-disabled')).toBe('true');
    expect(off.textContent).toContain('Not active — cannot be added');
    const archived = screen.getByRole('option', { name: /Retired widget/ });
    expect(archived.getAttribute('aria-disabled')).toBe('true');
    expect(archived.textContent).toContain('Archived — cannot be added');
    const added = screen.getByRole('option', { name: /Added widget/ });
    expect(added.getAttribute('aria-disabled')).toBe('true');
    expect(added.textContent).toContain('Already added');
    expect(screen.getByRole('option', { name: /Plain widget/ }).getAttribute('aria-disabled')).toBeNull();

    await user.click(group);
    expect(onPickProduct).not.toHaveBeenCalled();

    await user.click(screen.getByRole('option', { name: /Plain widget/ }));
    expect(onChange).toHaveBeenCalledWith('p-ok');
    expect(onPickProduct).toHaveBeenCalledWith({
      id: 'p-ok',
      sku: 'OK-1',
      slug: 'ok',
      name: 'Plain widget',
      status: 'active',
      type: 'simple',
    });
  });

  it('a host that does not refuse archived products sees them selectable, labelled Archived beside the status', async () => {
    getSpy.mockResolvedValue({ data: ROWS });
    const user = userEvent.setup();
    renderWithI18n(
      withSession(
        <ProductPicker mode="select" value={null} onChange={vi.fn()} rules={{ initialStatus: 'all' }} />,
        ['catalog:read'],
      ),
      CORE,
    );
    await user.click(screen.getByRole('combobox'));
    const archived = await screen.findByRole('option', { name: /Retired widget/ });
    expect(archived.getAttribute('aria-disabled')).toBeNull();
    expect(archived.textContent).toContain('ARC-1 · Archived');
    expect(screen.getByRole('option', { name: /Paused widget/ }).textContent).toContain('OFF-1 · Inactive');
  });

  it('with rules and without catalog:read it is disabled with the hint', () => {
    renderWithI18n(
      withSession(
        <ProductPicker mode="select" value={null} onChange={vi.fn()} rules={ORDER_RULES} />,
        ['orders:write'],
      ),
      CORE,
    );
    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.disabled).toBe(true);
    const hint = document.getElementById(input.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('You need the catalog read permission to browse products.');
  });

  it('without the new props it behaves as before — no catalog:read gate, no session needed', async () => {
    getSpy.mockResolvedValue({ data: ROWS });
    const user = userEvent.setup();
    // No AuthProvider: an unconditional gate would throw here.
    renderWithI18n(<ProductPicker mode="select" value={null} onChange={vi.fn()} />, CORE);
    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.disabled).toBe(false);
    expect(input.getAttribute('aria-describedby')).toBeNull();

    await user.click(input);
    await waitFor(() => expect(screen.getByRole('option', { name: /Grouped set/ })).toBeDefined());
    // Nothing is disabled, and the raw status suffix is today's.
    for (const option of screen.getAllByRole('option')) {
      expect(option.getAttribute('aria-disabled')).toBeNull();
    }
    expect(screen.getByRole('option', { name: /Paused widget/ }).textContent).toContain('OFF-1 · inactive');
    expect(getSpy.mock.calls.at(-1)?.[0]).toBe('/api/v1/admin/catalog/products?page=0&pageSize=20');
  });

  it('without rules a session lacking catalog:read changes nothing either', () => {
    renderWithI18n(
      withSession(<ProductPicker mode="select" value={null} onChange={vi.fn()} />, []),
      CORE,
    );
    expect((screen.getByRole('combobox') as HTMLInputElement).disabled).toBe(false);
  });
});

/**
 * Feature 146, T099 owner finding — a preselected product must show without any
 * interaction, under `<StrictMode>` as the admin runs it (`AdminRoot.tsx`).
 *
 * The warm-up effect used to mark an id as fetched before its answer arrived;
 * StrictMode's simulated unmount discarded that answer, and the remount saw
 * nothing missing — so the field stayed empty until the popup's search happened
 * to load the product.
 */
describe('ProductPicker — preselected value under StrictMode', () => {
  const PRODUCT = {
    id: 'p-kept',
    sku: 'KEPT-1',
    slug: 'kept',
    name: 'Kept widget',
    status: 'active',
    type: 'simple',
  };

  /**
   * Mounts `ui` inside `<StrictMode>` on an **update** of an already-mounted
   * tree — the way the Modify tab mounts its pickers when the tab is opened.
   * That is the commit on which StrictMode's simulated unmount/remount of the
   * picker's effects was observed to run; returns a re-render for the same tree.
   */
  function mountLater(ui: ReactElement): (next: ReactElement) => void {
    const { rerender } = renderWithI18n(<StrictMode>{null}</StrictMode>);
    const again = (next: ReactElement): void => rerender(<StrictMode>{next}</StrictMode>);
    again(ui);
    return again;
  }

  function answerById(): void {
    getSpy.mockImplementation((url: string) =>
      url === `/api/v1/admin/catalog/products/${PRODUCT.id}`
        ? Promise.resolve({ data: PRODUCT })
        : Promise.resolve({ data: [] }),
    );
  }

  it('select: shows the preselected product\'s name without opening the popup', async () => {
    answerById();
    mountLater(<ProductPicker mode="select" value={PRODUCT.id} onChange={vi.fn()} />);
    const input = screen.getByRole('combobox') as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('Kept widget'));
    // The remount re-awaits the request in flight rather than firing another.
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it('multiselect: shows the preselected chip\'s name and SKU without opening the popup', async () => {
    answerById();
    mountLater(<ProductPicker mode="multiselect" value={[PRODUCT.id]} onChange={vi.fn()} />);
    const chip = await screen.findByRole('listitem');
    await waitFor(() => expect(chip.textContent).toContain('Kept widget'));
    expect(chip.textContent).toContain('KEPT-1');
  });

  it('does not re-ask an id whose lookup failed on every re-render', async () => {
    getSpy.mockRejectedValue(new Error('gone'));
    const rerender = mountLater(
      <ProductPicker mode="select" value={PRODUCT.id} onChange={vi.fn()} />,
    );
    await waitFor(() => expect(getSpy).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    const asked = getSpy.mock.calls.length;
    rerender(<ProductPicker mode="select" value={PRODUCT.id} onChange={vi.fn()} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(getSpy.mock.calls.length).toBe(asked);
  });
});

/**
 * Issue #943 — `knownLabels`, an optional prop: the labels the host already holds, by product id.
 * A quote's edit form mounts a picker per line, and each one asked
 * `GET /api/v1/admin/catalog/products/:id` for the name the form had already read with the quote —
 * a thousand requests at 1,000 lines. A selected id the host names is shown with that name and
 * not looked up. Without the prop the picker looks the name up exactly as before, and a product
 * the operator newly picks still shows its name through the existing path.
 */
describe('ProductPicker — knownLabels (issue #943)', () => {
  const KNOWN = { id: 'p-known', sku: 'KNOWN-1', slug: 'known', name: 'Known widget', status: 'active', type: 'simple' };
  const PICKED = { id: 'p-picked', sku: 'PICK-1', slug: 'picked', name: 'Picked widget', status: 'active', type: 'simple' };
  const ELSEWHERE = { id: 'p-else', sku: 'ELSE-1', slug: 'else', name: 'Elsewhere widget', status: 'active', type: 'simple' };
  const byId = (id: string): string => `/api/v1/admin/catalog/products/${id}`;
  const lookups = (): string[] =>
    getSpy.mock.calls.map((c) => String(c[0])).filter((url) => /\/api\/v1\/admin\/catalog\/products\/[^?]+$/.test(url));

  function strict(ui: ReactElement): (next: ReactElement) => void {
    const { rerender } = renderWithI18n(<StrictMode>{null}</StrictMode>);
    const again = (next: ReactElement): void => rerender(<StrictMode>{next}</StrictMode>);
    again(ui);
    return again;
  }

  beforeEach(() => {
    getSpy.mockImplementation((url: string) => {
      for (const product of [KNOWN, PICKED, ELSEWHERE]) {
        if (url === byId(product.id)) return Promise.resolve({ data: product });
      }
      if (url.startsWith('/api/v1/admin/catalog/products?')) return Promise.resolve({ data: [PICKED] });
      return Promise.resolve({ data: [] });
    });
  });

  it('select: shows the known name of the selected product and asks nothing', async () => {
    strict(
      <ProductPicker mode="select" value={KNOWN.id} onChange={vi.fn()} knownLabels={{ [KNOWN.id]: 'Known widget' }} />,
    );
    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('Known widget');
    await new Promise((r) => setTimeout(r, 20));
    expect(lookups()).toEqual([]);
  });

  it('multiselect: a known chip asks nothing; an id the host does not name is looked up as before', async () => {
    strict(
      <ProductPicker
        mode="multiselect"
        value={[KNOWN.id, ELSEWHERE.id]}
        onChange={vi.fn()}
        knownLabels={{ [KNOWN.id]: 'Known widget' }}
      />,
    );
    const chips = await screen.findAllByRole('listitem');
    expect(chips[0]!.textContent).toContain('Known widget');
    await waitFor(() => expect(chips[1]!.textContent).toContain('Elsewhere widget'));
    expect(lookups()).toEqual([byId(ELSEWHERE.id)]);
  });

  it('without knownLabels the selected product is looked up and shown exactly as before', async () => {
    strict(<ProductPicker mode="select" value={KNOWN.id} onChange={vi.fn()} />);
    const input = screen.getByRole('combobox') as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('Known widget'));
    expect(lookups()).toEqual([byId(KNOWN.id)]);
  });

  it('a product the operator newly picks shows its name, read from the search that offered it', async () => {
    const onChange = vi.fn();
    const labels = { [KNOWN.id]: 'Known widget' };
    const rerender = strict(<ProductPicker mode="select" value={KNOWN.id} onChange={onChange} knownLabels={labels} />);
    const user = userEvent.setup();
    const input = screen.getByRole('combobox') as HTMLInputElement;
    await user.click(input);
    await user.type(input, 'Pick');
    await user.click(await screen.findByRole('option', { name: /Picked widget/ }));
    expect(onChange).toHaveBeenCalledWith(PICKED.id);

    rerender(<ProductPicker mode="select" value={PICKED.id} onChange={onChange} knownLabels={labels} />);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Picked widget'));
    expect(lookups()).toEqual([]);
  });

  it('a value the host sets to a product neither it nor a search knows is looked up through the existing path', async () => {
    const labels = { [KNOWN.id]: 'Known widget' };
    const rerender = strict(<ProductPicker mode="select" value={KNOWN.id} onChange={vi.fn()} knownLabels={labels} />);
    rerender(<ProductPicker mode="select" value={ELSEWHERE.id} onChange={vi.fn()} knownLabels={labels} />);
    await waitFor(() => expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('Elsewhere widget'));
    expect(lookups()).toEqual([byId(ELSEWHERE.id)]);
  });
});

/**
 * `specs/202-product-visibility-rules/` T086 (FR-043, US3-3, OQ-12) — the "no fixed price"
 * marker. The admin list answers `noFixedPrice: true` only to a restricted administrator; the
 * picker shows it only when its host asks (`showNoFixedPriceMarker`, the quote screens), so a
 * screen that must not show it (order create, RQ-2) renders exactly as before. The texts are the
 * owner's fixed wording, read from the shipped bundles.
 */
describe('ProductPicker — the "no fixed price" marker', () => {
  const ROWS = [
    { id: 'p-zero', sku: 'ZERO-1', slug: 'zero', name: 'Zero-priced widget', status: 'active', type: 'simple', noFixedPrice: true },
    { id: 'p-priced', sku: 'PRICED-1', slug: 'priced', name: 'Priced widget', status: 'active', type: 'simple' },
  ];

  async function openOptions(ui: ReactElement, language: 'en' | 'pl' = 'en'): Promise<void> {
    getSpy.mockResolvedValue({ data: ROWS });
    renderWithI18n(ui, shippedCoreBundle(language), { language });
    await userEvent.setup().click(screen.getByRole('combobox'));
    await screen.findByRole('option', { name: /Priced widget/ });
  }

  it('marks a row answered with noFixedPrice when the host asks, and no other row', async () => {
    await openOptions(<ProductPicker mode="select" value={null} onChange={vi.fn()} showNoFixedPriceMarker />);
    const zero = screen.getByRole('option', { name: /Zero-priced widget/ });
    expect(within(zero).getByText('no fixed price')).toBeDefined();
    // Text, not a colour: it is part of the option's accessible name.
    expect(zero.textContent).toContain('no fixed price');
    expect(within(screen.getByRole('option', { name: /^Priced widget/ })).queryByText('no fixed price')).toBeNull();
    // Told apart from the plain outline badge (Inactive): a decorative icon, hidden from assistive technology.
    const marker = within(zero).getByText('no fixed price').closest('[data-no-fixed-price]');
    expect(marker?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('speaks the Polish fixed text to a Polish admin', async () => {
    await openOptions(<ProductPicker mode="select" value={null} onChange={vi.fn()} showNoFixedPriceMarker />, 'pl');
    expect(within(screen.getByRole('option', { name: /Zero-priced widget/ })).getByText('brak ustalonej ceny')).toBeDefined();
  });

  it('shows no marker when the host does not ask, whatever the row says (order create, RQ-2)', async () => {
    await openOptions(<ProductPicker mode="select" value={null} onChange={vi.fn()} />);
    expect(screen.queryByText('no fixed price')).toBeNull();
    expect(screen.getByRole('option', { name: /Zero-priced widget/ }).textContent).toBe('Zero-priced widgetZERO-1');
  });

  it('keeps the marker beside a host rule and hands the flag over with the picked summary', async () => {
    const onPickProduct = vi.fn();
    getSpy.mockResolvedValue({ data: ROWS });
    renderWithI18n(
      <AuthProvider initial={adminSession({ permissions: ['catalog:read'] })}>
        <ProductPicker
          mode="select"
          value={null}
          onChange={vi.fn()}
          rules={{ initialStatus: 'active' }}
          onPickProduct={onPickProduct}
          showNoFixedPriceMarker
        />
      </AuthProvider>,
      shippedCoreBundle('en'),
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('combobox'));
    const zero = await screen.findByRole('option', { name: /Zero-priced widget/ });
    expect(within(zero).getByText('no fixed price')).toBeDefined();
    await user.click(zero);
    expect(onPickProduct).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-zero', noFixedPrice: true }));
  });

  it('an unrestricted answer carries no flag, so nothing is marked even with the prop (OQ-12)', async () => {
    getSpy.mockResolvedValue({ data: ROWS.map(({ noFixedPrice: _flag, ...row }) => row) });
    renderWithI18n(
      <ProductPicker mode="select" value={null} onChange={vi.fn()} showNoFixedPriceMarker />,
      shippedCoreBundle('en'),
    );
    await userEvent.setup().click(screen.getByRole('combobox'));
    await screen.findByRole('option', { name: /Zero-priced widget/ });
    expect(screen.queryByText('no fixed price')).toBeNull();
  });
});

/**
 * `specs/202-product-visibility-rules/` T087a — a host that marks the line a picker belongs to
 * (a refused quote line) ties the mark to the picker's field: `invalid` is `aria-invalid`,
 * `ariaDescribedBy` names the mark, and the gate's own hint is kept beside it.
 */
describe('ProductPicker — invalid and ariaDescribedBy', () => {
  it('forwards both to the field', () => {
    renderWithI18n(
      <>
        <p id="line-note">Outside</p>
        <ProductPicker mode="select" value={null} onChange={vi.fn()} invalid ariaDescribedBy="line-note" />
      </>,
      shippedCoreBundle('en'),
    );
    const input = screen.getByRole('combobox');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('line-note');
  });

  it('keeps the permission hint beside the host description', () => {
    renderWithI18n(
      <AuthProvider initial={adminSession({ permissions: [] })}>
        <ProductPicker mode="select" value={null} onChange={vi.fn()} rules={{ initialStatus: 'active' }} ariaDescribedBy="line-note" />
      </AuthProvider>,
      shippedCoreBundle('en'),
    );
    const ids = (screen.getByRole('combobox').getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids).toContain('line-note');
    expect(ids).toHaveLength(2);
  });

  it('without them the field is as before', () => {
    renderWithI18n(<ProductPicker mode="select" value={null} onChange={vi.fn()} />, shippedCoreBundle('en'));
    const input = screen.getByRole('combobox');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
  });
});
