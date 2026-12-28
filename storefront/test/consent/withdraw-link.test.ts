import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * `specs/215-product-reviews/` T119, T124, contracts/communication-consents.md §7 — the link of an
 * e-mail (`GET /consent/withdraw/link`) and the button of the page it leads to: which answers of the
 * backend are a dead link, which are an outage, and where the token goes.
 */
const TOKEN = 'sealed_Token-1';
const PLAIN: UrlLanguageState = { languages: [], aliases: [], current: 'en-US' };
const POLISH = {
  languages: [
    { languageCode: 'en-US', prefix: 'en', prefixed: false },
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true },
  ],
  aliases: [],
  current: 'pl-PL',
} as unknown as UrlLanguageState;

const h = vi.hoisted(() => ({
  urlState: null as unknown,
  jar: new Map<string, string>(),
  deleted: [] as unknown[],
  requestHeaders: new Headers(),
}));

vi.mock('next/headers', () => ({
  headers: async () => h.requestHeaders,
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    delete: (what: string | { name: string }) => {
      h.deleted.push(what);
      h.jar.delete(typeof what === 'string' ? what : what.name);
    },
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  permanentRedirect: () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US', salesChannelCode: 'default' }, urlState: h.urlState }),
}));
vi.mock('../../lib/api/channel-headers', () => ({ activeChannelHeaders: async () => ({ 'x-sales-channel': 'default' }) }));

const { GET } = await import('../../app/consent/withdraw/link/route');
const { withdrawConsentAction } = await import('../../app/consent/withdraw/actions');

const fetchMock = vi.fn();
const realFetch = globalThis.fetch;

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  h.urlState = PLAIN;
  h.jar.clear();
  h.deleted.length = 0;
  h.requestHeaders = new Headers({ 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' });
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answer = (status: number): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify({ error: { code: 'ANY', message: 'any' } }), { status });
const open = (query = `?token=${TOKEN}`): Promise<Response> =>
  GET(new Request(`http://shop.test/consent/withdraw/link${query}`, { headers: { 'x-forwarded-for': '203.0.113.9' } }));

function callOf(i = 0): { url: string; init: RequestInit & { headers: Record<string, string> } } {
  const [url, init] = fetchMock.mock.calls[i]!;
  return { url: String(url), init: init as RequestInit & { headers: Record<string, string> } };
}

function expectBackendCall(path: string): void {
  const { url, init } = callOf();
  expect(url).toBe(`http://api.test${path}`);
  expect(init.method).toBe('POST');
  expect(init.cache).toBe('no-store');
  expect(JSON.parse(String(init.body))).toEqual({ token: TOKEN });
  expect(init.headers['x-forwarded-for']).toBe('203.0.113.9');
  expect(init.headers['Cookie']).toBeUndefined();
}

function expectDeadLink(res: Response, location = '/consent/withdraw/invalid'): void {
  expect(res.status).toBe(303);
  expect(res.headers.get('location')).toBe(location);
  expect(res.headers.get('set-cookie')).toBeNull();
}

describe('GET /consent/withdraw/link', () => {
  it('hands a working token over in a cookie, and leaves it out of the address it answers', async () => {
    fetchMock.mockResolvedValue(answer(204));
    const res = await open();
    expectBackendCall('/api/v1/communication-consents/withdraw/check');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/consent/withdraw');
    expect(res.headers.get('set-cookie')).toBe(
      `consent_withdraw_token=${TOKEN}; Path=/; Max-Age=900; HttpOnly; SameSite=Strict; Secure`,
    );
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('');
  });

  it('keeps the language prefix of the link, with a cookie the prefixed page is sent too', async () => {
    h.urlState = POLISH;
    fetchMock.mockResolvedValue(answer(204));
    const res = await open();
    expect(res.headers.get('location')).toBe('/pl/consent/withdraw');
    expect(res.headers.get('set-cookie')).toContain('Path=/;');
    fetchMock.mockResolvedValue(answer(422));
    expectDeadLink(await open(), '/pl/consent/withdraw/invalid');
  });

  it.each(['', '?token=', '?token=a%20b', `?token=${'x'.repeat(513)}`])(
    'sends an unreadable link (%s) to the dead-link page without asking the backend',
    async (query) => {
      expectDeadLink(await open(query));
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([422, 400, 403, 404, 413])('takes a %i for a dead link', async (status) => {
    fetchMock.mockResolvedValue(answer(status));
    expectDeadLink(await open());
  });

  it.each([429, 500, 503])('takes a %i for an outage: the customer may still press the button', async (status) => {
    fetchMock.mockResolvedValue(answer(status));
    const res = await open();
    expect(res.headers.get('location')).toBe('/consent/withdraw');
    expect(res.headers.get('set-cookie')).toContain(TOKEN);
  });

  it('takes a network failure for an outage', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    expect((await open()).headers.get('location')).toBe('/consent/withdraw');
  });
});

describe('the withdraw button', () => {
  const press = (): Promise<string> => withdrawConsentAction('idle', new FormData());

  it('withdraws with the handed-over token and lets go of it', async () => {
    h.jar.set('consent_withdraw_token', TOKEN);
    fetchMock.mockResolvedValue(answer(204));
    expect(await press()).toBe('withdrawn');
    expectBackendCall('/api/v1/communication-consents/withdraw');
    expect(h.deleted).toHaveLength(1);
  });

  it.each([422, 400, 404, 413])('leads to the dead-link page on a %i', async (status) => {
    h.jar.set('consent_withdraw_token', TOKEN);
    fetchMock.mockResolvedValue(answer(status));
    await expect(press()).rejects.toThrow('REDIRECT /consent/withdraw/invalid');
    expect(h.deleted).toHaveLength(1);
  });

  it('does not call a working link dead when the token has expired or the browser kept no cookie', async () => {
    expect(await press()).toBe('expired');
    h.jar.set('consent_withdraw_token', 'not a token');
    expect(await press()).toBe('expired');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([429, 500, 503])('keeps the token on a %i, so the button is the retry', async (status) => {
    h.jar.set('consent_withdraw_token', TOKEN);
    fetchMock.mockResolvedValue(answer(status));
    expect(await press()).toBe('unavailable');
    expect(h.deleted).toHaveLength(0);
  });
});
