import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { URL_REDIRECT_TELEMETRY_COUNT_MAX } from '@endora-commerce/contracts';
import {
  MAX_HIT_RULES_PER_CHANNEL,
  MAX_NOT_FOUND_PATHS,
  TELEMETRY_COUNT_MAX,
  TELEMETRY_FLUSH_EVERY_MS,
  TELEMETRY_PATH,
  createNotFoundAggregator,
  createRedirectHitAggregator,
  createTelemetryFlusher,
  notFoundReportOf,
  telemetryPosts,
  type TelemetryFlusherDeps,
} from '../../lib/redirects/telemetry';
import { NOT_FOUND_LOG_REQUEST_HEADER } from '../../lib/redirects/internal-headers';

/**
 * `specs/213-url-redirects/` T093 — the not-found reporter and the telemetry flush
 * (`contracts/storefront-map.md` §5; research R-10; US6 scenario 3; review items 4 and 13).
 *
 * `app/not-found.tsx` reports the address a visitor did not find — the CMS catch-all's and a
 * route-level `notFound()` alike, as both render that page — **only** when the middleware stamped
 * `x-endora-not-found-log: 1`, and reads no map: the render runtime holds none. The path is decided
 * on the logical path through `notFoundPathAdmissible`, and reported as the browser had it, the
 * language prefix included and the query left out. Paths are held per runtime, at most 1 000 per
 * window; the flush runs at most every 60 s, through `after()` in the render and `event.waitUntil`
 * in the middleware, and empties both counters.
 */

const { requestHeaders, scheduled } = vi.hoisted(() => ({
  requestHeaders: new Map<string, string>(),
  scheduled: [] as (() => unknown)[],
}));

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null }),
}));
vi.mock('next/server', async (importActual) => ({
  ...(await importActual<typeof import('next/server')>()),
  after: (task: () => unknown) => scheduled.push(task),
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ ctx: {}, locale: 'en-US', modules: { isPresent: () => false } }),
}));
vi.mock('../../lib/api/catalog', () => ({ getCategoryTree: async () => [] }));
vi.mock('../../lib/api/shop', () => ({ getShopInfo: async () => ({ supportEmail: '', contactEmail: '', phone: '' }) }));
vi.mock('../../lib/i18n/localized-link', () => ({
  LocalizedLink: ({ children }: { children: unknown }) => children,
  LocalizedForm: ({ children }: { children: unknown }) => children,
}));

const BACKEND = 'http://backend.test';

interface Sent {
  readonly url: string;
  readonly channel: string | null;
  readonly body: {
    hits: { ruleId: string; count: number; lastAt: string }[];
    notFound: { path: string; count: number; firstAt: string; lastAt: string }[];
    dropped?: number;
  };
  readonly bytes: number;
}

function harness(answer: () => Promise<Response> = async () => new Response(null, { status: 202 })) {
  let now = 1_000_000;
  const sent: Sent[] = [];
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const text = String(init?.body ?? '');
    sent.push({
      url: input,
      channel: headers.get('x-sales-channel'),
      body: JSON.parse(text) as Sent['body'],
      bytes: new TextEncoder().encode(text).length,
    });
    expect(init?.method).toBe('POST');
    expect(headers.get('content-type')).toBe('application/json');
    return answer();
  });
  const hits = createRedirectHitAggregator({ now: () => now });
  const notFound = createNotFoundAggregator({ now: () => now });
  const deps: TelemetryFlusherDeps = { fetch, now: () => now, baseUrl: () => BACKEND, hits, notFound };
  const flusher = createTelemetryFlusher(deps);
  return { fetch, sent, hits, notFound, flusher, advance: (ms: number) => (now += ms) };
}

function stamped(path: string, extra: Record<string, string> = {}): Headers {
  return new Headers({ [NOT_FOUND_LOG_REQUEST_HEADER]: '1', 'x-pathname': path, ...extra });
}

describe('what is reported', () => {
  it('reports nothing without the internal header, or with any other value of it', () => {
    expect(notFoundReportOf(new Headers({ 'x-pathname': '/old-page' }))).toBeNull();
    expect(notFoundReportOf(new Headers({ 'x-pathname': '/old-page', [NOT_FOUND_LOG_REQUEST_HEADER]: 'true' }))).toBeNull();
  });

  it('reports the path, with the language prefix and the channel, never the query', () => {
    expect(notFoundReportOf(stamped('/old-page'))).toEqual({ channelCode: undefined, path: '/old-page' });
    expect(
      notFoundReportOf(stamped('/old-page', { 'x-storefront-language-prefix': 'en', 'x-sales-channel': 'b2b' })),
    ).toEqual({ channelCode: 'b2b', path: '/en/old-page' });
    expect(notFoundReportOf(stamped('/pl/unknown/deep/path'))).toEqual({ channelCode: undefined, path: '/pl/unknown/deep/path' });
  });

  it.each([
    ['/returns/track/abc', ''],
    ['/returns/track/abc', 'en'],
    ['/compare/share/abc', 'en'],
    ['/invitations/abc', 'en'],
    ['/account/orders/1', ''],
    ['/api/v1/anything', ''],
    ['/users/someone@example.com', ''],
    ['/users/someone%40example.com', 'pl'],
    ['/reset/eyJhbGciOiJIUzI1NiJ9abcdEF12', ''],
    ['/x/0f3a9c4e5b6d7e8f9a0b1c2d3e4f5a6b', ''],
  ])('never reports %s (prefix "%s"): reserved areas, an @, a secret-looking segment', (path, prefix) => {
    expect(notFoundReportOf(stamped(path, { 'x-storefront-language-prefix': prefix }))).toBeNull();
  });

  it.each([
    ['/p/old-product', ''],
    ['/c/old-category', 'en'],
    ['/blog/old-post', 'pl'],
    ['/old-landing', 'en'],
  ])('reports %s (prefix "%s"): entity-addressed areas and the blog are logged', (path, prefix) => {
    expect(notFoundReportOf(stamped(path, { 'x-storefront-language-prefix': prefix }))).not.toBeNull();
  });
});

describe('the not-found counter', () => {
  it('counts per channel and path, with the first and last time', () => {
    const { notFound, advance } = harness();
    notFound.record('b2b', '/old');
    advance(10);
    notFound.record('b2b', '/old');
    notFound.record(undefined, '/other');
    expect(notFound.drain()).toEqual([
      {
        channelCode: 'b2b',
        notFound: [{ path: '/old', count: 2, firstAt: new Date(1_000_000).toISOString(), lastAt: new Date(1_000_010).toISOString() }],
        dropped: 0,
      },
      {
        channelCode: undefined,
        notFound: [{ path: '/other', count: 1, firstAt: new Date(1_000_010).toISOString(), lastAt: new Date(1_000_010).toISOString() }],
        dropped: 0,
      },
    ]);
    expect(notFound.drain()).toEqual([]);
  });

  it('holds at most 1 000 paths per window, across channels; the rest are counted as dropped', () => {
    const { notFound } = harness();
    for (let i = 0; i < MAX_NOT_FOUND_PATHS - 1; i += 1) notFound.record('b2b', `/old-${i}`);
    notFound.record('retail', '/a');
    notFound.record('retail', '/b');
    notFound.record('b2b', '/c');
    notFound.record('b2b', '/old-0');
    const batches = notFound.drain();
    expect(batches.reduce((n, b) => n + b.notFound.length, 0)).toBe(MAX_NOT_FOUND_PATHS);
    expect(batches.find((b) => b.channelCode === 'retail')).toMatchObject({ dropped: 1 });
    expect(batches.find((b) => b.channelCode === 'b2b')).toMatchObject({ dropped: 1 });
    expect(batches.find((b) => b.channelCode === 'b2b')?.notFound[0]).toMatchObject({ path: '/old-0', count: 2 });
  });
});

describe('the flush', () => {
  it('runs at most every 60 s, and sends nothing when nothing was counted', async () => {
    const { flusher, fetch, notFound, advance } = harness();
    notFound.record('b2b', '/old');
    expect(flusher.flushIfDue()).toBeNull();
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(fetch).toHaveBeenCalledTimes(1);
    notFound.record('b2b', '/old');
    advance(TELEMETRY_FLUSH_EVERY_MS - 1);
    expect(flusher.flushIfDue()).toBeNull();
    advance(1);
    await flusher.flushIfDue();
    expect(fetch).toHaveBeenCalledTimes(2);
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('posts one body per channel, naming the channel, with hits and paths together', async () => {
    const { flusher, sent, hits, notFound, advance } = harness();
    hits.record('b2b', 'rule-a');
    hits.record('b2b', 'rule-a');
    notFound.record('b2b', '/old');
    notFound.record(undefined, '/other');
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(sent.map((s) => s.url)).toEqual([`${BACKEND}${TELEMETRY_PATH}`, `${BACKEND}${TELEMETRY_PATH}`]);
    const b2b = sent.find((s) => s.channel === 'b2b');
    expect(b2b?.body.hits).toEqual([{ ruleId: 'rule-a', count: 2, lastAt: expect.any(String) }]);
    expect(b2b?.body.notFound).toEqual([{ path: '/old', count: 1, firstAt: expect.any(String), lastAt: expect.any(String) }]);
    const fallback = sent.find((s) => s.channel === null);
    expect(fallback?.body).toMatchObject({ hits: [], notFound: [{ path: '/other' }] });
  });

  it('drains the hit counter on every flush, leaving it empty (review of #2750)', async () => {
    const { flusher, hits, advance } = harness();
    hits.record('b2b', 'rule-a');
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(hits.drain()).toEqual([]);
  });

  it('splits a large window into bodies of at most 64 KB, losing nothing', async () => {
    const { flusher, sent, hits, notFound, advance } = harness();
    for (let i = 0; i < MAX_HIT_RULES_PER_CHANNEL + 3; i += 1) {
      hits.record('b2b', `0b7c6f1e-0000-4000-8000-${String(i).padStart(12, '0')}`);
    }
    for (let i = 0; i < MAX_NOT_FOUND_PATHS; i += 1) notFound.record('b2b', `/old/${'x'.repeat(400)}/${i}`);
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(sent.length).toBeGreaterThan(1);
    for (const s of sent) {
      expect(s.bytes).toBeLessThanOrEqual(65_536);
      expect(s.channel).toBe('b2b');
    }
    expect(sent.reduce((n, s) => n + s.body.hits.length, 0)).toBe(MAX_HIT_RULES_PER_CHANNEL);
    expect(sent.reduce((n, s) => n + s.body.notFound.length, 0)).toBe(MAX_NOT_FOUND_PATHS);
    expect(sent.reduce((n, s) => n + (s.body.dropped ?? 0), 0)).toBe(0);
  });

  it('sends the not-found paths dropped over the bound', async () => {
    const { flusher, sent, notFound, advance } = harness();
    for (let i = 0; i < MAX_NOT_FOUND_PATHS + 7; i += 1) notFound.record('b2b', `/old-${i}`);
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(sent.reduce((n, s) => n + (s.body.dropped ?? 0), 0)).toBe(7);
  });

  it('never sends a count or a dropped count above the route\'s ceiling of 1 000 000', () => {
    expect(TELEMETRY_COUNT_MAX).toBe(URL_REDIRECT_TELEMETRY_COUNT_MAX);
    const at = new Date(1_000).toISOString();
    const posts = telemetryPosts(
      [{ channelCode: 'b2b', hits: [{ ruleId: 'rule-a', count: 5_000_000, lastAt: at }], dropped: 0 }],
      [{ channelCode: 'b2b', notFound: [{ path: '/old', count: 5_000_000, firstAt: at, lastAt: at }], dropped: 5_000_000 }],
    );
    expect(posts).toHaveLength(1);
    const body = JSON.parse(posts[0]!.body) as { hits: Array<{ count: number }>; notFound: Array<{ count: number }>; dropped: number };
    expect(body.hits.map((h) => h.count)).toEqual([TELEMETRY_COUNT_MAX]);
    expect(body.notFound.map((p) => p.count)).toEqual([TELEMETRY_COUNT_MAX]);
    expect(body.dropped).toBe(TELEMETRY_COUNT_MAX);
  });

  it('drops a batch that fails, never throwing and never sending it again', async () => {
    const { flusher, fetch, notFound, advance } = harness(async () => {
      throw new Error('unreachable');
    });
    notFound.record('b2b', '/old');
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await expect(flusher.flushIfDue()).resolves.toBeUndefined();
    advance(TELEMETRY_FLUSH_EVERY_MS);
    await flusher.flushIfDue();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('app/not-found.tsx', () => {
  const fetch = vi.fn(async () => new Response(null, { status: 202 }));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-19T10:00:00Z'));
    vi.resetModules();
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('BACKEND_BASE_URL', BACKEND);
    requestHeaders.clear();
    scheduled.length = 0;
    fetch.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function renderPage(): Promise<void> {
    const page = await import('../../app/not-found');
    renderToString(await page.default());
  }

  async function runScheduled(): Promise<void> {
    for (const task of scheduled.splice(0)) await task();
  }

  it('reports the path behind the header, reads no map, and flushes through after() once due', async () => {
    requestHeaders.set(NOT_FOUND_LOG_REQUEST_HEADER, '1');
    requestHeaders.set('x-pathname', '/old-page');
    requestHeaders.set('x-storefront-language-prefix', 'en');
    requestHeaders.set('x-sales-channel', 'b2b');
    await renderPage();
    expect(scheduled).toHaveLength(1);
    await runScheduled();
    expect(fetch).not.toHaveBeenCalled();

    vi.setSystemTime(Date.now() + TELEMETRY_FLUSH_EVERY_MS);
    await renderPage();
    await runScheduled();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${BACKEND}${TELEMETRY_PATH}`);
    expect(new Headers(init.headers).get('x-sales-channel')).toBe('b2b');
    expect(JSON.parse(String(init.body))).toMatchObject({ notFound: [{ path: '/en/old-page', count: 2 }] });
  });

  it('reports nothing and schedules nothing without the header', async () => {
    requestHeaders.set('x-pathname', '/old-page');
    vi.setSystemTime(Date.now() + TELEMETRY_FLUSH_EVERY_MS);
    await renderPage();
    expect(scheduled).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});
