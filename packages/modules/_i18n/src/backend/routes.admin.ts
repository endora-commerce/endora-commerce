import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  GetBundlesQuerySchema,
  I18nCoverageQuerySchema,
  I18nCoverageResponseSchema,
  PatchPreferredLanguageBodySchema,
  type AdminUserPreferencePort,
  type GetBundlesResponse,
  type I18nCoverageResponse,
  type TranslationLanguageEntry,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { I18nService } from './services/i18n-service.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { i18nErrorCodes } from '../manifest.js';

/**
 * Admin UI i18n HTTP surface — feature 019 / contracts/admin-http.md.
 *
 *   GET   /api/v1/admin/i18n/bundles?language=…   (E-1)
 *   PATCH /api/v1/admin/me/preferred-language     (E-2)
 *   GET   /api/v1/admin/i18n/coverage             (E-3)  settings:read
 *   POST  /api/v1/admin/i18n/reload               (E-4)  settings:write
 *   GET   /api/v1/admin/i18n/languages            (E-5)  spec 206
 *
 * E-1, E-2 and E-5 sit behind the admin session alone — any authenticated admin may
 * call them, no per-permission grant is required (FR-004): the first is the
 * strings every screen renders and the second writes the caller's own row.
 *
 * **E-3 and E-4 are not in that class, and were written as if they were**
 * (issue #141). Both act on the whole instance — one reports on every module's
 * bundles, the other replaces them — so each checks a permission. The codes
 * are `settings`' rather than new ones of this module's: the reload's only
 * caller is the cache screen under Settings, which is `settings:write`, and an
 * operator who can open that screen and not press one of its buttons would be
 * holding a page that half refuses. `settings` is non-deactivatable, so the
 * codes cannot become un-grantable while these routes go on enforcing them.
 */

export interface I18nAdminDeps {
  i18nService: I18nService;
  /**
   * The enabled translation languages (spec 206, FR-014) — `{ en, pl }` plus
   * the primary subtag of every active language. Absent → English and Polish.
   */
  translationLanguages?: { isEnabled(code: string): boolean };
  /**
   * Owned by `admin_users` (feature 075, Phase C). One method, because the
   * language override is the whole of what this surface writes to an admin
   * row; the service class this used to name carried creation, roles, deletion
   * and impersonation with it. When `admin_users` is off the PATCH answers 503
   * `MODULE_DISABLED`, which is right: there is no admin to hold a preference.
   */
  adminUserPreference: AdminUserPreferencePort;
  requireAdmin: RequireAdminFactory;
  /** Resolves the calling admin's id; reads `request.actor` in production. */
  resolveAdminContext: (req: FastifyRequest) => { adminUserId: string };
  /**
   * Re-reads every module's on-disk i18n bundles into the DB without a
   * restart. Optional — when absent the reload endpoint is not registered.
   */
  reload?: () => Promise<{ installed: number; skipped: number; failed: number }>;
}

export async function registerI18nAdminRoutes(
  app: FastifyInstance,
  deps: I18nAdminDeps,
): Promise<void> {
  const isEnabled = (code: string): boolean =>
    deps.translationLanguages ? deps.translationLanguages.isEnabled(code) : code === 'en' || code === 'pl';

  // --- E-1 GET bundles -----------------------------------------------------
  // Any **enabled** translation language (spec 206, B-1). A value that is not
  // a lower-case primary subtag, or names a language that is not enabled, is
  // the standard 400 VALIDATION_FAILED (see http/error-envelope.ts), as an
  // unsupported one always was. The set is read per request: it moves when an
  // operator activates a language.
  const getBundlesQuerySchema = GetBundlesQuerySchema.extend({
    language: GetBundlesQuerySchema.shape.language.refine(isEnabled, {
      message: 'language is not an enabled translation language',
    }),
  });
  app.get(
    '/api/v1/admin/i18n/bundles',
    {
      preHandler: deps.requireAdmin(),
      schema: { querystring: getBundlesQuerySchema },
    },
    async (request, reply: FastifyReply): Promise<{ data: GetBundlesResponse } | undefined> => {
      const { language } = getBundlesQuerySchema.parse(request.query);
      const merged = await deps.i18nService.getMergedBundleForLanguage(language);
      // FR-053 — a conditional response. The tag moves with a reconcile (the
      // bundle version) and with every override write (the revision); the
      // browser keeps the payload and asks every time, a shared cache never.
      const etag = `"${language}.${merged.version}.${merged.overrideRevision}"`;
      reply.header('ETag', etag);
      reply.header('Cache-Control', 'private, no-cache');
      if (ifNoneMatchHits(request, etag)) {
        reply.code(304).send();
        return undefined;
      }
      // Not re-parsed with `GetBundlesResponseSchema`: the snapshot's rows
      // were validated when they were installed, and a per-request parse of
      // the whole payload is the cost FR-053 removes.
      return {
        data: {
          language,
          version: merged.version,
          bundles: merged.bundles,
        },
      };
    },
  );

  // --- E-5 GET translation languages (the admin language picker) ----------
  app.get(
    '/api/v1/admin/i18n/languages',
    { preHandler: deps.requireAdmin() },
    async (): Promise<{ data: TranslationLanguageEntry[] }> => ({
      data: await deps.i18nService.listTranslationLanguages(),
    }),
  );

  // --- E-4 POST reload bundles (hot-reload on-disk translations) -----------
  // Re-reads every module's i18n JSON into `translation_bundles` (bumping
  // versions) so edited translations appear without a backend restart. It
  // replaces the strings every administrator and every error envelope reads,
  // so it takes the code of the cache screen it is pressed from.
  if (deps.reload) {
    const reload = deps.reload;
    app.post(
      '/api/v1/admin/i18n/reload',
      { preHandler: deps.requireAdmin('settings:write') },
      async (): Promise<{ data: { installed: number; skipped: number; failed: number } }> => {
        const result = await reload();
        return { data: result };
      },
    );
  }

  // --- E-2 PATCH self preferred-language ----------------------------------
  // Any enabled translation language (spec 206, FR-013). A malformed code is a
  // 400; a well-formed one that is not enabled is 422
  // TRANSLATION_LANGUAGE_DISABLED and writes nothing.
  const patchPreferredLanguageBodySchema = PatchPreferredLanguageBodySchema;
  app.patch(
    '/api/v1/admin/me/preferred-language',
    {
      preHandler: deps.requireAdmin(),
      schema: { body: patchPreferredLanguageBodySchema },
    },
    async (
      request,
    ): Promise<{ data: { preferredLanguage: string | null } }> => {
      const ctx = deps.resolveAdminContext(request);
      const body = patchPreferredLanguageBodySchema.parse(request.body);
      if (body.preferredLanguage !== null && !isEnabled(body.preferredLanguage)) {
        throw new HttpError(
          422,
          i18nErrorCodes.TRANSLATION_LANGUAGE_DISABLED,
          `Language "${body.preferredLanguage}" is not an enabled translation language.`,
        );
      }
      const updated = await deps.adminUserPreference.setPreferredLanguage(
        ctx.adminUserId,
        body.preferredLanguage,
      );
      return {
        data: {
          preferredLanguage: updated.preferredLanguage ?? null,
        },
      };
    },
  );

  // --- E-3 GET coverage diagnostic — feature 021 ---------------------------
  app.get(
    '/api/v1/admin/i18n/coverage',
    {
      preHandler: deps.requireAdmin('settings:read'),
      schema: { querystring: I18nCoverageQuerySchema },
    },
    async (request): Promise<{ data: I18nCoverageResponse }> => {
      const q = I18nCoverageQuerySchema.parse(request.query ?? {});
      const moduleIds = q.module === undefined
        ? undefined
        : Array.isArray(q.module)
          ? q.module
          : [q.module];
      const languageCodes = q.language === undefined
        ? undefined
        : Array.isArray(q.language)
          ? q.language
          : [q.language];
      const snapshot = await deps.i18nService.getCoverageSnapshot({
        ...(moduleIds !== undefined ? { moduleIds } : {}),
        ...(languageCodes !== undefined ? { languageCodes } : {}),
        ...(q.includeKeys !== undefined ? { includeKeys: q.includeKeys } : {}),
      });
      return { data: I18nCoverageResponseSchema.parse(snapshot) };
    },
  );
}

/**
 * Whether `If-None-Match` names `etag`, by weak comparison (RFC 9110 §13.1.2):
 * a `W/` prefix is ignored, a comma list is searched, and `*` matches. nginx
 * `gzip` weakens the tag this route sends, so the browser revalidates with
 * `W/"…"`; a literal comparison would never answer 304 behind it.
 */
function ifNoneMatchHits(request: FastifyRequest, etag: string): boolean {
  const header = request.headers['if-none-match'];
  if (typeof header !== 'string') return false;
  const opaque = etag.replace(/^W\//, '');
  return header.split(',').some((raw) => {
    const tag = raw.trim();
    return tag === '*' || tag.replace(/^W\//, '') === opaque;
  });
}
