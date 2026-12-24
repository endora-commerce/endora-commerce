import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

/**
 * `specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §2 — a stored listing rule nobody
 * can read is answered as "never" and logged with what an operator needs to find the row; it never
 * costs the channel its default robots. The per-channel resolution is the backend's integration test.
 */
const channel = { id: 'ch-1', code: 'pl_retail' };
vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getResolvedChannel: () => channel,
}));
const { registerSeoRoutes } = await import('./routes.js');

const stored: Record<string, unknown> = {};
const settings = { get: vi.fn(async (code: string) => stored[code]) };
const lines: Record<string, unknown>[] = [];
let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({
    logger: { level: 'error', stream: { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) } },
  });
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  await registerSeoRoutes(app, {
    metaResolver: {},
    sitemap: {},
    crawlerFilePreview: {},
    requireAdmin: () => async () => undefined,
    // Spec 216's admin read of the metadata takes either of two codes.
    requireAdminAny: () => async () => undefined,
    settings,
  } as never);
  await app.ready();
});

beforeEach(() => {
  lines.length = 0;
  settings.get.mockClear();
  stored['seo.default_robots'] = 'NOINDEX, FOLLOW';
  stored['seo.noindex_filtered_listings'] = 'two_or_more_filters';
});

afterAll(async () => {
  await app.close();
});

const read = () => app.inject({ method: 'GET', url: '/api/v1/storefront/seo/robots-policy' });

describe('GET /api/v1/storefront/seo/robots-policy — the rule for filtered listings', () => {
  it.each([
    ['two_or_more_filters', 2],
    ['never', null],
  ])('answers %s for the channel of the request, and logs nothing', async (value, noindexFromFilterCount) => {
    stored['seo.noindex_filtered_listings'] = value;
    const res = await read();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { index: false, follow: true, listings: { noindexFromFilterCount } } });
    expect(settings.get.mock.calls.map((call: unknown[]) => call[1])).toEqual(['ch-1', 'ch-1']);
    expect(lines).toEqual([]);
  });

  it.each([['sometimes'], [2], [null]])('answers "never" for %j, keeps the default robots and logs the row', async (value) => {
    stored['seo.noindex_filtered_listings'] = value;
    const res = await read();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { index: false, follow: true, listings: { noindexFromFilterCount: null } } });
    expect(lines).toEqual([
      expect.objectContaining({
        settingCode: 'seo.noindex_filtered_listings',
        salesChannelCode: 'pl_retail',
        storedValue: value,
      }),
    ]);
  });

  it('answers no policy at all when the setting could not be read: that is a failure, not "never"', async () => {
    settings.get.mockImplementation(async (code: string) => {
      if (code === 'seo.noindex_filtered_listings') throw new Error('database gone');
      return stored[code];
    });
    expect((await read()).statusCode).toBe(500);
    settings.get.mockImplementation(async (code: string) => stored[code]);
  });
});
