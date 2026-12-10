import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GetBundlesResponseSchema } from '@endora-commerce/contracts';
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
 * Spec 206, T016 (FR-053, research R8.3) — the admin bundle is a conditional
 * response.
 *
 *   - `ETag: "<language>.<bundleVersion>.<overrideRevision>"` — the bundle
 *     version is today's `translation_bundles` max version, the override
 *     revision is the `translation_override_revision` counter the snapshot
 *     read with its rows; both come from `getMergedBundleForLanguage`.
 *   - `Cache-Control: private, no-cache` — the browser keeps it and asks every
 *     time; a shared cache never holds an operator's bundle.
 *   - `If-None-Match` equal to the current tag → 304, no body.
 *   - the 1.2 MB payload is **not** run through `GetBundlesResponseSchema.parse`
 *     per request: the snapshot is parsed when it is built.
 */

interface Built {
  readonly app: FastifyInstance;
  setRevision(bundleVersion: number, overrideRevision: number): void;
}

async function buildApp(): Promise<Built> {
  let bundleVersion = 42;
  let overrideRevision = 7;
  const i18nService = {
    getMergedBundleForLanguage: async (_language: string) => ({
      version: bundleVersion,
      overrideRevision,
      bundles: { orders: { 'detail.title': 'Zamówienie' } },
    }),
  };
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  stubErrorEnvelope(app);
  await registerI18nAdminRoutes(app, {
    i18nService: i18nService as unknown as I18nAdminDeps['i18nService'],
    translationLanguages: { isEnabled: (code: string) => code === 'en' || code === 'pl' },
    adminUserPreference: { setPreferredLanguage: async () => ({}) as never },
    requireAdmin: () => async () => undefined,
    resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
  } as unknown as I18nAdminDeps);
  await app.ready();
  return {
    app,
    setRevision: (b, o) => {
      bundleVersion = b;
      overrideRevision = o;
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/v1/admin/i18n/bundles — ETag and 304 (FR-053)', () => {
  it('tags the response with "<language>.<bundleVersion>.<overrideRevision>" and private, no-cache', async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/admin/i18n/bundles?language=pl' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['etag']).toBe('"pl.42.7"');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    await app.close();
  });

  it('answers 304 with no body when If-None-Match matches', async () => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/i18n/bundles?language=pl',
      headers: { 'if-none-match': '"pl.42.7"' },
    });
    expect(res.statusCode).toBe(304);
    expect(res.body).toBe('');
    expect(res.headers['etag']).toBe('"pl.42.7"');
    await app.close();
  });

  it('answers 200 with the new tag once an override moved the revision', async () => {
    const built = await buildApp();
    built.setRevision(42, 8);
    const res = await built.app.inject({
      method: 'GET',
      url: '/api/v1/admin/i18n/bundles?language=pl',
      headers: { 'if-none-match': '"pl.42.7"' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['etag']).toBe('"pl.42.8"');
    expect(res.json().data.bundles.orders['detail.title']).toBe('Zamówienie');
    await built.app.close();
  });

  it('answers 200 once a reconcile moved the bundle version', async () => {
    const built = await buildApp();
    built.setRevision(43, 7);
    const res = await built.app.inject({
      method: 'GET',
      url: '/api/v1/admin/i18n/bundles?language=pl',
      headers: { 'if-none-match': '"pl.42.7"' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['etag']).toBe('"pl.43.7"');
    await built.app.close();
  });

  it("does not answer 304 to another language's tag", async () => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/i18n/bundles?language=en',
      headers: { 'if-none-match': '"pl.42.7"' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['etag']).toBe('"en.42.7"');
    await app.close();
  });

  // nginx `gzip` turns a strong tag into a weak one (RFC 9110 §8.8.3), so the
  // browser revalidates with `W/"…"`. `If-None-Match` uses weak comparison.
  it.each([
    ['a weak form of the tag', 'W/"pl.42.7"'],
    ['a list that holds the tag', '"en.42.7", W/"pl.42.7"'],
    ['a list without spaces', '"pl.41.7",W/"pl.42.7"'],
    ['the wildcard', '*'],
  ])('answers 304 to %s', async (_label, header) => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/i18n/bundles?language=pl',
      headers: { 'if-none-match': header },
    });
    expect(res.statusCode).toBe(304);
    await app.close();
  });

  it('answers 200 to a weak tag of an older revision', async () => {
    const { app } = await buildApp();
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/i18n/bundles?language=pl',
      headers: { 'if-none-match': 'W/"pl.42.6"' },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it('does not re-parse the payload with GetBundlesResponseSchema on each request', async () => {
    const parse = vi.spyOn(GetBundlesResponseSchema, 'parse');
    const safeParse = vi.spyOn(GetBundlesResponseSchema, 'safeParse');
    const { app } = await buildApp();
    for (let i = 0; i < 3; i += 1) {
      const res = await app.inject({ method: 'GET', url: '/api/v1/admin/i18n/bundles?language=pl' });
      expect(res.statusCode).toBe(200);
    }
    expect(parse).not.toHaveBeenCalled();
    expect(safeParse).not.toHaveBeenCalled();
    await app.close();
  });
});
