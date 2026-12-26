import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEGAMENU_STOREFRONT_CACHE_TAG } from '@endora-commerce/contracts';
import { getActiveMegamenu } from '../../lib/api/megamenu';

/**
 * `specs/168-megamenu-navigation-bar/` FR-019, plan R-4 — the menu differs by
 * audience, so a signed-in buyer's request carries their session and is never
 * stored, and a guest's stays the cached, tagged read it was.
 */
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
}));

interface RecordedCall {
  url: string;
  init: RequestInit & { next?: { revalidate?: number | false; tags?: string[] } };
}

const originalFetch = globalThis.fetch;
let calls: RecordedCall[] = [];

function stubFetch(): void {
  calls = [];
  globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
    calls.push({ url: String(url), init: (init ?? {}) as RecordedCall['init'] });
    return new Response(JSON.stringify({ data: { megamenuId: 'm', name: 'Main', language: 'pl-PL', items: [] } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('getActiveMegamenu (feature 168)', () => {
  it("forwards a signed-in buyer's session and keeps the answer out of every cache", async () => {
    stubFetch();
    await getActiveMegamenu({ locale: 'pl-PL', viewerSession: 'buyer-session' });
    const call = calls[0]!;
    expect((call.init.headers as Record<string, string>)['Cookie']).toBe('b2b_session=buyer-session');
    expect(call.init.cache).toBe('no-store');
    expect(call.init.next).toBeUndefined();
  });

  it("keeps a guest's read cached and tagged, with no credential", async () => {
    stubFetch();
    await getActiveMegamenu({ locale: 'pl-PL' });
    const call = calls[0]!;
    expect((call.init.headers as Record<string, string> | undefined)?.['Cookie']).toBeUndefined();
    expect(call.init.next).toEqual({ revalidate: 60, tags: [MEGAMENU_STOREFRONT_CACHE_TAG] });
  });

  describe('a menu that is not served (issue #3270)', () => {
    const answer = (status: number, code: string): void => {
      globalThis.fetch = vi.fn(async () =>
        Response.json({ error: { code, message: code } }, { status }),
      ) as unknown as typeof fetch;
    };

    it.each([
      ['a signed-out visitor', {}],
      ['a session that has ended', { viewerSession: 'ended' }],
    ])('a closed channel refusing %s is no fault: no menu, nothing in the log', async (_who, viewer) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      answer(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED');
      expect(await getActiveMegamenu({ locale: 'pl-PL', ...viewer })).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      [500, 'INTERNAL'],
      [403, 'FORBIDDEN'],
    ])('a real failure (%i %s) is still logged', async (status, code) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      answer(status, code);
      expect(await getActiveMegamenu({ locale: 'pl-PL' })).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    });
  });
});
