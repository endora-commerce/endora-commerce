import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  SITEMAP_REQUEST_HOST_HEADER,
  adminCrawlerFilePreviewQuerySchema,
  scopeFromRequest,
  scopeRequestSchema,
  seoEntityTypeSchema,
  seoMetaScopeQuerySchema,
  upsertSeoMetaOverrideRequestSchema,
  isUuidShape,
  sitemapPagesQuerySchema,
  storefrontSeoMetaEntityTypeSchema,
  storefrontSeoMetaQuerySchema,
  channelLanguageNamed,
  requestScopeLanguage,
  type StorefrontPageDirectivesResponse,
  type StorefrontListingRobotsPolicy,
} from '@endora-commerce/contracts';
import type { PageDirectiveResolver } from './services/page-directive-resolver.service.js';
import { HttpError } from '@endora-commerce/platform/http';
import { canonicalCellOf, type MetaTagResolverService } from './services/meta-tag-resolver.service.js';
import { SitemapNotAdvertisedError, type SitemapDocument, type SitemapIndexAnswer, type SitemapServeService } from './services/sitemap-serve.service.js';
import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import type { SeoMetaImportService } from './services/seo-meta-import.service.js';
import { z } from 'zod';
import {
  DEFAULT_ROBOTS_SETTING_CODE,
  FILTERED_LISTINGS_SETTING_CODE,
  UnknownFilteredListingsTokenError,
  UnknownRobotsTokenError,
  filteredListingPolicyForToken,
  robotsPolicyForToken,
} from './services/robots-policy.js';
import {
  StoredCrawlerTextTooLargeError,
  resolveCrawlerFiles,
  type CrawlerFilesSettingsPort,
} from './services/crawler-files.service.js';
import {
  UnknownSalesChannelError,
  type CrawlerFilePreviewService,
} from './services/crawler-file-preview.service.js';

/** The reads this module's routes make of the settings store. */
export interface SeoRouteSettingsPort extends CrawlerFilesSettingsPort {
  get<T>(code: string, salesChannelId: string, schema: z.ZodType<T>): Promise<T>;
}

export interface SeoRoutesDeps {
  metaResolver: MetaTagResolverService;
  sitemap: SitemapServeService;
  crawlerFilePreview: Pick<CrawlerFilePreviewService, 'preview'>;
  metaImports: Pick<SeoMetaImportService, 'listImports' | 'revertImport'>;
  requireAdmin: RequireAdminFactory;
  requireAdminAny: RequireAdminAnyFactory;
  settings: SeoRouteSettingsPort;
  /** `specs/220-page-robots-canonical/` — the storefront read of a page's directives. */
  pageDirectives: Pick<PageDirectiveResolver, 'storefront' | 'servedIn'>;
}

export async function registerSeoRoutes(
  app: FastifyInstance,
  deps: SeoRoutesDeps,
): Promise<void> {
  const { metaResolver, sitemap, crawlerFilePreview, metaImports, requireAdmin, requireAdminAny, settings, pageDirectives } = deps;

  /**
   * The channel's rule for filtered listings (`specs/218-filter-landing-pages/contracts/seo-listing-robots.md`
   * §2). A stored value outside the choices is logged and answered as "never", so that it does not
   * cost the channel its default robots.
   */
  const listingsPolicy = async (
    request: FastifyRequest,
    channel: { id: string; code: string },
  ): Promise<StorefrontListingRobotsPolicy> => {
    const stored = await settings.get(FILTERED_LISTINGS_SETTING_CODE, channel.id, z.unknown());
    try {
      return filteredListingPolicyForToken(stored);
    } catch (error) {
      if (!(error instanceof UnknownFilteredListingsTokenError)) throw error;
      request.log.error(
        { settingCode: FILTERED_LISTINGS_SETTING_CODE, salesChannelCode: channel.code, storedValue: stored },
        'seo: the stored filtered-listings value is not one of the declared choices',
      );
      return { noindexFromFilterCount: null };
    }
  };

  // -- Public: a sales channel's default robots policy ----------------------
  //
  // `specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §1. The
  // storefront's middleware asks this on behalf of every response it serves
  // and is itself the cache, which is why no intermediary may keep the answer.
  //
  // The channel is the request's resolved one — its `X-Sales-Channel`, else
  // the system default — so there is no "no channel" answer and no value is
  // ever computed across channels (Principle XII). The settings store resolves
  // the channel's own value, else the all-channels value, else the declared
  // default.
  //
  // There is no presence check here. The registration seam answers `503`
  // `MODULE_DISABLED` for every route of an absent module, and the storefront
  // reads that as "this feature does not exist".
  //
  // A stored value that cannot be read — not a string, or not one of the four
  // choices — is a `500` and never a permissive `200`: the storefront keeps
  // what it knew instead of withdrawing a `noindex` nobody withdrew.
  // Feature 154 — reachable whatever the sales-channel access rule decides:
  // the crawler policy of a closed store is still served.
  app.get('/api/v1/storefront/seo/robots-policy', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const channel = getResolvedChannel(request);
    reply.header('Cache-Control', 'no-store');
    const stored = await settings.get(DEFAULT_ROBOTS_SETTING_CODE, channel.id, z.string());
    try {
      const policy = robotsPolicyForToken(stored);
      return { data: { ...policy, listings: await listingsPolicy(request, channel) } };
    } catch (error) {
      if (error instanceof UnknownRobotsTokenError) {
        // The value is a directive spelling, not a secret; it is what an
        // operator needs to find the row.
        request.log.error(
          {
            settingCode: DEFAULT_ROBOTS_SETTING_CODE,
            salesChannelCode: channel.code,
            storedValue: stored,
          },
          'seo: the stored default robots value is not one of the declared choices',
        );
      }
      throw error;
    }
  });

  // -- Public: what a sales channel's crawler files are built from -----------
  //
  // `specs/144-seo-search-engine-robots/contracts/crawler-policy.md` §2. The
  // storefront asks this when it serves `robots.txt` or `llms.txt`, and is
  // itself the cache.
  //
  // The channel is resolved exactly as above, and every value in the answer is
  // that channel's: one channel's instructions are never in another channel's
  // answer, and there is no answer computed across channels (Principle XII).
  //
  // The operator's text is in the body as a JSON string, as it was stored. It
  // is never a header, never a status line and never this response's content
  // type — which is the platform's, for JSON.
  //
  // No presence check, for the reason given above: `MODULE_DISABLED` is what
  // tells the storefront to serve its own rules alone.
  //
  // Stored `robots.txt` instructions this module cannot stand behind are a
  // `500` and never an empty text at `200`. An unreadable default robots or
  // `llms.txt` content is named in the answer instead, so that it costs the
  // channel its `llms.txt` and not its `robots.txt` — see
  // `services/crawler-files.service.ts`.
  //
  // **Open on a store closed to anonymous visitors** (`specs/154-sales-channel-access/`,
  // research R-4): `robots.txt` and `llms.txt` are served on every store. On a
  // closed one there is nothing public to crawl, and the answer says so in
  // `anonymousAccess` — the storefront then serves a `robots.txt` that
  // disallows everything and an `llms.txt` that lists nothing.
  app.get('/api/v1/storefront/seo/crawler-files', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const channel = getResolvedChannel(request);
    reply.header('Cache-Control', 'no-store');
    try {
      const files = await resolveCrawlerFiles(settings, {
        id: channel.id,
        anonymousAccess: channel.anonymousAccess,
        sitemapUrl: await sitemap.advertisedUrl(channel.id),
      });
      if (files.unreadable !== undefined) {
        // Answered, with what could not be read named in it — `robots.txt`
        // needs none of it. Names of members only; never a stored value.
        request.log.error(
          { salesChannelCode: channel.code, unreadable: files.unreadable },
          'seo: a stored crawler-file setting cannot be read; llms.txt is not served for the channel',
        );
      }
      return { data: files };
    } catch (error) {
      if (error instanceof StoredCrawlerTextTooLargeError) {
        // The message names the setting and what is wrong with it, and carries
        // none of the text.
        request.log.error(
          { salesChannelCode: channel.code, reason: error.message },
          'seo: a stored crawler-file setting cannot be served',
        );
      }
      throw error;
    }
  });

  // -- Public: a category's or CMS page's SEO overrides ----------------------
  //
  // Issue #2688. The storefront builds a category's or CMS page's head from
  // its own data and lays these over it, field by field: a non-null field is
  // the override in force at the language — the value the admin meta editor
  // shows as resolved there — and `null` keeps the page's own. The language is
  // the one the page is served in: `?language=` when the storefront names it
  // (a CMS page, whose served language the backend chose), else the request's
  // `Accept-Language` matched against the channel's languages, as `catalog`
  // picks a category's name. Overrides of these two are not channel-scoped.
  //
  // The storefront caches the answer under `SEO_META_STOREFRONT_CACHE_TAGS`,
  // which `seo` drops when the overrides change (`SEO_META_CHANGED_EVENT`).
  // No presence check: while `seo` is off the registration seam answers `503`
  // `MODULE_DISABLED`, and the storefront renders the page as it derives it.
  // The sales channel's access rule applies as to the page itself.
  app.get<{ Params: { entityType: string; entityId: string } }>(
    '/api/v1/storefront/seo/meta/:entityType/:entityId',
    async (request) => {
      const entityType = storefrontSeoMetaEntityTypeSchema.safeParse(request.params.entityType);
      if (!entityType.success) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'SEO target not found.');
      assertEntityId(request.params.entityId);
      const query = storefrontSeoMetaQuerySchema.parse(request.query ?? {});
      // PR #2710 review — the request's resolved channel decides both what is described (a page
      // that channel serves, Constitution XII) and at which language (one it serves).
      const data = await metaResolver.storefrontOverrides({
        entityType: entityType.data,
        entityId: request.params.entityId,
        channel: getResolvedChannel(request),
        language: query.language,
        acceptLanguage: request.headers['accept-language'],
      });
      return { data };
    },
  );

  // -- Public: a page's robots directive and canonical override --------------
  //
  // `specs/220-page-robots-canonical/contracts/directives-api.md` §4. The request's resolved
  // channel decides which page is described — one an anonymous visitor reaches there, by the same
  // reachability a canonical target is judged by — and which targets may be named (Principle XII):
  // a target that channel does not serve is not active, so it is never in the answer. Language as
  // the meta read: the one named, else `Accept-Language`, matched against the channel's.
  //
  // `404` for an unknown entity type or id, a language the channel does not serve, a page it does
  // not serve, or a page whose owner module is absent (`cms` asked before its port). No presence
  // check of `seo` itself: while it is off the registration seam answers `503` `MODULE_DISABLED`.
  // The sales channel's access rule applies as to the page itself, as on the meta read above: a
  // closed store's pages, and the addresses their canonical overrides name, are not public. The
  // storefront keeps the answer under `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS`, which `seo` drops on
  // `SEO_PAGE_DIRECTIVES_CHANGED_EVENT`.
  app.get<{ Params: { entityType: string; entityId: string } }>(
    '/api/v1/storefront/seo/directives/:entityType/:entityId',
    async (request): Promise<StorefrontPageDirectivesResponse> => {
      const entityType = seoEntityTypeSchema.safeParse(request.params.entityType);
      if (!entityType.success) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'SEO target not found.');
      assertEntityId(request.params.entityId);
      const query = storefrontSeoMetaQuerySchema.parse(request.query ?? {});
      const channel = getResolvedChannel(request);
      const language =
        query.language !== undefined
          ? channelLanguageNamed(channel, query.language)
          : requestScopeLanguage(channel, request.headers['accept-language']);
      if (language === undefined) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, `Language ${query.language} is not served on this channel.`);
      }
      const page = { entityType: entityType.data, entityId: request.params.entityId.toLowerCase() };
      if (!(await pageDirectives.servedIn(page, channel, language))) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'SEO target not found.');
      }
      const answer = await pageDirectives.storefront(page, channel, language);
      return {
        data: {
          entityType: page.entityType,
          entityId: page.entityId,
          language,
          defaultLanguage: answer.defaultLanguage,
          robots: answer.robots,
          canonicalPath: answer.canonicalPath,
          excludedLanguages: [...answer.excludedLanguages],
        },
      };
    },
  );

  // -- Admin: the preview of a sales channel's crawler file ------------------
  //
  // `specs/144-seo-search-engine-robots/contracts/admin-surfaces.md` §3. The
  // Settings screen shows, beside the operator's text, the file the channel's
  // storefront will serve. The rules the storefront generates are the
  // storefront's (FR-041), so the service asks that storefront for them and
  // this route hands back both parts; it stores nothing and caches nothing.
  //
  // **The permission is `settings:read`**, the code that lets somebody see the
  // setting the preview sits beside (FR-045). It shows a public file and the
  // saved text that reader can already see, and it writes nothing — so there
  // is no Command and no audit entry.
  //
  // **The caller says which file and which channel, and nothing else.** The
  // query schema is strict: no address, path or header of the caller's reaches
  // the request the service makes, and a member it does not declare is a `400`.
  // The guard runs before that validation, so an unauthenticated caller learns
  // nothing about what the route accepts.
  //
  // No presence check, for the reason given on the storefront routes above:
  // while `seo` is off the registration seam answers `503` `MODULE_DISABLED`.
  app.get(
    '/api/v1/admin/seo/crawler-files/preview',
    {
      preHandler: requireAdmin('settings:read'),
      schema: { querystring: adminCrawlerFilePreviewQuerySchema },
    },
    async (request, reply) => {
      const { file, salesChannelCode } = adminCrawlerFilePreviewQuerySchema.parse(request.query);
      reply.header('Cache-Control', 'no-store');
      try {
        const { preview, reason } = await crawlerFilePreview.preview(file, salesChannelCode);
        if (preview.state !== 'ok') {
          // Why, for whoever operates the instance. The response carries the
          // state alone: it says whether a preview can be shown, not what is
          // listening at an address.
          //
          // `address-unknown` is `debug`: it is the resting state of a fresh
          // instance, where nobody has configured an address yet, and an
          // `info` line on every visit to the Settings screen would be noise.
          // So is `not-served`: it is what a channel kept out of search
          // answers for its `llms.txt`, by design.
          const details = {
            salesChannelCode: preview.salesChannelCode,
            file,
            state: preview.state,
            reason,
          };
          const message = 'seo: the crawler-file preview could not show the storefront’s part';
          if (preview.state === 'address-unknown' || preview.state === 'not-served') {
            request.log.debug(details, message);
          } else {
            request.log.info(details, message);
          }
        }
        return { data: preview };
      } catch (error) {
        if (error instanceof UnknownSalesChannelError) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sales channel not found.');
        }
        if (
          error instanceof UnknownRobotsTokenError ||
          error instanceof StoredCrawlerTextTooLargeError
        ) {
          request.log.error(
            { salesChannelCode: salesChannelCode ?? null, reason: error.message },
            'seo: a stored crawler-file setting cannot be previewed',
          );
        }
        throw error;
      }
    },
  );

  // -- Public: the sales channel's sitemap -----------------------------------
  //
  // `specs/217-sitemap-index/contracts/storefront-sitemap-api.md` §1 – §3. The
  // storefront builds `/sitemap.xml` from the first answer and streams the
  // files of the other two; nothing is generated here where a queue exists.
  // Open on a closed store, like the crawler files: the answer is that the
  // channel advertises no sitemap.
  app.get('/api/v1/storefront/seo/sitemap', { config: { salesChannelAccess: 'open' } }, async (request, reply) => {
    const { path } = sitemapPagesQuerySchema.parse(request.query ?? {});
    const header = request.headers[SITEMAP_REQUEST_HOST_HEADER];
    reply.header('Cache-Control', 'no-store');
    const requestHost = Array.isArray(header) ? header.join(',') : header;
    return { data: await sitemap.manifest(getResolvedChannel(request).id, { paths: path, requestHost }) };
  });

  app.get<{ Params: { name: string } }>(
    '/api/v1/storefront/seo/sitemap/files/:name',
    { config: { streamingResponse: true, salesChannelAccess: 'open' } },
    async (request, reply) => sendSitemapDocument(request, reply, await sitemap.file(getResolvedChannel(request).id, request.params.name)),
  );

  app.get('/api/v1/storefront/seo/sitemap/pages', { config: { streamingResponse: true, salesChannelAccess: 'open' } }, async (request, reply) => {
    const { path } = sitemapPagesQuerySchema.parse(request.query ?? {});
    return sendSitemapDocument(request, reply, await sitemap.pages(getResolvedChannel(request).id, path));
  });

  /**
   * The channel's sitemap index, for a storefront that proxies this address as its `/sitemap.xml`.
   *
   * @deprecated since 0.117.0 — it answers an index, not a flat sitemap (ruling OQ-2). A storefront
   * builds its own index from `GET /api/v1/storefront/seo/sitemap`, which also names its fixed pages.
   */
  app.get('/api/v1/catalog/sitemap.xml', { config: { streamingResponse: true, salesChannelAccess: 'open' } }, async (request, reply) => {
    const index = await sitemap.index(getResolvedChannel(request).id);
    if (index.state === 'pending') {
      reply.header('Retry-After', '120').header('Cache-Control', 'no-store');
      throw new HttpError(503, ERROR_CODES.SITEMAP_NOT_BUILT, 'The sitemap is being built; try again later.');
    }
    if (index.state === 'none') throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This sales channel has no sitemap.');
    return reply.type(SITEMAP_CONTENT_TYPE).header('Cache-Control', 'public, max-age=300').send(index.payload);
  });

  // -- Admin: the channels' sitemaps -----------------------------------------

  app.get('/api/v1/admin/seo/sitemap', { preHandler: requireAdmin('catalog:write') }, async () => ({
    data: await sitemap.listStatuses(),
  }));

  app.get<{ Params: { channelCode: string } }>(
    '/api/v1/admin/seo/sitemap/:channelCode/status',
    { preHandler: requireAdmin('catalog:write') },
    async (request) => ({ data: await sitemap.status(request.params.channelCode).catch(rethrowUnknownChannelAsNotFound) }),
  );

  // `202`: asked for, and built by a worker. `200`: this composition has no
  // queue, and the sitemap is what the answer says. `409`: the channel lists
  // no sitemap, so nothing is asked for.
  app.post<{ Params: { channelCode: string } }>(
    '/api/v1/admin/seo/sitemap/:channelCode/regenerate',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      const { salesChannelCode, state, generatedAt, urlCount, byteSize } = await sitemap
        .rebuild(request.params.channelCode)
        .catch((error: unknown) => {
          if (error instanceof SitemapNotAdvertisedError) {
            throw new HttpError(409, ERROR_CODES.SITEMAP_NOT_ADVERTISED, 'This sales channel lists no sitemap, so there is nothing to rebuild.', {
              advertised: error.advertised,
            });
          }
          return rethrowUnknownChannelAsNotFound(error);
        });
      reply.status(state === 'queued' || state === 'building' ? 202 : 200);
      return { data: { salesChannelCode, state, generatedAt, urlCount: urlCount ?? 0, byteSize: byteSize ?? 0 } };
    },
  );

  app.get<{ Params: { channelCode: string } }>(
    '/api/v1/admin/seo/sitemap/:channelCode/files',
    { preHandler: requireAdmin('catalog:write') },
    async (request) => ({ data: await sitemap.adminFiles(request.params.channelCode).catch(rethrowUnknownChannelAsNotFound) }),
  );

  // The index, or with `?file=` one stored file. `?download=1` flips
  // Content-Disposition to attachment so the browser saves it; otherwise the
  // response renders inline (the admin UI opens it in a new tab for preview).
  app.get<{ Params: { channelCode: string }; Querystring: { download?: string; file?: string } }>(
    '/api/v1/admin/seo/sitemap/:channelCode/xml',
    { preHandler: requireAdmin('catalog:write'), config: { streamingResponse: true } },
    async (request, reply) => {
      const { channelCode } = request.params;
      const { download, file } = request.query;
      const named = typeof file === 'string' && file !== '' ? file : null;
      const answer: SitemapIndexAnswer = await (named === null ? sitemap.adminIndex(channelCode) : sitemap.adminFile(channelCode, named)).catch(
        rethrowUnknownChannelAsNotFound,
      );
      if (answer.state === 'pending') throw new HttpError(409, ERROR_CODES.SITEMAP_NOT_BUILT, 'The sitemap has not been built yet.');
      if (answer.state === 'none') {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, named === null ? 'This sales channel has no sitemap.' : 'Sitemap file not found.');
      }
      const isDownload = typeof download === 'string' && !['', '0', 'false'].includes(download.toLowerCase());
      const filename = named === null ? `sitemap-${channelCode}.xml` : `${channelCode}-${named}`;
      return reply
        .type(SITEMAP_CONTENT_TYPE)
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', isDownload ? `attachment; filename="${filename}"` : 'inline')
        .send(answer.payload);
    },
  );

  // -- Meta editor ----------------------------------------------------------
  //
  // Feature 163 (`specs/163-product-data-scopes/contracts/seo-media-attachments.md`
  // §1) — a row is addressed by (entity, `channelId?`, `locale?`): the query for
  // GET and DELETE, the body for PUT. Naming neither is the `en-US` language row,
  // as before. `resolved` is the walk at the named scope (channel × language →
  // channel → language → the rule), `sources` says which scope each field came
  // from; `override` is the row at exactly the address.

  // Feature 174 (FR-093, `contracts/seo-ports.md` §4) — a product's metadata at one scope, on
  // `catalog:read`: whoever may read the product may read its SEO. A static route, so Fastify
  // answers it before the parametric one below, for categories and CMS pages. The scope is the editor's (`scoped-values-api.md` §1): neither half = Global,
  // a channel = Channel, both = Channel × language; a language alone, a channel the product is
  // not sold in or a language the channel does not offer is `422`. `scoped` is each field's view
  // at that scope; `resolved` is what the storefront would show there, the derived value filling
  // what no row holds; `directives` (spec 220) is the page directives' views and status there.
  app.get<{ Params: { entityId: string } }>(
    '/api/v1/admin/seo/meta/product/:entityId',
    { preHandler: requireAdmin('catalog:read') },
    async (request) => {
      assertEntityId(request.params.entityId);
      const query = scopeRequestSchema.parse(request.query ?? {});
      const parsed = scopeFromRequest(query);
      if (!parsed.ok) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'A product has no language-only scope; name a sales channel.', {
          field: 'scope',
          reason: parsed.reason,
        });
      }
      const { scope } = parsed;
      const entityId = request.params.entityId;
      const scoped = await metaResolver.readScoped(entityId, scope);
      const { resolved, sources } = await metaResolver.resolveWithSources({
        entityType: 'product',
        entityId,
        channelId: scope.level === 'global' ? null : scope.channelId,
        locale: scope.level === 'channel_language' ? scope.languageCode : null,
      });
      // Spec 220 (`directives-api.md` §3) — the page directives at the scope and their state on the
      // scope's channel(s); an additive member.
      const directives = await metaResolver.readDirectivesScoped(entityId, scope);
      return { data: { scope, scoped, resolved, sources, directives } };
    },
  );

  // Issue #2926 — `catalog:read` opens the SEO screen read-only; saving and removing stay on
  // `catalog:write`. The derived values are the page's own texts, a draft's included, so for a CMS
  // page a reader also needs `cms.read`, the code the page itself is read with.
  const mayReadCmsPage = requireAdminAny(['catalog:write', 'cms.read']);
  const cmsPageReaders: typeof mayReadCmsPage = async (request, reply) => {
    if ((request.params as { entityType: string }).entityType === 'cms_page') await mayReadCmsPage(request, reply);
  };

  app.get<{
    Params: { entityType: string; entityId: string };
  }>(
    '/api/v1/admin/seo/meta/:entityType/:entityId',
    { preHandler: [requireAdminAny(['catalog:read', 'catalog:write']), cmsPageReaders] },
    async (request) => {
      assertEntityId(request.params.entityId);
      const entityType = seoEntityTypeSchema.parse(request.params.entityType);
      const scope = seoMetaScopeQuerySchema.parse(request.query ?? {});
      const target = { entityType, entityId: request.params.entityId, ...scope };
      const { resolved, sources } = await metaResolver.resolveWithSources(target);
      const override = await metaResolver.getOverride(target);
      // Feature 220 (`directives-api.md` §2) — the directives at the row's language and their state
      // on every channel serving the page there; additive members.
      const directives = await metaResolver.directivesFor(target);
      const overrideLanguages = await metaResolver.overrideLanguages(target);
      return {
        data: {
          resolved,
          // Feature 163 (T126): per field, the scope its value comes from.
          sources,
          override: override
            ? {
                title: override.title ?? null,
                description: override.description ?? null,
                ogTitle: override.ogTitle ?? null,
                ogDescription: override.ogDescription ?? null,
                ogImageUrl: override.ogImageUrl ?? null,
                robots: override.robots ?? null,
                canonical: canonicalCellOf(override),
              }
            : null,
          // The languages this page holds an override in, one no sales channel uses included.
          overrideLanguages,
          ...(directives !== null ? { directives } : {}),
        },
      };
    },
  );

  app.put<{
    Params: { entityType: string; entityId: string };
  }>(
    '/api/v1/admin/seo/meta/:entityType/:entityId',
    {
      preHandler: requireAdmin('catalog:write'),
      schema: { body: upsertSeoMetaOverrideRequestSchema },
    },
    async (request) => {
      assertEntityId(request.params.entityId);
      const entityType = seoEntityTypeSchema.parse(request.params.entityType);
      refuseProductWrite(entityType);
      const body = upsertSeoMetaOverrideRequestSchema.parse(request.body);
      const row = await metaResolver.upsertOverride({
        entityType,
        entityId: request.params.entityId,
        ...(body.channelId !== undefined ? { channelId: body.channelId } : {}),
        ...(body.locale !== undefined ? { locale: body.locale } : {}),
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.ogTitle !== undefined ? { ogTitle: body.ogTitle } : {}),
        ...(body.ogDescription !== undefined ? { ogDescription: body.ogDescription } : {}),
        ...(body.ogImageUrl !== undefined ? { ogImageUrl: body.ogImageUrl } : {}),
        // Feature 220 — a canonical cell is checked by the service (`422 SEO_CANONICAL_INVALID`).
        ...(body.robots !== undefined ? { robots: body.robots } : {}),
        ...(body.canonical !== undefined ? { canonical: body.canonical } : {}),
      });
      return {
        data: {
          id: row.id,
          locale: row.locale ?? null,
          channelId: row.salesChannelId ?? null,
          title: row.title ?? null,
          description: row.description ?? null,
          ogTitle: row.ogTitle ?? null,
          ogDescription: row.ogDescription ?? null,
          ogImageUrl: row.ogImageUrl ?? null,
          robots: row.robots ?? null,
          canonical: canonicalCellOf(row),
        },
      };
    },
  );

  app.delete<{
    Params: { entityType: string; entityId: string };
  }>(
    '/api/v1/admin/seo/meta/:entityType/:entityId',
    { preHandler: requireAdmin('catalog:write') },
    async (request, reply) => {
      assertEntityId(request.params.entityId);
      const entityType = seoEntityTypeSchema.parse(request.params.entityType);
      refuseProductWrite(entityType);
      const scope = seoMetaScopeQuerySchema.parse(request.query ?? {});
      await metaResolver.deleteOverride({ entityType, entityId: request.params.entityId, ...scope });
      return reply.status(204).send();
    },
  );

  // -- Admin: the SEO metadata sheet's imports (spec 216, FR-030 – FR-032) ------
  //
  // The code the editor of the same overrides asks for. An undo is final once it restored anything.
  app.get('/api/v1/admin/seo/meta-imports', { preHandler: requireAdmin('catalog:write') }, async () => ({
    data: await metaImports.listImports(),
  }));

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/seo/meta-imports/:id/revert',
    { preHandler: requireAdmin('catalog:write') },
    async (request) => {
      if (!isUuidShape(request.params.id)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This import does not exist.');
      }
      return { data: await metaImports.revertImport(request.params.id) };
    },
  );
}

/**
 * Feature 174 (R21, FR-094) — product metadata is written only through `catalog`'s save, which
 * carries it to `seoProductMetaWritePort` inside its own Command: one audit path for a product. The
 * generic editor keeps writing category and CMS-page rows.
 */
function refuseProductWrite(entityType: string): void {
  if (entityType === 'product') {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Product SEO is saved with the product, in the product editor.', {
      field: 'entityType',
      reason: 'product_seo_saved_with_product',
    });
  }
}

/**
 * Feature 163, checkpoint F (S-5) — `seo_meta_overrides.entity_id` is a `uuid` column,
 * so an id that is not one would reach PostgreSQL as a 500. It names no entity: `404`.
 * Shape only, as PostgreSQL checks it (no version or variant bits).
 */
function assertEntityId(entityId: string): void {
  if (!isUuidShape(entityId)) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'SEO target not found.');
  }
}

const SITEMAP_CONTENT_TYPE = 'application/xml; charset=utf-8';

/** A stored or rendered file under its strong `ETag`; a shared cache may keep it and asks every time. */
function sendSitemapDocument(request: FastifyRequest, reply: FastifyReply, document: SitemapDocument | null): FastifyReply {
  if (document === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sitemap file not found.');
  const etag = `"${document.hash}"`;
  reply.header('ETag', etag).header('Cache-Control', 'public, no-cache');
  if (document.lastModified !== null) reply.header('Last-Modified', document.lastModified.toUTCString());
  const known = (request.headers['if-none-match'] ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
  if (known.includes(etag) || known.includes('*')) return reply.status(304).send();
  return reply.type(SITEMAP_CONTENT_TYPE).send(document.payload);
}

/**
 * Issue #793 — the sitemap of a channel code no sales channel has is not a
 * failure of the sitemap: it names nothing, so `404`, as the crawler-file
 * preview answers the same code. Anything else is rethrown as it was.
 */
function rethrowUnknownChannelAsNotFound(error: unknown): never {
  if (error instanceof UnknownSalesChannelError) {
    throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sales channel not found.');
  }
  throw error;
}
