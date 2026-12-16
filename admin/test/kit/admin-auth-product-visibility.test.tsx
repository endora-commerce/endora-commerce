import type { ReactElement } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, apiClient, useAuth, type AdminMe } from '@endora-commerce/admin-kit/lib';
import { adminSession } from '../helpers/render-with-session';

/**
 * `specs/202-product-visibility-rules/` T128 (FR-102, research R-25 decision 6) — `useAuth()`
 * exposes `productVisibilityRestricted` from `GET /api/v1/admin/me`.
 *
 * The server sends `productVisibilityRestricted: true` only for an administrator whose role is
 * mapped to a visibility category or fail-closed, while `product_visibility_rules` is present, and
 * leaves the field out otherwise — so absent reads as `false`, which is also what every screen sees
 * with the module off. `refresh()` re-reads it; signing out drops it with the session.
 *
 * The `/me` stubbing follows `admin-preferences-carry-over.test.tsx`: `apiClient` spied, the real
 * provider fetching.
 */

const ME_URL = '/api/v1/admin/me';
const PREFS_URL = '/api/v1/admin/me/preferences';

let me: AdminMe;

function Probe(): ReactElement {
  const { status, productVisibilityRestricted, refresh, logout } = useAuth();
  return (
    <>
      <span data-testid="status">{status}</span>
      <span data-testid="restricted">{String(productVisibilityRestricted)}</span>
      <button type="button" onClick={(): void => void refresh()}>
        refresh
      </button>
      <button type="button" onClick={(): void => void logout()}>
        logout
      </button>
    </>
  );
}

beforeEach(() => {
  me = adminSession({ permissions: ['integrations:manage', 'customers:impersonate'] });
  vi.spyOn(apiClient, 'get').mockImplementation(async (path: string) => {
    if (path === ME_URL) return { data: structuredClone(me) };
    if (path === PREFS_URL) return { data: null };
    throw new Error(`unexpected GET ${path}`);
  });
  vi.spyOn(apiClient, 'post').mockImplementation(async () => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useAuth — productVisibilityRestricted (T128, FR-102)', () => {
  it('is true when /admin/me carries the field', async () => {
    me = { ...me, productVisibilityRestricted: true };
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));
    expect(screen.getByTestId('restricted').textContent).toBe('true');
  });

  it('is false when the field is absent (unrestricted, or the module absent or off)', async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));
    expect(screen.getByTestId('restricted').textContent).toBe('false');
  });

  it('refresh() picks up a mapping made after sign-in, and its removal', async () => {
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('authenticated'));
    expect(screen.getByTestId('restricted').textContent).toBe('false');

    me = { ...me, productVisibilityRestricted: true };
    await act(async () => screen.getByRole('button', { name: 'refresh' }).click());
    await waitFor(() => expect(screen.getByTestId('restricted').textContent).toBe('true'));

    const { productVisibilityRestricted: _dropped, ...unmapped } = me;
    me = unmapped;
    await act(async () => screen.getByRole('button', { name: 'refresh' }).click());
    await waitFor(() => expect(screen.getByTestId('restricted').textContent).toBe('false'));
  });

  it('is read from a seeded session too, and is false once signed out', async () => {
    render(
      <AuthProvider initial={{ ...me, productVisibilityRestricted: true }}>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByTestId('restricted').textContent).toBe('true');
    await act(async () => screen.getByRole('button', { name: 'logout' }).click());
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('unauthenticated'));
    expect(screen.getByTestId('restricted').textContent).toBe('false');
  });
});
