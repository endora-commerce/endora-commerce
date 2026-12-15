import Fastify, { type FastifyInstance } from 'fastify';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { registerCrmQuoteLedRoutes } from './routes.quote-led.js';

/**
 * `specs/209-quote-led-crm/` FR-040 under spec 206's language rule — the quote trigger mapping
 * words its triggers in any **enabled** translation language, as the bundle route and global
 * search do: an administrator who chose German on the Languages screen opens the *Quote triggers*
 * tab with `?language=de`. A disabled, unknown or malformed language is 400 `VALIDATION_FAILED`,
 * and the `PUT` writes nothing when it refuses one.
 */

function stubErrorEnvelope(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
    const validation = err.name === 'ZodError';
    void reply
      .status(validation ? 400 : (err.statusCode ?? 500))
      .send({ error: { code: validation ? 'VALIDATION_FAILED' : err.code } });
  });
}

type SafeParsing = { safeParse(data: unknown): { success: boolean; data?: unknown; error?: unknown } };

let unregister: (() => void) | null = null;

afterEach(() => {
  unregister?.();
  unregister = null;
});

const URL = (language: string): string => `/api/v1/admin/crm/quote-trigger-mappings?language=${language}`;

async function buildApp(): Promise<{ app: FastifyInstance; asked: string[] }> {
  const asked: string[] = [];
  const app = Fastify();
  // The host's Zod validator compiler, as far as the `PUT` body needs it.
  app.setValidatorCompiler(({ schema }) => (data: unknown) => {
    const result = (schema as SafeParsing).safeParse(data);
    return result.success ? { value: result.data } : { error: result.error as unknown as Error };
  });
  stubErrorEnvelope(app);
  await registerCrmQuoteLedRoutes(app, {
    requireAdmin: () => async () => {},
    workflowReadService: { quoteTriggerMappings: async () => [] },
    workflowConfigService: {
      setQuoteTriggerMappings: async () => {
        asked.push('write');
      },
    },
    registry: {
      list: () => [{ code: 'shared', ownerModuleId: 'crm', labelKey: 'trigger.shared' }],
      has: () => true,
    } as never,
    isQuoteLedMode: async () => true,
    quoteRequestsPresent: () => true,
    mayReadQuoteRequests: async () => true,
    seesQuoteRequest: async () => true,
    pairingOf: async () => null,
    classicOpportunityOf: async () => null,
    translate: async (_moduleId, key, language) => {
      asked.push(`translate:${language}`);
      return `${key}@${language}`;
    },
  });
  await app.ready();
  return { app, asked };
}

describe('crm quote trigger mapping — every enabled translation language (spec 206)', () => {
  it('words the triggers in an enabled language', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { app, asked } = await buildApp();
    const res = await app.inject({ method: 'GET', url: URL('de') });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.triggers[0].label).toBe('trigger.shared@de');
    expect(asked).toEqual(['translate:de']);
    await app.close();
  });

  it('refuses a well-formed language that is not enabled with 400, and the PUT writes nothing', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const { app, asked } = await buildApp();
    const get = await app.inject({ method: 'GET', url: URL('de') });
    expect(get.statusCode).toBe(400);
    expect(get.json().error.code).toBe('VALIDATION_FAILED');
    const put = await app.inject({ method: 'PUT', url: URL('de'), payload: { mappings: [] } });
    expect(put.statusCode).toBe(400);
    expect(asked).toEqual([]);
    await app.close();
  });

  it('refuses a malformed language with 400', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { app } = await buildApp();
    for (const language of ['de-AT', 'DE', 'deutsch']) {
      const res = await app.inject({ method: 'GET', url: URL(language) });
      expect(res.statusCode, language).toBe(400);
    }
    await app.close();
  });
});
