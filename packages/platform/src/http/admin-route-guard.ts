import type { RouteOptions } from 'fastify';

import { isAdminGuard } from '../kernel/ports/require-admin.js';

/**
 * Every `/api/v1/admin/*` route carries an admin guard, or says it needs none.
 *
 * A route is admin-guarded when one of the hooks it declares in its own
 * options — `onRequest`, `preValidation` or `preHandler` — is a guard
 * `markAdminGuard` marked. `auth`'s `requireAdmin(...)` and
 * `requireAdminAny([...])` mark every guard they return, and
 * `deferRequireAdmin` / `deferRequireAdminAny` mark the forwarding closure a
 * module hands its route surface before the container can answer. A guard
 * with no permission code (`requireAdmin()`) is a guard: which routes may
 * answer any administrator is held by
 * `backend/test/helpers/permissionless-admin-routes.ts`, not here.
 *
 * A route that authenticates the request in its handler declares it:
 *
 * ```ts
 * app.post('/api/v1/admin/impersonation/end', { config: { adminGuard: 'none' } }, handler);
 * ```
 *
 * Anything else is refused **when the route is registered**, so the server
 * does not start. The error names the method and the path, because the route
 * may come from a module, an overlay or a deployment's own code.
 *
 * Scope-level hooks (`app.addHook('preHandler', …)` on a plugin) are not
 * read: Fastify merges them after `onRoute`, so they are invisible here. Put
 * the guard on the route.
 */

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * `'none'`: this `/api/v1/admin/*` route carries no admin guard on
     * purpose — its handler authenticates the request itself.
     */
    adminGuard?: 'none';
  }
}

const ADMIN_PATH = /^\/api\/v1\/admin(?:\/|$)/;

/** Thrown when an `/api/v1/admin/*` route is registered without an admin guard. */
export class AdminRouteWithoutGuardError extends Error {
  readonly method: string;
  readonly url: string;

  constructor(method: string, url: string) {
    super(
      `Admin route ${method} ${url} is registered without an admin guard. ` +
        "Give it `preHandler: requireAdmin('<permission>')` (a guard built by `auth`'s " +
        '`requireAdmin` / `requireAdminAny`, or by `deferRequireAdmin` / `deferRequireAdminAny` ' +
        "when the factory is resolved per request), or, when its handler authenticates the " +
        "request itself, declare `config: { adminGuard: 'none' }`.",
    );
    this.name = 'AdminRouteWithoutGuardError';
    this.method = method;
    this.url = url;
  }
}

function asList(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Whether the route declares a marked guard in one of the hooks a guard may sit in. */
function declaresAdminGuard(route: RouteOptions): boolean {
  return [route.onRequest, route.preValidation, route.preHandler].some((hooks) =>
    asList(hooks).some(isAdminGuard),
  );
}

/**
 * The `onRoute` listener. `buildServer` installs it before any module mounts,
 * unconditionally.
 */
export function makeAdminRouteGuardOnRoute(): (route: RouteOptions) => void {
  return (route: RouteOptions): void => {
    const url = route.url;
    if (typeof url !== 'string' || !ADMIN_PATH.test(url)) return;
    const config = route.config as { adminGuard?: unknown } | undefined;
    if (config?.adminGuard === 'none') return;
    if (declaresAdminGuard(route)) return;
    const methods = asList(route.method).map((method) => String(method).toUpperCase());
    throw new AdminRouteWithoutGuardError(methods.join(','), url);
  };
}
