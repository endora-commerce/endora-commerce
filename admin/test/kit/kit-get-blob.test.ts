import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Spec 216 (PR-4a design review) — `getBlob`, the kit's download read: a file the admin hands to
 * the browser (a CSV export) is fetched through the same cookies, the same 401 trap and the same
 * `ApiError` as every JSON request, so an operator whose session expired during an export is sent
 * back to the sign-in screen instead of being left on an error (issue #354's defect, for downloads).
 *
 * Imported from the published subpath, the one a module's admin code resolves, so the listener set
 * is the one the components' requests notify.
 */

const { ApiError, apiBaseUrl, getBlob, onUnauthorized } = await import('@endora-commerce/admin-kit/lib');

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const EXPIRED = { error: { code: 'UNAUTHORIZED', message: 'Session expired.' } };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('getBlob', () => {
  it('reads the body as a Blob with the session cookies, and hands back the response', async () => {
    const fetchSpy = vi.fn(
      async () => new Response('sku\nA\n', { status: 200, headers: { 'content-type': 'text/csv; charset=utf-8', 'x-export-rows': '1' } }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const { blob, response } = await getBlob('/api/v1/admin/export/products.csv?columns=all');

    expect(await blob.text()).toBe('sku\nA\n');
    expect(response.headers.get('x-export-rows')).toBe('1');
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${apiBaseUrl}/api/v1/admin/export/products.csv?columns=all`);
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
  });

  it('notifies the unauthorized listeners on a 401 and rejects with an ApiError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(401, EXPIRED)));
    const listener = vi.fn();
    const stop = onUnauthorized(listener);
    try {
      const failure = await getBlob('/api/v1/admin/export/products.csv').then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ApiError);
      expect((failure as InstanceType<typeof ApiError>).status).toBe(401);
      expect((failure as InstanceType<typeof ApiError>).envelope).toEqual(EXPIRED);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });

  it('surfaces another refusal as the ApiError of its envelope, without notifying the listeners', async () => {
    const tooWide = { error: { code: 'IMPORT_EXPORT_TOO_MANY_COLUMNS', message: 'Too wide.', details: { columns: 612, limit: 500 } } };
    vi.stubGlobal('fetch', vi.fn(async () => json(422, tooWide)));
    const listener = vi.fn();
    const stop = onUnauthorized(listener);
    try {
      const failure = (await getBlob('/x').catch((error: unknown) => error)) as InstanceType<typeof ApiError>;
      expect(failure).toBeInstanceOf(ApiError);
      expect(failure.status).toBe(422);
      expect(failure.envelope).toEqual(tooWide);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it('words a failure without an envelope as the JSON client does', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Bad gateway</html>', { status: 502 })));
    const failure = (await getBlob('/x').catch((error: unknown) => error)) as InstanceType<typeof ApiError>;
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure.status).toBe(502);
    expect(failure.envelope).toEqual({ error: { code: 'INTERNAL', message: 'HTTP 502' } });
  });
});
