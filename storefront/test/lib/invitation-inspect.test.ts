import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSPECT_INVITATION_TIMEOUT_MS, inspectInvitation } from '../../lib/api/organization';

/**
 * Issue #3411 — the invitation page asks, before it shows its form, whether the link can still be
 * redeemed. The question is optional: any answer but a clear `usable` is "unknown" (`null`), and the
 * page then shows the form as before, so a refusal, a slow backend or an error blocks nobody.
 */
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
});

type Call = { url: string; body: unknown; headers: Record<string, string> };
function answer(status: number, body: unknown, calls: Call[] = []): void {
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
    });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('inspectInvitation', () => {
  it('posts the token in the body and forwards the visitor’s address', async () => {
    const calls: Call[] = [];
    answer(200, { data: { usable: true } }, calls);
    const token = 'Zq8vLr2NnT5wXy7pK0aBcDeF';
    expect(await inspectInvitation(token, { forwardedFor: '198.51.100.7' })).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://api.test/api/v1/organizations/invitations/inspect');
    expect(calls[0]!.url).not.toContain(token);
    expect(calls[0]!.body).toEqual({ token });
    expect(calls[0]!.headers['x-forwarded-for']).toBe('198.51.100.7');
  });

  it('reads usable: false as false', async () => {
    answer(200, { data: { usable: false } });
    expect(await inspectInvitation('tok')).toBe(false);
  });

  it.each([
    ['a 429', 429, { error: { code: 'RATE_LIMITED', message: 'x' } }],
    ['a 500', 500, { error: { code: 'INTERNAL', message: 'x' } }],
    ['a 404 (an older backend without the route)', 404, { error: { code: 'NOT_FOUND', message: 'x' } }],
    ['an unreadable answer', 200, { data: { usable: 'yes' } }],
  ] as const)('%s is unknown (null)', async (_label, status, body) => {
    answer(status, body);
    expect(await inspectInvitation('tok')).toBeNull();
  });

  it('a network failure is unknown (null)', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await inspectInvitation('tok')).toBeNull();
  });

  it(`stops waiting after ${INSPECT_INVITATION_TIMEOUT_MS} ms and answers unknown (null)`, async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
    const pending = inspectInvitation('tok');
    await vi.advanceTimersByTimeAsync(INSPECT_INVITATION_TIMEOUT_MS + 1);
    expect(await pending).toBeNull();
  });
});
