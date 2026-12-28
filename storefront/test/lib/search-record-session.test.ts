import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Issue #3146 — a channel closed to anonymous visitors counts a search only with the buyer's session. */
const { recordPhrase } = await import('../../lib/api/search');

const fetched = vi.fn(async (_url: string, _init: { headers: Record<string, string> }) => new Response(null, { status: 204 }));
beforeEach(() => {
  fetched.mockClear();
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => vi.unstubAllGlobals());

describe('recordPhrase', () => {
  it('sends the session it is given, and none otherwise', async () => {
    const options = { apiBaseUrl: 'http://api.test', salesChannelCode: 'trade', phrase: 'drill', resultCount: 1 };
    await recordPhrase({ ...options, sessionCookie: 'sess' });
    await recordPhrase(options);
    expect(fetched.mock.calls.map(([, init]) => init.headers['Cookie'])).toEqual(['b2b_session=sess', undefined]);
  });
});
