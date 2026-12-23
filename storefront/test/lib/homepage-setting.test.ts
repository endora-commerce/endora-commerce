import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../lib/api/channel-headers', () => ({ activeChannelHeaders: async () => ({}) }));

const { getHomepageConfig } = await import('../../lib/api/homepage');

/**
 * Issue #2916 — the built-in home page stands in for the operator's own only when there is none.
 * When the setting could not be read nobody knows, and a stand-in answered with 200 would be
 * indexed as the shop's home page.
 */
const answer = (status: number, body: unknown): void =>
  void vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

it('names the chosen page', async () => {
  answer(200, { data: { cmsPageSlug: 'home' } });
  await expect(getHomepageConfig()).resolves.toEqual({ cmsPageSlug: 'home' });
});

it.each([
  ['the setting is not there', 404, 'NOT_FOUND'],
  ['its module is switched off', 503, 'MODULE_DISABLED'],
])('is the built-in page when %s', async (_name, status, code) => {
  answer(status, { error: { code, message: 'x', requestId: 'r' } });
  await expect(getHomepageConfig()).resolves.toEqual({ cmsPageSlug: null });
});

it.each([
  [500, 'INTERNAL'],
  [429, 'RATE_LIMITED'],
  [503, 'SERVICE_UNAVAILABLE'],
])('throws on any other failure (%i)', async (status, code) => {
  answer(status, { error: { code, message: 'x', requestId: 'r' } });
  await expect(getHomepageConfig()).rejects.toMatchObject({ status, code });
});
