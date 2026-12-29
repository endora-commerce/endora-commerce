import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * Issue #3029 — the address in a consent e-mail's `List-Unsubscribe` header (RFC 8058). A mail program's
 * one-click POST withdraws what the link in the e-mail withdraws, with nobody signed in; a GET, which a mail
 * scanner sends too, withdraws nothing and leads to the link's own page.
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

const h = vi.hoisted(() => ({ urlState: null as unknown }));

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: { locale: 'en-US', salesChannelCode: 'default' }, urlState: h.urlState }),
}));
vi.mock('../../lib/api/channel-headers', () => ({ activeChannelHeaders: async () => ({ 'x-sales-channel': 'default' }) }));

const { GET, POST } = await import('../../app/consent/withdraw/one-click/route');

const fetchMock = vi.fn();
const realFetch = globalThis.fetch;

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  h.urlState = PLAIN;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const answer = (status: number): Response =>
  status === 204
    ? new Response(null, { status })
    : new Response(JSON.stringify({ error: { code: 'ANY', message: 'any' } }), { status });

const address = (query = `?token=${TOKEN}`) => `http://shop.test/consent/withdraw/one-click${query}`;
const visitor = { 'x-forwarded-for': '198.51.100.7', cookie: 'b2b_session=someone-signed-in' };

function oneClick(query?: string, body: BodyInit | null = 'List-Unsubscribe=One-Click', type = 'application/x-www-form-urlencoded'): Promise<Response> {
  return POST(
    new Request(address(query), {
      method: 'POST',
      headers: { ...visitor, ...(type ? { 'content-type': type } : {}) },
      ...(body === null ? {} : { body }),
    }),
  );
}

describe('POST /consent/withdraw/one-click', () => {
  it('withdraws with the token of the address, without the visitor’s session', async () => {
    fetchMock.mockResolvedValue(answer(204));
    const res = await oneClick();
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit & { headers: Record<string, string> }];
    expect(String(url)).toBe('http://api.test/api/v1/communication-consents/withdraw');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ token: TOKEN });
    expect(init.headers['Cookie']).toBeUndefined();
    expect(init.headers['cookie']).toBeUndefined();
    expect(init.headers['x-forwarded-for']).toBe('198.51.100.7');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('');
  });

  it('answers a repeated POST of the same address as the first', async () => {
    fetchMock.mockImplementation(async () => answer(204));
    const [first, second] = [await oneClick(), await oneClick()];
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(await second.text()).toBe('');
  });

  it('takes the one-click body sent as multipart/form-data too', async () => {
    fetchMock.mockResolvedValue(answer(204));
    const form = new FormData();
    form.set('List-Unsubscribe', 'One-Click');
    const res = await POST(new Request(address(), { method: 'POST', headers: visitor, body: form }));
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ['no body', null, ''],
    ['another value', 'List-Unsubscribe=Yes', 'application/x-www-form-urlencoded'],
    ['a JSON body', JSON.stringify({ 'List-Unsubscribe': 'One-Click' }), 'application/json'],
  ])('withdraws nothing for a POST with %s', async (_name, body, type) => {
    const res = await oneClick(undefined, body, type);
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['', '?token=', '?token=a%20b', `?token=${'x'.repeat(513)}`, `?token=${TOKEN}&token=${TOKEN}`])(
    'withdraws nothing for an unreadable token (%s), without asking the backend',
    async (query) => {
      const res = await oneClick(query);
      expect(res.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([400, 404, 422])('answers a token the backend refuses (%i) with a refusal that says nothing more', async (status) => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 'COMMUNICATION_CONSENT_LINK_INVALID', message: 'This link no longer works.' } }), { status }),
    );
    const res = await oneClick();
    expect(res.status).toBe(422);
    expect(await res.text()).toBe('');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([429, 500, 503])('answers an outage (%i) so that the mail program may try again', async (status) => {
    fetchMock.mockResolvedValue(answer(status));
    expect((await oneClick()).status).toBe(503);
  });
});

describe('GET /consent/withdraw/one-click', () => {
  const open = (query = `?token=${TOKEN}`) => GET(new Request(address(query), { headers: visitor }));

  it('withdraws nothing: it leads to the link of the e-mail, which asks first', async () => {
    const res = await open();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/consent/withdraw/link?token=${TOKEN}`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('keeps the language prefix', async () => {
    h.urlState = POLISH;
    expect((await open()).headers.get('location')).toBe(`/pl/consent/withdraw/link?token=${TOKEN}`);
  });

  it('leads an unreadable token to the dead-link page', async () => {
    const res = await open('?token=a%20b');
    expect(res.headers.get('location')).toBe('/consent/withdraw/invalid');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
