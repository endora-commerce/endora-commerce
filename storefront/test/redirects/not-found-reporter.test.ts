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
 * `notFoundOrRedirect()` reports the address a visitor did not find, where a route has decided on the
 * 404, once per request and **only** when the middleware stamped `x-endora-not-found-log: 1`. It reads
 * no map: the render runtime holds none. `app/not-found.tsx` reports nothing: Next renders it into the
 * payload of every page, the found ones included. The path is decided
 * on the logical path through `notFoundPathAdmissible`, and reported as the browser had it, the
 * language prefix included and the query left out. Paths are held per runtime, at most 1 000 per
 * window; the flush runs at most every 60 s, through `after()` in the render and `event.waitUntil`
 * in the middleware, and empties both counters.
 */

const { request, session, scheduled } = vi.hoisted(() => ({
  /** One object per request, as Next hands every `headers()` call of a request the same one. */
  request: { headers: new Headers() },
  session: { cookie: undefined as string | undefined },
  scheduled: [] as (() => unknown)[],
}));

vi.mock('next/headers', () => ({
  headers: async () => request.headers,
  cookies: async () => ({
    get: (name: string) => (session.cookie === undefined ? undefined : { name, value: session.cookie }),
  }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  permanentRedirect: (location: string) => {
    throw new Error(`NEXT_REDIRECT 308 ${location}`);
  },
  redirect: (location: string) => {
    throw new Error(`NEXT_REDIRECT 307 ${location}`);
  },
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

describe('what a render reports', () => {
  const fetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-12-19T10:00:00Z'));
    vi.resetModules();
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('BACKEND_BASE_URL', BACKEND);
    session.cookie = undefined;
    scheduled.length = 0;
    fetch.mockReset();
    fetch.mockImplementation(async () => new Response(null, { status: 202 }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** A new request for `path`, with the log on unless `headers` says otherwise. */
  function visit(path: string, headers: Record<string, string> = {}): void {
    request.headers = stamped(path, headers);
  }

  async function answerNotFound(): Promise<void> {
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    await notFoundOrRedirect();
  }

  async function renderNotFoundPage(): Promise<void> {
    const page = await import('../../app/not-found');
    renderToString(await page.default());
  }

  async function runScheduled(): Promise<void> {
    for (const task of scheduled.splice(0)) await task();
  }

  /** Everything the counter holds, sent now. */
  async function reported(): Promise<{ path: string; count: number }[]> {
    await runScheduled();
    const { flushTelemetry } = await import('../../lib/redirects/telemetry');
    await flushTelemetry();
    return fetch.mock.calls
      .filter(([url]) => url === `${BACKEND}${TELEMETRY_PATH}`)
      .flatMap(([, init]) => (JSON.parse(String(init?.body)) as Sent['body']).notFound)
      .map(({ path, count }) => ({ path, count }));
  }

  it('a found page: nothing, although Next renders app/not-found.tsx into its payload', async () => {
    visit('/c/drills');
    await renderNotFoundPage();
    expect(scheduled).toHaveLength(0);
    expect(await reported()).toEqual([]);
  });

  it('a missing address: one, and two after a second request', async () => {
    visit('/c/gone', { 'x-storefront-language-prefix': 'en', 'x-sales-channel': 'b2b' });
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    await renderNotFoundPage();
    visit('/c/gone', { 'x-storefront-language-prefix': 'en', 'x-sales-channel': 'b2b' });
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    await renderNotFoundPage();
    expect(await reported()).toEqual([{ path: '/en/c/gone', count: 2 }]);
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get('x-sales-channel')).toBe('b2b');
  });

  it('a 404 only the page number caused: nothing, though a rule may still answer it (issue #3262)', async () => {
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    visit('/c/drills', { 'x-search': '?page=999' });
    await expect(notFoundOrRedirect({ onlyPageNumber: true })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(scheduled).toHaveLength(0);
    expect(await reported()).toEqual([]);

    session.cookie = 'signed-in';
    fetch.mockImplementation(async () => Response.json({ kind: 'redirect', status: 301, location: '/c/tools' }));
    visit('/c/drills', { 'x-search': '?page=998' });
    await expect(notFoundOrRedirect({ onlyPageNumber: true })).rejects.toThrow('NEXT_REDIRECT 308 /c/tools');
  });

  it('one request whose metadata and page both answer not-found: one', async () => {
    visit('/p/gone');
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(await reported()).toEqual([{ path: '/p/gone', count: 1 }]);
  });

  it('sends the last address within a minute, with no later not-found to carry it', async () => {
    visit('/old-page');
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    visit('/older-page');
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    await runScheduled();
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TELEMETRY_FLUSH_EVERY_MS);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await reported()).toEqual([
      { path: '/old-page', count: 1 },
      { path: '/older-page', count: 1 },
    ]);
  });

  it('flushes through after(), once due', async () => {
    visit('/old-page');
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    await runScheduled();
    expect(fetch).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + TELEMETRY_FLUSH_EVERY_MS);
    visit('/old-page');
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(fetch).not.toHaveBeenCalled();
    await runScheduled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports nothing and schedules nothing without the header', async () => {
    visit('/old-page', { [NOT_FOUND_LOG_REQUEST_HEADER]: '' });
    await expect(answerNotFound()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(scheduled).toHaveLength(0);
    expect(await reported()).toEqual([]);
  });

  it('reports nothing for an address a rule only this visitor may follow answers', async () => {
    session.cookie = 'signed-in';
    fetch.mockImplementation(async (url) =>
      url.endsWith('/resolve')
        ? Response.json({ kind: 'redirect', status: 301, location: '/p/new' })
        : new Response(null, { status: 202 }),
    );
    visit('/p/old');
    await expect(answerNotFound()).rejects.toThrow('NEXT_REDIRECT 308 /p/new');
    expect(scheduled).toHaveLength(0);
    expect(await reported()).toEqual([]);
  });
});
