import { AsyncLocalStorage } from 'async_hooks';

/**
 * Systemic Organization Tenant Scoping (feature 050).
 *
 * The ambient `TenantContext` is the single source of truth for "which tenant
 * is this async execution allowed to see?". It is derived server-side from the
 * authenticated actor (never from request inputs) and read by the MikroORM
 * filter's `cond` thunk **when a query is built** (`filters.ts`) — never stamped
 * onto an EntityManager. `forkScopedEm` is a bare `orm.em.fork()`; a manager
 * therefore carries no tenancy of its own, and the same fork yields different
 * rows under different ambient contexts (feature 072, T038).
 *
 * Modes:
 *  - `single-org`   — a customer (or an org-pinned job); confined to one org.
 *  - `allowed-set`  — a roll-up customer (or an API key's set); confined to a
 *                     named set.
 *  - `excluded-set` — a sales-representative admin (issue #305): every
 *                     organization except those governed by another
 *                     representative. Described by its complement because the
 *                     reachable set includes every unassigned — and so every
 *                     personal — organization.
 *  - `all`          — a platform admin; no org restriction (still explicit).
 *  - `system`       — worker / migration / escape hatch; crosses all orgs.
 *
 * Fail-closed: a query against a tenant-scoped entity with NO ambient context
 * raises `MissingTenantContextError` (see `filters.ts`) — it never returns
 * unscoped rows.
 */

/**
 * Issue #955 — an uncorrelated SELECT of one non-null uuid column, with its
 * parameters, supplied by the module that owns the reach (`organizations`) on
 * `adminTenantScopePort`. The platform renders it and never names what it reads.
 */
export interface ExcludedOrganizationsQuery {
  readonly sql: string;
  readonly params: readonly (string | boolean)[];
}

/** Issue #955 Phase 2 — a representative's reach as lists, for the single-id helpers and ranking. */
export interface ExcludedReach {
  /** Governed by another representative: never in reach. */
  readonly excludedOrganizationIds: readonly string[];
  /** The representative's own assignments, roll-up expanded: ranking and "mine" filters only. */
  readonly assignedOrganizationIds: readonly string[];
}

/**
 * Issue #955 Phase 2 — one load per tenant context, however many questions it
 * answers and however concurrently they are asked: the first call's promise is
 * kept, rejection included, so a failed load refuses every later question too
 * rather than being retried into a different answer within one request.
 */
export function memoiseReach(load: () => Promise<ExcludedReach>): () => Promise<ExcludedReach> {
  let pending: Promise<ExcludedReach> | undefined;
  return () => (pending ??= load());
}

/**
 * The tenant modes (see the module header). A later release adds a mode for a
 * request that identifies nobody (`specs/203-request-scope-anonymous/`), so a
 * consumer that switches over this keeps a default branch, and that branch
 * reaches no organization.
 *
 * @extensible unknown values: treat it as a scope that reaches no organization.
 */
export type TenantScopeMode = 'single-org' | 'allowed-set' | 'excluded-set' | 'all' | 'system';

/**
 * Who a tenant context was derived for. `api_key` (feature 062) is a bound
 * distributor key acting as the tenant principal. A later release adds a kind
 * for a request that identifies nobody (`specs/203-request-scope-anonymous/`),
 * so a consumer that switches over this keeps a default branch, and that branch
 * grants nothing.
 *
 * @extensible unknown values: treat it as an unidentified caller that holds no permission.
 */
export type TenantActorKind = 'customer' | 'admin' | 'system' | 'api_key';

export interface TenantActor {
  readonly kind: TenantActorKind;
  readonly id?: string;
}

export interface TenantImpersonation {
  readonly realAdminUserId: string;
  readonly impersonatedCustomerAccountId: string;
}

/**
 * What the tenant guard **did** to this execution, as opposed to what it was
 * allowed to do (feature 087, owner decision of 2026-08-29).
 *
 * A predicate that refuses every row of a table is correct and silent, and the
 * two properties are in tension: the caller receives an empty result and cannot
 * tell "your reach excludes all of these" from "there are none". The filter is
 * the only thing that knows which it meant, so it records it here and the host
 * discloses it on the response envelope (`kernel/request-scope-hook.ts`).
 *
 * Mutable, and deliberately so: one object per request, created beside the
 * context it hangs off, written by the filter as queries run and read once the
 * handler has answered. It is an observation of this execution, never an input
 * to a decision — nothing in the guard reads it, so a stale or missing sink can
 * widen no authority.
 */
export interface TenantScopeNotices {
  /**
   * Set when the `customerAccount` filter answered its `allowed-set` arm with
   * the match-nothing predicate, i.e. the filtered entity carries no
   * organization column of its own. See `customerFilterCond`.
   */
  organizationAttributionRefused: boolean;
}

export interface TenantContext {
  readonly mode: TenantScopeMode;
  /** Present for `single-org`. */
  readonly organizationId?: string | null;
  /** Present for `allowed-set`. */
  readonly allowedOrganizationIds?: readonly string[];
  /**
   * Present for `excluded-set` (issue #955): the owner's uncorrelated SELECT of
   * the excluded organizations — what the filters actually render. Read by the
   * platform's tenancy directory only.
   */
  readonly excludedOrganizationsQuery?: ExcludedOrganizationsQuery;
  /**
   * Present for `excluded-set` (issue #955 Phase 2): the excluded and assigned
   * lists, loaded on demand and memoised for this context. Read by the
   * platform's tenancy directory only, through the async helpers.
   */
  readonly loadExcludedReach?: () => Promise<ExcludedReach>;
  /** Present for customer actors — drives the `customerAccount` filter. */
  readonly customerAccountId?: string | null;
  readonly actor: TenantActor;
  readonly impersonation?: TenantImpersonation;
  /** Required for `system` scope entered via the escape hatch. */
  readonly reason?: string;
  /**
   * Per-request observation sink. Attached by `resolveTenantContext` to the
   * contexts whose predicates can refuse wholesale (`allowed-set`,
   * `excluded-set`), absent
   * everywhere else — a mode that never refuses has nothing to disclose.
   */
  readonly notices?: TenantScopeNotices;
  /**
   * Why this context's reach could **not be resolved**, when it could not.
   *
   * Set on the one context built without an answer: an admin whose scope the
   * owning module could not give because a module it needs is absent. That
   * context holds no organization, and a read confined to "no organization"
   * comes back empty — which is safe and untrue: the caller sees "nothing
   * exists" where the fact is "the module that decides your reach is off".
   *
   * So the refusal is **deferred, not dropped**. The guard throws this error
   * the first time the execution builds a tenant predicate
   * ({@link throwIfScopeUnresolved}), and a route over global data, which builds
   * none, answers normally. It can only ever turn an answer into a refusal.
   */
  readonly scopeUnresolved?: Error;
}

/**
 * Raise the deferred refusal a context carries, if it carries one. Called by
 * every place that turns the ambient context into a tenant predicate.
 */
export function throwIfScopeUnresolved(ctx: TenantContext): void {
  if (ctx.scopeUnresolved !== undefined) throw ctx.scopeUnresolved;
}

/**
 * Record that the ambient execution was refused a whole table for want of an
 * organization column. A context with no sink (every mode but `allowed-set`
 * and `excluded-set`, and any context a caller built by hand) drops the observation, which is the
 * right failure: the disclosure goes missing, never the refusal.
 */
export function noteOrganizationAttributionRefusal(ctx: TenantContext): void {
  if (ctx.notices) ctx.notices.organizationAttributionRefused = true;
}

/**
 * Thrown when a tenant-scoped entity is queried with no ambient context. This is
 * the fail-closed guarantee: forgetting to establish a context surfaces as a loud
 * error, never a silent cross-tenant read.
 */
export class MissingTenantContextError extends Error {
  constructor(detail?: string) {
    super(
      `No tenant context is active for a tenant-scoped query.${
        detail ? ` (${detail})` : ''
      } Establish one via the request pipeline, or opt out explicitly with withSystemScope()/withOrgScope().`,
    );
    this.name = 'MissingTenantContextError';
  }
}

/**
 * Thrown when a write carries an `organizationId` the ambient scope may not act
 * on (D-260/A). It sits beside {@link MissingTenantContextError} because the two
 * are one guarantee failing in the two directions the data layer has: that one
 * is "no scope was established", this one is "a scope was established and this
 * row is outside it".
 *
 * **It names no organization** — neither the one the write carried nor the set
 * the actor holds. The refusal reaches a caller that supplied the id, so
 * "outside your scope" tells it nothing it did not already know, while echoing
 * the *set* would put the actor's reach into a log and an HTTP body. The entity
 * class is carried because a flush-time refusal is otherwise undiagnosable: the
 * stack frame belongs to MikroORM's unit of work and names no caller.
 *
 * Thrown by `org-write-guard.ts`; mapped to `403 FORBIDDEN` in
 * `http/error-envelope.ts`, which explains there why 403 and not 404.
 */
export class OrgWriteOutOfScopeError extends Error {
  /** The entity class whose write was refused. Never the organization id. */
  readonly entityName: string;

  constructor(entityName: string) {
    super(
      `A write to ${entityName} carries an organization outside the active tenant scope ` +
        '(feature 050 FR-003, D-260/A). Writing for another organization needs an explicit ' +
        'widening — withSystemScope() / withOrgScope() — or it is a scope defect.',
    );
    this.name = 'OrgWriteOutOfScopeError';
    this.entityName = entityName;
  }
}

/**
 * The tenant context of **one request**, held so that it can be derived again.
 *
 * Every other execution carries its context by value: a worker job, a CLI
 * command and an escape-hatch widening each know who they run as before they
 * start. A request does not. Its context is opened in `onRequest`, from the
 * actor the session cookies resolve to, and the route's own gate — which runs
 * later, as a `preHandler` — is what decides whose request this is. A browser
 * may hold an admin session and a customer session at once, and the gate is the
 * first thing that knows which of the two the route accepts.
 *
 * The store cannot be re-entered from there: a gate is an `async` hook, and an
 * `AsyncLocalStorage` frame opened inside one does not reach the handler (see
 * {@link enterTenantContext}). So the request's frame holds this cell instead
 * of the context itself, and {@link getTenantContext} reads through it.
 *
 * **It is not a setter for tenancy.** Nothing outside `kernel/` can reach a
 * cell — the class is not on the `./tenancy` barrel — and the one writer,
 * `kernel/request-scope-hook.ts`, only ever stores what the composition's own
 * actor → context mapping answered for the request's current actor. An
 * escape-hatch widening inside a request is still its own nested frame, by
 * value, and is untouched by a rebind of the request around it.
 */
export class RequestTenantContextCell {
  constructor(public current: TenantContext) {}
}

/**
 * The store is `TenantContext | undefined` rather than `TenantContext` so that
 * `runWithoutTenantContext` can express "no context" as a value it *runs* with
 * — see the note on that function for why it may not use `exit()`. A request's
 * frame holds a {@link RequestTenantContextCell} in its place.
 */
const storage = new AsyncLocalStorage<TenantContext | RequestTenantContextCell | undefined>();

/** The ambient context for the current async execution, or `undefined` if none is set. */
export function getTenantContext(): TenantContext | undefined {
  const store = storage.getStore();
  return store instanceof RequestTenantContextCell ? store.current : store;
}

/**
 * Run `fn` with `cell` as the ambient context holder for its entire async
 * subtree. The request seam's form of {@link runWithTenantContext}.
 */
export function runWithRequestTenantContext<T>(
  cell: RequestTenantContextCell,
  fn: () => Promise<T>,
): Promise<T> {
  return storage.run(cell, fn);
}

/** Run `fn` with `ctx` as the ambient context for its entire async subtree. */
export function runWithTenantContext<T>(ctx: TenantContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(ctx, fn);
}

/**
 * Set the ambient context for the current async execution. NOTE: when called
 * inside an *async* Fastify hook this does not propagate to the route handler
 * (the handler resumes in the hook's parent async context). Prefer
 * `runInTenantContext` in the request pipeline; keep this only for synchronous
 * top-level entrypoints (e.g. a worker process bootstrap).
 */
export function enterTenantContext(ctx: TenantContext): void {
  storage.enterWith(ctx);
}

/**
 * Establish `ctx` for the remainder of a Fastify request via the callback-style
 * hook pattern: `addHook('onRequest', (req, reply, done) => runInTenantContext(ctx, done))`.
 * Fastify invokes the next hook/handler synchronously inside `callback`, so the
 * store propagates across the handler's awaited continuations. This is the
 * reliable AsyncLocalStorage-with-Fastify pattern (cf. @fastify/request-context).
 */
export function runInTenantContext(ctx: TenantContext, callback: () => void): void {
  storage.run(ctx, callback);
}

/**
 * Run `fn` with NO ambient context (fail-closed testing / explicit clears).
 *
 * **`storage.run(undefined, fn)`, never `storage.exit(fn)`.** On the
 * pre-`AsyncContextFrame` runtime — which is every Node before 24, and this
 * repository's floor is 22.22.2 — `exit` is `disable(); try { fn() } finally
 * { enable() }`: a *synchronous* try/finally around a callback that may be
 * `async`. Where the caller's context was installed with `enterWith` and `fn`
 * opens a nested `run()` of its own, the re-enable resurfaces the caller's
 * store and everything after that point reads it, so the "no context" this
 * function promises silently ends partway through. Node 24 made
 * `AsyncContextFrame` the default and `exit` frame-scoped, which is why the
 * defect was invisible on a developer's machine and red in CI for as long as it
 * stood (`test/unit/seeds/seed-scope.test.ts`,
 * `packages/platform/src/kernel/lifecycle/registry-cache-scope.test.ts`).
 *
 * Running with `undefined` as the store is the same observable contract —
 * `getStore()` answers `undefined`, and the caller's context is restored on
 * both return and throw — and it is a real frame, so it holds across `await`
 * on both runtimes. Verified on 22.17 and on 26.
 */
export function runWithoutTenantContext<T>(fn: () => T): T {
  return storage.run(undefined, fn);
}
