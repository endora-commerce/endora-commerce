// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

/** Issue #2931 — several pages' names, each read once; no name while loading or on a failure. */

const getSpy = vi.fn();
vi.mock('@endora-commerce/admin-kit/lib', () => ({
  apiClient: { get: (...args: unknown[]) => getSpy(...args) },
  // A new function per render, as a host may give one: it must not start a read again.
  useAdminName: () => (name: Record<string, string>, fallback: string) => name['en-US'] ?? fallback,
}));
const { usePageName, usePageNames, useStatusTargetLabel } = await import('./use-page-name.js');

const product = { entityType: 'product', entityId: 'p1' } as const;
const drills = { entityType: 'category', entityId: 'c1' } as const;
const saws = { entityType: 'category', entityId: 'c2' } as const;
const about = { entityType: 'cms_page', entityId: 'm1' } as const;

beforeEach(() => {
  getSpy.mockReset();
  getSpy.mockImplementation(async (url: string) => {
    if (url === '/api/v1/admin/catalog/products/p1') return { data: { name: 'Impact drill' } };
    if (url === '/api/v1/admin/catalog/categories') {
      return { data: [{ id: 'c1', name: { 'en-US': 'Drills' }, slug: 'drills' }, { id: 'c2', name: {}, slug: 'saws' }] };
    }
    if (url === '/api/v1/admin/cms/pages/m1') return { data: { name: 'About us' } };
    throw new Error('not found');
  });
});
afterEach(() => cleanup());

describe('usePageNames', () => {
  it('names every page, asking for each once and for the category list once', async () => {
    const { result, rerender } = renderHook(() => usePageNames([product, drills, product, saws, about], true));
    expect(result.current(product)).toBeUndefined();
    await waitFor(() => expect(result.current(about)).toBe('About us'));
    expect([product, drills, saws].map((page) => result.current(page))).toEqual(['Impact drill', 'Drills', 'saws']);
    rerender();
    expect(getSpy).toHaveBeenCalledTimes(3);
  });

  it('asks for no CMS page the administrator cannot read, and names nothing it could not read', async () => {
    const lost = { entityType: 'product', entityId: 'gone' } as const;
    const { result } = renderHook(() => usePageNames([about, lost, product], false));
    await waitFor(() => expect(result.current(product)).toBe('Impact drill'));
    expect(result.current(lost)).toBeUndefined();
    expect(result.current(about)).toBeUndefined();
    expect(getSpy.mock.calls.flat()).not.toContain('/api/v1/admin/cms/pages/m1');
  });

  it('reads only a page that joins the list', async () => {
    const { result, rerender } = renderHook(({ pages }) => usePageNames(pages, true), {
      initialProps: { pages: [product] as Parameters<typeof usePageNames>[0] },
    });
    await waitFor(() => expect(result.current(product)).toBe('Impact drill'));
    rerender({ pages: [product, about] });
    await waitFor(() => expect(result.current(about)).toBe('About us'));
    expect(result.current(product)).toBe('Impact drill');
    expect(getSpy).toHaveBeenCalledTimes(2);
  });
});

describe('usePageName', () => {
  it('names one page, and nothing for none', async () => {
    const { result } = renderHook(() => usePageName(product, true));
    await waitFor(() => expect(result.current).toBe('Impact drill'));
    expect(renderHook(() => usePageName(null, true)).result.current).toBeUndefined();
  });
});

describe('useStatusTargetLabel', () => {
  it('reads nothing for a canonical that is not a path', () => {
    const status = [
      { channelId: 'x', languageCode: 'en-US', canonical: { state: 'active' as const, path: '/p', verified: true, target: product }, excluded: false, isHome: false },
    ];
    renderHook(() => useStatusTargetLabel(status, false, true));
    expect(getSpy).not.toHaveBeenCalled();
  });
});
