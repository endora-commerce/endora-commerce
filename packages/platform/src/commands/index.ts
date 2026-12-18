/**
 * Command Bus core layer (feature 054 — Uniform Write Auditing & Undo,
 * Constitution Principle XIII). Peer of `events/`, `tenancy/`, `http/`,
 * `kernel/`; becomes the `./commands` subpath of `@endora-commerce/platform`
 * (feature 080, D-160.1/D-160.7), and that subpath is the boundary a future
 * `@endora-commerce/commands` would take (D-160.6).
 *
 * **This barrel is a package boundary in waiting, so it carries this
 * directory's symbols and nothing else.** Three of the shapes a consumer needs
 * to use it come from elsewhere and stay there: `AuditPort`
 * (`@endora-commerce/platform/kernel`) is `recordAuditFromContext`'s first
 * argument, `TenantContext` (`…/tenancy`) is `actorFromContext`'s, and
 * `EventBase` (`…/events`) is what a {@link CommandEvent} carries. Re-exporting
 * one of them here to save a consumer an import line spends the split option
 * for a convenience.
 *
 * **What is on it is decided by `contracts/host-package.md` §1.3, not by what
 * happens to be here** (T042f, applying T042c's rule to this directory for the
 * first time). §1.3 rows 5, 12 and 33 are all **P**, and the 177 module reaches
 * into this directory name **ten** distinct symbols between them; the barrel
 * carried 27.
 *
 * So the rule is the kernel barrel's: a symbol is here when §1.3 records a
 * module taking it from a **P** file, or when it is the argument, return or
 * thrown shape of one of those. Two groups are deliberately absent and a future
 * author will look for them:
 *
 *  - **the bus's construction** — `CommandBusOptions` and
 *    `CommandRequestMeta`. A composition root builds the one {@link CommandBus},
 *    which reads request metadata from the ambient platform scope unless a
 *    resolver is supplied (issue #997); a module resolves
 *    `commandBus` from the container and calls `run`. The class travels because
 *    75 module files name it in a constructor signature or a cradle field.
 *  - **the command registry**, which this barrel exported until T042f pruned it
 *    and !897 deleted outright. D-163 settled it: the registry was read by
 *    **nothing** in `src/`, and both consumers its own header named had been
 *    wrong since it was created — `check:command-coverage` decides coverage
 *    syntactically and never imported it, and the undo affordance reads
 *    `op.reversible`, a column. The question it appeared to raise for a
 *    packaged module — *a central list of every module's actions* — is real and
 *    lives four tables away, in `audit_logs/action-catalog.ts`, whose
 *    `RECENT_ACTIVITY_ACTIONS` silently drops a package's row from the
 *    dashboard. Publishing a list with no reader would have answered nothing.
 */
export {
  type Command,
  /** {@link Command.run}'s parameter; its `actor` is a {@link CommandActor}. */
  type CommandContext,
  /** {@link Command.run}'s return shape. */
  type CommandOutcome,
  /** {@link Command.event}'s return shape, and the audit snapshot type. */
  type CommandEvent,
  type AuditState,
  /** What {@link resolveCommandActor} returns and what a Command's `ctx.actor` is. */
  type CommandActor,
  /** {@link Command.fieldInput}'s shape: a `derivedInput` writer's seam for a slot projection (issue #2080). */
  type CommandFieldInput,
} from './command.js';
/** Row 5's "+5" — both derive the actor server-side, never from a request body. */
export { resolveCommandActor, actorFromContext } from './actor.js';
/** Row 5's second-largest symbol — 51 reaches — plus its own input shape. */
export { recordAuditFromContext, type AuditFromContextInput } from './audit-from-context.js';
/**
 * Issues #1961, #2672 — what every aggregate port applies to the Command it
 * runs: the caller's `source` as `Command.callerSource` and its extension
 * input, and the `422` for a malformed `source`. Each owner module kept a copy
 * of its own until then.
 */
export { withCallerOptions, assertCallerSource, type CallerOptions } from './caller-options.js';
/**
 * Rows 5 and 33 — the class 75 module files name. `FieldRuleProbe` is the
 * argument of its `checkFieldRules` (`specs/193-admin-form-extensions/`
 * D-300.95): a dry run asks the field-rule check a real run would ask.
 */
export { CommandBus, type FieldRuleProbe } from './command-bus.js';
/**
 * The stored-revert undo (US2). `applyUndo`'s argument and return shapes travel
 * with it; `UndoStatus`, `RevertConflict` and `RevertConflictReason` are members
 * of {@link UndoResult} that its one consumer reads structurally.
 */
export {
  applyUndo,
  type RevertRecord,
  type RevertHandlers,
  type UndoResult,
} from './reversible.js';
/**
 * `beforeCommit` command hooks (`specs/176-command-hooks-outbox/` P2,
 * `contracts/command-hooks-api.md` §2) — the shapes a hook author writes
 * against: the entry `ctx.commandHooks` takes, the context a hook receives, the
 * veto class and the origin accessor spec 178's owner-side check reads. The
 * `afterCommit` shapes travel with them: a handler registered through the same
 * seam is delivered by the transactional outbox (P3).
 *
 * The composition refusals are here because they are what a hook module's
 * author meets when a deployment will not boot, and a `@throws` a reader
 * cannot name is one they cannot look up. The registry itself is
 * `./composition`'s: a root builds it, a module never does.
 */
export type {
  CommandHookContext,
  BeforeCommitHook,
  CommandHookEntry,
  AfterCommitContext,
  AfterCommitHandler,
} from './hooks/types.js';
export {
  CommandHookRefusal,
  UndeclaredHookableActionError,
  HookPhaseNotOfferedError,
  DuplicateHookableActionError,
  DuplicateCommandHookError,
  HookOwnerNotDependedOnError,
  UnorderedCommandHooksError,
  CommandHookOrderContradictionError,
} from './hooks/errors.js';
export { currentCommandHookOrigin, type CommandHookOrigin } from './hooks/origin.js';
/**
 * `afterCommit` delivery (176 P3): what a handler throws to dead-letter its
 * row at once instead of being retried.
 */
export { PermanentOutboxFailure } from './outbox/errors.js';
/**
 * Command middleware (`specs/189-command-middleware/` P1,
 * `contracts/command-middleware-api.md` §2, §3, §5): the shapes a middleware
 * author writes against — the entry `ctx.commandMiddleware` takes, what `admit`
 * and `observe` receive, the refusal class and the origin accessor — and the
 * composition refusals, for the reason the hook refusals above are here. The
 * registry is `./composition`'s: a root builds it, a module never does.
 */
export type {
  CommandAdmissionMeta,
  CommandAdmitHandler,
  CommandMiddlewareCallContext,
  CommandMiddlewareEntry,
  CommandMiddlewareOrigin,
  CommandObserveHandler,
  CommandRunEntry,
  CommandRunOutcome,
} from './middleware/types.js';
export {
  CommandRefusedError,
  type CommandRefusalStatus,
  /** D-296.11 — what the retention sweep logs a refused erasure by. */
  isCommandAdmissionRefusal,
  UndeclaredCommandMiddlewareError,
  UnregisteredCommandMiddlewareError,
  CommandMiddlewarePhaseMismatchError,
  DuplicateCommandMiddlewareError,
  CommandMiddlewareOriginError,
  UnorderedCommandMiddlewareError,
  CommandMiddlewareOrderContradictionError,
  StaleCommandMiddlewareOrderError,
} from './middleware/errors.js';
export { currentCommandMiddlewareOrigin } from './middleware/origin.js';
/**
 * Erasure grants (`specs/189-command-middleware/` D-296.12, FR-064): the token
 * an erasure Command carries as `Command.erasure`, which its module receives
 * from `ctx.erasureGrant(action)`, and the composition refusal of a grant asked
 * for an undeclared or a foreign erasure. The registry is `./composition`'s: a
 * root builds it, a module never does.
 */
export { type ErasureGrant, ErasureGrantCompositionError } from './erasure-grant.js';
/**
 * Buyer-self-service grants (`specs/189-command-middleware/` D-296.14,
 * FR-065): the token a buyer's own storefront Command carries as
 * `Command.buyerSelfService`, which its module receives from
 * `ctx.buyerSelfServiceGrant(action)`, and the composition refusal of a grant
 * asked for an undeclared or a foreign action. The registry is
 * `./composition`'s: a root builds it, a module never does.
 */
export { type BuyerSelfServiceGrant, BuyerSelfServiceGrantCompositionError } from './buyer-self-service-grant.js';
/**
 * Buyer-self-service call grants (`specs/189-command-middleware/` D-296.15,
 * FR-067): the composition refusal of a `buyerSelfServiceCalls` entry or ask a
 * module may not make, or of an owner's check of an action it does not own.
 * The grant type is `@endora-commerce/contracts`' `BuyerSelfServiceCallGrant`,
 * which the port signatures name; the registry is `./composition`'s.
 */
export { BuyerSelfServiceCallGrantCompositionError } from './buyer-self-service-call-grant.js';
