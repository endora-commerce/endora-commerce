import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { AuditPort } from '../kernel/ports/audit.js';
import { currentRequestIdentifiesNobody, currentRequestMeta, currentRequestSession } from '../kernel/scope.js';
import { refuseWriteInPolicyParticipant } from '../kernel/policies/frame.js';
import { forkScopedEm } from '../tenancy/scoped-em.js';
import { getTenantContext } from '../tenancy/tenant-context.js';
import { HttpError } from '../http/error-envelope.js';
import type { EventBus } from '../events/bus.js';
import { aggregateCommandSourceSchema, COMMAND_HOOK_MAX_DEPTH, hookableActionRe, outboxDataViolations } from '@endora-commerce/contracts';
import { NO_KEPT_NETWORK_DETAILS, recordsNetworkDetails, resolveCommandActor } from './actor.js';
import { invalidCallerSource } from './caller-options.js';
import type { AuditState, Command, CommandActor, CommandContext } from './command.js';
import { buyerSelfServiceUnbound, type BuyerSelfServiceGrant, type BuyerSelfServiceGrantRegistry } from './buyer-self-service-grant.js';
import { asWriter, outsideGuard } from '../db/module-write-guard.js';
import { erasureUnbound, type ErasureGrantRegistry } from './erasure-grant.js';
import {
  InvalidHookActionError,
  UndeclaredBuyerSelfServiceActionError,
  extensionUnclaimed,
  hookCycle,
  hookDataMissing,
} from './hooks/errors.js';
import { runWithFieldPermissionChecker } from './hooks/field-permission.js';
import { runWithCommandHookOrigin } from './hooks/origin.js';
import type { CommandHookRegistry } from './hooks/registry.js';
import type { FieldProjectionRun, FieldRuleCheck } from './hooks/types.js';
import { middlewareLabel, middlewareReentry } from './middleware/errors.js';
import { currentCommandMiddlewareOrigin } from './middleware/origin.js';
import type { CommandMiddlewareRegistry } from './middleware/registry.js';
import type { CommandAdmissionMeta, CommandRunEntry, CommandRunOutcome } from './middleware/types.js';
import { CommandOutboxEntry } from './outbox/command-outbox-entry.entity.js';
import type { OutboxWakePort } from './outbox/wake.js';

/**
 * CommandBus (feature 054 — Constitution Principle XIII).
 *
 * The single, guaranteed audit-writing path for sensitive writes. `run`:
 *  1. resolves the actor from the ambient TenantContext (fail-closed);
 *  2. opens ONE `EventBus.run` scope so any emitted event is buffered;
 *  3. forks the scoped EM and runs the whole command inside `em.transactional`;
 *  4. captures before-state, performs the write, records exactly one audit entry
 *     on the same transactional em, and buffers the domain event;
 *  5. on commit, the buffered event dispatches exactly once; on rollback, the
 *     audit row and the event are both gone (FR-003).
 *
 * A Command may run **child** Commands through `ctx.run(child)` (feature 170,
 * research R-22): steps 4 and 5 apply to each child on the parent's `em`, actor
 * and event scope, so every Command records its own entry and all of them
 * commit or roll back together.
 *
 * **`beforeCommit` command hooks** (`specs/176-command-hooks-outbox/` P2,
 * `contracts/command-hooks-api.md` §4) run between the write and the audit
 * entry, for a Command whose action an owner declared hookable:
 * `capture → run → hooks → audit entry → event → commit`. Each present hook
 * (its module switched on, asked per call) runs in order on the same `em` and
 * actor, may run children through its own `ctx.run`, and vetoes by throwing —
 * the bus does not catch, so the whole Command rolls back. What a hook noted
 * it wrote lands in the owner's one entry as names under
 * `stateAfter.extensions.<moduleId>.changedFields`.
 *
 * **The projection step** (`specs/193-admin-form-extensions/` issue #2080,
 * D-300.73) is a platform step, not a hook phase. For a Command whose action a
 * present slot module projects onto (`fieldSlotHook`'s `projects`), it runs
 * after the `extensions` check and before `capture`: it derives the core values
 * from the slot values and hands them to the owner's `fieldInput.derive`, so
 * `run` writes them as caller input. Its agreement check runs first in the
 * `beforeCommit` phase, before the field-rule check.
 *
 * **`afterCommit` handlers** (P3, FR-030 – FR-033) are not run here at all.
 * After the audit entry and the buffered event, the bus persists one
 * `command_outbox` row per present handler on the same `em`, from the owner's
 * `outboxData` held to `audit-state.md` list 1 — so the rows commit with the
 * write or not at all — and once the transaction has committed, it asks the
 * injected wake-up to enqueue the drain, without waiting and without failing
 * the write if Redis does not answer. The drain delivers each row at least
 * once, in a scope pinned to the row's Organization.
 *
 * **Command middleware** (`specs/189-command-middleware/` P1,
 * `contracts/command-middleware-api.md` §4) runs inside the bus, so it sees
 * every Command, children included — which a wrap of the public object never
 * could. Each present `admit` whose filter matches is asked before the Command
 * does anything: the root after the actor is resolved and before the
 * transaction opens, a child at `execute` entry after the hook-cycle check and
 * before the `extensions` check. A refusal is thrown like any child failure,
 * so the refused Command wrote nothing and recorded nothing. After the run
 * settles — committed, rolled back or refused — every present `observe` whose
 * filter matches any attempted Command receives a names-only summary,
 * detached from the caller. A middleware that runs a Command is refused
 * (`COMMAND_MIDDLEWARE_REENTRY`). With no middleware composed, none of this
 * allocates or awaits anything (FR-035). A declared erasure, and every Command
 * under one, is admitted only by an `admit` that lists its action exactly —
 * never by `'*'` or a prefix (D-296.11, FR-063); `observe` still sees it.
 *
 * **Erasure grants** (D-296.12, FR-064, issue #2171). An erasure is one only
 * when it carries the grant the composition minted for its action
 * (`Command.erasure`): a declared erasure without it, and a grant on any other
 * Command, is refused `COMMAND_ERASURE_UNBOUND` — the root before admission
 * and before the transaction, a child before its admission — whether or not
 * middleware is composed. Only a bound erasure starts the lineage its children
 * pass catch-all admission under; they need no grant of their own.
 *
 * **Buyer-self-service grants** (D-296.14, FR-065, issue #2172). A
 * `buyerSelfService` claim is one only when it is the grant the composition
 * minted for the Command's hook key, for the module whose manifest lists it:
 * a claim on an action no manifest lists is refused
 * `UndeclaredBuyerSelfServiceActionError`, and any other unbound claim — a
 * bare `true`, a copy, another module's grant — `COMMAND_BUYER_SELF_SERVICE_UNBOUND`,
 * at the same points as an unbound erasure and by `checkFieldRules` alike.
 * Only a bound claim starts the buyer-self-service lineage.
 *
 * **Hook key and audit action** (issue #1887). Everything hook-facing above —
 * the hooks, the projection step, the field-rule check, `extensions` claims,
 * outbox rows and the hook-cycle bound — is keyed on the Command's hook key,
 * `hookAction ?? action`. The audit entry, the domain event and middleware
 * keep the audit `action`.
 *
 * **The caller's code** (issue #2672). A Command an aggregate port runs
 * carries the code its caller named itself with as `callerSource`; the bus
 * refuses a malformed one `422 VALIDATION_FAILED` at `execute` entry, before
 * anything is captured or run, and records it as the entry's own
 * `callerSource`, beside the actor — never inside the after-state. Children do
 * not inherit it.
 */

/**
 * What {@link CommandBus.checkFieldRules} is asked about
 * (`specs/193-admin-form-extensions/` D-300.95, issue #2156): the identity of
 * the Command a caller would run, and the hook data that Command's `hookData`
 * would return. Nothing here is written anywhere.
 */
export interface FieldRuleProbe {
  /** The audit action of the Command the probe stands for. */
  readonly action: string;
  /** Its `hookAction`, when it sets one; the check is keyed on `hookAction ?? action`. */
  readonly hookAction?: string;
  readonly objectType: string;
  readonly objectId: string;
  /** What `Command.hookData` would return for the write. */
  readonly data: unknown;
  /**
   * The Command's `buyerSelfService` claim (D-300.10): the grant its owner
   * received from `ctx.buyerSelfServiceGrant` (189 D-296.14). Bound exactly as
   * `run` binds it, so the dry run and the run agree.
   */
  readonly buyerSelfService?: BuyerSelfServiceGrant;
}

/** Optional per-request metadata (correlation id + client info) stamped onto audit rows. */
export interface CommandRequestMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface CommandBusOptions {
  /**
   * Resolves ambient request metadata (X-Request-Id, client IP/UA) for the audit
   * row, when a Command runs inside an HTTP request. Returns `undefined` for
   * worker/system runs.
   *
   * Defaults to the metadata of the current platform scope (issue #997), which
   * the request-scope hook fills from the request and every non-HTTP scope
   * leaves empty. Both composition roots rely on that default; a bus composed
   * without it recorded every entry with no IP, user agent or request id.
   * Injectable only so a test can supply its own.
   */
  getRequestMeta?: () => CommandRequestMeta | undefined;
  /**
   * The composed command-hook registry (176 P2). Both composition roots pass
   * the one they hand `composeModules`; a bus without one runs no hooks and
   * refuses every `extensions` key, since nothing can claim it.
   */
  hooks?: CommandHookRegistry;
  /**
   * The drain's post-commit wake-up (176 P3), called once after a commit that
   * wrote outbox rows. Both composition roots pass one built on their Redis
   * connection; without one the rows still commit and the scheduled tick
   * delivers them.
   */
  outboxWake?: OutboxWakePort;
  /**
   * The composed command-middleware registry (189 P1). Both composition roots
   * pass the one they hand `composeModules`; a bus without one, or with a
   * sealed one holding no entries, runs exactly as it did before middleware
   * existed.
   */
  middleware?: CommandMiddlewareRegistry;
  /**
   * The composed erasure-grant registry (189 D-296.12). Both composition roots
   * pass the one they hand `composeModules`, which seals it from the declared
   * erasures. A bus without one binds no grant: a Command carrying one is
   * refused, and no action is a declared erasure beyond the middleware
   * registry's.
   */
  erasureGrants?: ErasureGrantRegistry;
  /**
   * The composed buyer-self-service grant registry (189 D-296.14). Both
   * composition roots pass the one they hand `composeModules`, which seals it
   * from the manifests' `buyerSelfServiceActions`. A bus without one binds no
   * claim: every `buyerSelfService` is refused.
   */
  buyerSelfServiceGrants?: BuyerSelfServiceGrantRegistry;
  /**
   * The audit object types whose entries keep the request's IP address and
   * user agent when written in a request that identifies nobody, or outside
   * one (issue #2574). Both composition roots pass the composed manifests'
   * `keepNetworkDetailsObjectTypes` (`keepNetworkDetailsObjectTypesFrom`). A bus
   * without it keeps them for no object type: every such entry leaves both
   * columns empty.
   */
  keepNetworkDetailsObjectTypes?: ReadonlySet<string>;
}

/**
 * The platform's recovery path is never subject to `admit` (FR-014, research
 * R-14): an admission rule that refuses everything must not be able to refuse
 * the Command that switches its own module off. Still observed.
 * `lifecycle/commands/activation.commands.ts` owns the action.
 */
export const ADMISSION_EXEMPT_ACTIONS: readonly string[] = Object.freeze(['module.activation.set']);
const EXEMPT = new Set(ADMISSION_EXEMPT_ACTIONS);

/** One attempted Command, as the run record accumulates it (FR-020). */
interface RunEntryDraft {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly depth: number;
  readonly viaHook: boolean;
  refused: boolean;
  recorded: boolean;
  notedFields: Readonly<Record<string, readonly string[]>>;
}

/** What `observe` will be told about one run; kept only when an observer is composed. */
interface RunRecord {
  readonly entries: RunEntryDraft[];
  /** The last refusal thrown, so the outcome can tell a refusal that ended the run from a caught one. */
  refusal: { readonly error: unknown; readonly middleware: string; readonly code: string } | null;
}

/** What one `CommandBus.run` accumulates across its parent and children. */
interface RunState {
  outboxRows: number;
  /** Present only on a run with middleware composed. */
  readonly middleware?: CommandMiddlewareRegistry;
  readonly record?: RunRecord;
  rootEntry?: RunEntryDraft | undefined;
}

/**
 * Where a Command sits in its chain: the actions of every Command above it,
 * and whether the chain passed through a hook. Cycles and depth are bounded
 * only for hook-induced nesting (FR-022) — an owner's own children are its
 * business, as they were before hooks existed.
 */
interface Lineage {
  /** The audit actions above, as `admit` middleware sees them (189 FR-011). */
  readonly ancestors: readonly string[];
  /**
   * The hook keys above, one per ancestor (issue #1887). The cycle check runs
   * on these, so a hook that runs a sibling Command with another audit action
   * and the same hook key is a cycle. Internal: never handed to middleware.
   */
  readonly hookKeys: readonly string[];
  readonly viaHook: boolean;
  /**
   * A Command at or above this point carried a bound `buyerSelfService`
   * (`specs/193-admin-form-extensions/` D-300.10): the flag reaches every child.
   */
  readonly buyerSelfService: boolean;
  /**
   * A Command at or above this point is a bound erasure
   * (`specs/189-command-middleware/` D-296.11, D-296.12): only an `admit` that
   * lists a child's action exactly may refuse it, since a refused child fails
   * the erasure. Set only by a Command whose grant the bus bound. Internal,
   * like `hookKeys`: never handed to middleware.
   */
  readonly underErasure: boolean;
}

const ROOT_LINEAGE: Lineage = { ancestors: [], hookKeys: [], viaHook: false, buyerSelfService: false, underErasure: false };

/**
 * The action a Command's hooks are keyed on: its `hookAction` when set, else
 * its audit action (issue #1887). Everything a hook module sees or claims
 * follows this; the audit entry, the event and middleware keep `action`.
 */
function hookKey(command: Pick<Command<unknown>, 'action' | 'hookAction'>): string {
  return command.hookAction ?? command.action;
}

/**
 * Refuse a `hookAction` that cannot be what its owner meant (issue #1887):
 * not hookable-action syntax, outside its audit action's namespace (the
 * leading segment — the Command names no owner module, and nothing declares
 * an audit action, so the namespace is the one owner both strings share), or,
 * on a bus with a registry, declared hookable by no composed module, which a
 * typo would otherwise turn into a Command that silently runs no hooks.
 */
function assertHookAction(command: Pick<Command<unknown>, 'action' | 'hookAction'>, hooks: CommandHookRegistry | undefined): void {
  const hookAction = command.hookAction;
  if (hookAction === undefined) return;
  if (!hookableActionRe.test(hookAction)) throw new InvalidHookActionError(command.action, hookAction, 'syntax');
  if (hookAction.split('.')[0] !== command.action.split('.')[0]) {
    throw new InvalidHookActionError(command.action, hookAction, 'namespace');
  }
  if (hooks !== undefined && hooks.declaration(hookAction) === undefined) {
    throw new InvalidHookActionError(command.action, hookAction, 'undeclared');
  }
}

/** A noted change is a field name: list 1 of `audit-state.md`, never a value. */
const NOTED_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

export class CommandBus {
  constructor(
    private readonly orm: MikroORM,
    private readonly audit: AuditPort,
    private readonly events: EventBus,
    private readonly options: CommandBusOptions = {},
  ) {}

  /** Execute a command: one scoped-fork transaction, exactly one audit row, ≤1 buffered event. */
  async run<TResult>(command: Command<TResult>): Promise<TResult> {
    // `specs/188-policy-points/` FR-005 — a policy participant decides and never
    // writes. First, so a participant never reaches middleware `admit` either.
    refuseWriteInPolicyParticipant('CommandBus.run');
    // Fail-closed: no ambient TenantContext ⇒ throws before any write (Principle XI).
    const actor = resolveCommandActor();
    // D-296.12 — an unbound erasure is refused before root admission and before
    // the transaction, with or without middleware composed.
    this.boundErasure(command);
    // D-296.14 — so is an unbound buyer-self-service claim.
    this.boundBuyerSelfService(command, hookKey(command));
    // 189 FR-035 — with no middleware composed this is the whole difference
    // from the bus before middleware existed: one check, no allocation.
    const middleware = this.options.middleware;
    if (middleware !== undefined && (middleware.hasAdmit || middleware.hasObserve)) {
      return this.runWithMiddleware(middleware, command, actor);
    }
    const meta = (this.options.getRequestMeta ?? currentRequestMeta)() ?? {};

    const state: RunState = { outboxRows: 0 };
    const result = await this.events.run(async () => {
      const scoped: EntityManager = forkScopedEm(this.orm);
      return scoped.transactional(async (em) => this.execute(command, em, actor, meta, state));
    });
    this.wakeOutbox(state);
    return result;
  }

  /**
   * Runs the field-rule check `run` would run in `beforeCommit` for `probe`;
   * writes nothing (`specs/193-admin-form-extensions/` D-300.95, research R-39).
   *
   * It repeats `execute`'s order up to the check and nothing else: the actor,
   * failing closed without a tenant; the `hookAction` check; the binding of a
   * `buyerSelfService` claim (D-296.14); the projection step's `derive` (a probe
   * carries no `extensions`) and, where that derives a run, its agreement check
   * on a non-transactional read fork; then the field-rule check of the hook
   * key, given the projection. No `admit` is asked, no module hook runs, and no
   * audit entry, outbox row or event is written. A refusal is the `HttpError`
   * `run` throws: `422 FIELD_RULE_VIOLATION` or `403 FIELD_WRITE_FORBIDDEN`.
   *
   * What it cannot say is what `run` would decide past the check: other
   * modules' `beforeCommit` hooks and `admit` middleware may still refuse.
   */
  async checkFieldRules(probe: FieldRuleProbe): Promise<void> {
    const actor = resolveCommandActor();
    const hooks = this.options.hooks;
    assertHookAction(probe, hooks);
    const key = hookKey(probe);
    const buyerSelfService = this.boundBuyerSelfService(probe, key);
    if (hooks === undefined) return;
    await this.checkFieldStage({
      key,
      objectType: probe.objectType,
      objectId: probe.objectId,
      data: probe.data,
      extensions: undefined,
      // Read only, and forked only when a projection has an agreement to check.
      em: () => forkScopedEm(this.orm),
      actor,
      buyerSelfService,
      projection: hooks.projectionSource(key)?.derive({ action: key, extensions: undefined, fieldInput: undefined }),
      fieldRuleCheck: hooks.fieldRuleCheck(key),
    });
  }

  /**
   * Whether `command` is a bound erasure (`specs/189-command-middleware/`
   * D-296.12, FR-064); refuses `COMMAND_ERASURE_UNBOUND` when it is not bound
   * and claims to be one — it carries a grant that is not the one minted for
   * its action, or its action is a declared erasure and it carries none. Fail
   * closed: a bus without a grant registry binds nothing. Allocates nothing.
   */
  private boundErasure(command: Pick<Command<unknown>, 'action' | 'erasure'>): boolean {
    const grants = this.options.erasureGrants;
    if (command.erasure !== undefined) {
      if (grants?.isBound(command) === true) return true;
      throw erasureUnbound(command.action, 'forged');
    }
    if (grants?.isErasure(command.action) === true || this.options.middleware?.isErasure(command.action) === true) {
      throw erasureUnbound(command.action, 'missing');
    }
    return false;
  }

  /**
   * Whether `subject` carries a bound buyer-self-service claim
   * (`specs/193-admin-form-extensions/` D-300.10, #2027;
   * `specs/189-command-middleware/` D-296.14, FR-065). The claim skips the
   * field-rule check, so it is refused unless it is the grant minted for the
   * hook key: on an action no manifest lists, `UndeclaredBuyerSelfServiceActionError`;
   * on a declared one, anything but its grant — a bare `true`, a copy, another
   * module's — `COMMAND_BUYER_SELF_SERVICE_UNBOUND`. Fail closed: a bus without
   * a grant registry binds nothing. `run`, `execute` and {@link checkFieldRules}
   * each ask it at their own point in their order. Allocates nothing.
   */
  private boundBuyerSelfService(subject: { readonly buyerSelfService?: unknown }, key: string): boolean {
    const claim = subject.buyerSelfService;
    if (claim === undefined) return false;
    const grants = this.options.buyerSelfServiceGrants;
    if (grants?.isBound(key, claim) === true) return true;
    if (!(grants?.isDeclared(key) === true || this.options.hooks?.isBuyerSelfServiceAction(key) === true)) {
      throw new UndeclaredBuyerSelfServiceActionError(key);
    }
    throw buyerSelfServiceUnbound(key, claim);
  }

  /**
   * The field stage of `beforeCommit`, shared by `run` and {@link checkFieldRules}
   * (D-300.95): where the projection step derived a run, its agreement check
   * (issue #2080, D-300.73), then the field-rule check of the hook key (FR-041),
   * which reports a refusal on a derived key at the slot's path. `em` is asked
   * for only when there is an agreement to check.
   */
  private async checkFieldStage(stage: {
    readonly key: string;
    readonly objectType: string;
    readonly objectId: string;
    readonly data: unknown;
    readonly extensions: Readonly<Record<string, unknown>> | undefined;
    readonly em: () => EntityManager;
    readonly actor: CommandActor;
    readonly buyerSelfService: boolean;
    readonly projection: FieldProjectionRun | undefined;
    readonly fieldRuleCheck: FieldRuleCheck | undefined;
  }): Promise<void> {
    const { key, objectType, objectId, data, actor, projection, fieldRuleCheck } = stage;
    if (projection !== undefined) {
      await projection.agree({ action: key, objectType, objectId, data, extensions: stage.extensions, em: stage.em(), actor });
    }
    if (fieldRuleCheck !== undefined) {
      await fieldRuleCheck({
        action: key,
        objectType,
        objectId,
        data,
        actor,
        buyerSelfService: stage.buyerSelfService,
        ...(projection !== undefined && projection.projected.size > 0 ? { projected: projection.projected } : {}),
      });
    }
  }

  /**
   * Committed. A wake-up for rows that might still have rolled back would send
   * the drain looking for nothing, so it is asked for only after the commit —
   * and neither awaited nor allowed to fail the write: the rows are in
   * Postgres, and the scheduled tick delivers them if this never reaches Redis.
   */
  private wakeOutbox(state: RunState): void {
    if (state.outboxRows > 0 && this.options.outboxWake) {
      const wake = this.options.outboxWake;
      void outsideGuard(() =>
        Promise.resolve()
          .then(() => wake.wake())
          .catch(() => undefined),
      );
    }
  }

  /**
   * `run` with middleware composed: the root is admitted before the
   * transaction opens (research R-3), and the run is observed once it settled,
   * whichever way (FR-020, FR-021).
   */
  private async runWithMiddleware<TResult>(
    middleware: CommandMiddlewareRegistry,
    command: Command<TResult>,
    actor: CommandActor,
  ): Promise<TResult> {
    // FR-015 — an admission rule running a matching Command would be admitted
    // again without end, and an observer running one is a writer.
    const origin = currentCommandMiddlewareOrigin();
    if (origin !== undefined) throw middlewareReentry(middlewareLabel(origin.moduleId, origin.id), command.action);
    // Issue #1887 — the root is admitted before `execute`, so it is checked first here.
    assertHookAction(command, this.options.hooks);
    const meta = (this.options.getRequestMeta ?? currentRequestMeta)() ?? {};
    const record: RunRecord | undefined = middleware.hasObserve ? { entries: [], refusal: null } : undefined;
    const state: RunState = { outboxRows: 0, middleware, ...(record ? { record } : {}) };
    const started = record ? performance.now() : 0;
    const rootMeta = admissionMeta(command, actor, meta, ROOT_LINEAGE);
    let committed = false;
    let thrown: unknown;
    try {
      state.rootEntry = await this.admit(command, rootMeta, ROOT_LINEAGE, state);
      const result = await this.events.run(async () => {
        const scoped: EntityManager = forkScopedEm(this.orm);
        return scoped.transactional(async (em) => this.execute(command, em, actor, meta, state, ROOT_LINEAGE, true));
      });
      committed = true;
      this.wakeOutbox(state);
      return result;
    } catch (err) {
      thrown = err;
      throw err;
    } finally {
      if (record) middleware.scheduleObserve(runOutcome(rootMeta, record, committed, thrown, performance.now() - started));
    }
  }

  /**
   * Ask the present, matching `admit` middlewares about one Command and record
   * the attempt. Throws the first refusal, so a refused child fails its parent
   * as any child failure does. Returns the Command's run-record entry.
   */
  private async admit<TResult>(
    command: Command<TResult>,
    meta: CommandAdmissionMeta | (() => CommandAdmissionMeta),
    lineage: Lineage,
    state: RunState,
  ): Promise<RunEntryDraft | undefined> {
    const middleware = state.middleware!;
    const entry: RunEntryDraft | undefined = state.record
      ? {
          action: command.action,
          objectType: command.objectType,
          objectId: command.objectId,
          depth: lineage.ancestors.length,
          viaHook: lineage.viaHook,
          refused: false,
          recorded: false,
          notedFields: NO_NOTES,
        }
      : undefined;
    if (entry) state.record!.entries.push(entry);
    if (!middleware.hasAdmit || EXEMPT.has(command.action)) return entry;
    const answer = middleware.admit(typeof meta === 'function' ? meta() : meta, lineage.underErasure);
    const refusal = answer instanceof Promise ? await answer : answer;
    if (refusal === null) return entry;
    if (entry) entry.refused = true;
    if (state.record) {
      state.record.refusal = { error: refusal.error, middleware: refusal.middleware, code: refusal.error.code };
    }
    throw refusal.error;
  }

  /**
   * One Command on an open transaction and event scope: capture, run, its one
   * audit entry, its buffered event. The parent and each child it runs through
   * `ctx.run` take this same path on the same `em`, actor and metadata.
   */
  private async execute<TResult>(
    command: Command<TResult>,
    em: EntityManager,
    actor: CommandActor,
    meta: CommandRequestMeta,
    state: RunState,
    lineage: Lineage = ROOT_LINEAGE,
    isRoot = false,
  ): Promise<TResult> {
    // Issue #2672 — the caller's code is a code, whoever built the Command: a
    // port checked it already, a Command built by hand is checked here, before
    // anything else, so a refused one is not admitted, captured or run.
    if (command.callerSource !== undefined && !aggregateCommandSourceSchema.safeParse(command.callerSource).success) {
      throw invalidCallerSource();
    }
    const hooks = this.options.hooks;
    // Issue #1887 — before the key is used for anything, so a refused
    // hookAction is not admitted, captured or run.
    assertHookAction(command, hooks);
    // D-296.12 — before admission, so an unbound erasure is never admitted,
    // captured or run; the root was checked in `run` already.
    const erasure = this.boundErasure(command);
    const key = hookKey(command);
    // D-296.14 — likewise an unbound buyer-self-service claim; the root was
    // checked in `run` already.
    const buyerSelfService = this.boundBuyerSelfService(command, key);
    if (lineage.viaHook && (lineage.hookKeys.includes(key) || lineage.ancestors.length >= COMMAND_HOOK_MAX_DEPTH)) {
      throw hookCycle(key, lineage.hookKeys);
    }
    // 189 FR-010 — a child is admitted after the hook-cycle check and before
    // anything else; the root was admitted before its transaction opened.
    const entry = isRoot
      ? state.rootEntry
      : state.middleware
        ? await this.admit(command, () => admissionMeta(command, actor, meta, lineage), lineage, state)
        : undefined;
    // FR-019 — before capture, so a refused extension costs no write.
    this.assertExtensionsClaimed(command);
    // `specs/193-admin-form-extensions/` issue #2080, D-300.73 — the projection
    // step: a present slot module's projection is derived into the owner's
    // input before `capture`, so `run`, the audit state, the hook data and the
    // field-rule check see it as caller input. An action with no projection
    // costs one map lookup.
    const projection = hooks?.projectionSource(key)?.derive({
      action: key,
      extensions: command.extensions,
      fieldInput: command.fieldInput,
    });

    const below: Lineage = {
      ancestors: [...lineage.ancestors, command.action],
      hookKeys: [...lineage.hookKeys, key],
      viaHook: lineage.viaHook,
      // D-300.10, D-296.14 — a bound claim only; its children inherit it.
      buyerSelfService: lineage.buyerSelfService || buyerSelfService,
      // D-296.11, D-296.12 — a bound erasure only; its children inherit it.
      underErasure: lineage.underErasure || erasure,
    };
    const ctx: CommandContext = {
      em,
      actor,
      run: (child) => this.execute(child, em, actor, meta, state, below),
    };
    const captured = command.capture ? await command.capture(ctx) : null;
    const { result, before, after, skipAudit } = await command.run(ctx);

    const noted = hooks
      ? await this.runBeforeCommitHooks(hooks, command, result, em, actor, meta, state, below, projection)
      : undefined;

    // A hook's noted write is a write, and an entry names it even when the owner
    // decided its own part was a no-op (`skipAudit`): then the entry is the
    // hooks' alone — no owner state, only `{ extensions }`, names only.
    const anyNotes = [...(noted?.values() ?? [])].some((fields) => fields.size > 0);
    const wrote = !skipAudit || anyNotes;
    if (wrote) {
      // Issues #2502, #2574 — a customer-caused entry, and one written in a
      // request that identifies nobody about an object type no composed module
      // keeps, records the request id and neither the IP nor the user agent
      // (`audit-state.md` §7).
      const network = recordsNetworkDetails(
        actor,
        command.objectType,
        this.options.keepNetworkDetailsObjectTypes ?? NO_KEPT_NETWORK_DETAILS,
        { session: currentRequestSession(), identifiesNobody: currentRequestIdentifiesNobody() },
      );
      this.audit.recordWithin(em, {
        action: command.action,
        objectType: command.objectType,
        objectId: command.objectId,
        actorAdminUserId: actor.actorAdminUserId,
        impersonatedCustomerAccountId: actor.impersonatedCustomerAccountId,
        actorCustomerAccountId: actor.actorCustomerAccountId ?? null,
        // Issue #2672 — its own column, on every entry this Command writes.
        callerSource: command.callerSource ?? null,
        stateBefore: skipAudit ? null : (before ?? captured ?? null),
        stateAfter: withNotedChanges(skipAudit ? null : (after ?? null), noted),
        ipAddress: network ? (meta.ipAddress ?? null) : null,
        userAgent: network ? (meta.userAgent ?? null) : null,
        requestId: meta.requestId ?? null,
      });
      if (entry) entry.recorded = true;
    }
    if (entry && anyNotes) entry.notedFields = notedFieldNames(noted!);

    const evt = command.event?.(result);
    if (evt) this.events.emit(evt.eventName, evt.payload);

    // Issue #2252 — a row announces a write; when there was none, no handler is told.
    if (hooks && wrote) state.outboxRows += this.writeOutboxRows(hooks, command, result, em, actor, meta);

    return result;
  }

  /**
   * For a Command that wrote something, or whose hook noted a write: one
   * `command_outbox` row per present `afterCommit` handler of `command`'s
   * action, persisted on the Command's `em` (FR-030). The data is the owner's
   * `outboxData`, refused unless it is `audit-state.md` list 1 (FR-031) — the
   * refusal names the keys and never their values, and rolls the Command back.
   * Returns how many rows it persisted.
   */
  private writeOutboxRows<TResult>(
    hooks: CommandHookRegistry,
    command: Command<TResult>,
    result: TResult,
    em: EntityManager,
    actor: CommandActor,
    meta: CommandRequestMeta,
  ): number {
    const key = hookKey(command);
    const present = hooks.afterCommit(key).filter((handler) => hooks.isPresent(handler.moduleId));
    if (present.length === 0) return 0;
    if (!command.outboxData) throw hookDataMissing(key, 'outboxData');
    const data = command.outboxData(result);
    const violations = outboxDataViolations(data);
    if (violations.length > 0) {
      throw new Error(
        `[command-hooks] the owner of '${key}' returned outbox data that is not audit-state.md list 1: ` +
          violations.map((violation) => `'${violation.key}' (${violation.issue})`).join(', ') +
          '. An outbox row is platform-global and stores ids, codes, booleans, counts, dates and field names ' +
          'only; a handler re-reads anything else through the owner after the commit.',
      );
    }
    const organizationId = typeof data.organizationId === 'string' ? data.organizationId : null;
    for (const handler of present) {
      const row = new CommandOutboxEntry();
      // The hook key: the drain refuses a row whose action is not its handler's.
      row.action = key;
      row.objectType = command.objectType;
      row.objectId = command.objectId;
      row.organizationId = organizationId;
      row.hookModule = handler.moduleId;
      row.hookId = handler.id;
      row.data = data;
      row.actorKind = actor.kind;
      row.actorAdminUserId = actor.actorAdminUserId;
      row.impersonatedCustomerAccountId = actor.impersonatedCustomerAccountId;
      row.actorCustomerAccountId = actor.actorCustomerAccountId ?? null;
      row.requestId = meta.requestId ?? null;
      em.persist(row);
    }
    return present.length;
  }

  /** Every `extensions` key belongs to a present hook module on this action, or 422. */
  private assertExtensionsClaimed<TResult>(command: Command<TResult>): void {
    const keys = Object.keys(command.extensions ?? {});
    if (keys.length === 0) return;
    const hooks = this.options.hooks;
    const action = hookKey(command);
    const claimants = hooks?.claimants(action) ?? new Set<string>();
    const unclaimed = keys
      .filter((key) => !(claimants.has(key) && hooks!.isPresent(key)))
      .sort();
    if (unclaimed.length > 0) throw extensionUnclaimed(action, unclaimed);
  }

  /**
   * The present `beforeCommit` hooks of `command`'s action, in order, each with
   * its origin set. Returns what they noted, per module.
   *
   * `specs/193-admin-form-extensions/` FR-041 — the platform's field-rule
   * check runs first, before every module hook, when a field set lists this
   * action as a writer and carries a rule. It runs on an action no module may
   * hook too (a rule-check-only writer, FR-113), which is why it is asked
   * before the "no hooks" return. An action with neither is untouched: its
   * hook data is not even computed.
   *
   * Issue #2080 (D-300.73) — where the projection step ran, its agreement
   * check runs before the field-rule check, and the field-rule check reports a
   * refusal on a derived key at the slot's path.
   */
  private async runBeforeCommitHooks<TResult>(
    hooks: CommandHookRegistry,
    command: Command<TResult>,
    result: TResult,
    em: EntityManager,
    actor: CommandActor,
    meta: CommandRequestMeta,
    state: RunState,
    below: Lineage,
    projection: FieldProjectionRun | undefined,
  ): Promise<ReadonlyMap<string, ReadonlySet<string>> | undefined> {
    const key = hookKey(command);
    const present = hooks.beforeCommit(key).filter((hook) => hooks.isPresent(hook.moduleId));
    const fieldRuleCheck = hooks.fieldRuleCheck(key);
    if (present.length === 0 && fieldRuleCheck === undefined && projection === undefined) return undefined;
    if (!command.hookData) throw hookDataMissing(key);
    const data = command.hookData(result);
    await this.checkFieldStage({
      key,
      objectType: command.objectType,
      objectId: command.objectId,
      data,
      extensions: command.extensions,
      em: () => em,
      actor,
      buyerSelfService: below.buyerSelfService,
      projection,
      fieldRuleCheck,
    });
    if (present.length === 0) return undefined;
    const noted = new Map<string, Set<string>>();
    const viaHook: Lineage = { ...below, viaHook: true };
    // Issue #2103 — `fieldSlotHook` asks a `writePermission` of the checker the
    // field-rule check asks, the form registry's, which no hook context carries.
    const permissionChecker = hooks.fieldPermissionChecker();
    for (const hook of present) {
      await runWithFieldPermissionChecker(permissionChecker, () =>
        runWithCommandHookOrigin({ moduleId: hook.moduleId, hookId: hook.id, action: key }, () =>
          asWriter(hook.moduleId, () => hook.handler({
            action: key,
            objectType: command.objectType,
            objectId: command.objectId,
            data,
            extension: command.extensions?.[hook.moduleId],
            em,
            actor,
            module: { id: hook.moduleId },
            run: (child) => this.execute(child, em, actor, meta, state, viaHook),
            noteAuditChanges: (fields) => {
              for (const field of fields) {
                if (typeof field !== 'string' || !NOTED_FIELD_RE.test(field)) {
                  throw new Error(
                    `[command-hooks] hook '${hook.moduleId}#${hook.id}' noted ${JSON.stringify(field)} on ` +
                      `'${key}', which is not a field name. noteAuditChanges takes the names ` +
                      'of the fields a hook wrote, never their values (specs/conventions/audit-state.md).',
                  );
                }
              }
              const set = noted.get(hook.moduleId) ?? new Set<string>();
              for (const field of fields) set.add(field);
              noted.set(hook.moduleId, set);
            },
          })),
        ),
      );
    }
    return noted;
  }
}

const NO_NOTES: Readonly<Record<string, readonly string[]>> = Object.freeze({});

/** What `admit` sees of one Command (FR-011): metadata only, frozen, no data and no `em`. */
function admissionMeta<TResult>(
  command: Command<TResult>,
  actor: CommandActor,
  meta: CommandRequestMeta,
  lineage: Lineage,
): CommandAdmissionMeta {
  const tenant = getTenantContext();
  return Object.freeze({
    action: command.action,
    objectType: command.objectType,
    objectId: command.objectId,
    actor: Object.freeze({ ...actor }),
    organizationId: tenant?.mode === 'single-org' ? (tenant.organizationId ?? null) : null,
    requestMeta: Object.freeze({
      requestId: meta.requestId ?? null,
      ipAddress: meta.ipAddress ?? null,
      userAgent: meta.userAgent ?? null,
    }),
    lineage: Object.freeze({
      ancestors: Object.freeze([...lineage.ancestors]),
      depth: lineage.ancestors.length,
      viaHook: lineage.viaHook,
    }),
  });
}

/** Per hook module, the sorted names it noted — `audit-state.md` list 1, never a value. */
function notedFieldNames(noted: ReadonlyMap<string, ReadonlySet<string>>): Readonly<Record<string, readonly string[]>> {
  const names: Record<string, readonly string[]> = {};
  for (const [moduleId, fields] of [...noted].sort(([a], [b]) => a.localeCompare(b))) {
    if (fields.size > 0) names[moduleId] = Object.freeze([...fields].sort());
  }
  return Object.freeze(names);
}

/** The frozen summary `observe` receives (FR-020). */
function runOutcome(
  root: CommandAdmissionMeta,
  record: RunRecord,
  committed: boolean,
  thrown: unknown,
  durationMs: number,
): CommandRunOutcome {
  const refusal = !committed && record.refusal !== null && record.refusal.error === thrown ? record.refusal : null;
  const commands: CommandRunEntry[] = record.entries.map((entry) =>
    Object.freeze({
      action: entry.action,
      objectType: entry.objectType,
      objectId: entry.objectId,
      depth: entry.depth,
      viaHook: entry.viaHook,
      refused: entry.refused,
      audited: committed && entry.recorded,
      notedFields: entry.notedFields,
    }),
  );
  return Object.freeze({
    root,
    committed,
    refusal: refusal === null ? null : Object.freeze({ middleware: refusal.middleware, code: refusal.code }),
    errorCode: committed ? null : thrown instanceof HttpError ? thrown.code : 'INTERNAL_ERROR',
    durationMs,
    commands: Object.freeze(commands),
  });
}

/**
 * The owner's after-state with the hooks' noted fields merged in, as names:
 * `extensions.<moduleId>.changedFields`, sorted. Unchanged when nothing was
 * noted; a `null` after-state becomes `{ extensions }`.
 */
function withNotedChanges(
  after: AuditState,
  noted: ReadonlyMap<string, ReadonlySet<string>> | undefined,
): AuditState {
  const entries = [...(noted ?? new Map<string, ReadonlySet<string>>())].filter(([, fields]) => fields.size > 0);
  if (entries.length === 0) return after;
  const base = after ?? {};
  const existing = (base['extensions'] ?? {}) as Record<string, unknown>;
  const extensions: Record<string, unknown> = { ...existing };
  for (const [moduleId, fields] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    extensions[moduleId] = { changedFields: [...fields].sort() };
  }
  return { ...base, extensions };
}
