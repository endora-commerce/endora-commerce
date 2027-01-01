import { AsyncLocalStorage } from 'node:async_hooks';
import { asFunction } from 'awilix';
import type { RequestMeta, ScopeEntryPointKind } from '@endora-commerce/contracts';
import {
  runWithRequestTenantContext,
  runWithTenantContext,
  type RequestTenantContextCell,
  type TenantContext,
} from '../tenancy/tenant-context.js';
import { systemTenantContext } from '../tenancy/resolve-tenant-context.js';
import { recordEscapeHatchAudit } from '../tenancy/escape-hatch.js';
import type { ResolvedChannel } from './ports/sales-channel.js';
import { getRootContainer, type KernelContainer, type KernelCradle } from './container.js';

/**
 * `enterPlatformScope` — the one entry into a scoped execution (feature 072,
 * FR-015…FR-021). Six callers: the HTTP `onRequest` hook, BullMQ processors,
 * the 15 CLI scripts, the four boot reconcilers, the four `setInterval` sweeps
 * and — since issue #235 — the registry cache's Redis pub/sub handler.
 *
 * ## Three rules, none of them negotiable
 *
 * **1. AsyncLocalStorage stays the tenancy carrier.** `@OrgScoped` attaches a
 * MikroORM filter with `args: false` whose `cond` is a zero-argument thunk that
 * reads `getTenantContext()` **when the query is built**
 * (`tenancy/org-scoped.decorator.ts` → `tenancy/filters.ts`). The EntityManager
 * is therefore stateless with respect to tenancy, and that is exactly what makes
 * `forkScopedEm(orm) = orm.em.fork()` correct. Registering tenancy in the
 * container instead would require `setFilterParams` on a scoped EM and would
 * break every `em.transactional` sub-fork and every service that forks its own
 * manager. `test/integration/tenancy/fault-injection.test.ts` is this design's
 * unit test: it calls one EM factory inside five different ambient stores and
 * asserts five different result sets. Any design in which a scoped EM captures
 * tenancy at construction inverts every assertion in that file.
 *
 * **2. The ALS `run()` is the outermost wrapper of the work.** It is the
 * callback form (`storage.run`), never `storage.enterWith`: `enterWith` called
 * inside an *async* Fastify hook does not propagate into the handler, and it
 * fails **silently** (`tenancy/tenant-context.ts`). The consequence is
 * structural — the awilix scope cannot be created in a separate, earlier hook,
 * because its disposal and the store's lifetime would then not coincide.
 *
 * **3. The channel goes into the scope; tenancy does not.** The channel is
 * already per-request and has no non-HTTP counterpart. Tenancy must stay
 * establishable by CLI scripts, workers, boot reconcilers and interval timers
 * that will never have a request scope.
 *
 * ## `onRequest` hook ordering is load-bearing
 *
 * The three global `onRequest` hooks run in array order (`http/server.ts`):
 *
 *     auth  →  tenant  →  sales channel
 *
 * **This ordering is a constraint, not an accident of registration.** The
 * channel resolver performs database reads through `emFactory`, and would throw
 * `MissingTenantContextError` if it ran before the tenant hook and `SalesChannel`
 * were tenant-scoped. `SalesChannel` is `@GlobalEntity` today, so either order
 * survives — which is precisely why the kernel must not reorder them on the
 * assumption that it is free. Classify `SalesChannel` any other way and the
 * reversed order breaks every request.
 *
 * Three call sites already run inside a request but *before* tenancy exists and
 * use `withSystemScope` for it: auth resolving the customer organisation, mfa,
 * and `customer-rollup-scope.ts` called from inside the context builder itself.
 * They are the precedent this ordering has to preserve.
 *
 * ## Using it from the HTTP hook
 *
 * The hook must call the next stage **synchronously inside** the store and keep
 * the scope alive for the whole request, so the shape is a promise that settles
 * when the response does:
 *
 * ```ts
 * app.addHook('onRequest', (request, reply, done) => {
 *   buildTenantContext(request).then(
 *     (tenant) => {
 *       void enterPlatformScope(
 *         tenant,
 *         () =>
 *           new Promise<void>((resolve) => {
 *             reply.raw.once('close', resolve);
 *             done();
 *           }),
 *         { requestMeta: requestMetaOf(request) },
 *       );
 *     },
 *     (err: unknown) => done(err as Error),
 *   );
 * });
 * ```
 *
 * `done()` runs inside `storage.run`, so the store propagates across the
 * handler's awaited continuations; `close` fires on success, on error and on
 * client abort, so the scope is disposed in all three cases.
 */

/** A scoped execution: an awilix child container plus the ambient tenant store. */
export interface PlatformScope {
  /** Resolution surface for this execution. */
  readonly cradle: KernelCradle;
  /**
   * The ambient tenant context. Present here for inspection only — it is **not**
   * a container registration, and reading it back from a scope is never a
   * substitute for `getTenantContext()`, which is what the ORM filter uses.
   */
  readonly tenant: TenantContext;
  /** Which class of entry point opened this scope. */
  readonly entryPoint: ScopeEntryPointKind;
  /** The resolved sales channel; `null` until resolved, and outside HTTP forever. */
  readonly channel: ResolvedChannel | null;
  /** Correlation id and client info; absent outside HTTP. */
  readonly requestMeta: RequestMeta | null;
  /**
   * Who made the request, as far as the audit writers need to know; absent
   * outside HTTP. Host-internal, read through {@link currentRequestIdentifiesNobody}.
   */
  readonly requestCaller: RequestCaller | null;
  /**
   * Fill the channel slot. HTTP only, and called exactly once, by the
   * sales-channel resolver hook.
   *
   * **Why the slot is mutable at all** — a correction to `contracts/request-scope.md`,
   * which reads as though the channel is known when the scope opens. It is not:
   * the hook order is auth → tenant → channel (see above), so the scope is
   * already open when the resolver runs, and the resolver *must* run after
   * tenancy because its refusal path writes an audit row. The alternatives are
   * reordering the hooks (forbidden — the ordering is load-bearing) or opening a
   * second scope for the channel (its disposal would no longer coincide with the
   * store's lifetime, which rule 2 forbids).
   */
  setChannel(channel: ResolvedChannel): void;
  dispose(): Promise<void>;
}

/**
 * Whether a request identifies nobody — no session and no API key: an
 * anonymous storefront or public request (issue #2574). Set by the
 * request-scope hook from the request's actor when the scope opens, and again
 * when a route's gate puts another actor on the request, so the one object is
 * held and updated rather than replaced. It holds no reference to the request.
 */
export interface RequestCaller {
  identifiesNobody: boolean;
}

export interface EnterPlatformScopeOptions {
  readonly channel?: ResolvedChannel | undefined;
  readonly requestMeta?: RequestMeta | undefined;
  /** HTTP only: who made the request ({@link RequestCaller}). */
  readonly requestCaller?: RequestCaller | undefined;
  /** Which class of entry point this is. Defaults to `'http'`. */
  readonly entryPoint?: ScopeEntryPointKind | undefined;
  /** Root to branch from. Defaults to the process-wide root container. */
  readonly container?: KernelContainer | undefined;
  /**
   * The request's tenant-context cell, when this scope is a request's.
   *
   * HTTP only. With it the ambient store holds the cell rather than `tenant`,
   * so the request-scope hook can derive the context again once the route's
   * gate has settled which actor the request runs as, and `scope.tenant`
   * follows. It must have been created over the same `tenant` this scope is
   * entered with.
   */
  readonly requestTenantCell?: RequestTenantContextCell | undefined;
}

/**
 * The ambient scope of the current execution.
 *
 * A second `AsyncLocalStorage`, deliberately: the awilix child container is not
 * reachable from a Fastify request, and the one value that has to be readable
 * from arbitrary depth — the resolved sales channel — is read at 49 call sites
 * that receive neither the cradle nor the scope. Tenancy still travels in its
 * own store (`tenancy/tenant-context.ts`) and is never mirrored here, because a
 * second copy of the tenant context is a second source of truth.
 */
const scopeStorage = new AsyncLocalStorage<PlatformScope>();

/** The scope of the current execution, or `undefined` outside one. */
export function getCurrentPlatformScope(): PlatformScope | undefined {
  return scopeStorage.getStore();
}

/**
 * The request metadata of the current execution, or `undefined` outside an
 * HTTP scope (issue #997).
 *
 * Read from the innermost platform scope, so a worker or system scope opened
 * inside a request answers for itself — with nothing — rather than inheriting
 * the request's values, and two requests in flight each see their own. This is
 * what the Command Bus stamps on the audit entry it writes: the same
 * `request.ip`, `user-agent` and `request.id` a route passes to a direct
 * `auditLogService.record` call, captured once by the request-scope hook.
 */
export function currentRequestMeta(): RequestMeta | undefined {
  return scopeStorage.getStore()?.requestMeta ?? undefined;
}

/**
 * The tenant context the request in flight was derived for — its session — or
 * `undefined` outside an HTTP scope (issue #2502).
 *
 * Read from the innermost platform scope, like {@link currentRequestMeta}, so
 * it answers only where request metadata exists. It is the request's context
 * and not the ambient one: `withSystemScope` and `withOrgScope` replace the
 * ambient context, never the scope's. For inspection only — the audit writers
 * read it to tell a customer's request from an administrator's; it is never a
 * substitute for `getTenantContext()`.
 */
export function currentRequestSession(): TenantContext | undefined {
  const scope = scopeStorage.getStore();
  return scope?.requestMeta ? scope.tenant : undefined;
}

/**
 * Whether the request in flight identifies nobody — no session and no API key
 * (issue #2574). `false` outside an HTTP scope, read from the innermost scope
 * like {@link currentRequestSession}, so a worker or system scope opened
 * inside a request answers for itself. Host-internal: the audit writers read
 * it to tell an anonymous request from one that carries a session; it is on no
 * barrel a module may name.
 */
export function currentRequestIdentifiesNobody(): boolean {
  const scope = scopeStorage.getStore();
  return scope?.requestMeta ? scope.requestCaller?.identifiesNobody === true : false;
}

let openScopes = 0;

/**
 * How many scopes are currently open. Diagnostics only — the leak test asserts
 * it returns to its pre-request value after success, error and client abort
 * (FR-015).
 */
export function openPlatformScopeCount(): number {
  return openScopes;
}

/**
 * Build the scope object.
 *
 * A separate function so its closures capture **only** these parameters. In one
 * lexical scope V8 gives every closure the same context object, so a `dispose`
 * defined next to the caller's `run` retains `run` — and through it the Fastify
 * `request` and `reply` of that request. Since the scope is what lives in the
 * `AsyncLocalStorage` store, and a store is retained for as long as any async
 * resource created inside it is alive, that turned one pooled connection into a
 * pinned request. Measured over `test/integration/catalog`: 1598 MB of post-GC
 * live set with the shared context, 1000 MB with it split out, against 881 MB
 * for the pre-kernel hook.
 */
function createPlatformScope(
  root: KernelContainer,
  tenant: TenantContext,
  opts: EnterPlatformScopeOptions,
): PlatformScope {
  let channel = opts.channel ?? null;
  const requestMeta = opts.requestMeta ?? null;
  const requestCaller = opts.requestCaller ?? null;
  const tenantCell = opts.requestTenantCell;

  /**
   * The awilix child, created on **first resolution** rather than on entry.
   *
   * Same reasoning as above, one step further: a request that resolves nothing
   * from the cradle — which is every request until the modules are converted in
   * Phase 4 — should not pin a container, its registration closures and its
   * cradle proxy for as long as the store lives. Awilix itself is not the cost:
   * 100 000 create → register → dispose cycles in isolation hold flat at 5 MB.
   */
  /**
   * The root, held in a variable rather than used through the parameter so
   * `dispose` can **drop it**.
   *
   * Not a micro-optimisation — it is the difference between the suite finishing
   * and dying. Once modules register into the root (feature 072 Phase 4), the
   * root reaches an entire composition: the ORM and its metadata, the Redis
   * client, every module service and cache. A scope is what lives in the
   * `AsyncLocalStorage` store, and a store stays reachable for as long as any
   * async resource created inside it does — so a single retained store pinned a
   * whole composed application. Measured: with the root captured for the life of
   * the scope, the full suite died with `JavaScript heap out of memory` at file
   * **78** of 928; with it released on disposal it runs to completion. Before
   * Phase 4 the same retention was free, because the process root was empty.
   */
  let rootRef: KernelContainer | undefined = root;

  let child: KernelContainer | undefined;
  const resolutionScope = (): KernelContainer => {
    if (child) return child;
    if (!rootRef) {
      // A resolution after disposal would create a child nothing will ever
      // dispose. It means work outlived its scope — fail loudly rather than
      // hand back a container that leaks.
      throw new Error('This platform scope is disposed; it can no longer resolve.');
    }
    child = rootRef.createScope<KernelCradle>();
    // Per-scope values. `salesChannel` is the registration that lets the 49
    // `getResolvedChannel(request)` call sites stop threading `request`.
    //
    // `asFunction(...).scoped()` rather than `asValue(...)` deliberately: awilix
    // marks an `asValue` registration `isLeakSafe`, so a **singleton** could
    // capture the first request's channel and hold it for the life of the
    // process — a Constitution XII violation with no test to catch it. A scoped
    // resolver is not leak-safe, so strict mode refuses that capture at the
    // resolution that makes it.
    //
    // The resolver reads `scope.channel` rather than closing over the value, so
    // a registration resolved before the channel hook ran does not pin `null` —
    // awilix caches the resolution, not the slot.
    child.register({
      salesChannel: asFunction(() => scope.channel).scoped(),
      requestMeta: asFunction(() => requestMeta).scoped(),
      platformScope: asFunction(() => scope).scoped(),
    });
    return child;
  };

  let disposed = false;
  openScopes += 1;
  const scope: PlatformScope = {
    get cradle(): KernelCradle {
      return resolutionScope().cradle;
    },
    get tenant(): TenantContext {
      return tenantCell?.current ?? tenant;
    },
    entryPoint: opts.entryPoint ?? 'http',
    get channel(): ResolvedChannel | null {
      return channel;
    },
    requestMeta,
    requestCaller,
    setChannel(resolved: ResolvedChannel): void {
      channel = resolved;
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      openScopes -= 1;
      const resolved = child;
      // Drop both references before awaiting, so a store that outlives this
      // scope holds neither the child nor the composed root (see `rootRef`).
      child = undefined;
      rootRef = undefined;
      if (resolved) await resolved.dispose();
    },
  };
  return scope;
}

/**
 * Run `run` inside a fresh resolution scope with `tenant` as the ambient tenant
 * context. The scope is disposed when `run` settles — on success, on error and
 * on abort.
 */
export async function enterPlatformScope<T>(
  tenant: TenantContext,
  run: (scope: PlatformScope) => T | Promise<T>,
  opts: EnterPlatformScopeOptions = {},
): Promise<T> {
  const scope = createPlatformScope(opts.container ?? getRootContainer(), tenant, opts);

  // The ALS run is the OUTERMOST wrapper of the work — see rule 2 above. The
  // scope store nests inside the tenant store and is entered synchronously, so
  // both reach the handler through the same continuation chain.
  const work = async (): Promise<T> =>
    scopeStorage.run(scope, async () => {
      try {
        return await run(scope);
      } finally {
        await scope.dispose();
      }
    });
  return opts.requestTenantCell
    ? runWithRequestTenantContext(opts.requestTenantCell, work)
    : runWithTenantContext(tenant, work);
}

/**
 * Open a scope that crosses every organisation, for an execution that has no
 * caller to derive tenancy from: a worker job, a CLI script, a boot reconciler
 * or an interval sweep.
 *
 * The difference from `withSystemScope` is which question it answers.
 * `withSystemScope` **widens an execution that already has a context** (a
 * request handler that must read across organisations); this **starts** one, and
 * is therefore also where the resolution scope is created. Both emit the same
 * escape-hatch audit record, so `reason` stays mandatory and the cross-org
 * access stays observable.
 */
export function enterSystemScope<T>(
  reason: string,
  run: (scope: PlatformScope) => T | Promise<T>,
  opts: Omit<EnterPlatformScopeOptions, 'channel'> = {},
): Promise<T> {
  const entryPoint = opts.entryPoint ?? 'worker';
  recordEscapeHatchAudit({ scope: 'system', reason, entryPoint });
  return enterPlatformScope(systemTenantContext(reason), run, {
    ...opts,
    entryPoint,
  });
}
