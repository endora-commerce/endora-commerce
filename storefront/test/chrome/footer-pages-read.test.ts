import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** How often the footer's page read reaches the backend, and as whom: it runs on every page view. */

vi.stubEnv('BACKEND_BASE_URL', 'http://backend.test');
const PAGES = [{ slug: 'regulamin', updatedAt: '2026-12-24T00:00:00.000Z' }];
const INDEX = { pages: PAGES, footer: { support: [], legal: [] } };
const send = vi.fn();
let getCmsFooterIndex: typeof import('../../lib/api/cms').getCmsFooterIndex;

const read = (channel: string, locale: string, viewerSession: string | undefined, open: boolean) =>
  getCmsFooterIndex(['regulamin', 'cookies'], { salesChannelCode: channel, locale, viewerSession }, open);
const sent = (n: number) => ({ url: String(send.mock.calls[n]![0]), init: send.mock.calls[n]![1] as RequestInit & { next?: unknown; headers: Record<string, string> } });

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  ({ getCmsFooterIndex } = await import('../../lib/api/cms'));
  send.mockReset().mockImplementation(async () => Response.json({ data: INDEX }));
  vi.stubGlobal('fetch', send);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('getCmsFooterIndex', () => {
  it('reads an open channel anonymously, into one entry for every language and visitor', async () => {
    expect(await read('web', 'pl-PL', 'buyer', true)).toEqual(INDEX);
    await read('web', 'en-US', undefined, true);
    expect(sent(0).url).toBe('http://backend.test/api/v1/cms/pages/by-channel?slugs=regulamin%2Ccookies&footer=1');
    expect(sent(0).init.next).toEqual({ revalidate: 60, tags: ['cms:page-index'] });
    expect(sent(0).init.headers).not.toHaveProperty('Cookie');
    expect(sent(1)).toEqual(sent(0));
  });

  it('asks a closed channel once a minute, as the buyer, for all buyers and languages', async () => {
    expect(await read('vip', 'pl-PL', 'one', false)).toEqual(INDEX);
    expect(await read('vip', 'en-US', 'two', false)).toEqual(INDEX);
    expect(send).toHaveBeenCalledTimes(1);
    expect(sent(0).init.headers['Cookie']).toBe('b2b_session=one');
    expect(sent(0).init.cache).toBe('no-store');
    vi.advanceTimersByTime(60_000);
    await read('vip', 'pl-PL', 'two', false);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps the channels apart', async () => {
    await read('vip', 'pl-PL', 'one', false);
    await read('trade', 'pl-PL', 'one', false);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('shows a visitor without a session nothing of a closed channel, kept or not', async () => {
    await read('vip', 'pl-PL', 'one', false);
    expect(await read('vip', 'pl-PL', undefined, false)).toEqual({ pages: [] });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps no refusal: the next buyer is answered', async () => {
    send.mockResolvedValueOnce(Response.json({ error: { code: 'FORBIDDEN', message: 'no' } }, { status: 403 }));
    await expect(read('vip', 'pl-PL', 'refused', false)).rejects.toThrow('FORBIDDEN');
    expect(await read('vip', 'pl-PL', 'one', false)).toEqual(INDEX);
  });
});
