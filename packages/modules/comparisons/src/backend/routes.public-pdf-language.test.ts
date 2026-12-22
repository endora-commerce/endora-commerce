import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentRenderInput } from '@endora-commerce/contracts';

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
import { ComparisonPdfRenderer } from './services/comparison-pdf-renderer.js';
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

async function exportLanguage(acceptLanguage?: string, failRender = false): Promise<{
  asked: Array<{ language?: string; channelId?: string; placeholderIndices?: readonly number[] }>;
  contentLanguage: string | undefined;
  statusCode: number;
  errorMessage?: string;
}> {
  const asked: Array<{ language?: string; channelId?: string; placeholderIndices?: readonly number[] }> = [];
  const comparisonService = {
    getForOwner: async () => ({ id: 'cmp-1', shareToken: 'sharetoken0' }),
    buildOwnerView: async () => ({ products: [{ id: 'p1' }], comparableAttributes: [], displayMode: 'all' }),
  } as unknown as ComparisonService;
  const pdfRenderer = {
    render: async (_view: unknown, opts: { language?: string; channelId?: string; placeholderIndices?: readonly number[] } = {}) => {
      asked.push(opts);
      if (failRender) throw new Error('PDF renderer failed');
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
  if (!failRender) expect(res.statusCode).toBe(200);
  const contentLanguage = res.headers['content-language'];
  return {
    asked,
    contentLanguage: typeof contentLanguage === 'string' ? contentLanguage : undefined,
    statusCode: res.statusCode,
    ...(failRender ? { errorMessage: (res.json() as { message: string }).message } : {}),
  };
}

describe('the fixed-layout comparison PDF — the language it is rendered in', () => {
  it('renders in the channel language the reader asks for', async () => {
    expect((await exportLanguage('de-DE,de;q=0.9')).asked).toEqual([{ language: 'de-DE', channelId: 'channel-de', placeholderIndices: [] }]);
  });

  it("renders in the channel's default language without the header", async () => {
    expect((await exportLanguage()).asked).toEqual([{ language: 'en-US', channelId: 'channel-de', placeholderIndices: [] }]);
  });

  it.each([
    ['en;q=0.2, pl;q=0.9', 'pl-PL'],
    [undefined, 'en-US'],
    ['fr-FR', 'en-US'],
  ])('sets Content-Language to the selected export language for %s', async (header, expected) => {
    const { asked, contentLanguage } = await exportLanguage(header);
    expect(asked).toEqual([{ language: expected, channelId: 'channel-de', placeholderIndices: [] }]);
    expect(contentLanguage).toBe(expected);
  });

  it('keeps the existing generation error without a success language header', async () => {
    const res = await exportLanguage('pl-PL', true);
    expect(res.statusCode).toBe(503);
    expect(res.errorMessage).toBe('PDF generation failed.');
    expect(res.contentLanguage).toBeUndefined();
  });

  it('keeps the template result language when it differs from the requested language', async () => {
    const asked: string[] = [];
    const comparisonService = {
      getForOwner: async () => ({ id: 'cmp-1', shareToken: 'sharetoken0' }),
      buildOwnerView: async () => ({ products: [{ id: 'p1' }], comparableAttributes: [], displayMode: 'all' }),
    } as unknown as ComparisonService;
    const pdfRenderer = {
      render: async () => {
        throw new Error('fixed renderer must not run when templates are present');
      },
    } as unknown as ComparisonPdfRenderer;
    app = Fastify();
    app.addHook('onRequest', async (request) => {
      (request as unknown as { cookies: Record<string, string> }).cookies = { [COMPARE_TOKEN_COOKIE]: 'anon-1' };
    });
    await registerComparisonsPublicRoutes(app, {
      comparisonService,
      tokens: {} as never,
      pdfRenderer,
      documentTemplates: {
        isPresent: () => true,
        render: async (input) => {
          asked.push(input.language);
          return {
            bytes: Buffer.from('%PDF'),
            source: 'built_in',
            templateId: null,
            templateVersion: null,
            language: 'en-US',
            requestedTemplateMissing: false,
          };
        },
      },
      documentContext: {
        customerAccounts: { findById: async () => null } as never,
        organizations: { findById: async () => null } as never,
        settings: { get: async () => null } as never,
      },
    });
    await app.ready();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/comparisons/me/pdf',
      headers: { 'accept-language': 'pl-PL' },
    });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual(['pl-PL']);
    expect(res.headers['content-language']).toBe('en-US');
  });
});

describe('comparison PDF placeholder index handoff', () => {
  it.each([false, true])('keeps indices request-local and passes them only to the fixed renderer (templates=%s)', async (templatesPresent) => {
    const calls: unknown[] = [];
    const view = { products: [{ id: 'p1', name: '(removed product)' }], comparableAttributes: [], displayMode: 'all' };
    const comparisonService = {
      getForOwner: async () => ({ id: 'cmp-1', shareToken: 'sharetoken0' }),
      buildOwnerView: async (_comparison: unknown, _channel: string, _viewer: unknown, _reader: string, onPlaceholder?: (index: number) => void) => {
        onPlaceholder?.(0);
        return view;
      },
    } as unknown as ComparisonService;
    app = Fastify();
    app.addHook('onRequest', async (request) => {
      (request as unknown as { cookies: Record<string, string> }).cookies = { [COMPARE_TOKEN_COOKIE]: 'anon-1' };
    });
    await registerComparisonsPublicRoutes(app, {
      comparisonService, tokens: {} as never,
      pdfRenderer: { render: async (_view: unknown, options: unknown) => { calls.push(options); return Buffer.from('%PDF'); } } as ComparisonPdfRenderer,
      ...(templatesPresent ? {
        documentTemplates: { isPresent: () => true, render: async (input: DocumentRenderInput) => {
          calls.push((input.data as { view: unknown }).view);
          return { bytes: Buffer.from('%PDF'), source: 'built_in', templateId: null, templateVersion: null, language: 'pl-PL', requestedTemplateMissing: false };
        } },
        documentContext: {
          customerAccounts: { findById: async () => null } as never,
          organizations: { findById: async () => null } as never,
          settings: { get: async () => null } as never,
        },
      } : {}),
    });
    await app.ready();
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({ method: 'GET', url: '/api/v1/comparisons/me/pdf', headers: { 'accept-language': 'pl-PL' } });
      expect(res.statusCode).toBe(200);
    }
    if (templatesPresent) expect(calls).toEqual([view, view]);
    else expect(calls).toEqual([
      { language: 'pl-PL', channelId: 'channel-de', placeholderIndices: [0] },
      { language: 'pl-PL', channelId: 'channel-de', placeholderIndices: [0] },
    ]);
    expect(view.products[0]!.name).toBe('(removed product)');
  });

  it('turns a placeholder translation failure into the existing 503 response', async () => {
    const comparisonService = {
      getForOwner: async () => ({ id: 'cmp-1', shareToken: 'sharetoken0' }),
      buildOwnerView: async (_comparison: unknown, _channel: string, _viewer: unknown, _reader: string, onPlaceholder?: (index: number) => void) => {
        onPlaceholder?.(0);
        return { products: [{ id: 'p1', name: '(removed product)' }], comparableAttributes: [], displayMode: 'all' };
      },
    } as unknown as ComparisonService;
    app = Fastify();
    app.addHook('onRequest', async (request) => {
      (request as unknown as { cookies: Record<string, string> }).cookies = { [COMPARE_TOKEN_COOKIE]: 'anon-1' };
    });
    await registerComparisonsPublicRoutes(app, {
      comparisonService, tokens: {} as never,
      pdfRenderer: new ComparisonPdfRenderer({ translate: async (_moduleId, key) => {
        if (key === 'pdf.removedProduct') throw new Error('translation unavailable');
        return key;
      } }),
    });
    await app.ready();
    const res = await app.inject({ method: 'GET', url: '/api/v1/comparisons/me/pdf', headers: { 'accept-language': 'pl-PL' } });
    expect(res.statusCode).toBe(503);
    expect((res.json() as { error: { code: string }; message: string }).message).toBe('PDF generation failed.');
    expect(res.headers['content-language']).toBeUndefined();
  });
});
