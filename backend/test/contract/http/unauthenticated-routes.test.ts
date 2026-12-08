import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  UNAUTHENTICATED_ROUTES,
  UNAUTHENTICATED_ROUTES_INCONCLUSIVE,
} from './unauthenticated-routes.ledger.js';

/**
 * Every route a caller with no session and no API key gets past the gate of
 * (`specs/203-request-scope-anonymous/`, stage A).
 *
 * Such a request runs in the unrestricted `system` tenant context today, and a
 * later stage gives it a scope that matches nothing. Which routes it reaches is
 * therefore the population that change is judged over, and it has to be a
 * measurement that stays true rather than a grep taken once: a new route that
 * admits a caller without a session is a route that stage has to know about.
 * So the list is pinned, both ways — a reachable route missing from
 * {@link UNAUTHENTICATED_ROUTES} fails, and so does an entry naming a route that
 * is no longer reachable — and adding one is a conscious edit.
 *
 * ## How a route is asked without running it

A root-level `preHandler` hook, added by this file, answers a request that
carries this run's probe token with `299` and never lets it reach the handler.
A root `preHandler` runs after the whole `preValidation` phase — where the
platform runs every route's own guards
(`packages/platform/src/http/guards-before-validation.ts`) — after schema
validation, and before any `preHandler` a route or a module scope adds, so
everything that decides whether a caller gets in runs for real: the session
resolver, the tenant scope, the module presence gate and the route's guards.
It is registered as late as the request-scope hook is and reaches the same
routes. A probe answered `299`, or `400 VALIDATION_FAILED` (the guards passed
and the empty request failed the schema), is a route a caller without a
session reaches; `401` and `403` are routes it does not. The hook records
every route it stopped, and an answer that is neither a refusal nor one the
hook gave fails the run, so no handler can have run unnoticed.

 * Anything else — a `404` from a lookup a guard makes, a `409`, a refusal of
 * a missing sales channel — says nothing either way and is pinned separately
 * ({@link UNAUTHENTICATED_ROUTES_INCONCLUSIVE}) with what it answered, so that
 * a route moving out of it is noticed too.
 *
 * `/api/v1/admin/**` is not asked here:
 * `test/contract/admin_users/permissionless-admin-routes.runtime.test.ts` holds
 * every one of them to `401` for exactly this caller. Nor are the harness's own
 * `/_test/` routes.
 *
 * Like every contract file it runs after merge, not on a pull request (D-198).
 */

const PROBE_HEADER = 'x-unauthenticated-route-probe';
const PROBE_TOKEN = randomUUID();
const PROBE_STATUS = 299;
const NIL_ID = '00000000-0000-4000-8000-00000000dead';

/** Route keys the probe hook stopped, as `<METHOD> <pattern>`. */
const stopped = new Set<string>();

function excluded(url: string): boolean {
  return url.startsWith('/api/v1/admin/') || url === '/api/v1/admin' || url.includes('/_test/');
}

/**
 * A URL the router matches to `pattern`. A trailing wildcard gets two segments,
 * so that a sibling `:param` route — `/assets/file/:assetId` beside
 * `/assets/file/*` — does not take the request instead.
 */
function concreteUrl(pattern: string): string {
  return pattern.replace(/:[A-Za-z0-9_]+/g, NIL_ID).replace(/\*$/, 'probe/wildcard');
}

function codeOf(body: string): string | undefined {
  try {
    return (JSON.parse(body) as { error?: { code?: string } }).error?.code;
  } catch {
    return undefined;
  }
}

describe('routes reachable without authentication', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({
      extraModules: [
        async (app) => {
          app.addHook('preHandler', async (request, reply) => {
            if (request.headers[PROBE_HEADER] !== PROBE_TOKEN) return;
            stopped.add(`${request.method} ${request.routeOptions.url ?? request.url}`);
            return reply.code(PROBE_STATUS).send({ probe: 'reached' });
          });
        },
      ],
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('is exactly the pinned list, and every mounted route was asked', async () => {
    const document = (
      await h.app.inject({
        method: 'GET',
        url: '/api/v1/_openapi.json',
        cookies: { b2b_admin_session: 'stub-admin-session' },
      })
    ).json() as { paths: Record<string, Record<string, unknown>> };
    const mounted: Array<{ key: string; method: string; url: string }> = [];
    for (const [path, methods] of Object.entries(document.paths)) {
      const url = path.replace(/\{([^}]+)\}/g, ':$1');
      if (excluded(url)) continue;
      for (const method of Object.keys(methods)) {
        mounted.push({ key: `${method.toUpperCase()} ${url}`, method: method.toUpperCase(), url });
      }
    }
    mounted.sort((a, b) => a.key.localeCompare(b.key));
    expect(mounted.length).toBeGreaterThan(0);

    const reachable: string[] = [];
    const refused: string[] = [];
    const inconclusive: Record<string, string> = {};
    const unstopped: string[] = [];
    for (const route of mounted) {
      const response = await h.app.inject({
        method: route.method as 'GET',
        url: concreteUrl(route.url),
        headers: { [PROBE_HEADER]: PROBE_TOKEN },
      });
      const code = codeOf(response.body);
      if (response.statusCode === PROBE_STATUS) {
        if (!stopped.has(route.key)) unstopped.push(route.key);
        reachable.push(route.key);
      } else if (response.statusCode === 400 && code === 'VALIDATION_FAILED') {
        reachable.push(route.key);
      } else if (response.statusCode === 401 || response.statusCode === 403) {
        refused.push(route.key);
      } else if (response.statusCode < 400) {
        // Only a handler answers a success other than the probe's.
        unstopped.push(route.key);
      } else {
        inconclusive[route.key] = `${response.statusCode} ${code ?? ''}`.trim();
      }
    }
    // A success the hook did not give is a handler answering in its place.
    expect(unstopped, 'routes answered 299 by something other than the probe').toEqual([]);

    // The vacuous-pass guards: a probe that reached nothing, or was refused
    // everywhere, would agree with a list that says so.
    expect(refused.length).toBeGreaterThan(0);
    expect(reachable.length).toBeGreaterThan(0);

    const listed = new Set(UNAUTHENTICATED_ROUTES);
    expect(
      reachable.filter((key) => !listed.has(key)),
      'routes a caller without a session reaches that are not on the list — add each one, knowingly',
    ).toEqual([]);
    expect(
      UNAUTHENTICATED_ROUTES.filter((key) => !reachable.includes(key)),
      'listed routes a caller without a session no longer reaches — remove them',
    ).toEqual([]);
    expect(inconclusive).toEqual(UNAUTHENTICATED_ROUTES_INCONCLUSIVE);

    // eslint-disable-next-line no-console -- the read size of a sweep is part of its result.
    console.log(
      `[unauthenticated-routes] asked=${mounted.length} reachable=${reachable.length} refused=${refused.length} ` +
        `inconclusive=${Object.keys(inconclusive).length}`,
    );
  }, 600_000);
});
