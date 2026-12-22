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

/** Every `sitemap.*` key the card asked either bundle for, over every case of this file. */
const asked = new Set<string>();
function recording(bundle: Record<string, string>): Record<string, string> {
  return new Proxy(bundle, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key.startsWith('sitemap.')) asked.add(key);
      return Reflect.get(target, key, receiver) as unknown;
    },
  });
}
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
    <TranslationProvider language={language} initialBundle={{ seo: recording(language === 'pl' ? plBundle : enBundle) }}>
      <SitemapCard {...(pollMs === undefined ? {} : { pollMs })} />
    </TranslationProvider>,
  );
}

async function rowOf(code: string): Promise<HTMLElement> {
  return (await screen.findByText(code)).closest('tr')!;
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
    expect(within(await rowOf('retail')).getByText(tr('sitemap.state.built'))).toBeTruthy();
    expect(within(await rowOf('b2b')).getByText(tr('sitemap.state.notBuilt'))).toBeTruthy();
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
    expect(within(products).getByText(sitemapTypeLabels.label((key) => tr(key), 'products'))).toBeTruthy();
    expect(within(products).getByText(tr('sitemap.type.products'))).toBeTruthy();
    // A type with no label is shown by its code (FR-082).
    expect(within(within(table).getByText('sitemap-landing-1.xml').closest('tr')!).getByText('landing')).toBeTruthy();
    const blog = within(table).getByText('sitemap-blog-1.xml').closest('tr')!;
    expect(within(blog).getByText(tr('sitemap.files.withheld', { module: 'blog' }))).toBeTruthy();
    expect(blog.getAttribute('data-withheld')).toBe('true');
    expect(blog.className).toContain('text-muted-foreground');

    const fetchSpy = vi.fn(async () => new Response('<urlset/>', { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    fireEvent.click(within(products).getByRole('button', { name: tr('sitemap.previewFile', { file: 'sitemap-products-1.xml' }) }));
    await waitFor(() => expect(open).toHaveBeenCalled());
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
    const rebuild = within(await rowOf('retail')).getByRole('button', { name: tr('sitemap.rebuild') });
    fireEvent.click(rebuild);
    expect(postSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/regenerate');
    const busy = await rowOf('retail');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect((within(busy).getByRole('button', { name: tr('sitemap.busy') }) as HTMLButtonElement).disabled).toBe(true);

    current = row({ state: 'queued' });
    await act(async () => accept({ data: { salesChannelCode: 'retail', state: 'queued' } }));
    expect(await screen.findByText(tr('sitemap.rebuildRequested', { channel: 'Retail' }))).toBeTruthy();
    expect(within(await rowOf('retail')).getByText(tr('sitemap.state.queued'))).toBeTruthy();
    await waitFor(() => expect(getSpy).toHaveBeenCalledWith('/api/v1/admin/seo/sitemap/retail/status'));

    current = row({ state: 'building' });
    expect(await within(await rowOf('retail')).findByText(tr('sitemap.state.building'))).toBeTruthy();
    current = row({ state: 'built', generatedAt: '2026-12-22T10:00:00.000Z' });
    expect(await within(await rowOf('retail')).findByText(tr('sitemap.state.built'))).toBeTruthy();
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
      expect(within(region).getByText(tr('sitemap.sharedHost.body', { channels: other }))).toBeTruthy();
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
    // No index to preview on a channel that advertises none.
    expect((within(await rowOf('closed')).getByRole('button', { name: tr('sitemap.previewIndex') }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the last error of a failed build', async () => {
    serve([row({ state: 'failed', failureCode: 'render_error', lastError: 'A file passed 50 MB', lastFailedAt: '2026-12-21T12:00:00.000Z' })]);
    renderCard();
    const region = await regionOf('retail');
    expect(within(await rowOf('retail')).getByText(tr('sitemap.state.failed'))).toBeTruthy();
    expect(within(region).getByText(tr('sitemap.problem.buildFailed.title'))).toBeTruthy();
    expect(within(region).getByText(/A file passed 50 MB\./)).toBeTruthy();
  });

  it('shows an unknown state or reason as its text (D-302)', async () => {
    serve([row({ state: 'paused' as SitemapChannelStatus['state'], advertised: 'embargoed' as SitemapChannelStatus['advertised'] })]);
    renderCard();
    const main = await rowOf('retail');
    expect(within(main).getByText('paused')).toBeTruthy();
    expect(within(await regionOf('retail')).getByText(tr('sitemap.notAdvertised.unknown.body', { reason: 'embargoed' }))).toBeTruthy();
  });

  it('labels the types through the enum label map', () => {
    expect(sitemapTypeLabels.values).toEqual(['products', 'categories', 'cms', 'blog']);
    const t = (key: string): string => tr(key);
    expect(sitemapTypeLabels.label(t, 'cms')).toBe(tr('sitemap.type.cms'));
    expect(sitemapTypeLabels.label(t, 'landing')).toBe('landing');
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
    expect(alert.textContent).toContain('sales_channels.storefront_url');
    expect(alert.textContent).toContain('STOREFRONT_BASE_URL');
    // The row's badge says it too: not only an alert, never only a tooltip.
    expect(within(await rowOf('retail')).getByText(tr('sitemap.problem.originUnconfigured.title'))).toBeTruthy();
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
    expect(alert.textContent).toContain('forward the original Host header');
    expect(alert.textContent).not.toContain('2026-12-21T09:30');
    expect(alert.textContent).toMatch(/Dec 21, 2026/);
    expect(within(await rowOf('retail')).getByText(tr('sitemap.problem.hostMismatch.title'))).toBeTruthy();
  });

  it('says the host was not checked, never that it is fine', async () => {
    serve([row({ hostCheck: { state: 'unchecked', configuredHost: 'shop.example', seenHost: null, lastMismatchAt: null, lastMatchAt: null } })]);
    renderCard();
    const region = await regionOf('retail');
    const alert = within(region).getByText(tr('sitemap.hostUnchecked.title')).closest('[data-slot="alert"]')!;
    expect(alert.getAttribute('data-variant')).toBe('default');
    expect(alert.textContent).toContain('x-sitemap-request-host');
    expect(within(await rowOf('retail')).queryByText(tr('sitemap.hostUnchecked.title'))).toBeNull();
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

describe('the keys the card reads (217 T063)', () => {
  // Last in the file, after every case above has rendered through the recording bundles.
  it('finds every one of them in both bundles, non-empty', () => {
    expect(asked.size).toBeGreaterThan(40);
    for (const key of asked) {
      expect(enBundle[key]?.trim(), `en ${key}`).toBeTruthy();
      expect(plBundle[key]?.trim(), `pl ${key}`).toBeTruthy();
    }
  });
});
