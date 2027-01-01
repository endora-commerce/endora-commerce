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
