import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { describe, expect, it } from 'vitest';
import { ListTranslationScopeModulesResponseSchema } from '@endora-commerce/contracts';
import {
  registerTranslationEditorRoutes,
  type TranslationEditorDeps,
} from './routes.translations.js';

/**
 * Issue #2480 — `GET …/translations/modules` is behind `translations:read` and
 * returns `{ id, name }[]` for the module filter. Same shape as the channels
 * route: a translations-only role must get names without `platform.modules.read`.
 */

function stubErrorEnvelope(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, _req, reply) => {
    void reply
      .status(err.validation ? 400 : (err.statusCode ?? 500))
      .send({ error: { code: err.validation ? 'VALIDATION_FAILED' : err.code } });
  });
}

async function buildApp(options: {
  readonly allowRead: boolean;
  readonly modules: Array<{ id: string; name: string }>;
  readonly language?: string;
}): Promise<FastifyInstance> {
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  stubErrorEnvelope(app);
  app.decorateRequest('responseLanguage', async function (this: FastifyRequest) {
    return options.language ?? 'en';
  });

  const deps = {
    catalogues: {
      platform: {} as TranslationEditorDeps['catalogues']['platform'],
      storefront: {} as TranslationEditorDeps['catalogues']['storefront'],
    },
    storefrontCatalogue: {} as TranslationEditorDeps['storefrontCatalogue'],
    commands: {} as TranslationEditorDeps['commands'],
    requireAdmin: (code: string) => async (_req: FastifyRequest, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
      if (code === 'translations:read' && options.allowRead) return;
      return reply.code(403).send({ error: { code: 'FORBIDDEN' } });
    },
    resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
    isLanguageEnabled: () => true,
    isChannelActive: async () => true,
    listScopeChannels: async () => [],
    listScopeModules: async (language: string) =>
      options.modules.map((module) => ({
        id: module.id,
        name: language === 'pl' && module.id === 'carts' ? 'Koszyki' : module.name,
      })),
  } as TranslationEditorDeps;
  await registerTranslationEditorRoutes(app, deps);
  await app.ready();
  return app;
}

describe('GET /api/v1/admin/i18n/translations/modules (issue #2480)', () => {
  const url = '/api/v1/admin/i18n/translations/modules';

  it('serves module display names to a holder of translations:read alone', async () => {
    const app = await buildApp({
      allowRead: true,
      modules: [
        { id: '_i18n', name: 'Admin UI i18n' },
        { id: 'carts', name: 'Carts' },
      ],
    });
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(200);
    const body = ListTranslationScopeModulesResponseSchema.parse(res.json());
    expect(body.data).toEqual([
      { id: '_i18n', name: 'Admin UI i18n' },
      { id: 'carts', name: 'Carts' },
    ]);
    await app.close();
  });

  it('names modules in the reader’s language', async () => {
    const app = await buildApp({
      allowRead: true,
      language: 'pl',
      modules: [{ id: 'carts', name: 'Carts' }],
    });
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(200);
    expect(ListTranslationScopeModulesResponseSchema.parse(res.json()).data).toEqual([
      { id: 'carts', name: 'Koszyki' },
    ]);
    await app.close();
  });

  it('refuses a caller without translations:read', async () => {
    const app = await buildApp({ allowRead: false, modules: [{ id: 'carts', name: 'Carts' }] });
    const res = await app.inject({ method: 'GET', url });
    expect(res.statusCode).toBe(403);
    await app.close();
  });
});
