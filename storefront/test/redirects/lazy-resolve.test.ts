import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LAZY_NEGATIVE_CACHE_MAX,
  LAZY_NEGATIVE_TTL_MS,
  LAZY_RESOLVE_PATH,
  LAZY_RESOLVE_TIMEOUT_MS,
  createLazyResolver,
  type LazyRequest,
} from '../../lib/redirects/lazy-resolve';

/**
 * `specs/213-url-redirects/` T048a — the lazy helper of the not-found branch
 * (`contracts/storefront-map.md` §7.1; research R-20; ruling OQ-6 as amended, ruling R3; review
 * B1, B2).
 *
 * A route about to answer 404 asks the backend's lazy set **by path**, only for a signed-in
 * visitor, forwarding the session cookie and the visitor's `x-forwarded-for` as received. A
 * redirect is a real `308` for a permanent rule and `307` for a temporary one; everything else —
 * `gone`, `none`, a `503`, any failure, a timeout — is the plain 404. Negative answers are
 * remembered for 60 s per channel, address and visitor, and never shared between a signed-in
 * visitor and anyone else; positive answers never.
 */

interface Call {
  url: string;
  init: RequestInit;
  headers: Headers;
  body: unknown;
}

type Reply = { status: number; body?: unknown } | { throws: unknown };

function harness(initial: Reply = { status: 200, body: { kind: 'none' } }) {
  let reply = initial;
  let now = 5_000_000;
  const calls: Call[] = [];
  const resolver = createLazyResolver({
    baseUrl: () => 'http://backend.test:3001',
    now: () => now,
    fetch: async (input, init = {}) => {
      calls.push({
        url: String(input),
        init,
        headers: new Headers(init.headers),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      });
      if ('throws' in reply) throw reply.throws;
      return Response.json(reply.body ?? {}, { status: reply.status });
    },
  });
  return {
    resolver,
    calls,
    replyWith(next: Reply) {
      reply = next;
    },
    advance(ms: number) {
      now += ms;
    },
  };
}

function lazy(overrides: Partial<LazyRequest> = {}): LazyRequest {
  return {
    channelCode: 'b2b',
    path: '/en/p/old-drill',
    search: '?ref=mail',
    language: { code: 'en-US', logicalPath: '/p/old-drill', prefix: '/en' },
    sessionCookie: 'session-a',
    forwardedFor: '203.0.113.7, 10.0.0.1',
    ...overrides,
  };
}

const NOT_FOUND = { kind: 'not-found' } as const;

describe('who is asked about', () => {
  it('a visitor with no session gets the plain 404, and the backend is not called', async () => {
    const h = harness({ status: 200, body: { kind: 'redirect', status: 301, location: '/p/drill' } });
    expect(await h.resolver.resolve(lazy({ sessionCookie: null }))).toEqual(NOT_FOUND);
    expect(await h.resolver.resolve(lazy({ sessionCookie: '' }))).toEqual(NOT_FOUND);
    expect(h.calls).toEqual([]);
  });

  it('a signed-in visitor: one call by path, with the session cookie, the forwarded address and the channel', async () => {
    const h = harness();
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(1);
    const [call] = h.calls;
    expect(call?.url).toBe(`http://backend.test:3001${LAZY_RESOLVE_PATH}`);
    expect(call?.init.method).toBe('POST');
    expect(call?.body).toEqual({
      path: '/en/p/old-drill',
      search: '?ref=mail',
      language: { code: 'en-US', logicalPath: '/p/old-drill', prefix: '/en' },
    });
    expect(call?.headers.get('cookie')).toBe('b2b_session=session-a');
    expect(call?.headers.get('x-forwarded-for')).toBe('203.0.113.7, 10.0.0.1');
    expect(call?.headers.get('x-sales-channel')).toBe('b2b');
    expect(call?.headers.get('content-type')).toBe('application/json');
    expect(call?.init.cache).toBe('no-store');
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(LAZY_RESOLVE_TIMEOUT_MS).toBe(1_500);
  });

  it('forwards no x-forwarded-for when the visitor’s request carried none', async () => {
    const h = harness();
    await h.resolver.resolve(lazy({ forwardedFor: null }));
    expect(h.calls[0]?.headers.has('x-forwarded-for')).toBe(false);
  });
});

describe('what the answer becomes', () => {
  it.each([
    [301, 308],
    [308, 308],
    [302, 307],
    [307, 307],
  ] as const)('a %i rule is a real %i', async (rule, http) => {
    const h = harness({ status: 200, body: { kind: 'redirect', status: rule, location: '/en/p/drill?ref=mail' } });
    expect(await h.resolver.resolve(lazy())).toEqual({ kind: 'redirect', status: http, location: '/en/p/drill?ref=mail' });
  });

  it.each<[string, Reply]>([
    ['gone', { status: 200, body: { kind: 'gone' } }],
    ['none', { status: 200, body: { kind: 'none' } }],
    ['a 503', { status: 503, body: { error: { code: 'MODULE_DISABLED' } } }],
    ['a 500', { status: 500, body: { error: { code: 'INTERNAL' } } }],
    ['a 403', { status: 403, body: { error: { code: 'SALES_CHANNEL_ACCESS_DENIED' } } }],
    ['a timeout', { throws: new DOMException('The operation was aborted due to timeout', 'TimeoutError') }],
    ['a transport failure', { throws: new TypeError('fetch failed') }],
    ['an answer of another shape', { status: 200, body: { kind: 'redirect', status: 200, location: '/x' } }],
    ['a protocol-relative location', { status: 200, body: { kind: 'redirect', status: 301, location: '//elsewhere.example/x' } }],
    ['a backslash location', { status: 200, body: { kind: 'redirect', status: 301, location: '/\\elsewhere.example/x' } }],
    ['a location with another scheme', { status: 200, body: { kind: 'redirect', status: 301, location: 'javascript:alert(1)' } }],
    // A `.` or `..` segment, plain or percent-encoded: each resolves to `//other.example…`.
    ['a /..// location', { status: 200, body: { kind: 'redirect', status: 301, location: '/..//other.example/x' } }],
    ['a /.// location', { status: 200, body: { kind: 'redirect', status: 301, location: '/.//other.example' } }],
    ['a /%2e%2e// location', { status: 200, body: { kind: 'redirect', status: 301, location: '/%2e%2e//other.example' } }],
    ['a /a/..// location', { status: 200, body: { kind: 'redirect', status: 301, location: '/a/..//other.example' } }],
    ['an https location with a dot segment', { status: 200, body: { kind: 'redirect', status: 301, location: 'https://b2b.example/..//other.example' } }],
    ['an https location whose path starts with //', { status: 200, body: { kind: 'redirect', status: 301, location: 'https://b2b.example//other.example' } }],
  ])('%s is the plain 404', async (_label, reply) => {
    const h = harness(reply);
    expect(await h.resolver.resolve(lazy())).toEqual(NOT_FOUND);
  });

  it('an https location is followed (the backend checked it against the channel’s hosts)', async () => {
    const h = harness({ status: 200, body: { kind: 'redirect', status: 308, location: 'https://b2b.example/en/p/drill' } });
    expect(await h.resolver.resolve(lazy())).toEqual({ kind: 'redirect', status: 308, location: 'https://b2b.example/en/p/drill' });
  });
});

describe('the negative cache (ruling R3)', () => {
  it('remembers a none for the same path, query and session for 60 s', async () => {
    const h = harness();
    await h.resolver.resolve(lazy());
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(1);
    h.advance(LAZY_NEGATIVE_TTL_MS - 1);
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(1);
    h.advance(1);
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(2);
  });

  it('remembers one answer for the two spellings of an accented address, and keeps case apart (issue #3147)', async () => {
    const h = harness();
    await h.resolver.resolve(lazy({ path: '/caf%C3%A9' }));
    await h.resolver.resolve(lazy({ path: '/cafe%CC%81' }));
    expect(h.calls).toHaveLength(1);
    await h.resolver.resolve(lazy({ path: '/CAF%C3%89' }));
    expect(h.calls).toHaveLength(2);
  });

  it('keys on the query and the channel too', async () => {
    const h = harness();
    await h.resolver.resolve(lazy());
    await h.resolver.resolve(lazy({ search: '' }));
    await h.resolver.resolve(lazy({ channelCode: 'other' }));
    await h.resolver.resolve(lazy({ channelCode: undefined }));
    expect(h.calls).toHaveLength(4);
  });

  it('never shares one signed-in visitor’s none with another', async () => {
    const h = harness();
    await h.resolver.resolve(lazy({ sessionCookie: 'session-a' }));
    h.replyWith({ status: 200, body: { kind: 'redirect', status: 301, location: '/en/p/drill' } });
    expect(await h.resolver.resolve(lazy({ sessionCookie: 'session-b' }))).toEqual({ kind: 'redirect', status: 308, location: '/en/p/drill' });
    expect(h.calls).toHaveLength(2);
  });

  it('never uses an anonymous visitor’s answer for a signed-in one, who still gets one call', async () => {
    const h = harness({ status: 200, body: { kind: 'redirect', status: 301, location: '/en/p/drill' } });
    await h.resolver.resolve(lazy({ sessionCookie: null }));
    await h.resolver.resolve(lazy({ sessionCookie: null }));
    expect(await h.resolver.resolve(lazy())).toEqual({ kind: 'redirect', status: 308, location: '/en/p/drill' });
    expect(h.calls).toHaveLength(1);
  });

  it('never uses a signed-in visitor’s none for an anonymous visitor — who is not asked about anyway', async () => {
    const h = harness();
    await h.resolver.resolve(lazy());
    expect(await h.resolver.resolve(lazy({ sessionCookie: null }))).toEqual(NOT_FOUND);
    expect(h.calls).toHaveLength(1);
  });

  it('does not remember an error or a timeout', async () => {
    const h = harness({ status: 500, body: {} });
    await h.resolver.resolve(lazy());
    h.replyWith({ throws: new DOMException('timeout', 'TimeoutError') });
    await h.resolver.resolve(lazy());
    h.replyWith({ status: 503, body: { error: { code: 'MODULE_DISABLED' } } });
    await h.resolver.resolve(lazy());
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(4);
  });

  it('never remembers a positive answer', async () => {
    const h = harness({ status: 200, body: { kind: 'redirect', status: 301, location: '/en/p/drill' } });
    await h.resolver.resolve(lazy());
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(2);
  });

  it('remembers gone like none — both are the plain 404', async () => {
    const h = harness({ status: 200, body: { kind: 'gone' } });
    await h.resolver.resolve(lazy());
    await h.resolver.resolve(lazy());
    expect(h.calls).toHaveLength(1);
  });

  it('holds at most its bound of entries', async () => {
    const h = harness();
    for (let i = 0; i < LAZY_NEGATIVE_CACHE_MAX + 10; i += 1) await h.resolver.resolve(lazy({ path: `/en/x-${i}` }));
    expect(h.resolver.cacheSize()).toBe(LAZY_NEGATIVE_CACHE_MAX);
    expect(LAZY_NEGATIVE_CACHE_MAX).toBe(5_000);
  });
});

// ---------------------------------------------------------------------------------------------
// The helper as a route calls it, and the routes that call it
// ---------------------------------------------------------------------------------------------

const { requestHeaders, requestCookies, navigation } = vi.hoisted(() => ({
  requestHeaders: new Map<string, string>(),
  requestCookies: new Map<string, string>(),
  navigation: {
    notFound: vi.fn(() => {
      throw new Error('NEXT_NOT_FOUND');
    }),
    permanentRedirect: vi.fn((location: string) => {
      throw new Error(`NEXT_REDIRECT 308 ${location}`);
    }),
    redirect: vi.fn((location: string) => {
      throw new Error(`NEXT_REDIRECT 307 ${location}`);
    }),
  },
}));
const dynamicReads = vi.hoisted(() => [] as string[]);
vi.mock('next/headers', () => ({
  headers: async () => {
    dynamicReads.push('headers');
    return { get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null };
  },
  cookies: async () => {
    dynamicReads.push('cookies');
    return { get: (name: string) => (requestCookies.has(name) ? { name, value: requestCookies.get(name) } : undefined) };
  },
}));
vi.mock('next/navigation', () => navigation);

describe('notFoundOrRedirect, from a route', () => {
  const fetch = vi.fn<(input: string, init: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    requestHeaders.clear();
    requestCookies.clear();
    fetch.mockReset();
    vi.stubGlobal('fetch', fetch);
    for (const fn of Object.values(navigation)) fn.mockClear();
  });

  it('answers the plain 404 for an anonymous visitor without asking', async () => {
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    requestHeaders.set('x-pathname', '/p/gone-forever');
    await expect(notFoundOrRedirect()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks with the address the visitor sent — prefix, logical path and query — and answers a real 308', async () => {
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    requestHeaders.set('x-pathname', '/p/old-drill');
    requestHeaders.set('x-search', '?ref=mail');
    requestHeaders.set('x-storefront-language', 'en-US');
    requestHeaders.set('x-storefront-language-prefix', 'en');
    requestHeaders.set('x-sales-channel', 'b2b');
    requestHeaders.set('x-forwarded-for', '203.0.113.9');
    requestCookies.set('b2b_session', 'session-route');
    fetch.mockResolvedValue(Response.json({ kind: 'redirect', status: 301, location: '/en/p/drill' }));
    await expect(notFoundOrRedirect()).rejects.toThrow('NEXT_REDIRECT 308 /en/p/drill');
    const [, init] = fetch.mock.calls[0]!;
    expect(JSON.parse(String(init.body))).toEqual({
      path: '/en/p/old-drill',
      search: '?ref=mail',
      language: { code: 'en-US', logicalPath: '/p/old-drill', prefix: '/en' },
    });
    const headers = new Headers(init.headers);
    expect(headers.get('cookie')).toBe('b2b_session=session-route');
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.9');
    expect(headers.get('x-sales-channel')).toBe('b2b');
  });

  it('sends the lazy 308 with no-store: it reads the request headers and cookies before redirecting', async () => {
    // Next sends a render that read `headers()` or `cookies()` with `Cache-Control: private,
    // no-cache, no-store, max-age=0, must-revalidate`, a redirect thrown from it included. So the
    // lazy 308 — an answer for one signed-in visitor — is never stored by a shared cache as long
    // as both are read before the redirect is thrown, and no route that calls the helper opts
    // into a static or cached render (held in 'the routes that call it' below).
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    requestHeaders.set('x-pathname', '/p/old-drill');
    requestCookies.set('b2b_session', 'session-no-store');
    dynamicReads.length = 0;
    navigation.permanentRedirect.mockImplementationOnce((location: string) => {
      dynamicReads.push(`308 ${location}`);
      throw new Error(`NEXT_REDIRECT 308 ${location}`);
    });
    fetch.mockResolvedValue(Response.json({ kind: 'redirect', status: 308, location: '/p/drill' }));
    await expect(notFoundOrRedirect()).rejects.toThrow('NEXT_REDIRECT 308 /p/drill');
    expect(dynamicReads).toEqual(['headers', 'cookies', '308 /p/drill']);
  });

  it('answers a real 307 for a temporary rule, on an unprefixed default language', async () => {
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    requestHeaders.set('x-pathname', '/');
    requestHeaders.set('x-storefront-language', 'pl-PL');
    requestHeaders.set('x-storefront-language-prefix', '');
    requestCookies.set('b2b_session', 'session-307');
    fetch.mockResolvedValue(Response.json({ kind: 'redirect', status: 302, location: '/promo' }));
    await expect(notFoundOrRedirect()).rejects.toThrow('NEXT_REDIRECT 307 /promo');
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({
      path: '/',
      search: '',
      language: { code: 'pl-PL', logicalPath: '/', prefix: '' },
    });
  });

  it('asks with the raw path and no language when the middleware parsed none', async () => {
    const { notFoundOrRedirect } = await import('../../lib/redirects/lazy-resolve');
    requestHeaders.set('x-pathname', '/old/catalogue.php');
    requestCookies.set('b2b_session', 'session-raw');
    fetch.mockResolvedValue(Response.json({ kind: 'none' }));
    await expect(notFoundOrRedirect()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({ path: '/old/catalogue.php', search: '', language: null });
  });
});

describe('the routes that call it', () => {
  const APP = fileURLToPath(new URL('../../app/', import.meta.url));
  const LAZY_ROUTES = [
    '(catalog)/c/[slug]/page.tsx',
    '(catalog)/c/[slug]/[landing]/page.tsx',
    '(catalog)/p/[slug]/page.tsx',
    // Spec 221 — a page number past the end, or malformed; and with no `loading.tsx` above it.
    '(catalog)/catalog/page.tsx',
    'blog/[[...slug]]/page.tsx',
    '(content)/[...slug]/page.tsx',
  ];
  /**
   * Every other `notFound()` under `app/` answers a 404 that no redirect rule may change: an
   * account or module gate, a page behind a private token, or `/gone` itself. A new one is a
   * decision — add it here with its reason, or call the helper.
   */
  const PLAIN_NOT_FOUND: Record<string, string> = {
    'account/security/page.tsx': 'module gate: mfa',
    'returns/track/[token]/page.tsx': 'a private token address, never a redirect source',
    '(account)/payers/page.tsx': 'account page, module gate',
    '(account)/paid-orders/[id]/page.tsx': 'account page, module gate',
    '(account)/paid-orders/page.tsx': 'account page, module gate',
    '(account)/account/notifications/page.tsx': 'account page, module gate',
    '(account)/account/reviews/page.tsx': 'account page, module gate',
    'gone/page.tsx': 'the gone page itself, behind its internal header',
    'q/page.tsx': 'the page of a printed code without a file, behind its internal header',
  };

  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }
  const code = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('call notFoundOrRedirect, and plain notFound() nowhere', () => {
    for (const route of LAZY_ROUTES) {
      // The product and category pages answer their 404s from `resolution.ts`, beside them.
      const sources = route.startsWith('(catalog)/p/') || route.startsWith('(catalog)/c/')
        ? [join(APP, route), join(APP, route.replace('page.tsx', 'resolution.ts'))]
        : [join(APP, route)];
      const text = sources.map(code).join('\n');
      expect(text, route).toMatch(/\bnotFoundOrRedirect\(/);
      expect(text, route).not.toMatch(/(?<![\w.])notFound\(\)/);
    }
  });

  it('leave every other plain notFound() under app/ on a reasoned list', () => {
    const plain = files(APP)
      .filter((path) => /(?<![\w.])notFound\(\)/.test(code(path)))
      .map((path) => relative(APP, path).split('\\').join('/'))
      .sort();
    expect(plain).toEqual(Object.keys(PLAIN_NOT_FOUND).sort());
  });

  it('render on each request: none opts into a static or cached render, so the lazy 308 is sent with no-store', () => {
    for (const route of LAZY_ROUTES) {
      const text = code(join(APP, route));
      expect(text, route).not.toMatch(/export\s+const\s+(dynamic|revalidate|fetchCache)\b/);
      expect(text, route).not.toMatch(/['"]use cache['"]/);
    }
  });

  it('answer a real HTTP status: no loading.tsx boundary above any of them', () => {
    for (const route of LAZY_ROUTES) {
      let dir = dirname(join(APP, route));
      for (;;) {
        expect(existsSync(join(dir, 'loading.tsx')), `${relative(APP, dir)}/loading.tsx`).toBe(false);
        if (relative(APP, dir) === '') break;
        dir = dirname(dir);
      }
    }
  });
});
