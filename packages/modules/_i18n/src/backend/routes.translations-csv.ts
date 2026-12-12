import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  ExportTranslationsQuerySchema,
  ImportTranslationsQuerySchema,
  TRANSLATION_CSV_MAX_BYTES,
  type TranslationImportReport,
  type TranslationScope,
  type TranslationSurface,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { i18nErrorCodes } from '../manifest.js';
import type { TranslationCatalogue } from './services/translation-catalogue.js';
import type { TranslationCsv } from './services/translation-csv.js';

/**
 * Spec 206 WP-9 (FR-070) — the CSV round trip of the translations editor
 * (`contracts/http-api.md` § *CSV*):
 *
 *   GET  /api/v1/admin/i18n/translations/export.csv        translations:read
 *   POST /api/v1/admin/i18n/translations/import?dryRun=    translations:write
 *
 * The export takes the list query without paging. The import reads a raw
 * `text/csv` body, or the same text sent as a JSON string — which is what the
 * admin's client sends — up to `TRANSLATION_CSV_MAX_BYTES` of UTF-8; a dry run
 * unless `dryRun=false`.
 *
 * As on the editor's routes, the permission gate is the `preHandler` and the
 * query is parsed after it. Fastify reads the body before any `preHandler`, so
 * a body over the route's limit answers 413 to every caller.
 */

export interface TranslationCsvRouteDeps {
  readonly csv: TranslationCsv;
  /** Each surface's catalogue, as the editor's routes take them (spec 206 WP-7). */
  readonly catalogues: Readonly<Record<TranslationSurface, TranslationCatalogue>>;
  readonly requireAdmin: RequireAdminFactory;
  readonly resolveAdminContext: (req: FastifyRequest) => { adminUserId: string };
  readonly isLanguageEnabled: (language: string) => boolean;
  /** Whether a sales channel exists and is active. */
  readonly isChannelActive: (salesChannelId: string) => Promise<boolean>;
}

const BASE = '/api/v1/admin/i18n/translations';

/**
 * Room for the file sent as a JSON string, whose escaping can lengthen it;
 * the file itself is held to `TRANSLATION_CSV_MAX_BYTES` once read.
 */
const IMPORT_BODY_LIMIT = 2 * TRANSLATION_CSV_MAX_BYTES + 64 * 1024;

export async function registerTranslationCsvRoutes(app: FastifyInstance, deps: TranslationCsvRouteDeps): Promise<void> {
  // A raw `text/csv` body. `ctx.routes` hands this module an encapsulated
  // context, so the parser applies to its routes and nowhere else.
  if (!app.hasContentTypeParser('text/csv')) {
    app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_req, body, done) => {
      done(null, body);
    });
  }

  async function requireScope(scope: TranslationScope): Promise<void> {
    if (scope === 'instance' || (await deps.isChannelActive(scope))) return;
    // As on the editor's routes: a deleted channel stays readable while either surface holds its orphans.
    if (await deps.catalogues.platform.hasOrphansIn(scope)) return;
    if (await deps.catalogues.storefront.hasOrphansIn(scope)) return;
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such active sales channel.');
  }

  function requireEnabled(language: string): void {
    if (!deps.isLanguageEnabled(language)) {
      throw new HttpError(
        422,
        i18nErrorCodes.TRANSLATION_LANGUAGE_DISABLED,
        `Language "${language}" is not an enabled translation language.`,
      );
    }
  }

  app.get(`${BASE}/export.csv`, { preHandler: deps.requireAdmin('translations:read') }, async (request, reply) => {
    const query = ExportTranslationsQuerySchema.parse(request.query ?? {});
    for (const language of query.languages ?? []) requireEnabled(language);
    if (query.filter?.startsWith('missingIn:')) requireEnabled(query.filter.slice('missingIn:'.length));
    await requireScope(query.scope);
    const body = await deps.csv.export(query);
    const languages = query.languages === undefined || query.languages.length !== 1 ? 'all' : query.languages[0]!;
    const scope = query.scope === 'instance' ? 'instance' : `channel-${query.scope}`;
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="translations-${languages}-${scope}.csv"`)
      .header('cache-control', 'no-store')
      .send(body);
  });

  app.post(
    `${BASE}/import`,
    { preHandler: deps.requireAdmin('translations:write'), bodyLimit: IMPORT_BODY_LIMIT },
    async (request): Promise<{ data: TranslationImportReport }> => {
      const query = ImportTranslationsQuerySchema.parse(request.query ?? {});
      const body: unknown = request.body;
      const text = typeof body === 'string' ? body : Buffer.isBuffer(body) ? body.toString('utf8') : null;
      if (text === null) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'Send the file as text/csv, or as a JSON string.', {
          code: 'csv_empty',
        });
      }
      const report = await deps.csv.import(text, {
        dryRun: query.dryRun,
        actorId: deps.resolveAdminContext(request).adminUserId,
      });
      return { data: report };
    },
  );
}
