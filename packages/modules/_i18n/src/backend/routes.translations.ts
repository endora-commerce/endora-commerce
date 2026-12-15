import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  DeleteTranslationOrphanBodySchema,
  DeleteTranslationOverrideBodySchema,
  ERROR_CODES,
  GetTranslationEntryQuerySchema,
  ListTranslationsQuerySchema,
  PutTranslationOverrideBodySchema,
  ReviewTranslationOverrideBodySchema,
  type TranslationEntry,
  type TranslationFinding,
  type TranslationRow,
  type TranslationScope,
  type TranslationScopeChannel,
  type TranslationLanguage,
  type TranslationSurface,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { i18nErrorCodes } from '../manifest.js';
import {
  mergeLanguageSummaries,
  type TranslationCatalogue,
  type TranslationLanguageSummary,
  type TranslationListPage,
} from './services/translation-catalogue.js';
import { StorefrontCatalogueUnavailable, type StorefrontCatalogue } from './services/storefront-catalogue.js';
import type { TranslationOverrideCommands } from './services/translation-override-commands.js';

/**
 * Spec 206 WP-3 — the translations editor (`contracts/http-api.md` § *Admin —
 * the editor*):
 *
 *   GET    /api/v1/admin/i18n/translations                  translations:read
 *   GET    /api/v1/admin/i18n/translations/entry            translations:read
 *   GET    /api/v1/admin/i18n/translations/summary          translations:read
 *   GET    /api/v1/admin/i18n/translations/channels         translations:read
 *   PUT    /api/v1/admin/i18n/translations/override         translations:write
 *   DELETE /api/v1/admin/i18n/translations/override         translations:write
 *   POST   /api/v1/admin/i18n/translations/override/review  translations:write
 *   DELETE /api/v1/admin/i18n/translations/orphan           translations:write
 *   POST   /api/v1/admin/i18n/translations/storefront-catalogue/refresh
 *                                                           translations:write (WP-7)
 *
 * Every route takes `surface=storefront` as well (spec 206 WP-7): its keys are
 * the storefront catalogue's stored copy, which the list pulls afresh when it
 * is older than its maximum age.
 *
 * The permission gate is the `preHandler`; the query or body is parsed in the
 * handler, after it, so a caller without the code is answered 403 whatever it
 * sent (Fastify runs schema validation before `preHandler`). A Zod failure is
 * the standard 400 `VALIDATION_FAILED`.
 */

export interface TranslationEditorDeps {
  /** The catalogue of each surface. */
  readonly catalogues: Readonly<Record<TranslationSurface, TranslationCatalogue>>;
  /** The storefront key catalogue's pull and stored copy (WP-7). */
  readonly storefrontCatalogue: StorefrontCatalogue;
  readonly commands: TranslationOverrideCommands;
  readonly requireAdmin: RequireAdminFactory;
  readonly resolveAdminContext: (req: FastifyRequest) => { adminUserId: string };
  readonly isLanguageEnabled: (language: string) => boolean;
  /** Whether a sales channel exists and is active. */
  readonly isChannelActive: (salesChannelId: string) => Promise<boolean>;
  /** Every sales channel, active or not, as the Scope picker shows it. */
  readonly listScopeChannels: () => Promise<TranslationScopeChannel[]>;
  /**
   * A module's name in a language — its bundle's `module.name`, as the module
   * list gives it — or `null` when it has none (issue #2480).
   */
  readonly moduleName: (moduleId: string, language: TranslationLanguage) => Promise<string | null>;
}

const BASE = '/api/v1/admin/i18n/translations';

export async function registerTranslationEditorRoutes(app: FastifyInstance, deps: TranslationEditorDeps): Promise<void> {
  const read = deps.requireAdmin('translations:read');
  const write = deps.requireAdmin('translations:write');

  /**
   * A channel scope must name an active channel — or, for a read, one that
   * still holds orphaned overrides (a deleted channel's), so they can be
   * opened and deleted.
   */
  async function requireScope(scope: TranslationScope): Promise<void> {
    if (scope === 'instance' || (await deps.isChannelActive(scope))) return;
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

  app.get(
    BASE,
    { preHandler: read },
    async (
      request,
    ): Promise<{
      data: TranslationListPage & { storefrontCatalogue?: { fetchedAt: string | null; reachable: boolean } };
    }> => {
    const query = ListTranslationsQuerySchema.parse(request.query ?? {});
    for (const language of query.languages ?? []) requireEnabled(language);
    if (query.filter?.startsWith('missingIn:')) requireEnabled(query.filter.slice('missingIn:'.length));
    await requireScope(query.scope);
    if (query.surface === 'storefront') {
      // US7 — a stale or absent copy is pulled now; an unreachable storefront
      // leaves the last known catalogue listed, with the notice.
      const { catalogue, reachable } = await deps.storefrontCatalogue.ensureFresh();
      const page = await deps.catalogues.storefront.list(query);
      return {
        data: {
          ...page,
          storefrontCatalogue: { fetchedAt: catalogue?.fetchedAt.toISOString() ?? null, reachable },
        },
      };
    }
    return { data: await deps.catalogues.platform.list(query) };
  },
  );

  app.get(`${BASE}/entry`, { preHandler: read }, async (request): Promise<{ data: TranslationEntry }> => {
    const query = GetTranslationEntryQuerySchema.parse(request.query ?? {});
    await requireScope(query.scope);
    const entry = await deps.catalogues[query.surface].entry(query);
    if (entry === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such translation key.');
    return { data: entry };
  });

  // Issue #2480 — the summary names the modules it lists, in the reader's
  // language: the module list (`GET /api/v1/admin/modules`) needs
  // `platform.modules.read`, which no translation role holds, and a module
  // filter of ids is what a translations-only role was left with. Only the
  // platform surface's namespaces are modules, and only a present module has
  // keys there, so nothing is named that the screen does not list.
  app.get(
    `${BASE}/summary`,
    { preHandler: read },
    async (request): Promise<{ data: { languages: TranslationLanguageSummary[]; moduleNames: Record<string, string> } }> => {
      const [platform, storefront] = await Promise.all([
        deps.catalogues.platform.summaryWithCounts(),
        deps.catalogues.storefront.summaryWithCounts(),
      ]);
      const language = await request.responseLanguage();
      const ids = new Set(platform.flatMap((summary) => Object.keys(summary.completeness.byModule)));
      const named = await Promise.all(
        [...ids].map(async (id): Promise<readonly [string, string | null]> => [id, await deps.moduleName(id, language)]),
      );
      const moduleNames: Record<string, string> = {};
      for (const [id, name] of named) if (name !== null) moduleNames[id] = name;
      return { data: { ...mergeLanguageSummaries([platform, storefront]), moduleNames } };
    },
  );

  // FR-022 — the Scope picker's channels. Served here, under the editor's own
  // read code, because the sales-channel admin list needs a code no translation
  // role holds. Inactive channels are listed too: the picker names the channel
  // of an override it still holds, and offers only the active ones as a scope.
  app.get(
    `${BASE}/channels`,
    { preHandler: read },
    async (): Promise<{ data: TranslationScopeChannel[] }> => ({ data: await deps.listScopeChannels() }),
  );

  // WP-7 — pull the storefront catalogue now. Not a Command (owner ruling):
  // it refreshes a cached copy of what the storefront ships, so it is logged
  // and not audited.
  app.post(`${BASE}/storefront-catalogue/refresh`, { preHandler: write }, async (request) => {
    try {
      const catalogue = await deps.storefrontCatalogue.refresh();
      request.log.info(
        { adminUserId: deps.resolveAdminContext(request).adminUserId, hash: catalogue.hash },
        '[i18n] storefront catalogue refreshed',
      );
      return { data: { hash: catalogue.hash, fetchedAt: catalogue.fetchedAt.toISOString() } };
    } catch (err) {
      if (!(err instanceof StorefrontCatalogueUnavailable)) throw err;
      request.log.warn({ err }, '[i18n] storefront catalogue refresh failed; the stored copy is kept');
      throw new HttpError(
        502,
        i18nErrorCodes.STOREFRONT_CATALOGUE_UNAVAILABLE,
        'The storefront catalogue could not be read; the stored copy is kept.',
      );
    }
  });

  app.put(
    `${BASE}/override`,
    { preHandler: write },
    async (request): Promise<{ data: { row: TranslationRow; warnings: TranslationFinding[] } }> => {
      const body = PutTranslationOverrideBodySchema.parse(request.body ?? {});
      return { data: await deps.commands.set(body, deps.resolveAdminContext(request).adminUserId) };
    },
  );

  app.delete(`${BASE}/override`, { preHandler: write }, async (request, reply: FastifyReply) => {
    const body = DeleteTranslationOverrideBodySchema.parse(request.body ?? {});
    await deps.commands.remove(body);
    return reply.code(204).send();
  });

  app.post(`${BASE}/override/review`, { preHandler: write }, async (request, reply: FastifyReply) => {
    const body = ReviewTranslationOverrideBodySchema.parse(request.body ?? {});
    await deps.commands.review(body, deps.resolveAdminContext(request).adminUserId);
    return reply.code(204).send();
  });

  app.delete(`${BASE}/orphan`, { preHandler: write }, async (request, reply: FastifyReply) => {
    const body = DeleteTranslationOrphanBodySchema.parse(request.body ?? {});
    await deps.commands.deleteOrphan(body);
    return reply.code(204).send();
  });
}
