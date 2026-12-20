import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  getResolvedChannel: () => ({
    id: 'channel-de',
    code: 'de',
    name: { 'de-DE': 'Shop' },
    defaultLanguage: 'en-US',
    languages: ['en-US', 'de-DE', 'pl-PL'],
  }),
}));
vi.mock('@endora-commerce/platform/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/http')>()),
  pricedAudienceOf: async () => ({ kind: 'anonymous' }),
}));

import { COMPARE_TOKEN_COOKIE } from './services/anonymous-token-cookie.js';
import type { ComparisonPdfRenderer } from './services/comparison-pdf-renderer.js';
import type { ComparisonService } from './services/comparison-service.js';
import { registerComparisonsPublicRoutes } from './routes.public.js';

/**
 * Issue #2605 — with document templates off, the fixed-layout PDF is rendered in the export's
 * language — the channel content language the request's `Accept-Language` asks for, the one the
 * template path and the view's product names use — so its attribute rows are named in German for
 * a German reader instead of English first.
 */

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

async function exportLanguage(acceptLanguage?: string): Promise<Array<string | undefined>> {
  const asked: Array<string | undefined> = [];
  const comparisonService = {
    getForOwner: async () => ({ id: 'cmp-1', shareToken: 'sharetoken0' }),
    buildOwnerView: async () => ({ products: [{ id: 'p1' }], comparableAttributes: [], displayMode: 'all' }),
  } as unknown as ComparisonService;
  const pdfRenderer = {
    render: async (_view: unknown, opts: { language?: string } = {}) => {
      asked.push(opts.language);
      return Buffer.from('%PDF');
    },
  } as unknown as ComparisonPdfRenderer;
  app = Fastify();
  app.addHook('onRequest', async (request) => {
    (request as unknown as { cookies: Record<string, string> }).cookies = { [COMPARE_TOKEN_COOKIE]: 'anon-1' };
  });
  await registerComparisonsPublicRoutes(app, { comparisonService, tokens: {} as never, pdfRenderer });
  await app.ready();
  const res = await app.inject({
    method: 'GET',
    url: '/api/v1/comparisons/me/pdf',
    headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {},
  });
  expect(res.statusCode).toBe(200);
  return asked;
}

describe('the fixed-layout comparison PDF — the language it is rendered in', () => {
  it('renders in the channel language the reader asks for', async () => {
    expect(await exportLanguage('de-DE,de;q=0.9')).toEqual(['de-DE']);
  });

  it("renders in the channel's default language without the header", async () => {
    expect(await exportLanguage()).toEqual(['en-US']);
  });
});
