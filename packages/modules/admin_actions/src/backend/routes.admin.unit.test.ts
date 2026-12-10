import Fastify, { type FastifyInstance } from 'fastify';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { registerAdminActionsRoutes } from './routes.admin.js';
import type { AdminActionsService } from './services/admin-actions-service.js';

/**
 * Spec 206 (WP-6 ruling) — the palette answers in every **enabled** translation
 * language, by the rule the bundle route applies (B-1): a lower-case primary
 * subtag the `_i18n` language set holds is accepted; a disabled, unknown or
 * malformed one is 400 `VALIDATION_FAILED`, as an unsupported one always was.
 *
 * The enabled set is the one `_i18n` registers with the kernel
 * (`registerTranslationLanguageProvider`); English and Polish are always in it.
 */

function stubErrorEnvelope(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, _req, reply) => {
    const validation = err.validation !== undefined || err.name === 'ZodError';
    void reply
      .status(validation ? 400 : (err.statusCode ?? 500))
      .send({ error: { code: validation ? 'VALIDATION_FAILED' : err.code } });
  });
}

/** A Zod schema, as far as validation reads it (`zod` is not this package's dependency). */
interface SafeParsing {
  safeParse(data: unknown): { success: true; data: unknown } | { success: false; error: unknown };
}

let unregister: (() => void) | null = null;

afterEach(() => {
  unregister?.();
  unregister = null;
});

async function buildApp(): Promise<{ app: FastifyInstance; asked: string[] }> {
  const asked: string[] = [];
  const service = {
    listVisibleForOperator: async ({ language }: { language: string }) => {
      asked.push(language);
      return { actions: [], registryVersion: 0 };
    },
  } as unknown as AdminActionsService;
  const app = Fastify();
  // The host's Zod validator compiler, as far as a querystring needs it.
  app.setValidatorCompiler(({ schema }) => (data: unknown) => {
    const result = (schema as SafeParsing).safeParse(data);
    return result.success ? { value: result.data } : { error: result.error as unknown as Error };
  });
  stubErrorEnvelope(app);
  await registerAdminActionsRoutes(app, {
    adminActionsService: service,
    requireAdmin: () => async () => {},
    resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
  });
  await app.ready();
  return { app, asked };
}

describe('GET /api/v1/admin/admin-actions — every enabled translation language (spec 206)', () => {
  it('answers in a language the operator enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { app, asked } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=de' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.meta.language).toBe('de');
    expect(asked).toEqual(['de']);
    await app.close();
  });

  it('keeps answering in English and Polish with no provider registered', async () => {
    const { app } = await buildApp();
    for (const language of ['en', 'pl']) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/admin/admin-actions?language=${language}` });
      expect(res.statusCode).toBe(200);
    }
    await app.close();
  });

  it('refuses a well-formed language that is not enabled with 400', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const { app, asked } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=de' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(asked).toEqual([]);
    await app.close();
  });

  it('refuses a malformed language with 400', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { app } = await buildApp();
    for (const language of ['de-AT', 'DE', 'deutsch', '']) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/admin/admin-actions?language=${language}` });
      expect(res.statusCode, language).toBe(400);
    }
    await app.close();
  });
});
