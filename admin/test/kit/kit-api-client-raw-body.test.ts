import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '@endora-commerce/admin-kit/lib';

/**
 * Spec 216 (review of #2987) — a `Blob` body (a `File` is one) is sent as its bytes, with the content
 * type the caller names, never JSON-encoded: the import screens send the operator's file as it is, so
 * the server's strict UTF-8 decode sees the bytes the file holds. Any other body stays JSON.
 */
function client() {
  // The kit's client looks the global `fetch` up on every request.
  const fetchFn = vi.fn(async () => new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }));
  vi.stubGlobal('fetch', fetchFn);
  return { api: apiClient, fetchFn };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('apiClient body encoding', () => {
  it('sends a Blob body as its bytes, with the caller\'s content type', async () => {
    const { api, fetchFn } = client();
    const file = new File([new Uint8Array([0x61, 0x0a, 0xb3, 0x0a])], 'cp1250.csv', { type: 'application/vnd.ms-excel' });
    await api.post('/api/v1/admin/import/categories', file, { headers: { 'Content-Type': 'text/csv' } });
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.body).toBe(file);
    const headers = new Headers(init.headers);
    expect(headers.get('Content-Type')).toBe('text/csv');
    expect(headers.get('Accept')).toBe('application/json');
  });

  it('still sends any other body as JSON', async () => {
    const { api, fetchFn } = client();
    await api.post('/api/v1/x', { a: 1 }, { headers: { 'Content-Type': 'text/csv' } });
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.body).toBe('{"a":1}');
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  });
});
