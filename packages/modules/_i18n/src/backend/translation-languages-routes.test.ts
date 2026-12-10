import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { describe, expect, it } from 'vitest';
import type { AdminUserPreferencePort, AdminUserRecord } from '@endora-commerce/contracts';
import { registerI18nAdminRoutes, type I18nAdminDeps } from './routes.admin.js';

/**
 * The host's error envelope, as far as these tests read it: a schema failure is
 * `VALIDATION_FAILED`, an `HttpError` keeps its status and code. The real
 * envelope is host composition (`@endora-commerce/platform/composition`), which
 * a module test may not name.
 */
function stubErrorEnvelope(app: FastifyInstance): void {
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, _req, reply) => {
    void reply
      .status(err.validation ? 400 : (err.statusCode ?? 500))
      .send({ error: { code: err.validation ? 'VALIDATION_FAILED' : err.code } });
  });
}

/**
 * Spec 206, T013 (FR-007, FR-010, FR-013, B-1) — the admin routes accept any
 * **enabled** translation language and refuse the rest.
 *
 *   - `GET /api/v1/admin/i18n/bundles?language=` — `de` when `de` is enabled;
 *     a disabled or unknown language is 400 `VALIDATION_FAILED`, as an unknown
 *     one always was (`contracts/http-api.md`).
 *   - `PATCH /api/v1/admin/me/preferred-language` — `de` when enabled; a
 *     well-formed but disabled language is 422 `TRANSLATION_LANGUAGE_DISABLED`
 *     (the code WP-3 uses for an override in a disabled language); a malformed
 *     one stays a 400.
 *   - `GET /api/v1/admin/i18n/languages` (new, session only) —
 *     `{ data: [{ code, nativeLabel, shipped, completeness }] }`, the admin
 *     language picker's list; `completeness` is a fraction in [0, 1].
 *
 * The enabled set reaches the routes as `deps.translationLanguages`
 * (`TranslationLanguages`, `services/translation-languages.ts`), and the
 * language list as `deps.i18nService.listTranslationLanguages()`. Both are
 * stubs here: this file holds the HTTP contract; `translation-languages.test.ts`
 * holds the set, and the composition test holds the wiring.
 */

const ENABLED = new Set(['en', 'pl', 'de']);

function record(preferredLanguage: string | null): AdminUserRecord {
  return {
    id: 'admin-1',
    email: 'admin@example.test',
    firstName: 'Ada',
    lastName: 'Lovelace',
    adminRoleId: null,
    status: 'active',
    twoFactorEnabled: false,
    lastLoginAt: null,
    preferredLanguage,
    avatarAssetId: null,
    bio: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    deletedAt: null,
  };
}

interface Built {
  readonly app: FastifyInstance;
  readonly bundleCalls: string[];
  readonly preferenceCalls: Array<[string, string | null]>;
}

async function buildApp(): Promise<Built> {
  const bundleCalls: string[] = [];
  const preferenceCalls: Array<[string, string | null]> = [];
  const adminUserPreference: AdminUserPreferencePort = {
    setPreferredLanguage: async (id, preferredLanguage) => {
      preferenceCalls.push([id, preferredLanguage]);
      return record(preferredLanguage);
    },
  };
  const i18nService = {
    getMergedBundleForLanguage: async (language: string) => {
      bundleCalls.push(language);
      // A language no module ships: only its overrides (layers 3–4).
      return language === 'de'
        ? { version: 9, overrideRevision: 3, bundles: { orders: { 'detail.title': 'Bestellung' } } }
        : { version: 9, overrideRevision: 3, bundles: { orders: { 'detail.title': language === 'pl' ? 'Zamówienie' : 'Order' } } };
    },
    listTranslationLanguages: async () => [
      { code: 'en', nativeLabel: 'English', shipped: true, completeness: 1 },
      { code: 'pl', nativeLabel: 'Polski', shipped: true, completeness: 0.98 },
      { code: 'de', nativeLabel: 'Deutsch', shipped: false, completeness: 0.12 },
    ],
  };

  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  stubErrorEnvelope(app);
  await registerI18nAdminRoutes(app, {
    i18nService: i18nService as unknown as I18nAdminDeps['i18nService'],
    translationLanguages: { isEnabled: (code: string) => ENABLED.has(code) },
    adminUserPreference,
    requireAdmin: () => async () => undefined,
    resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
  } as I18nAdminDeps);
  await app.ready();
  return { app, bundleCalls, preferenceCalls };
}

describe('GET /api/v1/admin/i18n/bundles — any enabled language (B-1)', () => {
  it('serves an enabled language no module ships', async () => {
    const { app, bundleCalls } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/i18n/bundles?language=de' });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ language: 'de', bundles: { orders: { 'detail.title': 'Bestellung' } } });
    expect(bundleCalls).toEqual(['de']);
    await app.close();
  });

  it('still serves en and pl', async () => {
    const { app } = await buildApp();
    for (const language of ['en', 'pl']) {
      const res = await app.inject({ method: 'GET', url: `/api/v1/admin/i18n/bundles?language=${language}` });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.language).toBe(language);
    }
    await app.close();
  });

  it.each(['fr', 'cs', 'xx'])('refuses a language that is not enabled (%s) with 400 VALIDATION_FAILED', async (language) => {
    const { app, bundleCalls } = await buildApp();
    const res = await app.inject({ method: 'GET', url: `/api/v1/admin/i18n/bundles?language=${language}` });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    expect(bundleCalls).toEqual([]);
    await app.close();
  });

  it.each(['DE', 'de-AT', '../en', 'deutsch'])('refuses a value that is not a translation language code (%s)', async (language) => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/admin/i18n/bundles?language=${encodeURIComponent(language)}`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
    await app.close();
  });
});

describe('PATCH /api/v1/admin/me/preferred-language — any enabled language (FR-013)', () => {
  it('stores an enabled language', async () => {
    const { app, preferenceCalls } = await buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      payload: { preferredLanguage: 'de' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { preferredLanguage: 'de' } });
    expect(preferenceCalls).toEqual([['admin-1', 'de']]);
    await app.close();
  });

  it('refuses a well-formed language that is not enabled with 422 and writes nothing', async () => {
    const { app, preferenceCalls } = await buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      payload: { preferredLanguage: 'fr' },
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('TRANSLATION_LANGUAGE_DISABLED');
    expect(preferenceCalls).toEqual([]);
    await app.close();
  });

  it('refuses a malformed code with 400', async () => {
    const { app, preferenceCalls } = await buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      payload: { preferredLanguage: 'de-AT' },
    });
    expect(res.statusCode).toBe(400);
    expect(preferenceCalls).toEqual([]);
    await app.close();
  });

  it('still accepts null (follow the platform default)', async () => {
    const { app, preferenceCalls } = await buildApp();
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/admin/me/preferred-language',
      payload: { preferredLanguage: null },
    });
    expect(res.statusCode).toBe(200);
    expect(preferenceCalls).toEqual([['admin-1', null]]);
    await app.close();
  });
});

describe('GET /api/v1/admin/i18n/languages — the language picker list', () => {
  it('lists every translation language with its native label, shipped flag and completeness', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/i18n/languages' });
    expect(res.statusCode).toBe(200);
    const rows = res.json().data as Array<{ code: string; nativeLabel: string; shipped: boolean; completeness: number }>;
    expect(rows).toEqual([
      { code: 'en', nativeLabel: 'English', shipped: true, completeness: 1 },
      { code: 'pl', nativeLabel: 'Polski', shipped: true, completeness: 0.98 },
      { code: 'de', nativeLabel: 'Deutsch', shipped: false, completeness: 0.12 },
    ]);
    await app.close();
  });

  it('sits behind the admin session alone — no permission code', async () => {
    const asked: Array<string | undefined> = [];
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    stubErrorEnvelope(app);
    await registerI18nAdminRoutes(app, {
      i18nService: { listTranslationLanguages: async () => [] } as unknown as I18nAdminDeps['i18nService'],
      translationLanguages: { isEnabled: () => true },
      adminUserPreference: { setPreferredLanguage: async () => record(null) },
      requireAdmin: (code?: string) => {
        asked.push(code);
        return async () => undefined;
      },
      resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
    } as unknown as I18nAdminDeps);
    await app.ready();
    // Registration order is the file's; find the gate the languages route took
    // by asking a route that exists only after this change.
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/i18n/languages' });
    expect(res.statusCode).toBe(200);
    // Every gate the module registers is either bare (session) or a settings code;
    // none is a translations code — the picker is every admin's.
    expect(asked.filter((code) => code?.startsWith('translations:'))).toEqual([]);
    await app.close();
  });
});
