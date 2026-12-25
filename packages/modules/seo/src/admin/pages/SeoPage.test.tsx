// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { SitemapChannelFile, SitemapChannelStatus } from '@endora-commerce/contracts';
import { TranslationProvider } from '@endora-commerce/admin-kit/i18n';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * `specs/217-sitemap-index/` T063, T063b — the sitemap card of the SEO screen
 * (`contracts/admin-api.md` §6): a row per channel, its files on demand, its
 * state while a rebuild runs, and every problem state with its fix, in English
 * and Polish.
 */

const getSpy = vi.fn();
const postSpy = vi.fn();

vi.mock('@endora-commerce/admin-kit/lib', async () => {
  const actual = await vi.importActual<typeof import('@endora-commerce/admin-kit/lib')>('@endora-commerce/admin-kit/lib');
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

const { SitemapCard } = await import('./SeoPage.js');
const { sitemapTypeLabels } = await import('../lib/labels.js');

const enBundle = en as Record<string, string>;
const plBundle = pl as Record<string, string>;

const LIST = '/api/v1/admin/seo/sitemap';

function tr(key: string, values: Record<string, string | number> = {}, bundle: Record<string, string> = enBundle): string {
  const raw = bundle[key];
  if (raw === undefined) throw new Error(`missing seo key ${key}`);
  return raw.replace(/\{(\w+)\}/g, (_m, name: string) => String(values[name] ?? `{${name}}`));
}

function row(overrides: Partial<SitemapChannelStatus> = {}): SitemapChannelStatus {
  return {
    salesChannelCode: 'retail',
    salesChannelName: 'Retail',
    storefrontUrl: 'https://shop.example',
    storefrontUrlSource: 'setting',
    generatedAt: '2026-12-20T10:00:00.000Z',
    urlCount: 1200,
    byteSize: 204_800,
    state: 'built',
    advertised: 'yes',
    lastFailedAt: null,
    lastError: null,
    failureCode: null,
    missingSource: null,
    servedGeneratedAt: '2026-12-20T10:00:00.000Z',
    servedAgeSeconds: 7_200,
    hostCheck: { state: 'ok', configuredHost: 'shop.example', seenHost: null, lastMismatchAt: null, lastMatchAt: '2026-12-21T09:00:00.000Z' },
    fileCount: 3,
    indexUrl: 'https://shop.example/sitemap.xml',
    sharedHostWith: [],
    ...overrides,
  };
}

function file(overrides: Partial<SitemapChannelFile> = {}): SitemapChannelFile {
  return {
    name: 'sitemap-products-1.xml',
    type: 'products',
    part: 1,
    contributorModuleId: 'catalog',
    urlCount: 1000,
    byteSize: 150_000,
    lastModified: '2026-12-19T08:00:00.000Z',
    renderedAt: '2026-12-20T10:00:00.000Z',
    withheld: false,
    ...overrides,
  };
}

const FILES: SitemapChannelFile[] = [
  file(),
  file({ name: 'sitemap-blog-1.xml', type: 'blog', contributorModuleId: 'blog', urlCount: 150, byteSize: 30_000, withheld: true }),
  file({ name: 'sitemap-landing-1.xml', type: 'landing', contributorModuleId: 'landing_pages', urlCount: 50, byteSize: 24_800 }),
];

function serve(rows: SitemapChannelStatus[], files: SitemapChannelFile[] = FILES): void {
  getSpy.mockImplementation((path: string) => {
    if (path === LIST) return Promise.resolve({ data: rows });
    if (path.endsWith('/files')) return Promise.resolve({ data: files });
    const status = /\/sitemap\/([^/]+)\/status$/.exec(path);
    if (status) return Promise.resolve({ data: rows.find((candidate) => candidate.salesChannelCode === status[1]) });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
}

function renderCard(language: 'en' | 'pl' = 'en', pollMs?: number): ReturnType<typeof render> {
  return render(
    <TranslationProvider language={language} initialBundle={{ seo: language === 'pl' ? plBundle : enBundle }}>
      <SitemapCard {...(pollMs === undefined ? {} : { pollMs })} />
    </TranslationProvider>,
  );
}

async function rowOf(code: string): Promise<HTMLElement> {
  return (await screen.findByText(code)).closest('tr')!;
}

/** The state column of a row: the same state is in a line under the channel while the card is narrow. */
async function stateOf(code: string): Promise<HTMLElement> {
  const main = await rowOf(code);
  return main.querySelector<HTMLElement>(`#sitemap-state-${code}`)!.closest('td')!;
}

/** The alert of a row titled so; the row's badge carries the same words. */
function alertTitled(region: HTMLElement, title: string): HTMLElement {
  const found = within(region).getAllByText(title).map((element) => element.closest<HTMLElement>('[data-slot="alert"]')).find((alert) => alert !== null);
  if (!found) throw new Error(`no alert titled ${title}`);
  return found;
}

/** The row's own region: the channel row and the rows below it that belong to it. */
async function regionOf(code: string): Promise<HTMLElement> {
  return (await screen.findByTestId(`sitemap-channel-${code}`));
}

/** The card header's live region, where an action's result is said. */
function headerStatus(): HTMLElement {
  return within(screen.getByText(tr('sitemap.title')).closest<HTMLElement>('.justify-between')!).getByRole('status');
}

/** The live region of one channel, where its own actions' failures are said. */
async function rowStatus(code: string): Promise<HTMLElement> {
  return within(await regionOf(code)).getByRole('status');
}

/** Opens a channel's index menu and answers its items. */
async function openIndexMenu(code: string, name: string): Promise<HTMLElement> {
  const trigger = within(await rowOf(code)).getByRole('button', { name: tr('sitemap.indexActions', { channel: name }) });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.findByRole('menu');
}

function stubXml(response: () => Promise<Response>): ReturnType<typeof vi.fn> {
  const fetchSpy = vi.fn(response);
  vi.stubGlobal('fetch', fetchSpy);
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  return fetchSpy;
}

/** A stand-in for the window `window.open('', '_blank')` answers. */
function fakeWindow(): { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> } {
  return { opener: window, location: { href: 'about:blank' }, close: vi.fn() };
}

beforeEach(() => {
  getSpy.mockReset();
  postSpy.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the sitemap card (217 T063)', () => {
  it('shows a placeholder while loading, then a row per channel with its state as words', async () => {
    let answer!: (value: unknown) => void;
    getSpy.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    renderCard();
    expect(screen.getByTestId('sitemap-loading').getAttribute('aria-busy')).toBe('true');
    await act(async () => answer({ data: [row(), row({ salesChannelCode: 'b2b', salesChannelName: 'B2B', state: 'not_built', urlCount: null, byteSize: null, fileCount: 0, generatedAt: null })] }));
    expect(within(await stateOf('retail')).getByText(tr('sitemap.state.built'))).toBeTruthy();
    expect(within(await stateOf('b2b')).getByText(tr('sitemap.state.notBuilt'))).toBeTruthy();
    expect(within(await rowOf('retail')).getByText('https://shop.example/sitemap.xml')).toBeTruthy();
    expect(within(await rowOf('retail')).getByText(tr('sitemap.addressSource.setting'))).toBeTruthy();
  });

  it('says so when there is no active channel, and offers a retry when the list cannot be loaded', async () => {
    serve([]);
    renderCard();
    expect(await screen.findByText(tr('sitemap.empty.title'))).toBeTruthy();
    cleanup();

    getSpy.mockRejectedValueOnce(new Error('network'));
    renderCard();
    expect(await screen.findByText(tr('sitemap.error.load'))).toBeTruthy();
    serve([row()]);
    fireEvent.click(screen.getByRole('button', { name: tr('sitemap.retry') }));
    expect(await rowOf('retail')).toBeTruthy();
  });

  it('expands a row into its files: type labels, the module of a withheld file, and preview or download of each', async () => {
    serve([row()]);
    renderCard();
    const toggle = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.expand', { channel: 'Retail' }) });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const table = await screen.findByRole('table', { name: tr('sitemap.files.caption', { channel: 'Retail' }) });
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(table)).toBe(true);
    expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/files');

    const products = within(table).getByText('sitemap-products-1.xml').closest('tr')!;
    // The type has a column; while the card is narrow, a line under the file's name says it instead (issue #3214).
    const typeOf = (line: HTMLTableRowElement): string | null => line.cells[1]!.textContent;
    expect(typeOf(products)).toBe(sitemapTypeLabels.label((key) => tr(key), 'products'));
    expect(typeOf(products)).toBe(tr('sitemap.type.products'));
    expect(products.cells[1]!.className).toContain('hidden');
    const summary = within(products).getByTestId('sitemap-file-summary-sitemap-products-1.xml');
    expect(summary.className).toContain('@3xl:hidden');
    for (const text of [tr('sitemap.type.products'), '1,000', '146.5 KiB']) expect(summary.textContent).toContain(text);
    expect(typeOf(within(table).getByText('sitemap-landing-1.xml').closest('tr')!)).toBe(tr('sitemap.type.landing'));
    const blog = within(table).getByText('sitemap-blog-1.xml').closest('tr')!;
    expect(within(blog).getByText(tr('sitemap.files.withheld', { module: 'blog' }))).toBeTruthy();
    expect(blog.getAttribute('data-withheld')).toBe('true');
    expect(blog.className).toContain('text-muted-foreground');

    const fetchSpy = stubXml(async () => new Response('<urlset/>', { status: 200 }));
    const opened = fakeWindow();
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
    fireEvent.click(within(products).getByRole('button', { name: tr('sitemap.previewFile', { file: 'sitemap-products-1.xml' }) }));
    await waitFor(() => expect(opened.location.href).toBe('blob:x'));
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/v1\/admin\/seo\/sitemap\/retail\/xml\?file=sitemap-products-1\.xml$/);

    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    fireEvent.click(within(products).getByRole('button', { name: tr('sitemap.downloadFile', { file: 'sitemap-products-1.xml' }) }));
    await waitFor(() => expect(clicked).toEqual(['retail-sitemap-products-1.xml']));

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('table', { name: tr('sitemap.files.caption', { channel: 'Retail' }) })).toBeNull();
  });

  it('asks for a rebuild at once, shows the row busy, then polls while queued or building and stops when built', async () => {
    let current = row();
    getSpy.mockImplementation((path: string) => Promise.resolve({ data: path === LIST ? [current] : current }));
    let accept!: (value: unknown) => void;
    postSpy.mockImplementation(() => new Promise((resolve) => { accept = resolve; }));
    renderCard('en', 20);
    const rebuild = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) });
    rebuild.focus();
    fireEvent.click(rebuild);
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/regenerate');
    const busy = await rowOf('retail');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    // Busy on the button that was pressed, and still focusable: `disabled` would drop focus to the body.
    const pressed = within(busy).getByRole('button', { name: tr('sitemap.busy') }) as HTMLButtonElement;
    expect(pressed).toBe(rebuild);
    expect(pressed.getAttribute('aria-disabled')).toBe('true');
    expect(pressed.disabled).toBe(false);
    expect(document.activeElement).toBe(pressed);

    current = row({ state: 'queued' });
    await act(async () => accept({ data: { salesChannelCode: 'retail', state: 'queued' } }));
    expect(await screen.findByText(tr('sitemap.rebuildRequested', { channel: 'Retail' }))).toBeTruthy();
    expect(within(await stateOf('retail')).getByText(tr('sitemap.state.queued'))).toBeTruthy();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/status'));

    current = row({ state: 'building' });
    expect(await within(await stateOf('retail')).findByText(tr('sitemap.state.building'))).toBeTruthy();
    current = row({ state: 'built', generatedAt: '2026-12-22T10:00:00.000Z' });
    expect(await within(await stateOf('retail')).findByText(tr('sitemap.state.built'))).toBeTruthy();
    // The end of the build is said, replacing "requested" (WCAG 4.1.3).
    await waitFor(() => expect(headerStatus().textContent).toBe(tr('sitemap.rebuilt', { channel: 'Retail', count: '1,200', size: '200.0 KiB' })));
    const calls = getSpy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(getSpy.mock.calls.length).toBe(calls);
  });

  it('stops polling when the card unmounts', async () => {
    serve([row({ state: 'building' })]);
    const { unmount } = renderCard('en', 20);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/status'));
    unmount();
    const calls = getSpy.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(getSpy.mock.calls.length).toBe(calls);
  });

  it('warns on both rows of channels that share a storefront host', async () => {
    serve([row({ sharedHostWith: ['b2b'] }), row({ salesChannelCode: 'b2b', salesChannelName: 'B2B', sharedHostWith: ['retail'] })]);
    renderCard();
    for (const [code, other] of [['retail', 'b2b'], ['b2b', 'retail']] as const) {
      const region = await regionOf(code);
      expect(within(region).getByText(tr('sitemap.sharedHost.title'))).toBeTruthy();
      // Named as the operator knows them, not by code.
      expect(within(region).getByText(tr('sitemap.sharedHost.body', { channels: other === 'b2b' ? 'B2B' : 'Retail' }))).toBeTruthy();
    }
  });

  it('explains why a closed or noindex channel advertises no sitemap', async () => {
    serve([
      row({ salesChannelCode: 'closed', salesChannelName: 'Closed', advertised: 'closed' }),
      row({ salesChannelCode: 'hidden', salesChannelName: 'Hidden', advertised: 'noindex' }),
    ]);
    renderCard();
    expect(within(await regionOf('closed')).getByText(tr('sitemap.notAdvertised.closed.body'))).toBeTruthy();
    expect(within(await regionOf('hidden')).getByText(tr('sitemap.notAdvertised.noindex.body'))).toBeTruthy();
    expect(within(await rowOf('closed')).getByText(tr('sitemap.advertised.closed'))).toBeTruthy();
    expect(within(await rowOf('hidden')).getByText(tr('sitemap.advertised.noindex'))).toBeTruthy();
    // No index to preview on a channel that advertises none; the notice above says why.
    const menu = await openIndexMenu('closed', 'Closed');
    expect(within(menu).getByRole('menuitem', { name: tr('sitemap.previewIndex') }).getAttribute('data-disabled')).not.toBeNull();
    expect(within(menu).getByRole('menuitem', { name: tr('sitemap.downloadIndex') }).getAttribute('data-disabled')).not.toBeNull();
  });

  it('shows the last error of a failed build', async () => {
    serve([row({ state: 'failed', failureCode: 'render_error', lastError: 'A file passed 50 MB', lastFailedAt: '2026-12-21T12:00:00.000Z' })]);
    renderCard();
    const region = await regionOf('retail');
    expect(within(await stateOf('retail')).getByText(tr('sitemap.state.failed'))).toBeTruthy();
    expect(within(region).getByText(tr('sitemap.problem.buildFailed.title'))).toBeTruthy();
    expect(within(region).getByText(/Server message: “A file passed 50 MB\.” Rebuild/)).toBeTruthy();
  });

  it('shows an unknown state or reason as its text (D-302)', async () => {
    serve([row({ state: 'paused' as SitemapChannelStatus['state'], advertised: 'embargoed' as SitemapChannelStatus['advertised'] })]);
    renderCard();
    expect(within(await stateOf('retail')).getByText('paused')).toBeTruthy();
    expect(within(await regionOf('retail')).getByText(tr('sitemap.notAdvertised.unknown.body', { reason: 'embargoed' }))).toBeTruthy();
  });

  it('labels the types through the enum label map', () => {
    expect(sitemapTypeLabels.values).toEqual(['products', 'categories', 'cms', 'blog', 'landing']);
    const t = (key: string): string => tr(key);
    expect(sitemapTypeLabels.label(t, 'cms')).toBe(tr('sitemap.type.cms'));
    expect(sitemapTypeLabels.label(t, 'landing')).toBe(tr('sitemap.type.landing'));
    // A type with no label is shown by its code (FR-082).
    expect(sitemapTypeLabels.label(t, 'events')).toBe('events');
  });
});

describe('the problem states of the sitemap card (217 T063b)', () => {
  const unconfigured = row({ advertised: 'origin_unconfigured', storefrontUrlSource: 'fallback', storefrontUrl: 'http://localhost:3000', hostCheck: { ...row().hostCheck, state: 'unchecked', configuredHost: null } });

  it('says the storefront URL is not set, and both ways to set it', async () => {
    serve([unconfigured]);
    renderCard();
    const region = await regionOf('retail');
    const alert = alertTitled(region, tr('sitemap.problem.originUnconfigured.title'));
    expect(alert.getAttribute('data-variant')).toBe('destructive');
    // The setting by its label and where it is, not by its column.
    expect(alert.textContent).not.toContain('sales_channels.storefront_url');
    expect(alert.textContent).toContain('Settings → Sales channels');
    expect(alert.textContent).toContain('STOREFRONT_BASE_URL');
    // The row's badge says it too: not only an alert, never only a tooltip.
    expect(within(await stateOf('retail')).getByText(tr('sitemap.problem.originUnconfigured.title'))).toBeTruthy();
    // A channel with no sitemap has no host to check.
    expect(within(region).queryByText(tr('sitemap.hostUnchecked.title'))).toBeNull();
  });

  it('reports a mismatching host as what a request reported, with both hosts, the time and the fix', async () => {
    serve([row({ hostCheck: { state: 'mismatch', configuredHost: 'shop.example', seenHost: 'internal:3000', lastMismatchAt: '2026-12-21T09:30:00.000Z', lastMatchAt: null } })]);
    renderCard();
    const region = await regionOf('retail');
    const alert = alertTitled(region, tr('sitemap.problem.hostMismatch.title'));
    expect(alert.getAttribute('data-variant')).toBe('destructive');
    expect(alert.textContent).toContain('internal:3000');
    expect(alert.textContent).toContain('shop.example');
    expect(alert.textContent).toContain('reported');
    expect(alert.textContent).toContain('in the X-Forwarded-Host or the Host header');
    expect(alert.textContent).not.toContain('2026-12-21T09:30');
    expect(alert.textContent).toMatch(/Dec 21, 2026/);
    expect(within(await stateOf('retail')).getByText(tr('sitemap.problem.hostMismatch.title'))).toBeTruthy();
  });

  it('says the host was not checked quietly, in the opened row, never that it is fine', async () => {
    serve([row({ hostCheck: { state: 'unchecked', configuredHost: 'shop.example', seenHost: null, lastMismatchAt: null, lastMatchAt: null } })]);
    renderCard();
    const region = await regionOf('retail');
    // A healthy shop nobody asked for a sitemap is unchecked too: no alert, no badge on the row.
    expect(within(region).queryByText(new RegExp(tr('sitemap.hostUnchecked.title')))).toBeNull();
    expect(region.querySelector('[data-slot="alert"]')).toBeNull();
    fireEvent.click(within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.expand', { channel: 'Retail' }) }));
    const line = within(region).getByText(tr('sitemap.hostUnchecked.body'), { exact: false });
    expect(line.closest('[data-slot="alert"]')).toBeNull();
    expect(line.className).toContain('text-muted-foreground');
    expect(line.textContent).toContain(tr('sitemap.hostUnchecked.title'));
    // What it means for the operator and what to do; the header's name is the documentation's.
    expect(line.textContent).not.toContain('x-sitemap-request-host');
    for (const language of [enBundle, plBundle]) expect(language['sitemap.hostUnchecked.body']).not.toContain('x-sitemap-request-host');
  });

  it('says nothing about the host of a checked row, opened or not', async () => {
    serve([row()]);
    renderCard();
    fireEvent.click(within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.expand', { channel: 'Retail' }) }));
    await screen.findByRole('table', { name: tr('sitemap.files.caption', { channel: 'Retail' }) });
    expect(within(await regionOf('retail')).queryByText(new RegExp(tr('sitemap.hostUnchecked.title')))).toBeNull();
  });

  it('names the missing type and module, and how old the served sitemap is', async () => {
    serve([row({ state: 'failed', failureCode: 'source_missing', missingSource: { type: 'blog', contributorModuleId: 'blog' }, lastError: 'no source', servedAgeSeconds: 3 * 3_600 })]);
    renderCard();
    const region = await regionOf('retail');
    const alert = within(region).getByText(tr('sitemap.problem.sourceMissing.title')).closest('[data-slot="alert"]')!;
    expect(alert.textContent).toContain(tr('sitemap.problem.sourceMissing.body', { type: tr('sitemap.type.blog'), module: 'blog' }));
    expect(alert.textContent).toContain(tr('sitemap.servedAge', { servedAge: '3 hours ago' }));
  });

  it.each([
    ['interrupted', 'sitemap.problem.interrupted.title', 'sitemap.problem.interrupted.body'],
    ['redirects_unreadable', 'sitemap.problem.redirectsUnreadable.title', 'sitemap.problem.redirectsUnreadable.body'],
    ['error', 'sitemap.problem.buildFailed.title', null],
    ['quota_exceeded', null, 'sitemap.problem.unknown.body'],
  ] as const)('renders the %s failure with its title and fix', async (code, title, body) => {
    serve([row({ state: 'failed', failureCode: code as SitemapChannelStatus['failureCode'], lastError: 'The build stopped on an unexpected error; the server log says which.', servedAgeSeconds: 90 })]);
    renderCard();
    const region = await regionOf('retail');
    const heading = within(region).getByText(title === null ? code : tr(title));
    const alert = heading.closest('[data-slot="alert"]')!;
    expect(alert.getAttribute('data-variant')).toBe('destructive');
    if (body !== null) expect(alert.textContent).toContain(tr(body));
    else expect(alert.textContent).toContain('seo.sitemap.build_failed');
    expect(alert.textContent).toContain(tr('sitemap.servedAge', { servedAge: '1 minute ago' }));
  });

  it('says no sitemap is served yet when none was ever built', async () => {
    serve([row({ state: 'failed', failureCode: 'interrupted', servedGeneratedAt: null, servedAgeSeconds: null, generatedAt: null })]);
    renderCard();
    expect(within(await regionOf('retail')).getByText(new RegExp(tr('sitemap.notServedYet')))).toBeTruthy();
  });

  it('speaks Polish to a Polish operator', async () => {
    serve([unconfigured]);
    renderCard('pl');
    expect(alertTitled(await regionOf('retail'), tr('sitemap.problem.originUnconfigured.title', {}, plBundle))).toBeTruthy();
    expect(within(await regionOf('retail')).getByText(tr('sitemap.problem.originUnconfigured.body', {}, plBundle))).toBeTruthy();
  });

  it('has every key of the contract in both bundles, non-empty, and the Polish differs from the English', () => {
    const keys = [
      ...['originUnconfigured', 'hostMismatch', 'sourceMissing', 'interrupted', 'buildFailed'].flatMap((name) => [`sitemap.problem.${name}.title`, `sitemap.problem.${name}.body`]),
      'sitemap.problem.unknown.body',
      'sitemap.hostUnchecked.title',
      'sitemap.hostUnchecked.body',
      'sitemap.servedAge',
      'sitemap.notServedYet',
      ...['notBuilt', 'queued', 'building', 'built', 'failed'].map((state) => `sitemap.state.${state}`),
      ...['yes', 'closed', 'noindex', 'originUnconfigured'].map((reason) => `sitemap.advertised.${reason}`),
    ];
    for (const key of keys) {
      expect(enBundle[key]?.trim(), `en ${key}`).toBeTruthy();
      expect(plBundle[key]?.trim(), `pl ${key}`).toBeTruthy();
      expect(plBundle[key], `pl ${key} is translated`).not.toBe(enBundle[key]);
    }
  });
});

describe('the design review of the sitemap card (217 T063a)', () => {
  it('says a failed rebuild when polling sees it, as an error', async () => {
    let current = row({ state: 'building' });
    getSpy.mockImplementation((path: string) => Promise.resolve({ data: path === LIST ? [current] : current }));
    renderCard('en', 20);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/status'));
    current = row({ state: 'failed', failureCode: 'render_error', lastError: 'boom', lastFailedAt: '2026-12-22T10:00:00.000Z' });
    await waitFor(() => expect(headerStatus().textContent).toBe(tr('sitemap.rebuildFailed', { channel: 'Retail' })));
    expect(headerStatus().getAttribute('data-tone')).toBe('error');
  });

  it('names the channel in the rebuild button and in the index menu', async () => {
    serve([row(), row({ salesChannelCode: 'b2b', salesChannelName: 'B2B' })]);
    renderCard();
    for (const [code, name] of [['retail', 'Retail'], ['b2b', 'B2B']] as const) {
      const main = await rowOf(code);
      const rebuild = within(main).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: name }) });
      // The name starts with the visible text (SC 2.5.3).
      expect(rebuild.textContent).toBe(tr('sitemap.rebuild'));
      expect(tr('sitemap.rebuildChannel', { channel: name }).startsWith(tr('sitemap.rebuild'))).toBe(true);
      expect(within(main).getByRole('button', { name: tr('sitemap.indexActions', { channel: name }) })).toBeTruthy();
      expect(within(main).queryByRole('button', { name: tr('sitemap.previewIndex') })).toBeNull();
    }
  });

  it('previews and downloads the index from the menu', async () => {
    serve([row()]);
    renderCard();
    const fetchSpy = stubXml(async () => new Response('<sitemapindex/>', { status: 200 }));
    const opened = fakeWindow();
    vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
    fireEvent.click(within(await openIndexMenu('retail', 'Retail')).getByRole('menuitem', { name: tr('sitemap.previewIndex') }));
    await waitFor(() => expect(opened.location.href).toBe('blob:x'));
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toMatch(/\/sitemap\/retail\/xml$/);

    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download);
    });
    fireEvent.click(within(await openIndexMenu('retail', 'Retail')).getByRole('menuitem', { name: tr('sitemap.downloadIndex') }));
    await waitFor(() => expect(clicked).toEqual(['sitemap-retail.xml']));
  });

  it('opens the preview window without an opener, and reports a window the browser really blocked', async () => {
    serve([row()]);
    renderCard();
    stubXml(async () => new Response('<sitemapindex/>', { status: 200 }));
    const opened = fakeWindow();
    const open = vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
    fireEvent.click(within(await openIndexMenu('retail', 'Retail')).getByRole('menuitem', { name: tr('sitemap.previewIndex') }));
    await waitFor(() => expect(opened.location.href).toBe('blob:x'));
    expect(opened.opener).toBeNull();
    expect((await rowStatus('retail')).textContent).toBe('');

    open.mockReturnValue(null);
    fireEvent.click(within(await openIndexMenu('retail', 'Retail')).getByRole('menuitem', { name: tr('sitemap.previewIndex') }));
    await waitFor(async () => expect((await rowStatus('retail')).textContent).toBe(tr('sitemap.error.popupBlocked')));
  });

  it('closes the preview window when the XML cannot be read, and says why on the row', async () => {
    serve([row()]);
    renderCard();
    const status = await rowStatus('retail');
    expect(status.textContent).toBe('');
    stubXml(async () => new Response(JSON.stringify({ error: { code: 'SITEMAP_NOT_BUILT', message: 'refused' } }), { status: 409, headers: { 'content-type': 'application/json' } }));
    const opened = fakeWindow();
    vi.spyOn(window, 'open').mockReturnValue(opened as unknown as Window);
    fireEvent.click(within(await openIndexMenu('retail', 'Retail')).getByRole('menuitem', { name: tr('sitemap.previewIndex') }));
    // The server's own sentence, in the row's region that was there before it had text.
    await waitFor(() => expect(status.textContent).toBe(tr('errors.SITEMAP_NOT_BUILT')));
    expect(status.getAttribute('data-tone')).toBe('error');
    expect(opened.close).toHaveBeenCalled();
    expect(document.querySelector('[data-slot="alert"][data-variant="destructive"]')).toBeNull();

    stubXml(async () => new Response('oops', { status: 500 }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    fireEvent.click(within(await openIndexMenu('retail', 'Retail')).getByRole('menuitem', { name: tr('sitemap.downloadIndex') }));
    await waitFor(() => expect(status.textContent).toBe(tr('sitemap.error.download')));
  });

  it('shows busy on the file button that was pressed, which keeps its focus', async () => {
    serve([row()]);
    renderCard();
    fireEvent.click(within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.expand', { channel: 'Retail' }) }));
    const table = await screen.findByRole('table', { name: tr('sitemap.files.caption', { channel: 'Retail' }) });
    stubXml(() => new Promise<Response>(() => undefined));
    vi.spyOn(window, 'open').mockReturnValue(fakeWindow() as unknown as Window);
    const products = within(table).getByText('sitemap-products-1.xml').closest('tr')!;
    const preview = within(products).getByRole('button', { name: tr('sitemap.previewFile', { file: 'sitemap-products-1.xml' }) }) as HTMLButtonElement;
    preview.focus();
    fireEvent.click(preview);
    await waitFor(() => expect(preview.textContent).toBe(tr('sitemap.busy')));
    expect(preview.getAttribute('aria-disabled')).toBe('true');
    expect(preview.disabled).toBe(false);
    expect(document.activeElement).toBe(preview);
    const rebuild = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) });
    expect(rebuild.textContent).toBe(tr('sitemap.rebuild'));
  });

  it('does not ask again while a rebuild is queued, but does while one is building', async () => {
    serve([row({ state: 'queued' }), row({ salesChannelCode: 'b2b', salesChannelName: 'B2B', state: 'building' })]);
    postSpy.mockResolvedValue({ data: { salesChannelCode: 'b2b', state: 'queued' } });
    renderCard();
    const queued = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) });
    expect(queued.getAttribute('aria-disabled')).toBe('true');
    // The state badge says why.
    expect(document.getElementById(queued.getAttribute('aria-describedby')!)?.textContent).toBe(tr('sitemap.state.queued'));
    fireEvent.click(queued);
    expect(postSpy).not.toHaveBeenCalled();

    const building = within(await rowOf('b2b')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'B2B' }) });
    expect(building.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(building);
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/b2b/regenerate');
  });

  it('shows no address for a channel with no storefront URL; the badge and the alert say why', async () => {
    serve([row({ advertised: 'origin_unconfigured', storefrontUrlSource: 'fallback', storefrontUrl: 'http://localhost:3000', indexUrl: 'http://localhost:3000/sitemap.xml' })]);
    renderCard();
    const main = await rowOf('retail');
    expect(within(main).queryByText('http://localhost:3000/sitemap.xml')).toBeNull();
    expect(within(main).queryByText(tr('sitemap.addressSource.fallback'))).toBeNull();
    expect(within(main).queryByText(tr('sitemap.advertised.originUnconfigured'))).toBeNull();
    expect(within(main).getAllByText('—').length).toBeGreaterThan(0);
  });

  it('explains the address source behind a help button beside the title, outside the table that would cut it off', async () => {
    serve([row()]);
    renderCard();
    await rowOf('retail');
    expect(screen.queryByText(/sales_channels\.storefront_url/)).toBeNull();
    const heading = screen.getByText(tr('sitemap.title')).parentElement!;
    fireEvent.click(within(heading).getByRole('button'));
    const tip = within(heading).getByText(tr('sitemap.help'));
    expect(tip.closest('table')).toBeNull();
  });

  it('frames the server message of a failed build as quoted, in Polish too', async () => {
    serve([row({ state: 'failed', failureCode: 'render_error', lastError: 'A file passed 50 MB', lastFailedAt: '2026-12-21T12:00:00.000Z' })]);
    renderCard('pl');
    expect(within(await regionOf('retail')).getByText(/Komunikat serwera: „A file passed 50 MB\.”/)).toBeTruthy();
  });

  it('points the toggle at the files only while they are shown, and draws no frame around them', async () => {
    serve([row()]);
    renderCard();
    const toggle = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.expand', { channel: 'Retail' }) });
    expect(toggle.getAttribute('aria-controls')).toBeNull();
    fireEvent.click(toggle);
    const table = await screen.findByRole('table', { name: tr('sitemap.files.caption', { channel: 'Retail' }) });
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(table)).toBe(true);
    // The kit's table wrapper draws a frame; inside the card's table it is the third one, so it is taken off.
    expect(table.closest('.b2b-table-scroll')?.parentElement?.className).toContain('[&>.b2b-table-scroll]:border-0!');
  });

  it('writes Polish without construction-site words', () => {
    const offenders = Object.entries(plBundle).filter(([key, value]) => (key.startsWith('sitemap.') || key === 'errors.SITEMAP_NOT_BUILT') && /budow|zbudow|przebud/i.test(value));
    expect(offenders).toEqual([]);
  });
});

describe('the code and UX review of the sitemap card (217 PR-5)', () => {
  it.each([
    ['closed', 'sitemap.notAdvertised.closed.body'],
    ['noindex', 'sitemap.notAdvertised.noindex.body'],
    ['origin_unconfigured', 'sitemap.problem.originUnconfigured.body'],
    ['embargoed', null],
  ] as const)('offers no rebuild of a %s channel, and the row’s notice says why', async (advertised, body) => {
    serve([row({ advertised: advertised as SitemapChannelStatus['advertised'] })]);
    renderCard();
    const rebuild = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) }) as HTMLButtonElement;
    // Unavailable, and still focusable so its description is read (the kit's `aria-disabled`).
    expect(rebuild.getAttribute('aria-disabled')).toBe('true');
    expect(rebuild.disabled).toBe(false);
    const described = rebuild.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(described).toContain(body === null ? tr('sitemap.notAdvertised.unknown.body', { reason: advertised }) : tr(body));
    fireEvent.click(rebuild);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it('says a rebuild that answered as failed, never that it was rebuilt', async () => {
    serve([row()]);
    postSpy.mockResolvedValue({ data: { salesChannelCode: 'retail', state: 'failed', urlCount: 0, byteSize: 0 } });
    renderCard();
    fireEvent.click(within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) }));
    await waitFor(() => expect(headerStatus().textContent).toBe(tr('sitemap.rebuildFailed', { channel: 'Retail' })));
    expect(headerStatus().getAttribute('data-tone')).toBe('error');
    // The row is read again, so its failure is shown under it.
    await waitFor(() => expect(getSpy.mock.calls.filter(([path]) => path === LIST)).toHaveLength(2));
  });

  it('says a rebuild the server refused because the channel lists no sitemap, and reads the rows again', async () => {
    serve([row()]);
    const { ApiError } = await import('@endora-commerce/admin-kit/lib');
    postSpy.mockRejectedValue(new ApiError(409, { error: { code: 'SITEMAP_NOT_ADVERTISED', message: 'refused' } }));
    renderCard();
    fireEvent.click(within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) }));
    await waitFor(async () => expect((await rowStatus('retail')).textContent).toBe(tr('errors.SITEMAP_NOT_ADVERTISED')));
    await waitFor(() => expect(getSpy.mock.calls.filter(([path]) => path === LIST)).toHaveLength(2));
  });

  it.each([
    ['built, but the channel now lists no sitemap', { state: 'built', advertised: 'closed' }],
    ['not built', { state: 'not_built', urlCount: null, byteSize: null, fileCount: 0, generatedAt: null }],
  ] as const)('says a polled rebuild that ended %s, as a warning', async (_case, after) => {
    let current = row({ state: 'building' });
    getSpy.mockImplementation((path: string) => Promise.resolve({ data: path === LIST ? [current] : current }));
    renderCard('en', 20);
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/status'));
    current = row(after as Partial<SitemapChannelStatus>);
    await waitFor(() => expect(headerStatus().textContent).toBe(tr('sitemap.rebuildEnded', { channel: 'Retail' })));
    expect(headerStatus().getAttribute('data-tone')).toBe('warning');
  });

  it('stops following a row whose state cannot be read after three tries, and says so on the row', async () => {
    getSpy.mockImplementation((path: string) =>
      path === LIST ? Promise.resolve({ data: [row({ state: 'queued' })] }) : Promise.reject(new Error('gone')),
    );
    renderCard('en', 20);
    await waitFor(async () => expect((await rowStatus('retail')).textContent).toBe(tr('sitemap.error.poll')));
    const statusCalls = (): number => getSpy.mock.calls.filter(([path]) => String(path).endsWith('/status')).length;
    expect(statusCalls()).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(statusCalls()).toBe(3);
  });

  it('leaves a narrow card the channel and its actions, with the rest in a line below or in the opened row', async () => {
    serve([row()]);
    renderCard();
    const main = await rowOf('retail');
    const headers = screen.getAllByRole('columnheader');
    const header = (key: string): HTMLElement => headers.find((cell) => cell.textContent === tr(key))!;
    // Hidden below the container's `@3xl` width, shown above it.
    for (const key of ['address', 'state', 'lastBuilt', 'files', 'urls', 'size'].map((column) => `sitemap.column.${column}`)) expect(header(key).className).toMatch(/(^| )hidden( |$).*@3xl:table-cell|@3xl:table-cell.*(^| )hidden( |$)/);
    for (const key of ['sitemap.column.channel', 'sitemap.column.actions']) expect(header(key).className).not.toContain('hidden');
    // Nothing on a phone shows that a table scrolls sideways (issue #3214): the state has a line under the channel.
    const summary = within(await regionOf('retail')).getByTestId('sitemap-summary-retail');
    expect(summary.className).toContain('@3xl:hidden');
    expect(summary.textContent).toContain(tr('sitemap.state.built'));
    expect(summary.textContent).toContain(tr('sitemap.column.lastBuilt'));
    // The actions cell sticks to the right edge of the scrolled table, over an opaque background.
    const actions = within(main).getByRole('button', { name: tr('sitemap.rebuildChannel', { channel: 'Retail' }) }).closest('td')!;
    expect(actions.className).toContain('sticky');
    expect(actions.className).toContain('right-0');
    expect(actions.className).toContain('bg-card');
    expect(header('sitemap.column.actions').className).toContain('sticky');
    // An address wraps where it must, not letter by letter, in a column that keeps a width.
    const address = within(main).getByText('https://shop.example/sitemap.xml');
    expect(address.className).not.toContain('break-all');
    expect(address.className).toContain('[overflow-wrap:anywhere]');
    expect(address.closest('td')!.className).toMatch(/min-w-/);

    fireEvent.click(within(main).getByRole('button', { name: tr('sitemap.expand', { channel: 'Retail' }) }));
    const figures = await within(await regionOf('retail')).findByTestId('sitemap-figures-retail');
    expect(figures.className).toContain('@3xl:hidden');
    expect(figures.textContent).toContain('https://shop.example/sitemap.xml');
    expect(figures.textContent).toContain(`${tr('sitemap.column.urls')}1,200`);
    expect(figures.textContent).toContain(`${tr('sitemap.column.files')}3`);
    expect(figures.textContent).toContain(`${tr('sitemap.column.size')}200.0 KiB`);
  });
});

describe('the keys the card reads (217 T063)', () => {
  // Read from the sources, so the case stands alone: a key only one interaction reaches is here too.
  it('finds every one of them in both bundles, non-empty', async () => {
    // Named at run time: the UI type-check has no Node types.
    const { readFileSync } = (await import(/* @vite-ignore */ String('node:fs'))) as { readFileSync: (path: URL, encoding: 'utf8') => string };
    const asked = new Set(
      ['./SeoPage.tsx', '../lib/labels.ts'].flatMap((path) => [...readFileSync(new URL(path, import.meta.url), 'utf8').matchAll(/'(sitemap\.[A-Za-z0-9_.]+)'/g)].map(([, key]) => key!)),
    );
    expect(asked.size).toBeGreaterThan(40);
    for (const key of asked) {
      expect(enBundle[key]?.trim(), `en ${key}`).toBeTruthy();
      expect(plBundle[key]?.trim(), `pl ${key}`).toBeTruthy();
    }
  });
});
