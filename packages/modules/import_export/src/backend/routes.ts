import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ERROR_CODES,
  createImportProfileRequestSchema,
  delimiterOf,
  filterLandingPageImportQuerySchema,
  importChannelTargetListResponseSchema,
  importProfileListQuerySchema,
  productReviewImportQuerySchema,
  productsImportQuerySchema,
  updateImportProfileRequestSchema,
  seoMetaImportQuerySchema,
  urlRedirectImportQuerySchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { ImportExportService } from './services/import-export-service.js';
import type { ImportProfileService } from './services/import-profile.service.js';
import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';

export interface ImportExportRoutesDeps {
  service: ImportExportService;
  profiles: ImportProfileService;
  requireAdmin: RequireAdminFactory;
  requireAdminAny: RequireAdminAnyFactory;
  /**
   * Spec 202 (FR-085) — whether the caller's admin product visibility is narrowed (restricted or
   * no category), resolved per request; `false` while `product_visibility_rules` is absent.
   */
  productScopeNarrowed(request: FastifyRequest): Promise<boolean>;
}

/** An entity slug: lower-case words joined by `_` or `-` (`url-redirects`, spec 213). */
const FILENAME_RE = /^[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*$/;
/** A plain string: an id that is not a UUID names no profile and gets the unknown id's `404` (issue #781). */
const profileParams = z.object({ id: z.string() });
/** The largest CSV an import accepts (`import-profiles-and-csv.md` §2: 10 MiB). */
const IMPORT_BODY_LIMIT = 10 * 1024 * 1024;
/**
 * Spec 213 — the largest URL redirects file: up to 100 000 rows (`contracts/csv-format.md`) of
 * about 200 bytes each. The server default (1 MiB) holds some 15 000 rows.
 */
const URL_REDIRECTS_BODY_LIMIT = 20 * 1024 * 1024;
/** Spec 215 — the largest product reviews file: 20 000 rows of about 500 bytes each. */
const PRODUCT_REVIEWS_BODY_LIMIT = 10 * 1024 * 1024;
/** Spec 218 — the largest filter landing pages file: up to 50 000 rows of about 400 bytes each. */
const FILTER_LANDING_PAGES_BODY_LIMIT = 20 * 1024 * 1024;
/** The entities whose report is worded by their owner, in the request's language. */
const WORDED_REPORTS: ReadonlySet<string> = new Set(['url-redirects', 'product-reviews', 'filter-landing-pages']);
/** A profile body: at most 100 entries x 16 targets of short strings fit well under this. */
const PROFILE_BODY_LIMIT = 256 * 1024;

type EntityRequest = FastifyRequest<{ Params: { entity: string } }>;

/**
 * The raw `text/csv` body of `POST /admin/import/:entity`, as bytes (spec 216, FR-027, FR-045): the
 * route decodes it with a fatal UTF-8 decoder, so a file re-saved in a Windows code page is refused
 * instead of imported as mojibake. Registered in this module's encapsulated context only (`ctx.routes`).
 * `hasContentTypeParser` also answers for a parser inherited from a parent context — possibly a
 * string one, which would decode lossily before the route — so an inherited `text/csv` parser is
 * removed here first, never kept.
 */
export function registerCsvBodyParser(app: FastifyInstance): void {
  if (app.hasContentTypeParser('text/csv')) app.removeContentTypeParser('text/csv');
  app.addContentTypeParser('text/csv', { parseAs: 'buffer' }, (_req, body, done) => {
    done(null, body);
  });
}

const UTF8 = new TextDecoder('utf-8', { fatal: true });
const LOSSY_UTF8 = new TextDecoder('utf-8');

/**
 * The 1-based CSV record a character offset sits in — the row a spreadsheet shows, the header being
 * row 1 — by the quoting rule of `parseCsv` (`@endora-commerce/contracts`) and the separator
 * `delimiterOf` reads from the header row, as the import does (#3006): a line break inside a quoted
 * cell does not end the record. Quotes, separators and line breaks are ASCII, so the lossily decoded
 * text holds them where the bytes do.
 */
function recordAt(text: string, offset: number): number {
  const delimiter = delimiterOf(text);
  let record = 1;
  let inQuotes = false;
  let fieldStart = true;
  for (let i = 0; i < offset; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else inQuotes = false;
      }
      continue;
    }
    if (c === '"' && fieldStart) inQuotes = true;
    else if (c === '\n') record++;
    fieldStart = c === delimiter || c === '\n' || (c === '\r' && fieldStart) || (i === 0 && c === '\uFEFF');
  }
  return record;
}

/**
 * The body as text, or `400 VALIDATION_FAILED` (FR-027, FR-045):
 *
 * - bytes (`text/csv`, which the admin sends the file as) must pass a strict UTF-8 decode, or the
 *   refusal names the first CSV record holding a byte that does not; a leading byte order mark is
 *   dropped by the decoder. U+FFFD is a valid character and passes: earlier Windows-1250 imports left
 *   it in stored data, which an export carries back (review of #2987).
 * - a string — an API caller's JSON string, or a parser of a parent context — is taken as it is, as
 *   before this feature.
 * - anything else (a JSON object, array or number) is not a CSV file.
 */
function decodeCsvBody(body: unknown): string {
  if (typeof body === 'string') return body;
  if (body === undefined || body === null) return '';
  if (!(body instanceof Uint8Array)) {
    const detail = { path: 'body', issue: 'expected the CSV file itself as a text/csv body' };
    throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The import body must be the CSV file itself, sent as text/csv.', [detail]);
  }
  try {
    return UTF8.decode(body);
  } catch {
    const lossy = LOSSY_UTF8.decode(body);
    throw notUtf8(recordAt(lossy, lossy.indexOf('\uFFFD')));
  }
}

function notUtf8(row: number): HttpError {
  // Coordinator ruling (2026-12-23): the sentence says what to do — a spreadsheet's plain "CSV" is a
  // Windows code page on a Polish Windows — and the issue carries `code` and `row` (the CSV record),
  // so the import screen words it in the operator's language (`error.notUtf8`).
  const detail = { path: 'body', issue: `row ${row}: not valid UTF-8`, code: 'not_utf8', row };
  return new HttpError(
    400,
    ERROR_CODES.VALIDATION_FAILED,
    `The file is not UTF-8: row ${row} holds a character that is not valid UTF-8. Save the file as "CSV UTF-8" and upload it again.`,
    [detail],
  );
}

export async function registerImportExportRoutes(
  app: FastifyInstance,
  deps: ImportExportRoutesDeps,
): Promise<void> {
  const { service, profiles, requireAdmin, requireAdminAny } = deps;
  /** Spec 202 (FR-085) — a whole-catalogue product-keyed file (products, stock) is not for a narrowed administrator. */
  const refuseNarrowed = async (entity: string, request: FastifyRequest): Promise<void> => {
    if (service.refusedToNarrowedProductScopes(entity) && (await deps.productScopeNarrowed(request))) {
      throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'Your role does not see every product, so it cannot export or import this data.');
    }
  };

  /**
   * Holding one of the codes an entity of the centre is gated by — the owning
   * modules' own read and write codes for the same rows — is what it takes to
   * reach the centre at all. Which entities a caller may then use is decided
   * per entity, by the code that adapter declares.
   *
   * Written as literals rather than derived from the adapters so the permission
   * inventory reads them; `routes.test.ts` holds this list equal to the union
   * of the adapters' codes.
   */
  const anyImportExportCode = requireAdminAny([
    'catalog:read',
    'catalog:write',
    'customers:read',
    'filter_landing_pages:read',
    'filter_landing_pages:write',
    'inventory:read',
    'inventory:write',
    'orders:read',
    'product_reviews:import',
    'product_reviews:read',
    'url_redirects:read',
    'url_redirects:write',
  ]);

  /**
   * Whether the caller holds `code`, answered by the very guard the export and
   * import routes are gated with — so the list a caller is offered and the
   * routes they may call cannot disagree. Only the guard's "missing
   * permission" refusal means no; anything else (no session, an account with
   * no role, a permission store that is off) propagates as the routes would
   * answer it.
   */
  const holds = async (request: FastifyRequest, reply: FastifyReply, code: string) => {
    try {
      await requireAdmin(code)(request, reply);
      return true;
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 403 && err.code === ERROR_CODES.FORBIDDEN) {
        return false;
      }
      throw err;
    }
  };

  /**
   * The per-entity gate, installed after {@link anyImportExportCode} on the
   * export and import routes. Both run as the route's `preHandler` chain, which
   * the platform moves ahead of validation, so the caller's authority is
   * decided before anything about the request is answered. An entity this
   * deployment does not offer has no code of its own: the any-of gate before it
   * has already settled that the caller may use the centre, and the handler
   * answers the 400 or 404 it always has.
   */
  const entityGate =
    (permissionFor: (entity: string) => string | undefined, entity?: string) =>
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const permission = permissionFor(entity ?? (request as EntityRequest).params.entity);
      if (permission !== undefined) await requireAdmin(permission)(request, reply);
    };

  /**
   * The entities this deployment can offer, D-74.
   *
   * The admin renders from this instead of the literal five-slug array it used
   * to carry, so switching `orders` off removes the Orders export from the
   * screen rather than leaving a button that 404s. `SUPPORTED_EXPORT_ENTITIES`
   * and `SUPPORTED_IMPORT_ENTITIES` were the static half of this answer and had
   * no reader at all; they are gone rather than left as a second source of
   * truth beside this one.
   */
  app.get(
    '/api/v1/admin/import-export/entities',
    { preHandler: anyImportExportCode },
    async (request, reply) => ({
      data: { entities: await service.listEntities((code) => holds(request, reply, code)) },
    }),
  );

  app.get<{ Params: { entity: string } }>(
    '/api/v1/admin/export/:entity.csv',
    {
      preHandler: [
        anyImportExportCode,
        entityGate((entity) => service.exportPermissionFor(entity)),
      ],
      config: { streamingResponse: true },
    },
    async (request, reply) => {
      const { entity } = request.params;
      if (!FILENAME_RE.test(entity)) {
        reply.status(400);
        return { error: { code: 'VALIDATION_FAILED', message: 'invalid entity slug' } };
      }
      await refuseNarrowed(entity, request);
      // The query string is the entity's to read: URL redirects take the rule list's filters.
      const file = await service.exportFile(entity, (request.query ?? {}) as Record<string, unknown>);
      // Spec 213 (review 11) — how many rows were left out because the caller may not see what
      // they point at; never which ones.
      if (file.omittedNotVisible !== null) reply.header('X-Export-Omitted-Not-Visible', String(file.omittedNotVisible));
      const body = file.csv;
      reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="${entity}-${new Date().toISOString().slice(0, 10)}.csv"`,
        );
      return body;
    },
  );

  const importCsv = async (entity: string, request: FastifyRequest, reply: FastifyReply) => {
    if (!FILENAME_RE.test(entity)) {
      reply.status(400);
      return { error: { code: 'VALIDATION_FAILED', message: 'invalid entity slug' } };
    }
    await refuseNarrowed(entity, request);
    const body = decodeCsvBody(request.body);
    // Feature 174 (FR-048) — `profileId` / `dryRun` for products; spec 213 — `dryRun`,
    // `flattenChains` and `fileName` for URL redirects; spec 215, spec 218 and spec 216 — `dryRun` and
    // `fileName` for product reviews, filter landing pages and the SEO metadata sheet; other entities
    // take none.
    const query: {
      profileId?: string | undefined;
      dryRun?: 'true' | 'false' | undefined;
      flattenChains?: 'true' | 'false' | undefined;
      fileName?: string | undefined;
    } =
      entity === 'products'
        ? productsImportQuerySchema.parse(request.query ?? {})
        : entity === 'url-redirects'
          ? urlRedirectImportQuerySchema.parse(request.query ?? {})
          : entity === 'product-reviews'
            ? productReviewImportQuerySchema.parse(request.query ?? {})
            : entity === 'filter-landing-pages'
              ? filterLandingPageImportQuerySchema.parse(request.query ?? {})
              : entity === 'seo-meta'
                ? seoMetaImportQuerySchema.parse(request.query ?? {})
                : {};
    const report = await service.importFromCsv(entity, body, {
      profileId: query.profileId,
      dryRun: query.dryRun === 'true',
      flattenChains: query.flattenChains === 'true',
      fileName: query.fileName,
      // Spec 213 (T081a), specs 215 and 218 — a report its owner words is in the language this response is
      // answered in, the one the error envelope resolves (feature 155).
      ...(WORDED_REPORTS.has(entity) ? { language: await request.responseLanguage() } : {}),
      loadProfile: (id) => profiles.snapshot(id),
    });
    return { data: report };
  };

  // Receive the raw CSV body — operators can `curl --data-binary @file.csv`
  // and the admin SPA can read the file as text and POST it directly.
  //
  // Feature 174 — the products file's cap is explicit, 10 MiB
  // (`import-profiles-and-csv.md` §2), with rows, columns and cell lengths bounded by the
  // products adapter. It is that route's alone: a static route, which Fastify prefers to the
  // parametric one, so every other entity keeps the server's default limit (C2/C3 code review).
  app.post<{ Body: string }>(
    '/api/v1/admin/import/products',
    {
      preHandler: [anyImportExportCode, entityGate((entity) => service.importPermissionFor(entity), 'products')],
      bodyLimit: IMPORT_BODY_LIMIT,
    },
    async (request, reply) => importCsv('products', request, reply),
  );

  // Spec 213 — the URL redirects file has its own cap, on the same static-route footing.
  app.post<{ Body: string }>(
    '/api/v1/admin/import/url-redirects',
    {
      preHandler: [anyImportExportCode, entityGate((entity) => service.importPermissionFor(entity), 'url-redirects')],
      bodyLimit: URL_REDIRECTS_BODY_LIMIT,
    },
    async (request, reply) => importCsv('url-redirects', request, reply),
  );

  // Spec 215 — so has the product reviews file.
  app.post<{ Body: string }>(
    '/api/v1/admin/import/product-reviews',
    {
      preHandler: [anyImportExportCode, entityGate((entity) => service.importPermissionFor(entity), 'product-reviews')],
      bodyLimit: PRODUCT_REVIEWS_BODY_LIMIT,
    },
    async (request, reply) => importCsv('product-reviews', request, reply),
  );

  // Spec 218 — so has the filter landing pages file.
  app.post<{ Body: string }>(
    '/api/v1/admin/import/filter-landing-pages',
    {
      preHandler: [anyImportExportCode, entityGate((entity) => service.importPermissionFor(entity), 'filter-landing-pages')],
      bodyLimit: FILTER_LANDING_PAGES_BODY_LIMIT,
    },
    async (request, reply) => importCsv('filter-landing-pages', request, reply),
  );

  // Spec 216 — the SEO metadata sheet takes the products file's cap.
  app.post<{ Body: string }>(
    '/api/v1/admin/import/seo-meta',
    {
      preHandler: [anyImportExportCode, entityGate((entity) => service.importPermissionFor(entity), 'seo-meta')],
      bodyLimit: IMPORT_BODY_LIMIT,
    },
    async (request, reply) => importCsv('seo-meta', request, reply),
  );

  app.post<{ Params: { entity: string }; Body: string }>(
    '/api/v1/admin/import/:entity',
    {
      preHandler: [
        anyImportExportCode,
        entityGate((entity) => service.importPermissionFor(entity)),
      ],
    },
    async (request, reply) => importCsv(request.params.entity, request, reply),
  );

  /**
   * Feature 174 (`contracts/import-profiles-and-csv.md` §1; FR-048) — import profiles. Every
   * route, reads included, is `catalog:write`: a profile decides where an import writes, so it is
   * part of the write (no new permission code). The any-of gate first, like every route of the
   * centre, then the literal code so the permission inventory reads it.
   */
  const profilesBase = '/api/v1/admin/import-export/profiles';

  /**
   * Owner decision 2026-11-03 — the targets the profile editor offers, served here so that the
   * code that lets an operator edit a profile is also enough to pick its targets (no
   * `sales_channels:read`). Id, code, name (issue #718) and languages only; the delivery-methods precedent
   * (`GET /api/v1/admin/delivery-methods/sales-channels`).
   */
  app.get('/api/v1/admin/import-export/channel-targets', { preHandler: [anyImportExportCode, requireAdmin('catalog:write')] }, async () => {
    const data = await profiles.listChannelTargets();
    return importChannelTargetListResponseSchema.parse({ data });
  });

  app.get(profilesBase, { preHandler: [anyImportExportCode, requireAdmin('catalog:write')] }, async (request) => {
    const query = importProfileListQuerySchema.parse(request.query ?? {});
    return { data: await profiles.list(query) };
  });

  app.get(`${profilesBase}/:id`, { preHandler: [anyImportExportCode, requireAdmin('catalog:write')] }, async (request) => {
    const { id } = profileParams.parse(request.params);
    return { data: await profiles.get(id) };
  });

  app.post(profilesBase, { preHandler: [anyImportExportCode, requireAdmin('catalog:write')], bodyLimit: PROFILE_BODY_LIMIT }, async (request, reply) => {
    const body = createImportProfileRequestSchema.parse(request.body ?? {});
    const data = await profiles.create(body);
    reply.status(201);
    return { data };
  });

  app.patch(`${profilesBase}/:id`, { preHandler: [anyImportExportCode, requireAdmin('catalog:write')], bodyLimit: PROFILE_BODY_LIMIT }, async (request) => {
    const { id } = profileParams.parse(request.params);
    const body = updateImportProfileRequestSchema.parse(request.body ?? {});
    return { data: await profiles.update(id, body) };
  });

  app.delete(`${profilesBase}/:id`, { preHandler: [anyImportExportCode, requireAdmin('catalog:write')] }, async (request, reply) => {
    const { id } = profileParams.parse(request.params);
    await profiles.delete(id);
    reply.status(204);
    return null;
  });
}
