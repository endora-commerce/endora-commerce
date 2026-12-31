import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { isDocumentPath } from '../../lib/seo/robots-directive';

/**
 * Issue #3912 — a support session on a storefront whose API is served from
 * another host.
 *
 * The administrator's start sets the session's cookie on the API host, which
 * this storefront never reads. So the storefront handles both ends on its own
 * host:
 *
 *  - `GET /auth/impersonation/complete?code=` — where the Admin UI's link lands.
 *    It redeems the single-use code server-to-server and sets `b2b_session`
 *    here, then opens the account;
 *  - `POST /auth/impersonation/end` — what the banner posts to. It ends the
 *    session server-to-server with this host's `b2b_session` alone and drops it.
 *
 * Only the cookie jar and the network are stubbed; `lib/session` and the
 * transport are the real ones.
 */

interface CookieOptions {
  path?: string;
  httpOnly?: boolean;
  sameSite?: string;
  secure?: boolean;
}
const jar = new Map<string, { value: string; options: CookieOptions }>();
const deleted: Array<string | { name: string; path?: string }> = [];

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)!.value } : undefined),
    getAll: () => [...jar].map(([name, { value }]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: (name: string, value: string, options: CookieOptions = {}) => {
      jar.set(name, { value, options });
    },
    delete: (arg: string | { name: string; path?: string }) => {
      deleted.push(arg);
      jar.delete(typeof arg === 'string' ? arg : arg.name);
    },
  }),
  headers: async () => new Headers(),
}));

const { GET: complete } = await import('../../app/auth/impersonation/complete/route');
const { POST: end } = await import('../../app/auth/impersonation/end/route');
const { ImpersonationBanner } = await import('../../components/ImpersonationBanner');
const { signInErrorMessage } = await import('../../lib/auth/sign-in-errors');

const CODE = 'C'.repeat(43);
const originalFetch = globalThis.fetch;

function request(path: string, init: { method?: string; headers?: Record<string, string> } = {}): NextRequest {
  return new NextRequest(`https://shop.example.com${path}`, init);
}

interface Recorded {
  url: string;
  method: string | undefined;
  headers: Headers;
  body: unknown;
}

function stubFetch(answer: { status?: number; body: unknown; setCookie?: string[] } | Error): Recorded[] {
  const seen: Recorded[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method,
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (answer instanceof Error) throw answer;
    const headers = new Headers({ 'content-type': 'application/json' });
    for (const value of answer.setCookie ?? []) headers.append('set-cookie', value);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers });
  }) as unknown as typeof fetch;
  return seen;
}

/** One answer per backend path; a path not listed fails the test. */
function stubRoutes(answers: Record<string, { status?: number; body: unknown; setCookie?: string[] }>): Recorded[] {
  const seen: Recorded[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({
      url,
      method: init?.method,
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const answer = answers[new URL(url).pathname];
    if (!answer) throw new Error(`unexpected request ${url}`);
    const headers = new Headers({ 'content-type': 'application/json' });
    for (const value of answer.setCookie ?? []) headers.append('set-cookie', value);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers });
  }) as unknown as typeof fetch;
  return seen;
}

const REFUSED = { status: 400, body: { error: { code: 'IMPERSONATION_HANDOFF_INVALID', message: 'x' } } };
const CUSTOMER_B = '00000000-0000-4000-8000-0000000039b2';
const CUSTOMER_A = '00000000-0000-4000-8000-0000000039a1';
const meFor = (id: string, impersonation: unknown) => ({ body: { data: { customerAccount: { id }, impersonation } } });
const ME_SUPPORT = meFor(CUSTOMER_B, { impersonatorAdminUserId: 'abcdef0123456789' });
const ME_OWN = meFor(CUSTOMER_B, null);

function locationOf(res: Response): string {
  expect(res.status).toBe(303);
  return res.headers.get('location')!;
}

function expectPrivate(res: Response): void {
  expect(res.headers.get('cache-control')).toContain('no-store');
  expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  expect(res.headers.get('x-robots-tag')).toContain('noindex');
}

beforeEach(() => {
  jar.clear();
  deleted.length = 0;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('GET /auth/impersonation/complete', () => {
  it('redeems the code on this host’s channel, sets the session here and opens the account', async () => {
    const seen = stubFetch({
      body: { data: { redirectPath: '/account' } },
      setCookie: ['b2b_session=imp-1.raw; Path=/; HttpOnly; SameSite=Lax'],
    });
    const res = await complete(
      request(`/auth/impersonation/complete?code=${CODE}`, {
        headers: { 'x-sales-channel': 'trade-eu', 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Browser/1' },
      }),
    );

    expect(locationOf(res)).toBe('https://shop.example.com/account');
    expectPrivate(res);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('http://api.test/api/v1/auth/impersonation/exchange');
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.body).toEqual({ code: CODE });
    expect(seen[0]!.headers.get('x-sales-channel')).toBe('trade-eu');
    expect(seen[0]!.headers.get('x-forwarded-for')).toBe('203.0.113.7');
    expect(seen[0]!.headers.get('user-agent')).toBe('Browser/1');
    expect(jar.get('b2b_session')?.value).toBe('imp-1.raw');
    expect(jar.get('b2b_session')?.options).toMatchObject({ path: '/', httpOnly: true, sameSite: 'lax' });
  });

  it('sends none of the browser’s cookies: the code is the whole credential', async () => {
    jar.set('b2b_session', { value: 'someone-else', options: {} });
    jar.set('b2b_cart_anon', { value: 'anon-1', options: {} });
    const seen = stubFetch({ body: { data: { redirectPath: '/account' } }, setCookie: ['b2b_session=imp-2.raw; Path=/'] });
    await complete(request(`/auth/impersonation/complete?code=${CODE}`));
    expect(seen[0]!.headers.get('cookie')).toBeNull();
    expect(jar.get('b2b_session')?.value).toBe('imp-2.raw');
  });

  it('a refused code lands on the sign-in page with its own notice, setting nothing', async () => {
    stubFetch({ status: 400, body: { error: { code: 'IMPERSONATION_HANDOFF_INVALID', message: 'x' } } });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
    expectPrivate(res);
    expect(jar.has('b2b_session')).toBe(false);
  });

  // Coordinator review of #3918 — the link stays usable while this host already
  // holds the support session it opens: a second click, or one after the code expired.
  it.each([
    ['a second open', 'refused'],
    ['an open after the code expired', 'refused'],
    ['a link without its code', 'missing'],
  ] as const)('%s with this host already in the support session for that customer opens the account', async (_name, kind) => {
    jar.set('b2b_session', { value: 'imp-1.raw', options: {} });
    const seen = stubRoutes({ '/api/v1/auth/impersonation/exchange': REFUSED, '/api/v1/me': ME_SUPPORT });
    const res = await complete(
      request(
        kind === 'missing'
          ? `/auth/impersonation/complete?customer=${CUSTOMER_B}`
          : `/auth/impersonation/complete?code=${CODE}&customer=${CUSTOMER_B}`,
      ),
    );
    expect(locationOf(res)).toBe('https://shop.example.com/account');
    expectPrivate(res);
    const me = seen.find((r) => r.url.endsWith('/api/v1/me'));
    expect(me?.headers.get('cookie')).toBe('b2b_session=imp-1.raw');
    expect(jar.get('b2b_session')?.value).toBe('imp-1.raw');
  });

  // Coordinator review of #3918 — a support session for customer A still held here
  // must not be taken for B's when B's link is refused.
  it('another customer’s support session does not count: the notice is shown', async () => {
    jar.set('b2b_session', { value: 'imp-a.raw', options: {} });
    stubRoutes({
      '/api/v1/auth/impersonation/exchange': REFUSED,
      '/api/v1/me': meFor(CUSTOMER_A, { impersonatorAdminUserId: 'abcdef0123456789' }),
    });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}&customer=${CUSTOMER_B}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
    expect(jar.get('b2b_session')?.value).toBe('imp-a.raw');
  });

  it.each([
    ['without', ''],
    ['with a malformed', '&customer=not-an-id'],
  ])('a link %s customer parameter shows the notice, even in a support session', async (_name, param) => {
    jar.set('b2b_session', { value: 'imp-1.raw', options: {} });
    stubRoutes({ '/api/v1/auth/impersonation/exchange': REFUSED, '/api/v1/me': ME_SUPPORT });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}${param}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
  });

  it('a successful exchange replaces the session this host held', async () => {
    jar.set('b2b_session', { value: 'imp-a.raw', options: {} });
    stubRoutes({
      '/api/v1/auth/impersonation/exchange': { body: { data: { redirectPath: '/account' } }, setCookie: ['b2b_session=imp-b.raw; Path=/'] },
    });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}&customer=${CUSTOMER_B}`));
    expect(locationOf(res)).toBe('https://shop.example.com/account');
    expect(jar.get('b2b_session')?.value).toBe('imp-b.raw');
  });

  it('an ordinary customer session does not count: the notice is shown', async () => {
    jar.set('b2b_session', { value: 'own.raw', options: {} });
    stubRoutes({ '/api/v1/auth/impersonation/exchange': REFUSED, '/api/v1/me': ME_OWN });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}&customer=${CUSTOMER_B}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
    expect(jar.get('b2b_session')?.value).toBe('own.raw');
  });

  it('a session the backend no longer knows does not count either', async () => {
    jar.set('b2b_session', { value: 'gone.raw', options: {} });
    stubRoutes({
      '/api/v1/auth/impersonation/exchange': REFUSED,
      '/api/v1/me': { status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'x' } } },
    });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}&customer=${CUSTOMER_B}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
  });

  it('without a session a refused code shows the notice and asks nothing more', async () => {
    const seen = stubRoutes({ '/api/v1/auth/impersonation/exchange': REFUSED });
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}&customer=${CUSTOMER_B}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
    expect(seen.map((r) => new URL(r.url).pathname)).toEqual(['/api/v1/auth/impersonation/exchange']);
  });

  it('an unreachable backend is the generic sign-in failure', async () => {
    stubFetch(new TypeError('fetch failed'));
    const res = await complete(request(`/auth/impersonation/complete?code=${CODE}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=LOGIN_FAILED');
  });

  it.each(['', 'short', `${CODE}x`, 'C'.repeat(42) + '!'])('a malformed code (%s) never reaches the backend', async (code) => {
    const seen = stubFetch({ body: {} });
    const res = await complete(request(`/auth/impersonation/complete?code=${encodeURIComponent(code)}`));
    expect(locationOf(res)).toBe('https://shop.example.com/login?error=IMPERSONATION_LINK_INVALID');
    expect(seen).toEqual([]);
  });
});

describe('POST /auth/impersonation/end', () => {
  it('ends the session with this host’s cookie alone, drops it and goes home', async () => {
    jar.set('b2b_session', { value: 'imp-1.raw', options: {} });
    jar.set('b2b_cart_anon', { value: 'anon-1', options: {} });
    const seen = stubFetch({ body: { data: { restored: false } } });
    const res = await end(request('/auth/impersonation/end', { method: 'POST', headers: { 'x-sales-channel': 'trade-eu' } }));

    expect(locationOf(res)).toBe('https://shop.example.com/');
    expectPrivate(res);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('http://api.test/api/v1/admin/impersonation/end');
    expect(seen[0]!.method).toBe('POST');
    expect(seen[0]!.headers.get('cookie')).toBe('b2b_session=imp-1.raw');
    expect(jar.has('b2b_session')).toBe(false);
  });

  it.each([
    ['the backend cannot be reached', new TypeError('fetch failed')],
    ['the backend fails', { status: 503, body: { error: { code: 'MODULE_DISABLED', message: 'x' } } }],
  ] as const)('keeps the cookie when %s, so a second press can end the session', async (_name, answer) => {
    jar.set('b2b_session', { value: 'imp-1.raw', options: {} });
    stubFetch(answer as Parameters<typeof stubFetch>[0]);
    const res = await end(request('/auth/impersonation/end', { method: 'POST' }));
    expect(locationOf(res)).toBe('https://shop.example.com/');
    expect(jar.get('b2b_session')?.value).toBe('imp-1.raw');
  });

  it('drops the cookie when the backend refuses it', async () => {
    jar.set('b2b_session', { value: 'gone.raw', options: {} });
    stubFetch({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'x' } } });
    const res = await end(request('/auth/impersonation/end', { method: 'POST' }));
    expect(locationOf(res)).toBe('https://shop.example.com/');
    expect(jar.has('b2b_session')).toBe(false);
  });

  it('without a session it calls nothing', async () => {
    const seen = stubFetch({ body: {} });
    const res = await end(request('/auth/impersonation/end', { method: 'POST' }));
    expect(locationOf(res)).toBe('https://shop.example.com/');
    expect(seen).toEqual([]);
  });
});

describe('the banner', () => {
  it('posts to this storefront’s own end route, not to the API path', () => {
    const html = renderToString(<ImpersonationBanner impersonatorAdminUserId="abcdef0123456789" locale="en-US" />);
    expect(html).toContain('action="/auth/impersonation/end"');
    expect(html).not.toContain('/api/v1/admin/impersonation/end');
  });
});

describe('the sign-in page’s notice for a refused link', () => {
  it.each([
    ['en-US', 'This support session link has expired or was already used. Start the support session again from the Admin UI.'],
    ['pl-PL', 'Ten link do sesji wsparcia wygasł albo został już użyty. Rozpocznij sesję wsparcia ponownie w panelu administracyjnym.'],
  ])('is worded in %s', (locale, sentence) => {
    expect(signInErrorMessage('IMPERSONATION_LINK_INVALID', locale)).toBe(sentence);
  });
});

describe('the middleware leaves both routes alone', () => {
  it.each(['/auth/impersonation/complete', '/auth/impersonation/end'])(
    '%s is not a document: no language prefix, no closed-store redirect, no outage page',
    (pathname) => {
      expect(isDocumentPath(pathname)).toBe(false);
    },
  );
});
