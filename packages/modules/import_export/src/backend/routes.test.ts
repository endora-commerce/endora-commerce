import { describe, expect, it, vi } from 'vitest';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: () => true } };
});

const { ImportExportService } = await import('./services/import-export-service.js');
const { registerImportExportRoutes } = await import('./routes.js');

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<void>;
type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

interface Registered {
  preHandler: Guard | Guard[];
  handler: Handler;
  bodyLimit?: number;
}

/**
 * The routes registered against a recording app, with guards that answer from
 * a fixed set of held codes the way the real ones do: 403 `FORBIDDEN` for a
 * code not held.
 */
async function harness(held: readonly string[]) {
  const routes = new Map<string, Registered>();
  const record =
    (method: string) =>
    (url: string, options: { preHandler: Guard | Guard[]; bodyLimit?: number }, handler: Handler) => {
      routes.set(`${method} ${url}`, {
        preHandler: options.preHandler,
        handler,
        ...(options.bodyLimit !== undefined ? { bodyLimit: options.bodyLimit } : {}),
      });
    };
  const app = {
    get: record('GET'),
    post: record('POST'),
    patch: record('PATCH'),
    delete: record('DELETE'),
  } as unknown as FastifyInstance;
  const anyOf: string[][] = [];
  const forbidden = (message: string) => new HttpError(403, ERROR_CODES.FORBIDDEN, message);
  const service = new ImportExportService({} as ConstructorParameters<typeof ImportExportService>[0]);
  await registerImportExportRoutes(app, {
    service,
    profiles: {} as Parameters<typeof registerImportExportRoutes>[1]['profiles'],
    productScopeNarrowed: async () => false,
    requireAdmin: (code) => async () => {
      if (code !== undefined && !held.includes(code)) throw forbidden(code);
    },
    requireAdminAny: (codes) => {
      anyOf.push([...codes]);
      return async () => {
        if (!codes.some((code) => held.includes(code))) throw forbidden(codes.join(','));
      };
    },
  });

  async function gate(route: string, entity: string): Promise<number> {
    const registered = routes.get(route);
    if (!registered) throw new Error(`no route ${route}`);
    const chain = Array.isArray(registered.preHandler)
      ? registered.preHandler
      : [registered.preHandler];
    const request = { params: { entity } } as unknown as FastifyRequest;
    try {
      for (const guard of chain) await guard(request, {} as FastifyReply);
      return 200;
    } catch (err) {
      if (err instanceof HttpError) return err.statusCode;
      throw err;
    }
  }

  async function listed(): Promise<unknown> {
    const registered = routes.get('GET /api/v1/admin/import-export/entities');
    if (!registered) throw new Error('no listing route');
    return registered.handler({} as FastifyRequest, {} as FastifyReply);
  }

  return { anyOf, gate, listed, service, routes };
}

const EXPORT = 'GET /api/v1/admin/export/:entity.csv';
const IMPORT = 'POST /api/v1/admin/import/:entity';

describe('import_export routes — gates', () => {
  it('requires one of exactly the codes the adapters declare to reach the centre', async () => {
    const h = await harness([]);
    expect(h.anyOf).toHaveLength(1);
    expect([...h.anyOf[0]!].sort()).toEqual(h.service.permissionCodes());
  });

  it('refuses a catalogue-only caller the customers, orders and stock entities', async () => {
    const h = await harness(['catalog:read', 'catalog:write']);
    expect(await h.gate(EXPORT, 'customers')).toBe(403);
    expect(await h.gate(EXPORT, 'orders')).toBe(403);
    expect(await h.gate(EXPORT, 'stock')).toBe(403);
    expect(await h.gate(IMPORT, 'stock')).toBe(403);
    expect(await h.gate(IMPORT, 'orders')).toBe(403);
    expect(await h.gate(EXPORT, 'products')).toBe(200);
    expect(await h.gate(IMPORT, 'categories')).toBe(200);
  });

  it('lets the owning modules’ codes through to their entities', async () => {
    const h = await harness(['customers:read', 'orders:read', 'inventory:read', 'inventory:write']);
    expect(await h.gate(EXPORT, 'customers')).toBe(200);
    expect(await h.gate(EXPORT, 'orders')).toBe(200);
    expect(await h.gate(EXPORT, 'stock')).toBe(200);
    expect(await h.gate(IMPORT, 'stock')).toBe(200);
    expect(await h.gate(EXPORT, 'products')).toBe(403);
    expect(await h.gate(IMPORT, 'products')).toBe(403);
  });

  it('separates the catalogue read code from the write code', async () => {
    const h = await harness(['catalog:read']);
    expect(await h.gate(EXPORT, 'products')).toBe(200);
    expect(await h.gate(IMPORT, 'products')).toBe(403);
  });

  it('leaves an unknown entity to the handler once the caller holds any centre code', async () => {
    expect(await (await harness(['orders:read'])).gate(EXPORT, 'nonexistent')).toBe(200);
    expect(await (await harness(['settings:read'])).gate(EXPORT, 'nonexistent')).toBe(403);
  });

  it('gates the URL redirects file on url_redirects:read to export and url_redirects:write to import (213 T080)', async () => {
    const reader = await harness(['url_redirects:read']);
    expect(await reader.gate(EXPORT, 'url-redirects')).toBe(200);
    expect(await reader.gate(IMPORT, 'url-redirects')).toBe(403);
    expect(await reader.gate('POST /api/v1/admin/import/url-redirects', 'url-redirects')).toBe(403);
    const writer = await harness(['url_redirects:write']);
    expect(await writer.gate(IMPORT, 'url-redirects')).toBe(200);
    expect(await writer.gate('POST /api/v1/admin/import/url-redirects', 'url-redirects')).toBe(200);
    expect(await writer.gate(EXPORT, 'url-redirects')).toBe(403);
    expect(await writer.gate(EXPORT, 'products')).toBe(403);
  });

  it('lists only the entities the caller may use', async () => {
    const h = await harness(['orders:read']);
    const body = (await h.listed()) as { data: { entities: Array<{ name: string }> } };
    expect(body.data.entities.map((entity) => entity.name)).toEqual(['orders']);
  });
});

/**
 * C2/C3 code review (warn 2) — feature 174 raised the import body cap to 10 MiB for the products
 * file. It is the products route's alone: every other entity keeps the server's default limit,
 * as before 174.
 */
describe('import body limit', () => {
  it('is 10 MiB on the products import, 20 MiB on the URL redirects import and the server default on every other entity', async () => {
    const { routes } = await harness(['catalog:write']);
    expect(routes.get('POST /api/v1/admin/import/products')?.bodyLimit).toBe(10 * 1024 * 1024);
    expect(routes.get('POST /api/v1/admin/import/url-redirects')?.bodyLimit).toBe(20 * 1024 * 1024);
    const other = routes.get('POST /api/v1/admin/import/:entity');
    expect(other).toBeDefined();
    expect(other?.bodyLimit).toBeUndefined();
  });
});

/**
 * `specs/213-url-redirects/` T081a — the URL redirects import answers its rows' sentences in the
 * language the error envelope would answer this request in (`request.responseLanguage()`, feature
 * 155's one resolution per request), so the route hands that language on.
 */
describe('url-redirects import language (213 T081a)', () => {
  it('passes the request\'s resolved language to the import', async () => {
    const { routes, service } = await harness(['url_redirects:write']);
    const seen: Array<Record<string, unknown>> = [];
    vi.spyOn(service, 'importFromCsv').mockImplementation(async (_entity, _csv, options) => {
      seen.push({ ...(options ?? {}) });
      return { imported: 0, errors: [] } as Awaited<ReturnType<typeof service.importFromCsv>>;
    });
    const route = routes.get('POST /api/v1/admin/import/url-redirects');
    if (!route) throw new Error('no url-redirects import route');
    const request = { body: 'source\n/a\n', query: { dryRun: 'true' }, params: {}, responseLanguage: async () => 'pl' } as unknown as FastifyRequest;
    await route.handler(request, {} as FastifyReply);
    expect(seen[0]).toMatchObject({ dryRun: true, language: 'pl' });
  });
});

/**
 * Spec 216 (FR-027, FR-045; T011) — every import body must be UTF-8. Fastify used to decode the
 * `text/csv` body as a string before the route, lossily, so a spreadsheet re-saved in a Windows code
 * page imported as mojibake. Over HTTP, through the module's own parser registration: a cp1250 body
 * is `400 VALIDATION_FAILED` naming the first affected CSV record in `details[{ path: 'body', code:
 * 'not_utf8', row }]`, for `products` and for another entity; a valid UTF-8 body — U+FFFD in a cell
 * included — and one with a byte order mark import as before, and so does a JSON string body.
 */
describe('UTF-8 import bodies (216 T011)', () => {
  /** With `ports`, the real service imports over them; without, the import is recorded and answered. */
  async function server(ports?: ConstructorParameters<typeof ImportExportService>[0]) {
    const { default: Fastify } = await import('fastify');
    const { registerCsvBodyParser } = await import('./routes.js');
    const app = Fastify();
    // An inherited string parser, as a root may register one: this module's context replaces it.
    app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    // The platform's language negotiation (feature 155), which an owner-worded report reads.
    app.decorateRequest('responseLanguage', async () => 'en-US');
    app.setErrorHandler((err: HttpError, _req, reply) => {
      void reply.status(err.statusCode ?? 500).send({ error: { code: err.code, message: err.message, details: err.details } });
    });
    const service = new ImportExportService(ports ?? ({} as ConstructorParameters<typeof ImportExportService>[0]));
    const seen: string[] = [];
    if (ports === undefined) {
      vi.spyOn(service, 'importFromCsv').mockImplementation(async (_entity, csv) => {
        seen.push(csv);
        return { imported: 1, errors: [] };
      });
    }
    await app.register(async (scoped) => {
      registerCsvBodyParser(scoped);
      await registerImportExportRoutes(scoped, {
        service,
        profiles: { snapshot: async () => ({}) } as unknown as Parameters<typeof registerImportExportRoutes>[1]['profiles'],
        productScopeNarrowed: async () => false,
        requireAdmin: () => async () => {},
        requireAdminAny: () => async () => {},
      });
    });
    await app.ready();
    return { app, seen };
  }

  const post = (app: Awaited<ReturnType<typeof server>>['app'], entity: string, payload: Buffer) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/${entity}${entity === 'products' ? '?profileId=00000000-0000-4000-8000-000000000001' : ''}`,
      headers: { 'content-type': 'text/csv' },
      payload,
    });

  // `sku,name` then a row whose name is "Wiertarka ł" in cp1250 (`ł` = 0xB3, not UTF-8).
  const cp1250 = Buffer.concat([Buffer.from('sku,name\nA-1,ok\nA-2,Wiertarka '), Buffer.from([0xb3]), Buffer.from('\n')]);

  it.each(['products', 'categories'])('refuses a cp1250 body for %s, naming the first affected row', async (entity) => {
    const { app, seen } = await server();
    const res = await post(app, entity, cp1250);
    expect(res.statusCode, res.body).toBe(400);
    const error = (res.json() as { error: { code: string; message: string; details: Array<{ path: string; issue: string }> } }).error;
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    // Coordinator ruling (2026-12-23): the sentence says what to do, and the issue carries a code and
    // the row, so the import screen words it in the operator's language.
    expect(error.message).toMatch(/"CSV UTF-8"/);
    expect(error.details).toEqual([{ path: 'body', issue: expect.stringMatching(/row 3/), code: 'not_utf8', row: 3 }]);
    expect(seen).toEqual([]);
    await app.close();
  });

  // Review of #2987: U+FFFD is a valid character. Earlier Windows-1250 imports left it in stored data,
  // so an export of that data re-imported unchanged must not be refused; only bytes that fail a
  // strict decode are.
  it.each(['products', 'categories'])('imports a valid UTF-8 body carrying U+FFFD in a cell for %s', async (entity) => {
    const { app, seen } = await server();
    const res = await post(app, entity, Buffer.from('sku,name\nA-1,Wiertarka \uFFFD\n', 'utf8'));
    expect(res.statusCode, res.body).toBe(200);
    expect(seen).toEqual(['sku,name\nA-1,Wiertarka \uFFFD\n']);
    await app.close();
  });

  // Review of #2987: the row is the CSV record a spreadsheet shows, not a line of the file — a quoted
  // line break inside a cell does not move it.
  it('names the CSV record, not the line, after a quoted multi-line cell', async () => {
    const { app } = await server();
    const body = Buffer.concat([Buffer.from('sku,name\nA-1,"line one\nline two\r\nline three"\nA-2,Wiertarka '), Buffer.from([0xb3]), Buffer.from('\n')]);
    const res = await post(app, 'categories', body);
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { details: unknown[] } }).error.details).toEqual([
      { path: 'body', issue: 'row 3: not valid UTF-8', code: 'not_utf8', row: 3 },
    ]);
    await app.close();
  });

  // Review of #2987: an API caller that sends the CSV as a JSON string keeps working, U+FFFD included;
  // a JSON body that is not a string is a 400, not a 500.
  it('imports a JSON string body as before', async () => {
    const { app, seen } = await server();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/import/categories',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify('sku,name\nA-1,Wiertarka ł \uFFFD\n'),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(seen).toEqual(['sku,name\nA-1,Wiertarka ł \uFFFD\n']);
    await app.close();
  });

  it.each([{ csv: 'sku,name' }, ['sku,name'], 42])('refuses a JSON body that is not a string (%j) with 400', async (payload) => {
    const { app, seen } = await server();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/admin/import/categories',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify(payload),
    });
    expect(res.statusCode, res.body).toBe(400);
    const error = (res.json() as { error: { code: string; details: unknown[] } }).error;
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'body', issue: expect.stringMatching(/text\/csv/) }]);
    expect(seen).toEqual([]);
    await app.close();
  });

  // Issue #3006: Excel on a Polish Windows saves "CSV UTF-8" with semicolons, and the row of the
  // refusal is the CSV record by that separator — a quoted line break after a `;` does not end it.
  it('names the CSV record of a semicolon file after a quoted multi-line cell', async () => {
    const { app } = await server();
    const body = Buffer.concat([Buffer.from('sku;name\nA-1;"line one\nline two"\nA-2;Wiertarka '), Buffer.from([0xb3]), Buffer.from('\n')]);
    const res = await post(app, 'categories', body);
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { details: unknown[] } }).error.details).toEqual([
      { path: 'body', issue: 'row 3: not valid UTF-8', code: 'not_utf8', row: 3 },
    ]);
    await app.close();
  });

  // Issue #3006: the file as Excel on a Polish Windows saves it — a byte order mark, `;` between the
  // cells, CRLF — imports over HTTP, through the real service, Polish text and a bare comma intact.
  it('imports a semicolon "CSV UTF-8" body with a byte order mark through the real service', async () => {
    const calls: unknown[][] = [];
    const ports = {
      catalogCategories: { listAll: async () => [] },
      salesChannels: { listAll: async () => [] },
      catalogBulkImport: {
        importCategories: async (rows: readonly unknown[]) => {
          calls.push([...rows]);
          return { imported: rows.length, errors: [] };
        },
      },
    } as unknown as ConstructorParameters<typeof ImportExportService>[0];
    const { app } = await server(ports);
    const res = await post(
      app,
      'categories',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('slug;parent_slug;sort_order;name_en\r\nnarzedzia;;1;Narzędzia, ręczne\r\n', 'utf8')]),
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(calls).toEqual([[{ slug: 'narzedzia', parentSlug: null, sortOrder: 1, name: { 'en-US': 'Narzędzia, ręczne' } }]]);
    await app.close();
  });

  // Spec 218's filter landing pages file is one of "every import": refused as a whole when it is not
  // UTF-8, with the row, before its owner is asked anything; accepted with semicolons (#3006).
  describe('the filter landing pages file', () => {
    function landingPorts() {
      const handed: unknown[][] = [];
      const ports = {
        filterLandingPages: { exportRows: async () => ({ rows: [], next: null }) },
        filterLandingPageCommands: {
          importRows: async (rows: readonly unknown[]) => {
            handed.push([...rows]);
            return { created: rows.length, updated: 0, unchanged: 0, refused: 0, warned: 0, rows: [] };
          },
        },
      } as unknown as ConstructorParameters<typeof ImportExportService>[0];
      return { ports, handed };
    }
    const landingHeader = 'channel;code;language;slug;title;heading\r\n';

    it('refuses a body that is not UTF-8 with not_utf8 and its row, the owner never asked', async () => {
      const { ports, handed } = landingPorts();
      const { app } = await server(ports);
      const body = Buffer.concat([
        Buffer.from(`${landingHeader}web;bosch;pl-PL;bosch;Bosch;Bosch\r\nweb;makita;pl-PL;makita;Makita;Wiertarki `),
        Buffer.from([0xb3]),
        Buffer.from('\r\n'),
      ]);
      const res = await post(app, 'filter-landing-pages', body);
      expect(res.statusCode, res.body).toBe(400);
      const error = (res.json() as { error: { code: string; message: string; details: unknown[] } }).error;
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.message).toMatch(/"CSV UTF-8"/);
      expect(error.details).toEqual([{ path: 'body', issue: 'row 3: not valid UTF-8', code: 'not_utf8', row: 3 }]);
      expect(handed).toEqual([]);
      await app.close();
    });

    it('imports a semicolon "CSV UTF-8" body with a byte order mark, a bare comma in a cell being text', async () => {
      const { ports, handed } = landingPorts();
      const { app } = await server(ports);
      const res = await post(
        app,
        'filter-landing-pages',
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${landingHeader}web;bosch;pl-PL;bosch;Wiertarki, Bosch;Wiertarki Bosch\r\n`, 'utf8')]),
      );
      expect(res.statusCode, res.body).toBe(200);
      expect(handed).toEqual([[{ channel: 'web', code: 'bosch', language: 'pl-PL', slug: 'bosch', title: 'Wiertarki, Bosch', heading: 'Wiertarki Bosch' }]]);
      await app.close();
    });

    // The file Excel saves on a Windows set to Polish: semicolons, `PRAWDA` for a true `active`
    // (spec 218's spreadsheet booleans) and Polish letters. Saved as "CSV UTF-8" it imports; saved as
    // plain "CSV", which is Windows-1250 there, it is refused as a whole and nothing is written.
    const polishFile = 'channel;code;language;slug;title;heading;active\r\nweb;lodz;pl-PL;lodz;Wiertarki z Łodzi;Żółte wiertarki;PRAWDA\r\n';
    const CP1250: Readonly<Record<string, number>> = { 'Ł': 0xa3, 'Ż': 0xaf, 'ó': 0xf3, 'ł': 0xb3 };
    const windows1250 = (text: string): Buffer => Buffer.from([...text].map((char) => CP1250[char] ?? char.charCodeAt(0)));

    it('imports a Polish semicolon "CSV UTF-8" file whose active column says PRAWDA', async () => {
      const { ports, handed } = landingPorts();
      const { app } = await server(ports);
      const res = await post(app, 'filter-landing-pages', Buffer.from(polishFile, 'utf8'));
      expect(res.statusCode, res.body).toBe(200);
      expect(handed).toEqual([
        [{ channel: 'web', code: 'lodz', language: 'pl-PL', slug: 'lodz', title: 'Wiertarki z Łodzi', heading: 'Żółte wiertarki', active: 'true' }],
      ]);
      await app.close();
    });

    it('refuses the same file saved as Windows-1250 as a whole, naming its row, nothing written', async () => {
      const { ports, handed } = landingPorts();
      const { app } = await server(ports);
      const body = windows1250(polishFile);
      expect(body.includes(0xa3)).toBe(true);
      const res = await post(app, 'filter-landing-pages', body);
      expect(res.statusCode, res.body).toBe(400);
      const error = (res.json() as { error: { code: string; details: unknown[] } }).error;
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.details).toEqual([{ path: 'body', issue: 'row 2: not valid UTF-8', code: 'not_utf8', row: 2 }]);
      expect(handed).toEqual([]);
      await app.close();
    });
  });

  // Spec 215's product reviews file is one of "every import" too: its bytes reach the centre's
  // `importFromCsv`, so a Windows-1250 file is refused with its row and a semicolon file is read (#3006).
  describe('the product reviews file', () => {
    function reviewPorts() {
      const handed: unknown[][] = [];
      const ports = {
        productReviews: {
          exportRows: async function* () {},
          importBatch: async (rows: readonly unknown[]) => {
            handed.push([...rows]);
            return { imported: rows.length, skippedDuplicates: 0, errors: [] };
          },
        },
      } as unknown as ConstructorParameters<typeof ImportExportService>[0];
      return { ports, handed };
    }
    const reviewFile =
      'sku;rating;title;created_at;language;channel;source;external_id\r\nWK-1;5;Świetna, polecam;2024-05-31;pl-PL;web;magento2;r-1\r\n';
    const CP1250: Readonly<Record<string, number>> = { 'Ś': 0x8c };

    it('imports a semicolon "CSV UTF-8" file, a bare comma in a cell being text', async () => {
      const { ports, handed } = reviewPorts();
      const { app } = await server(ports);
      const res = await post(app, 'product-reviews', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(reviewFile, 'utf8')]));
      expect(res.statusCode, res.body).toBe(200);
      expect(handed).toHaveLength(1);
      expect(handed[0]).toEqual([
        expect.objectContaining({ sku: 'WK-1', rating: '5', title: 'Świetna, polecam', channel: 'web', external_id: 'r-1' }),
      ]);
      await app.close();
    });

    it('refuses the same file saved as Windows-1250 with not_utf8 and its row, the owner never asked', async () => {
      const { ports, handed } = reviewPorts();
      const { app } = await server(ports);
      const body = Buffer.from([...reviewFile].map((char) => CP1250[char] ?? char.charCodeAt(0)));
      expect(body.includes(0x8c)).toBe(true);
      const res = await post(app, 'product-reviews', body);
      expect(res.statusCode, res.body).toBe(400);
      const error = (res.json() as { error: { code: string; details: unknown[] } }).error;
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.details).toEqual([{ path: 'body', issue: 'row 2: not valid UTF-8', code: 'not_utf8', row: 2 }]);
      expect(handed).toEqual([]);
      await app.close();
    });
  });

  it('imports a UTF-8 body with a byte order mark as before, Polish text intact', async () => {
    const { app, seen } = await server();
    const res = await post(app, 'products', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('sku,name\nA-1,Wiertarka ł\n', 'utf8')]));
    expect(res.statusCode, res.body).toBe(200);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.replace(/^\uFEFF/, '')).toBe('sku,name\nA-1,Wiertarka ł\n');
    await app.close();
  });
});

/**
 * Spec 216 (FR-010, FR-012; T015) — the profile routes carry **Allow SEO metadata columns**: a create
 * without it stores `false`, a create or a patch may set it, and a patch without it leaves it alone.
 */
describe('import profiles allowSeoColumns (216 T015)', () => {
  async function profileRoutes() {
    const calls: Array<{ method: string; body: unknown }> = [];
    const routes = new Map<string, Handler>();
    const record = (method: string) => (url: string, _options: unknown, handler: Handler) => routes.set(`${method} ${url}`, handler);
    const app = { get: record('GET'), post: record('POST'), patch: record('PATCH'), delete: record('DELETE') } as unknown as FastifyInstance;
    const service = new ImportExportService({} as ConstructorParameters<typeof ImportExportService>[0]);
    await registerImportExportRoutes(app, {
      service,
      profiles: {
        create: async (body: unknown) => (calls.push({ method: 'create', body }), body),
        update: async (_id: string, body: unknown) => (calls.push({ method: 'update', body }), body),
      } as unknown as Parameters<typeof registerImportExportRoutes>[1]['profiles'],
      productScopeNarrowed: async () => false,
      requireAdmin: () => async () => {},
      requireAdminAny: () => async () => {},
    });
    return { calls, routes };
  }
  const base = { name: 'PIM nightly', entity: 'products', sourceLanguageForGlobal: null, localeMapping: [] };
  const reply = { status: () => reply } as unknown as FastifyReply;

  it('creates with allowSeoColumns false unless asked, true when asked', async () => {
    const { calls, routes } = await profileRoutes();
    const create = routes.get('POST /api/v1/admin/import-export/profiles')!;
    await create({ body: base } as unknown as FastifyRequest, reply);
    await create({ body: { ...base, allowSeoColumns: true } } as unknown as FastifyRequest, reply);
    expect(calls.map((c) => (c.body as { allowSeoColumns?: boolean }).allowSeoColumns)).toEqual([false, true]);
  });

  it('patches allowSeoColumns alone, and leaves it out when the patch does', async () => {
    const { calls, routes } = await profileRoutes();
    const patch = routes.get('PATCH /api/v1/admin/import-export/profiles/:id')!;
    const params = { id: '00000000-0000-4000-8000-000000000001' };
    await patch({ params, body: { allowSeoColumns: true } } as unknown as FastifyRequest, reply);
    await patch({ params, body: { name: 'Renamed' } } as unknown as FastifyRequest, reply);
    expect(calls.map((c) => c.body)).toEqual([{ allowSeoColumns: true }, { name: 'Renamed' }]);
  });
});
