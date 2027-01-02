import { describe, expect, it, vi } from 'vitest';
import { ApiNetworkError, createApiClient } from '../../../packages/admin-kit/src/lib/api-client';

describe('admin API transport errors', () => {
  it('identifies fetch network failures without masking unrelated exceptions', async () => {
    const network = new TypeError('Failed to fetch');
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValueOnce(network);
    const client = createApiClient({ baseUrl: 'https://example.test', fetchFn });
    await expect(client.post('/preview', {})).rejects.toMatchObject({ name: ApiNetworkError.name, cause: network });
    expect(fetchFn).toHaveBeenCalledOnce();

    const bug = new Error('unexpected failure');
    fetchFn.mockRejectedValueOnce(bug);
    await expect(client.post('/preview', {})).rejects.toBe(bug);
  });

  it('keeps aborted fetches and request serialization failures distinct from network outages', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const client = createApiClient({ baseUrl: 'https://example.test', fetchFn });
    const aborted = new TypeError('The operation was aborted');
    Object.defineProperty(aborted, 'name', { value: 'AbortError' });
    fetchFn.mockRejectedValueOnce(aborted);
    await expect(client.post('/preview', {})).rejects.toBe(aborted);
    const cancelled = new TypeError('The operation was cancelled');
    fetchFn.mockRejectedValueOnce(cancelled);
    await expect(client.post('/preview', {}, { signal: AbortSignal.abort() })).rejects.toBe(cancelled);

    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await expect(client.post('/preview', cyclic)).rejects.toThrow(TypeError);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('keeps HTTP refusals as ApiError with their response status', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'VALIDATION_FAILED', message: 'Refused' },
    }), { status: 422, headers: { 'Content-Type': 'application/json' } }));
    const client = createApiClient({ baseUrl: 'https://example.test', fetchFn });
    await expect(client.post('/preview', {})).rejects.toMatchObject({
      status: 422,
      envelope: { error: { code: 'VALIDATION_FAILED' } },
    });
  });
});
