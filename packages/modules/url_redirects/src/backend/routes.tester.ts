import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  ERROR_CODES,
  isUuidShape,
  urlRedirectLiveBodySchema,
  urlRedirectSimulateBodySchema,
  urlRedirectTestRunResultsQuerySchema,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { TesterService } from './services/tester.service.js';

/**
 * The tester's routes (`specs/213-url-redirects/` T104, T105; `contracts/admin-api.md` §4). Two
 * routes for the two kinds of run, so each `requireAdmin` is a literal the permission inventory
 * reads: a simulate needs `url_redirects:read`, a live run `url_redirects:write`.
 */

export interface UrlRedirectTesterRoutesDeps {
  readonly tester: Pick<TesterService, 'simulate' | 'startLive' | 'list' | 'get' | 'resultsCsv' | 'cancel'>;
  readonly requireAdmin: RequireAdminFactory;
  readonly resolveAdminContext: (request: FastifyRequest) => { adminUserId: string };
}

const BASE = '/api/v1/admin/url-redirects/test-runs';
/** A list of 10 000 addresses of up to 2 048 characters, with room for its expected targets. */
const TESTER_BODY_LIMIT = 8 * 1024 * 1024;

function runId(raw: string): string {
  if (!isUuidShape(raw)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This test run does not exist.', { runId: raw });
  return raw;
}

export async function registerUrlRedirectTesterRoutes(app: FastifyInstance, deps: UrlRedirectTesterRoutesDeps): Promise<void> {
  const { tester, requireAdmin, resolveAdminContext } = deps;

  app.post(`${BASE}/simulate`, { preHandler: requireAdmin('url_redirects:read'), bodyLimit: TESTER_BODY_LIMIT }, async (request) => {
    const body = urlRedirectSimulateBodySchema.parse(request.body ?? {});
    return { data: await tester.simulate(body) };
  });

  app.post(`${BASE}/live`, { preHandler: requireAdmin('url_redirects:write'), bodyLimit: TESTER_BODY_LIMIT }, async (request, reply) => {
    const body = urlRedirectLiveBodySchema.parse(request.body ?? {});
    const run = await tester.startLive({ ...body, adminUserId: resolveAdminContext(request).adminUserId });
    return reply.code(202).send({ data: run });
  });

  app.get(BASE, { preHandler: requireAdmin('url_redirects:read') }, async () => {
    return { data: await tester.list() };
  });

  app.get<{ Params: { id: string } }>(`${BASE}/:id`, { preHandler: requireAdmin('url_redirects:read') }, async (request) => {
    const page = urlRedirectTestRunResultsQuerySchema.parse(request.query ?? {});
    return { data: await tester.get(runId(request.params.id), page) };
  });

  app.get<{ Params: { id: string } }>(`${BASE}/:id/results.csv`, { preHandler: requireAdmin('url_redirects:read') }, async (request, reply) => {
    const id = runId(request.params.id);
    const csv = await tester.resultsCsv(id);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="redirect-test-${id}.csv"`)
      .send(csv);
  });

  app.post<{ Params: { id: string } }>(`${BASE}/:id/cancel`, { preHandler: requireAdmin('url_redirects:write') }, async (request) => {
    return { data: await tester.cancel(runId(request.params.id)) };
  });
}
