import { describe, expect, it } from 'vitest';

import { checkRouteRequests, ledgerOf, type RouteRequestLedger } from '../../../scripts/check-route-requests.js';

/** Companion test for `check-route-requests` (issue #3432). Every proof enters as source text. */

const FILE = 'packages/modules/probe/src/backend/routes.ts';
const check = (source: string, ledger: RouteRequestLedger = {}) =>
  checkRouteRequests({ sources: new Map([[FILE, source]]), ledger });
const found = (source: string, ledger?: RouteRequestLedger) => check(source, ledger).findings.map(({ kind, route }) => `${kind} ${route}`);
const route = (options: string, handler: string) => `app.post('/x', { ${options} }, ${handler});`;

const PARSES_X = 'async (request) => { const body = X.parse(request.body ?? {}); return body; }';

describe('check-route-requests — what a handler reads', () => {
  it.each([
    ['parsed', PARSES_X],
    ['parsed through a helper', 'async (request) => parseOr400(X, request.body)'],
    ['under a name of its own', 'async (request) => { const raw = (request.body ?? {}) as Raw; return X.safeParse(raw); }'],
    ['destructured', 'async ({ body }) => X.parse(body)'],
    ['by a function of the file', 'async (request) => read(request)); function read(r) { return X.parse(r.body); } void (0'],
    ['read by hand', 'async (request) => request.body.name'],
    ['spread', 'async (request) => ({ ...request.body })'],
  ])('is found where it is %s', (_name, handler) => {
    expect(found(route('preHandler: gate', handler))).toEqual(['undescribed POST /x: body']);
  });

  it('is described by the schema Fastify validates with, through a constant and a spread too', () => {
    expect(found(route('schema: { body: X }', PARSES_X))).toEqual([]);
    expect(found(`const shared = { schema: { body: X } }; ${route('...shared', PARSES_X)} app.post('/y', shared, ${PARSES_X});`)).toEqual([]);
  });

  it('is described by the schema the handler parses, and by no other', () => {
    expect(found(route('config: { request: { body: X } }', PARSES_X))).toEqual([]);
    expect(found(route('config: { request: { body: Y } }', PARSES_X))).toEqual(['another-schema POST /x: body']);
    expect(found(route('config: { request: { query: X } }', 'async () => ({})'))).toEqual(['another-schema POST /x: query']);
  });

  it('is not described by the schema of one of its fields, nor where another field is read by hand', () => {
    const config = 'config: { request: { query: X } }';
    expect(found(route(config, 'async (request) => X.parse(request.query.kind)'))).toEqual(['another-schema POST /x: query']);
    expect(found(route(config, 'async (request) => [X.parse(request.query), request.query.lang]'))).toEqual(['another-schema POST /x: query']);
    // A key that is only refused is no field of the request.
    expect(found(route(config, "async (request) => { const raw = request.query; if ('type' in raw) throw no; return X.parse(raw); }"))).toEqual([]);
  });

  it('cannot be read in another file, and says so', () => {
    expect(found(route('preHandler: gate', 'handlers.create'))).toEqual(['unread POST /x']);
    expect(found(route('schema: { body: X }', 'handlers.create'))).toEqual([]);
  });

  it('is asked of `app.route` as well, and of no client call', () => {
    expect(found(`app.route({ method: 'PUT', url: '/x', handler: ${PARSES_X} });`)).toEqual(['undescribed PUT /x: body']);
    expect(check("client.post('/x', body); cache.get(key);").routes).toBe(0);
  });
});

describe('check-route-requests — the ledger', () => {
  const source = route('preHandler: gate', PARSES_X);

  it('holds a route that stood when the check landed', () => {
    const ledger = ledgerOf(check(source).undescribed);
    expect(ledger).toEqual({ [FILE]: ['POST /x: body'] });
    expect(found(source, ledger)).toEqual([]);
  });

  it('only shrinks: an entry whose route is described, or gone, is a finding', () => {
    const ledger = { [FILE]: ['POST /x: body'] };
    expect(found(route('schema: { body: X }', PARSES_X), ledger)).toEqual(['ledger-stale POST /x: body']);
    expect(found('', ledger)).toEqual(['ledger-stale POST /x: body']);
  });

  it('never holds a wrong schema', () => {
    const wrong = route('config: { request: { body: Y } }', PARSES_X);
    expect(ledgerOf(check(wrong).undescribed)).toEqual({});
  });
});
