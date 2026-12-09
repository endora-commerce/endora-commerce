import type { TenantContext } from './tenant-context.js';

/**
 * Tenant scoping for unauthenticated requests, stage A: observe, change nothing
 * (`specs/203-request-scope-anonymous/`).
 *
 * A request that identifies nobody — no session, or an API key bound to no
 * organization — is answered a `system` context by the actor → context mapping
 * (`kernel/actor-tenant-context.ts`), and the tenant predicates read `system` as
 * "no restriction". A later stage gives such a request a scope that matches
 * nothing, and every flow that legitimately reads tenant rows for it opts in
 * through `withSystemScope`. Before that can happen, the places that rely on the
 * unrestricted default have to be known, and a grep cannot find them: an event
 * subscriber inherits its emitter's scope, so the read happens far from any
 * route file.
 *
 * So the predicate builders report it. When one of them is about to answer
 * "no restriction" **for the context of such a request** — not for a widening
 * the handler asked for, which is a context of its own — it writes one line:
 *
 * ```json
 * {"level":"warn","msg":"tenancy.unscoped_anonymous_access","reason":"unauthenticated",
 *  "route":"GET /api/v1/cart","entity":"Cart","site":"customer-filter"}
 * ```
 *
 *  - `route` is the method and the **route pattern**, never the URL: a URL
 *    carries ids and tokens. A request no route matched is `(unmatched)`.
 *  - `entity` is the class the predicate was built for; `null` from a
 *    derived-scope helper, which is handed a column and not a class.
 *  - `reason` is why the request had no tenant: `unauthenticated` or
 *    `unbound-api-key`.
 *  - `site` is which builder saw it: `org-filter`, `customer-filter`,
 *    `org-write`, or the name of the derived-scope helper.
 *
 * **It changes no answer and does no per-row work.** It is a `WeakMap` lookup
 * per predicate built, and it writes **at most once per (reason, route, entity,
 * site) per process** — the site is in the key because a derived-scope helper
 * names no entity, and two helpers on one route are two places to change. The keys are drawn from the route table and the entity
 * classes, never from request input, so the set it remembers is bounded by the
 * code, not by traffic.
 *
 * **Which contexts are marked is decided at the request seam**
 * (`kernel/request-scope-hook.ts`), where the actor, the route and the context
 * are all in hand, and not by the mapping: a deployment may supply a mapping of
 * its own, and the observation must not depend on that mapping remembering to
 * mark anything. Nothing reads the mark to decide an answer; it is not on any
 * barrel.
 */

/** Why a request was answered the `system` context. */
export type UnscopedRequestReason = 'unauthenticated' | 'unbound-api-key';

/** One observation, as the sink receives it. */
export interface UnscopedRequestAccess {
  readonly reason: UnscopedRequestReason;
  /** Method and route pattern, e.g. `GET /api/v1/cart/:id`, or `(unmatched)`. */
  readonly route: string;
  /** The entity class the predicate was built for; `null` from a derived-scope helper. */
  readonly entity: string | null;
  /** Which predicate builder saw it. */
  readonly site: string;
}

interface RequestOrigin {
  readonly reason: UnscopedRequestReason;
  readonly route: string;
}

const origins = new WeakMap<TenantContext, RequestOrigin>();
const seen = new Set<string>();

/**
 * One structured line on **stderr**, the stream the escape hatch writes its own
 * line to (`escape-hatch.ts` says why not stdout).
 */
function write(access: UnscopedRequestAccess): void {
  process.stderr.write(
    `${JSON.stringify({ level: 'warn', msg: 'tenancy.unscoped_anonymous_access', ...access })}\n`,
  );
}

/**
 * Mark `ctx` as the context of a request that identifies nobody. Called by the
 * request seam only, on the context it is about to make ambient.
 */
export function markUnscopedRequestContext(
  ctx: TenantContext,
  reason: UnscopedRequestReason,
  route: string,
): void {
  origins.set(ctx, { reason, route });
}

/**
 * Report that a predicate builder is answering "no restriction" for `ctx`, when
 * `ctx` is a marked request context. A no-op for every other context: a worker,
 * a CLI, an identified actor, and a widening opened by `withSystemScope`.
 */
export function noteUnscopedRequestAccess(ctx: TenantContext, entity: string | null, site: string): void {
  const origin = origins.get(ctx);
  if (origin === undefined) return;
  const key = `${origin.reason}\u0000${origin.route}\u0000${entity ?? ''}\u0000${site}`;
  if (seen.has(key)) return;
  seen.add(key);
  write({ reason: origin.reason, route: origin.route, entity, site });
}

/** The class name MikroORM hands a filter `cond`, which may be the class or its name. */
export function entityNameOf(entityName: unknown, fallback: { readonly name: string }): string {
  if (typeof entityName === 'string' && entityName.length > 0) return entityName;
  if (typeof entityName === 'function' && entityName.name.length > 0) return entityName.name;
  return fallback.name;
}
