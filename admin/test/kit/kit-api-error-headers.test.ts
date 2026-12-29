import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * Issue #3742 — a refusal is sometimes half its status: a `429 RATE_LIMITED` says when to ask
 * again in `Retry-After`, and a screen that retries needs to read it. The `ApiError` the client
 * throws carries the response's headers; one built by hand carries none.
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ApiError headers', () => {
  it('carries the headers of the response that was refused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Too many requests.', requestId: 'r' } }), {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '17' },
          }),
      ),
    );
    const error = await apiClient.post('/api/v1/admin/price-books/resolve', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(429);
    expect((error as ApiError).headers.get('retry-after')).toBe('17');
  });

  it('carries no headers when built without a response', () => {
    const error = new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'x' } } as never);
    expect(error.headers.get('retry-after')).toBeNull();
  });
});
