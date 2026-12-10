import Fastify, { type FastifyInstance } from 'fastify';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminSearchConfigurationService } from './configuration-service.js';
import { registerAdminSearchRoutes } from './routes.js';
import type { AdminSearchService } from './search-service.js';

/**
 * Spec 206 (WP-6 ruling) — global search answers in every **enabled**
 * translation language, by the rule the bundle route applies (B-1): a
 * lower-case primary subtag the `_i18n` language set holds is accepted; a
 * disabled, unknown or malformed one is 400 `VALIDATION_FAILED`.
 *
 * The enabled set is the one `_i18n` registers with the kernel
 * (`registerTranslationLanguageProvider`); English and Polish are always in it.
 */

function stubErrorEnvelope(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    const validation = err.name === 'ZodError';
    void reply
      .status(validation ? 400 : (err.statusCode ?? 500))
      .send({ error: { code: validation ? 'VALIDATION_FAILED' : err.code } });
  });
}

let unregister: (() => void) | null = null;

afterEach(() => {
  unregister?.();
  unregister = null;
});

const VIEW = { version: '', minimumQueryLength: 2, resultsPerEntity: 5, entities: [] };

async function buildApp(): Promise<{ app: FastifyInstance; asked: string[] }> {
  const asked: string[] = [];
  const searchService = {
    capability: async ({ language }: { language: string }) => {
      asked.push(`capability:${language}`);
      return { minimumQueryLength: 2, resultsPerEntity: 5, entityTypes: [] };
    },
    search: async ({ language }: { language: string }) => {
      asked.push(`search:${language}`);
      return { groups: [], tookMs: 0 };
    },
  } as unknown as AdminSearchService;
  const configurationService = {
    view: async (language: string) => {
      asked.push(`view:${language}`);
      return VIEW;
    },
    update: async (_body: unknown, language: string) => {
      asked.push(`update:${language}`);
      return VIEW;
    },
  } as unknown as AdminSearchConfigurationService;
  const app = Fastify();
  stubErrorEnvelope(app);
  await registerAdminSearchRoutes(app, {
    searchService,
    configurationService,
    requireAdmin: () => async () => {},
    resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
  });
  await app.ready();
  return { app, asked };
}

const URLS = (language: string): string[] => [
  `/api/v1/admin/global-search/capability?language=${language}`,
  `/api/v1/admin/global-search?q=abc&language=${language}`,
  `/api/v1/admin/global-search/configuration?language=${language}`,
];

describe('admin global search — every enabled translation language (spec 206)', () => {
  it('hands an enabled language to the services', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { app, asked } = await buildApp();
    const [capability, search, configuration] = URLS('de');
    expect((await app.inject({ method: 'GET', url: capability! })).statusCode).toBe(200);
    // The search stub's answer is not a full response; what it was asked is.
    await app.inject({ method: 'GET', url: search! });
    expect((await app.inject({ method: 'GET', url: configuration! })).statusCode).toBe(200);
    expect(asked).toEqual(['capability:de', 'search:de', 'view:de']);
    await app.close();
  });

  it('refuses a well-formed language that is not enabled with 400', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const { app, asked } = await buildApp();
    for (const url of URLS('de')) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error.code, url).toBe('VALIDATION_FAILED');
    }
    const put = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/global-search/configuration?language=de',
      payload: {},
    });
    expect(put.statusCode).toBe(400);
    expect(asked).toEqual([]);
    await app.close();
  });

  it('refuses a malformed language with 400', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { app } = await buildApp();
    for (const language of ['de-AT', 'DE', 'deutsch']) {
      const res = await app.inject({ method: 'GET', url: URLS(language)[0]! });
      expect(res.statusCode, language).toBe(400);
    }
    await app.close();
  });
});
