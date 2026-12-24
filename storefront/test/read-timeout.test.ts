import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #2916 — no page waits for the backend without end, and a read that was given up on is
 * never mistaken for a page that does not exist.
 *
 * `cache` is React's per-render memo; outside a server render it remembers nothing, so it is
 * replaced by one that a test starts anew: `newRequest()` is the next page, `renderAgain()` the
 * second render Next makes of a failed page, `routeHandler()` a place that is no page.
 */
let memo: Map<unknown, unknown> | null = new Map();
let request = new Headers();
const renderAgain = (): void => void (memo = new Map());
const routeHandler = (): void => void (memo = null);
const newRequest = (): void => {
  renderAgain();
  request = new Headers();
};
vi.mock('next/headers', () => ({ headers: async () => request }));
vi.mock('react', async (importActual) => ({
  ...(await importActual<typeof import('react')>()),
  cache: (fn: () => unknown) => (): unknown => {
    if (memo === null) return fn();
    if (!memo.has(fn)) memo.set(fn, fn());
    return memo.get(fn);
  },
}));
vi.mock('../lib/api/channel-headers', () => ({ activeChannelHeaders: async () => ({}) }));
const notFoundOrRedirect = vi.hoisted(() => vi.fn(async () => {
  throw new Error('NOT_FOUND');
}));
vi.mock('../lib/redirects/lazy-resolve', () => ({ notFoundOrRedirect }));

const { apiGet, apiGetForViewer, StorefrontApiError } = await import('../lib/api/client');
const { READ_TIMEOUT_MS, PAGE_READS_TIMEOUT_MS } = await import('../lib/api/read-timeout');
const { errorSignals } = await import('../lib/api/backend-reachability');
const { productIdForKey } = await import('../app/(catalog)/p/[slug]/resolution');
const { landingAddress } = await import('../app/(catalog)/c/[slug]/[landing]/resolution');
const { getCategoryLandingPages } = await import('../lib/api/filter-landing-pages');
const { getCmsPageBySlug } = await import('../lib/api/cms');
const { getHomepageConfig } = await import('../lib/api/homepage');
const { apiGetAuthed, apiMutate } = await import('../lib/api/mutations');
const { getSpeculationRulesConfig } = await import('../lib/api/speculation-rules');
const { getCartItemCount } = await import('../lib/api/cart');
const { getStorefrontQuoteRequestSettings } = await import('../lib/api/rfq');
const { fetchPwaConfig } = await import('../lib/api/pwa-server');
const { getNewsletterStatus } = await import('../lib/api/newsletter');

const fetchMock = vi.fn<typeof fetch>();
const never = (): Promise<Response> => new Promise(() => {});
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

/** How a promise ended after `ms`, without leaving its rejection unhandled. */
async function after(ms: number, promise: Promise<unknown>): Promise<unknown> {
  let outcome: unknown = 'pending';
  promise.then(
    (value) => (outcome = { value }),
    (error: unknown) => (outcome = error),
  );
  await vi.advanceTimersByTimeAsync(ms);
  return outcome;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('BACKEND_BASE_URL', 'http://backend.test');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  notFoundOrRedirect.mockClear();
  newRequest();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('one read', () => {
  it.each([
    ['apiGet', () => apiGet('/x')],
    ['apiGetForViewer', () => apiGetForViewer('/x', { viewerSession: 's' })],
    ['apiGetAuthed', () => apiGetAuthed({ path: '/x', sessionCookie: 's' })],
  ])('%s gives up when the backend does not answer', async (_name, read) => {
    fetchMock.mockImplementation(never);
    const pending = read();
    expect(await after(READ_TIMEOUT_MS - 1, pending)).toBe('pending');
    const error = await after(1, pending);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(StorefrontApiError);
    expect(errorSignals(error)).toContain('TimeoutError');
  });

  it('gives up on a body that never ends, not only on missing headers', async () => {
    fetchMock.mockResolvedValue(new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) })));
    expect(errorSignals(await after(READ_TIMEOUT_MS, apiGet('/x')))).toContain('TimeoutError');
  });

  it('passes an answer inside the limit, and leaves no timer behind', async () => {
    fetchMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, READ_TIMEOUT_MS - 1));
      return json({ data: 1 });
    });
    expect(await after(READ_TIMEOUT_MS - 1, apiGet('/x'))).toEqual({ value: { data: 1 } });
    expect(vi.getTimerCount()).toBe(0);
  });

  // Next shares identical requests within a render only while they carry no signal.
  it('sends the request without a signal', async () => {
    fetchMock.mockResolvedValue(json({}));
    await apiGet('/x');
    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty('signal');
  });

  it('handles the late failure of a read it gave up on', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail: (error: Error) => void = () => {};
      fetchMock.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
      await after(READ_TIMEOUT_MS, apiGet('/x'));
      vi.useRealTimers();
      fail(new TypeError('fetch failed'));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

// Pages wait for these: the header, the footer, the product page's quote button, the account.
describe('the readers with a request of their own', () => {
  it.each([
    ['speculation rules', getSpeculationRulesConfig, { enabled: true, eagerness: 'moderate' }],
    ['cart count', () => getCartItemCount({ session: 's' }), 0],
    ['quote settings', getStorefrontQuoteRequestSettings, { showAddToQuoteOnCard: true, showAddToQuoteOnPdp: true }],
    ['PWA settings', () => fetchPwaConfig('web'), expect.objectContaining({ pushEnabled: false })],
    ['newsletter status', () => getNewsletterStatus('web'), { enabled: false, optInMode: 'double' }],
  ])('%s fall back as on any failed read', async (_name, read, fallback) => {
    fetchMock.mockImplementation(never);
    expect(await after(READ_TIMEOUT_MS, read())).toEqual({ value: fallback });
  });

  it('a write has no limit: it may still succeed after the visitor was told it had not', async () => {
    fetchMock.mockImplementation(never);
    expect(await after(PAGE_READS_TIMEOUT_MS * 3, apiMutate({ method: 'POST', path: '/x' }))).toBe('pending');
  });
});

// `specs/218-filter-landing-pages/` — the read that decides whether the address exists, and the one that adds links.
describe('the landing page reads', () => {
  const modules = { isPresent: () => true } as never;

  it('fail the address, and never call it missing, when the backend does not answer', async () => {
    const category = { kind: 'category', categoryId: 'id-1', key: 'drills', globalKey: 'drills', paths: { canonical: '/c/drills', alternates: [], xDefault: null } };
    fetchMock.mockImplementation((url) => (String(url).includes('/filter-landing-pages/') ? never() : Promise.resolve(json({ data: category }))));
    const error = await after(READ_TIMEOUT_MS, landingAddress('drills', 'bosch', {}, modules));
    expect(errorSignals(error)).toContain('TimeoutError');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/filter-landing-pages/resolve'))).toBe(true);
  });

  it('leave the category without its links', async () => {
    fetchMock.mockImplementation(never);
    expect(await after(READ_TIMEOUT_MS, getCategoryLandingPages('id-1', {}, modules))).toEqual({ value: [] });
  });
});

describe('all reads of one page', () => {
  it('stop waiting together, however many are made one after another', async () => {
    fetchMock.mockImplementation(never);
    const page = (async () => {
      let leftOut = 0;
      for (let i = 0; i < 8; i++) await apiGet(`/optional/${i}`).catch(() => leftOut++);
      return leftOut;
    })();
    expect(await after(PAGE_READS_TIMEOUT_MS - 1, page)).toBe('pending');
    expect(await after(1, page)).toEqual({ value: 8 });
    // Two waited their ten seconds; the rest were refused without asking a slow backend for more.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('start anew for the next page', async () => {
    fetchMock.mockImplementation(never);
    await after(PAGE_READS_TIMEOUT_MS, Promise.allSettled([apiGet('/a').catch(() => apiGet('/b'))]));
    newRequest();
    fetchMock.mockResolvedValue(json({ data: 1 }));
    expect(await after(0, apiGet('/c'))).toEqual({ value: { data: 1 } });
  });

  it('are not waited for again when Next renders the failed page a second time', async () => {
    fetchMock.mockImplementation(never);
    await after(READ_TIMEOUT_MS, apiGet('/main'));
    renderAgain();
    expect(errorSignals(await after(0, apiGet('/main')))).toContain('TimeoutError');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('are not counted together in a route handler: the sitemap makes many reads on purpose', async () => {
    routeHandler();
    fetchMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, READ_TIMEOUT_MS / 2));
      return json({ data: 1 });
    });
    const walk = (async () => {
      for (let i = 0; i < 8; i++) await apiGet('/products');
      return 'all pages';
    })();
    expect(await after(READ_TIMEOUT_MS * 4, walk)).toEqual({ value: 'all pages' });
  });
});

describe('a missing page and a slow one', () => {
  const missing = (): Response => json({ error: { code: 'NOT_FOUND', message: 'no' } }, 404);

  it('a product the backend does not know is not found; one it does not answer for is an error', async () => {
    fetchMock.mockImplementation(async () => missing());
    await expect(productIdForKey('drill', {})).rejects.toThrow('NOT_FOUND');
    notFoundOrRedirect.mockClear();
    fetchMock.mockImplementation(never);
    expect(errorSignals(await after(READ_TIMEOUT_MS, productIdForKey('drill', {})))).toContain('TimeoutError');
    expect(notFoundOrRedirect).not.toHaveBeenCalled();
  });

  it('a content page likewise: null only for the backend\'s own 404', async () => {
    fetchMock.mockImplementation(async () => missing());
    expect(await getCmsPageBySlug('about-us', {})).toBeNull();
    fetchMock.mockImplementation(never);
    expect(errorSignals(await after(READ_TIMEOUT_MS, getCmsPageBySlug('about-us', {})))).toContain('TimeoutError');
  });

  it('a home page whose setting cannot be read in time does not become the built-in one', async () => {
    fetchMock.mockImplementation(never);
    expect(errorSignals(await after(READ_TIMEOUT_MS, getHomepageConfig({})))).toContain('TimeoutError');
  });
});
