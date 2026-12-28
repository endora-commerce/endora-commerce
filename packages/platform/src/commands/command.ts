import type { EntityManager } from '@mikro-orm/postgresql';
import type { OutboxData } from '@endora-commerce/contracts';
import type { EventBase } from '../events/bus.js';
import type { BuyerSelfServiceGrant } from './buyer-self-service-grant.js';
import type { ErasureGrant } from './erasure-grant.js';

/**
 * Command Bus core types (feature 054 — Uniform Write Auditing & Undo,
 * Constitution Principle XIII).
 *
 * A Command is the single, framework-level path for a sensitive write. Running
 * it through the {@link CommandBus} captures the actor + before/after state,
 * writes exactly one audit entry, and emits an optional domain event — all
 * co-transactionally. Services in migrated modules therefore never call the
 * audit writer by hand.
 */

/** A JSON-serializable snapshot persisted into the audit `stateBefore`/`stateAfter` columns. */
export type AuditState = Record<string, unknown> | null;

/**
 * The kind of principal a Command ran for, carried from the tenant actor. A
 * hook reads it as `ctx.actor.kind`, and a later release adds a kind for a
 * request that identifies nobody (`specs/203-request-scope-anonymous/`), so a
 * consumer that switches over this keeps a default branch, and that branch
 * grants nothing.
 *
 * @extensible unknown values: treat it as an unidentified caller that holds no permission.
 */
export type CommandActorKind = 'admin' | 'customer' | 'system' | 'api_key';

/**
 * The acting principal for a Command, derived server-side from the ambient
 * TenantContext (never from a request body). Maps directly onto the audit
 * `actorAdminUserId` / `impersonatedCustomerAccountId` /
 * `actorCustomerAccountId` columns.
 */
export interface CommandActor {
  /** The Admin User who acted. `null` for a system/worker actor (or a plain customer action). */
  readonly actorAdminUserId: string | null;
  /** The impersonated Customer Account, when an admin acted on a customer's behalf. */
  readonly impersonatedCustomerAccountId: string | null;
  /**
   * The Customer Account that acted **for itself** (`specs/170-organization-roles/`,
   * research R-21). Without it a storefront administrator's change recorded no
   * actor at all. `null` for an operator, a system or API-key actor, and under
   * impersonation — where the administrator acted, and the two fields above say so.
   *
   * Always set on an actor the bus resolved (`actorFromContext`). Optional on
   * the type only so that an actor built by hand — a module's no-bus fallback,
   * a test fake — written before this field still compiles; read it as
   * `actor.actorCustomerAccountId ?? null`.
   */
  readonly actorCustomerAccountId?: string | null;
  /** The originating tenant-actor kind, for callers that need to branch on it. */
  readonly kind: CommandActorKind;
}

/** A domain event a Command emits on commit, in the shape the {@link EventBus} expects. */
export interface CommandEvent<P extends EventBase = EventBase> {
  readonly eventName: string;
  readonly payload: P;
}

/** Execution context handed to a Command: the transactional EM and the resolved actor. */
export interface CommandContext {
  /** The transactional EntityManager. All of the Command's writes MUST run on this em. */
  readonly em: EntityManager;
  readonly actor: CommandActor;
  /**
   * Run a **child** Command inside this one (`specs/170-organization-roles/`,
   * research R-22).
   *
   * The child's `capture` and `run` execute on this Command's transactional
   * `em` and actor; the bus records the child's own single audit entry inside
   * the same transaction (none when it answers `skipAudit`) and buffers its
   * event in the same `EventBus.run` scope, so it dispatches once, on the
   * parent's commit. Parent and children commit or roll back together: a
   * throwing child — rethrown by this call — rolls back the parent and every
   * sibling's entry, unless the parent catches it and continues.
   *
   * Every Command still records exactly one entry of its own (Principle XIII):
   * this is how a composite write — a role deletion and the reassignment of
   * each member — is atomic *and* audited per member without a second
   * `CommandBus.run`, which would open a second transaction.
   *
   * **Always present on a context the {@link CommandBus} built.** Optional on
   * the type only so that a context built by hand before this member existed —
   * a module's no-bus fallback, a test fake — still compiles. A Command that
   * runs children therefore requires the bus, and when `run` is absent it
   * **throws**; it never skips the children (`ctx.run?.(…)` would be a silent
   * partial write).
   */
  readonly run?: <TChild>(child: Command<TChild>) => Promise<TChild>;
}

/** What a Command's `run` returns: the caller-facing result plus the audit state. */
export interface CommandOutcome<TResult> {
  /** Value returned to the caller of `CommandBus.run`. */
  readonly result: TResult;
  /**
   * Snapshot recorded as the audit `stateBefore`. Overrides `capture()` when both
   * are present — lets a command that computes before+after in one pass supply both.
   */
  readonly before?: AuditState;
  /**
   * Snapshot recorded as the audit `stateAfter`. Omit/`null` when there is nothing to record.
   * `null` is not a removal marker: a removal's after-state may come out as `{ reason }` (a
   * code saying why the record went) or `{ extensions }` (hook notes), and a reader tells a
   * removal by the entry's action (`specs/conventions/audit-state.md` §8). A port caller's
   * code is never part of it: it is {@link Command.callerSource}, recorded in its own column
   * (issue #2672).
   */
  readonly after?: AuditState;
  /**
   * When true, the bus commits the transaction and returns the result but writes
   * NO audit entry — for a command whose `run` decided not to mutate (a no-op
   * business outcome). Keeps "no write ⇒ no audit row" honest.
   */
  readonly skipAudit?: boolean;
}

/**
 * A named sensitive write. `capture` reads pre-state (audit `stateBefore`),
 * `run` performs the write and returns the result + after-state, and `event`
 * optionally declares a domain event dispatched once on commit.
 */
export interface Command<TResult = unknown> {
  /** Stable dot-namespaced action, e.g. `product.update`, `credit_limit.adjust`. */
  readonly action: string;
  /**
   * The hookable action this Command runs as, when it differs from its audit
   * `action` (issue #1887; `specs/186-aggregate-ports/` research R-24.6). One
   * write reachable through several audit actions — `order.place`,
   * `order.place_on_behalf`, `order.place_via_api_key` — declares one hookable
   * action, and each of those Commands sets `hookAction: 'order.place'`; the
   * hook data says which path it was.
   *
   * The hook key (`hookAction ?? action`) is what `beforeCommit` hooks,
   * `afterCommit` handlers and their outbox rows, the field-rule check, the
   * projection step, `extensions` claims, the buyer-self-service declaration
   * and the hook-cycle bound key on. The audit entry, the domain event and
   * command middleware (`admit`, `observe`, the action filters) keep `action`.
   * Omit it when the two are the same, which is almost always.
   */
  readonly hookAction?: string;
  /** Polymorphic type of the affected object, e.g. `product`. */
  readonly objectType: string;
  /** Id of the affected object (or the operation id for a composite/bulk command). */
  readonly objectId: string;

  /** Optional pre-state capture, on the transactional em. Returns the audit `stateBefore`. */
  capture?(ctx: CommandContext): Promise<AuditState>;

  /** The domain write. MUST use `ctx.em`. Returns the caller result and the audit after-state. */
  run(ctx: CommandContext): Promise<CommandOutcome<TResult>>;

  /** Optional domain event, dispatched exactly once after commit (dropped on rollback). */
  event?(result: TResult): CommandEvent | undefined;

  /**
   * The data a `beforeCommit` hook receives (`specs/176-command-hooks-outbox/`
   * FR-018, FR-023). Required when `action` is declared hookable: the bus
   * refuses a hooked Command without it (`500 COMMAND_HOOK_DATA_MISSING`).
   * Called after `run`, so it reads the uncommitted result. Held in memory and
   * never stored, so it may carry values.
   */
  hookData?(result: TResult): unknown;

  /**
   * The data an `afterCommit` row stores (176 P3, FR-030, FR-031):
   * `audit-state.md` list 1 only — ids, codes, booleans, counts, dates, field
   * names. Required when `action` is declared hookable with `afterCommit` and a
   * present handler is registered (`500 COMMAND_HOOK_DATA_MISSING` otherwise);
   * called after `run`, once per Command — not at all when it answered
   * `skipAudit` and no hook noted a write — and refused with a 500 that names the
   * offending keys when a value is nested, longer than a code or has
   * whitespace in it. `organizationId`, when present, is also the row's routing:
   * the handler runs in a scope pinned to that Organization.
   */
  outboxData?(result: TResult): OutboxData & { readonly organizationId?: string | null };

  /**
   * The code of the integration that asked for this write through an aggregate
   * port (`specs/186-aggregate-ports/` R-4, D-293.6), `aggregateCommandSourceSchema`'s
   * shape. The bus records it as the entry's own `callerSource`, beside the
   * actor and never inside the after-state, so it cannot replace a field of the
   * record that is called `source` (issue #2672). It is recorded on every entry
   * this Command writes, one that holds only hook notes included, and a Command
   * that answers `skipAudit` with no notes records nothing.
   *
   * Set by `withCallerOptions`; a child Command run through `ctx.run` does not
   * inherit it. The bus refuses a value outside the shape with
   * `422 VALIDATION_FAILED` before the Command is captured or run. Middleware
   * and hooks do not see it.
   */
  readonly callerSource?: string;

  /**
   * Caller-supplied extension input, keyed by module id (FR-018, FR-019). Each
   * hook sees only its own module's key; a key no present hook module on this
   * action claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before any
   * write.
   */
  readonly extensions?: Readonly<Record<string, unknown>>;

  /**
   * This Command is a buyer's own storefront write (`specs/193-admin-form-extensions/`
   * D-300.10): a registration or an invitation acceptance. An anonymous
   * storefront request resolves to a `system` actor, which nothing can tell
   * apart from a worker, so the root Command says what it is, and every child
   * it runs inherits it. The platform's field-rule check then skips the write,
   * as it skips a customer acting for itself.
   *
   * Honoured only on an actor with no acting admin whose kind is `system` or
   * `customer`; on an admin, an API key or an impersonating admin it is
   * ignored. It grants nothing else: no gate, guard or audit reads it.
   *
   * The claim is the grant the kernel minted for this Command's own action
   * (`specs/189-command-middleware/` D-296.14, issue #2172): the module whose
   * manifest lists the action in `buyerSelfServiceActions` receives it from
   * `ctx.buyerSelfServiceGrant(action)` while it registers and sets it here.
   * Anything else — a bare `true` (accepted before 0.114.0), a copy, another
   * module's grant — is refused `500 COMMAND_BUYER_SELF_SERVICE_UNBOUND` before
   * admission. A child inherits a bound claim and needs no grant of its own.
   */
  readonly buyerSelfService?: BuyerSelfServiceGrant;

  /**
   * The owner's seam for a slot projection (`specs/193-admin-form-extensions/`
   * issue #2080, D-300.73; `contracts/hookable-writers.md` §4 item 6). Required
   * only of a Command whose action a field set's writer registers with
   * `derivedInput: true`: the bus answers a present projection that reaches a
   * Command without it with `500 COMMAND_FIELD_INPUT_MISSING`.
   */
  readonly fieldInput?: CommandFieldInput;

  /**
   * The erasure grant this Command runs under (`specs/189-command-middleware/`
   * D-296.12, issue #2171): set only by the factory of a declared erasure, to
   * the grant its module received from `ctx.erasureGrant(action)` while it
   * registered. A declared erasure without it, and a grant on any other
   * Command — another action, another module's erasure, a copy — is refused
   * `500 COMMAND_ERASURE_UNBOUND` before admission. Only a bound erasure passes
   * a catch-all or prefix `admit` (D-296.11), and so do the Commands it runs as
   * children, which need no grant of their own.
   */
  readonly erasure?: ErasureGrant;
}

/**
 * How the Command Bus reads and extends a writer's input for a slot projection
 * (issue #2080, D-300.73). The input is the owner's, captured in its factory's
 * closure; this is the one way the platform reaches it.
 */
export interface CommandFieldInput {
  /** The field-set values the caller set on this Command, keyed by field key; keys outside the set omitted. */
  sent(): Readonly<Record<string, unknown>>;
  /**
   * Merge platform-derived values into the input, as if the caller had sent
   * them. Called once, before `capture` and `run`, only with keys the writer
   * `writes`. Parses each value with the schema the owner's route holds that key
   * to, and throws when one fails.
   */
  derive(values: Readonly<Record<string, unknown>>): void;
}
