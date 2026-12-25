import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Who reads the consent texts, and where the public sign-up is offered (issue #3178). The backend is a
 * stand-in that applies the channel's rule: a closed channel answers a session only.
 */
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  // Outside a render nothing is shared between two reads.
  cache: <T,>(fn: T): T => fn,
}));

const { getNewsletterConsents, offersNewsletterSignup, subscribeNewsletter } = await import('../../lib/api/newsletter');

const BUYER = { salesChannelCode: 'trade', locale: 'pl-PL', viewerSession: 'sess' };
const VISITOR = { salesChannelCode: 'trade', locale: 'pl-PL' };
const present = { isPresent: () => true };
const ITEMS = [{ code: 'newsletter_marketing' }];

let closed = false;
let down = false;
const sent: { url: string; cookie: string | undefined; cached: boolean }[] = [];

beforeEach(() => {
  closed = false;
  down = false;
  sent.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit & { next?: unknown }) => {
    const cookie = (init.headers as Record<string, string>)['Cookie'];
    sent.push({ url: new URL(url).pathname, cookie, cached: init.next !== undefined });
    if (down) return Response.json({ error: { code: 'INTERNAL', message: 'down' } }, { status: 500 });
    if (closed && !cookie) return Response.json({ error: { code: 'SALES_CHANNEL_SIGN_IN_REQUIRED', message: 'sign in' } }, { status: 403 });
    return Response.json({ data: init.method === 'POST' ? { status: 'pending' } : { items: ITEMS } });
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('getNewsletterConsents', () => {
  it('is one shared read without the session on an open channel, for a signed-in buyer too', async () => {
    expect(await getNewsletterConsents(BUYER)).toEqual(ITEMS);
    expect(sent).toEqual([{ url: '/api/v1/newsletter/consents', cookie: undefined, cached: true }]);
  });

  it('is read as the buyer on a closed channel, and stored nowhere', async () => {
    closed = true;
    expect(await getNewsletterConsents(BUYER)).toEqual(ITEMS);
    expect(sent.at(-1)).toEqual({ url: '/api/v1/newsletter/consents', cookie: 'b2b_session=sess', cached: false });
  });

  it('tells a failed read from a channel that asks for no consent', async () => {
    closed = true;
    expect(await getNewsletterConsents(VISITOR)).toBeNull();
    down = true;
    expect(await getNewsletterConsents(BUYER)).toBeNull();
  });
});

describe('offersNewsletterSignup', () => {
  const on = (ctx: typeof VISITOR, anonymousAccess: boolean, modules: { isPresent(): boolean } = present): Promise<boolean> =>
    offersNewsletterSignup(ctx, { anonymousAccess, modules });

  it('offers it on an open channel to anyone, on a closed one to a signed-in buyer', async () => {
    expect(await on(VISITOR, true)).toBe(true);
    closed = true;
    expect(await on(BUYER, false)).toBe(true);
    sent.length = 0;
    expect(await on(VISITOR, false)).toBe(false);
    expect(sent).toEqual([]);
  });

  it('does not where the consents cannot be read, or while the newsletter is off', async () => {
    expect(await on(VISITOR, true, { isPresent: () => false })).toBe(false);
    down = true;
    expect(await on(VISITOR, true)).toBe(false);
  });
});

describe('subscribeNewsletter', () => {
  it('sends the session it is given, which a closed channel asks for, and none otherwise', async () => {
    const input = { email: 'buyer@example.com', channelCode: 'trade' };
    await subscribeNewsletter(input);
    expect(sent.at(-1)!.cookie).toBeUndefined();
    closed = true;
    await subscribeNewsletter(input, { sessionCookie: 'sess' });
    expect(sent.at(-1)).toMatchObject({ url: '/api/v1/newsletter/subscribe', cookie: 'b2b_session=sess' });
  });
});
