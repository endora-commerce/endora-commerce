import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `specs/191-membership-join-requests/` T055 (FR-008, research R-6) — after an
 * approval moves the person, their next request must see the new
 * Organization: the account context (`GET /api/v1/me`) and the join-request
 * reads are fetched per request, `no-store`, never from a shared cache.
 */
vi.mock('../../lib/api/channel-headers', () => ({ activeChannelHeaders: async () => ({}) }));

const calls: Array<{ url: string; init: RequestInit & { next?: unknown } }> = [];
const realFetch = globalThis.fetch;

function stubFetch(body: unknown): void {
  globalThis.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: (init ?? {}) as RequestInit & { next?: unknown } });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  calls.length = 0;
  globalThis.fetch = realFetch;
});

describe('the account context is not cached across requests (T055)', () => {
  it('GET /api/v1/me is fetched every time, no-store, with no revalidation tag', async () => {
    const { getMe } = await import('../../lib/api/account');
    stubFetch({ data: { customerAccount: { id: 'a' }, organization: null, impersonation: null } });
    await getMe('session-1');
    await getMe('session-1');
    const me = calls.filter((call) => call.url.endsWith('/api/v1/me'));
    expect(me).toHaveLength(2);
    for (const call of me) {
      expect(call.init.cache).toBe('no-store');
      expect(call.init.next).toBeUndefined();
    }
  });

  it('the registrant’s join request is fetched no-store too', async () => {
    const { getMyJoinRequest } = await import('../../lib/api/join-requests');
    stubFetch({ data: null });
    expect(await getMyJoinRequest('session-1')).toBeNull();
    expect(calls[0]!.url).toMatch(/\/api\/v1\/me\/join-request$/);
    expect(calls[0]!.init.cache).toBe('no-store');
  });
});
