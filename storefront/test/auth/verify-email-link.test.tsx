import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * Issue #3174 — a verification link is redeemed by the button of its page, never
 * by opening it: a mail scanner opens every link of a message. Company
 * registrations, requests to join a company and private customers share the page.
 */
const verifyEmail = vi.fn();
const ctx = { salesChannelCode: 'trade', locale: 'en-US' };

vi.mock('../../lib/api/auth', () => ({ verifyEmail: (...args: unknown[]) => verifyEmail(...args) }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => null }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx,
    urlState: {
      languages: [
        { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
        { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
      ],
      aliases: [],
      current: 'en-US',
    },
  }),
}));

const { default: VerifyPage } = await import('../../app/(auth)/verify/page');
const { POST } = await import('../../app/(auth)/verify/continue/route');

const open = async (params: Record<string, string>) =>
  renderToString((await VerifyPage({ searchParams: Promise.resolve(params) })) as ReactElement);
const post = (fields: Record<string, string>) =>
  POST(new Request('https://shop.test/en/verify/continue', { method: 'POST', body: new URLSearchParams(fields) }));

beforeEach(() => {
  verifyEmail.mockReset();
});

describe('the page of a verification link', () => {
  it('redeems nothing when it is opened, and offers a form that works without JavaScript', async () => {
    const html = await open({ token: 'abc' });
    expect(verifyEmail).not.toHaveBeenCalled();
    expect(html).toMatch(/<form [^>]*action="\/en\/verify\/continue" method="post"/);
    expect(html).toContain('<input type="hidden" name="token" value="abc"/>');
    expect(html).toContain('Confirm address');
  });

  it('does not open the link in any state', async () => {
    for (const status of ['done', 'invalid']) await open({ token: 'abc', status });
    await open({});
    expect(verifyEmail).not.toHaveBeenCalled();
  });
});

describe('POST /verify/continue', () => {
  it('redeems the token, on the page’s channel and language, and shows the outcome', async () => {
    verifyEmail.mockResolvedValue({});
    const res = await post({ token: 'abc' });
    expect(verifyEmail).toHaveBeenCalledExactlyOnceWith('abc', ctx);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/en/verify?status=done');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('answers every refused link alike, and a post without a token', async () => {
    verifyEmail.mockRejectedValue(new StorefrontApiError(400, 'TOKEN_INVALID_OR_EXPIRED', 'whatever the reason'));
    const refused = await post({ token: 'abc' });
    const empty = await post({});
    expect(refused.headers.get('location')).toBe('/en/verify?status=invalid');
    expect(empty.headers.get('location')).toBe(refused.headers.get('location'));
    expect(verifyEmail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a backend that did not answer', new Error('network')],
    ['a backend that failed', new StorefrontApiError(500, 'INTERNAL', 'boom')],
  ])('goes back to the button after %s: the link may be good', async (_what, error) => {
    verifyEmail.mockRejectedValue(error);
    const res = await post({ token: 'a/b' });
    expect(res.headers.get('location')).toBe('/en/verify?token=a%2Fb&error=failed');
  });
});
