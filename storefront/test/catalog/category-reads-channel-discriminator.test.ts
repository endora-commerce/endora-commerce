import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCategoryPageContent, getCategoryTree } from '../../lib/api/catalog';

/**
 * Issue #2680 — which categories a channel shows differs per channel, and the Data Cache keys a
 * `fetch` by its URL: the tree and a category's page content name the request's channel in the
 * URL (`?channel=`), as the category resolve does, so no channel is served another's answer.
 */
describe('the category reads name the channel in the URL (#2680)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function recording(data: unknown): string[] {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (url: unknown) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    return urls;
  }

  it('the tree: one URL per channel, and none without one', async () => {
    const urls = recording([]);
    await getCategoryTree({ salesChannelCode: 'web' });
    await getCategoryTree({ salesChannelCode: 'b2b' });
    await getCategoryTree({});
    expect(urls.map((url) => new URL(url).pathname)).toEqual(Array(3).fill('/api/v1/catalog/categories'));
    expect(urls.map((url) => new URL(url).searchParams.get('channel'))).toEqual(['web', 'b2b', null]);
    expect(new URL(urls[2]!).search).toBe('');
  });

  it('the page content: one URL per channel', async () => {
    const id = '00000000-0000-4000-8000-0000000000c1';
    const urls = recording({ categoryId: id, language: null, content: null });
    await getCategoryPageContent(id, { salesChannelCode: 'web' });
    await getCategoryPageContent(id, { salesChannelCode: 'b2b' });
    expect(urls.map((url) => new URL(url).pathname)).toEqual(Array(2).fill(`/api/v1/catalog/categories/${id}/content`));
    expect(urls.map((url) => new URL(url).searchParams.get('channel'))).toEqual(['web', 'b2b']);
  });
});
