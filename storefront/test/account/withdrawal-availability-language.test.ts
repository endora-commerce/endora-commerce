import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #905 — the withdrawal answer names the case's status in words, so it is asked for in the
 * language of the page: without `Accept-Language` the backend answered in the channel's language,
 * and the English order page read "Status: Rozliczone".
 */
const originalFetch = globalThis.fetch;
const calls: Array<{ url: string; headers: Record<string, string> }> = [];

beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify({ data: { available: false, reason: 'nothing_to_withdraw', timeZone: 'Europe/Warsaw' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('getWithdrawalAvailability', () => {
  it('asks in the language of the page, on the channel of the page', async () => {
    const { getWithdrawalAvailability } = await import('../../lib/api/returns');
    await getWithdrawalAvailability('sess-1', 'order-1', { locale: 'en-US', salesChannelCode: 'pl_retail' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toMatch(/\/api\/v1\/orders\/order-1\/withdrawal$/);
    expect(calls[0]!.headers['Accept-Language']).toBe('en-US');
    expect(calls[0]!.headers['Cookie']).toBe('b2b_session=sess-1');
  });
});
