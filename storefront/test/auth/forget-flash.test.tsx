// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A one-time notice is forgotten by a request the browser makes after it is shown
 * (`lib/flash.ts`): the cart-merge toast and the recovery codes.
 */

const deleted: string[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => undefined, delete: (name: string) => deleted.push(name) }),
  headers: async () => new Headers(),
}));

const { POST } = await import('../../app/api/flash/route');
const { ForgetFlash } = await import('../../components/ForgetFlash');

describe('POST /api/flash', () => {
  beforeEach(() => {
    deleted.length = 0;
  });

  it.each([
    ['cart-merge', 'b2b_cart_merge_flash'],
    ['recovery-codes', 'b2b_mfa_recovery_flash'],
  ])('forgets %s', async (name, cookie) => {
    const response = await POST(new Request(`http://shop.test/api/flash?name=${name}`, { method: 'POST' }));
    expect(response.status).toBe(204);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(deleted).toEqual([cookie]);
  });

  it.each(['', '?name=b2b_session', '?name=toString'])('changes no cookie for "%s"', async (query) => {
    const response = await POST(new Request(`http://shop.test/api/flash${query}`, { method: 'POST' }));
    expect(response.status).toBe(400);
    expect(deleted).toEqual([]);
  });
});

describe('ForgetFlash', () => {
  const host = document.createElement('div');
  let root = createRoot(host);
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it('asks once, when the notice is shown', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    await act(async () => root.render(<ForgetFlash name="cart-merge" />));
    await act(async () => root.render(<ForgetFlash name="cart-merge" />));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/flash?name=cart-merge', expect.objectContaining({ method: 'POST' }));
  });

  it('shows nothing and fails nothing when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    await act(async () => root.render(<ForgetFlash name="recovery-codes" />));
    expect(host.innerHTML).toBe('');
  });
});
