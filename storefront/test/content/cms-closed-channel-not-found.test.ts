import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #2751 — on a sales channel closed to anonymous visitors, a signed-in buyer who opened
 * an address with no CMS page got a 500, not the not-found page.
 *
 * The cause was the CMS read, not the address: it was made anonymously (the shared, tagged
 * Data Cache entry), so the channel refused it with `403 SALES_CHANNEL_SIGN_IN_REQUIRED`
 * even though the request carried the buyer's session, and nothing turned that refusal
 * into an answer. Since issue #2776 the reader repeats a refused read as the buyer, whose
 * answer is the real one — here a 404 — so the route reaches its not-found branch, where a
 * lazy redirect rule the buyer may follow still gets its turn (spec 213).
 *
 * This holds the route end to end against a backend stub that plays the closed channel: the
 * not-found branch is reached, and the refusal is never what the page answers.
 */

const SESSION = 'buyer-session-token';
const CTX = { salesChannelCode: 'pl_retail', locale: 'pl-PL', viewerSession: SESSION };

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: CTX,
    locale: CTX.locale,
    modules: { isPresent: () => true },
    urlState: { languages: [], aliases: [], current: CTX.locale },
  }),
}));

class NotFoundSignal extends Error {}
const lazy = vi.hoisted(() => ({ notFoundOrRedirect: vi.fn() }));
vi.mock('../../lib/redirects/lazy-resolve', () => lazy);

const originalFetch = globalThis.fetch;
const requests: Array<{ url: string; cookie: string | undefined }> = [];

function envelope(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: { code, message: code } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** The closed channel: refuses any read without the buyer's cookie; has no page at any address. */
function stubClosedChannel(): void {
  requests.length = 0;
  globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
    const headers = ((init ?? {}) as { headers?: Record<string, string> }).headers ?? {};
    const cookie = headers['Cookie'];
    requests.push({ url: String(url), cookie });
    if (cookie !== `b2b_session=${SESSION}`) return envelope(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED');
    return envelope(404, 'CMS_PAGE_NOT_FOUND');
  }) as unknown as typeof fetch;
}

const { default: CmsContentPage } = await import('../../app/(content)/[...slug]/page');

afterEach(() => {
  globalThis.fetch = originalFetch;
  lazy.notFoundOrRedirect.mockReset();
});

describe('an unknown CMS address on a channel closed to anonymous visitors (#2751)', () => {
  it('answers a signed-in buyer through the not-found branch, never the refusal', async () => {
    stubClosedChannel();
    lazy.notFoundOrRedirect.mockImplementation(async () => {
      throw new NotFoundSignal();
    });

    await expect(
      CmsContentPage({ params: Promise.resolve({ slug: ['no-such-page'] }), searchParams: Promise.resolve({}) }),
    ).rejects.toBeInstanceOf(NotFoundSignal);
    expect(lazy.notFoundOrRedirect).toHaveBeenCalledTimes(1);

    // The page read was refused anonymously and then answered, as the buyer, with a 404.
    const pageReads = requests.filter((request) => request.url.includes('/api/v1/cms/pages/by-slug'));
    expect(pageReads.map((request) => request.cookie)).toEqual([undefined, `b2b_session=${SESSION}`]);
  });
});
