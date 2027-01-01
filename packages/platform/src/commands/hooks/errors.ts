import { COMMAND_HOOK_MAX_DEPTH, ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '../../http/error-envelope.js';

/**
 * Command-hook errors (`specs/176-command-hooks-outbox/` FR-012, FR-016,
 * FR-019, FR-022, FR-023; `contracts/command-hooks-api.md` §2).
 *
 * Two families. The **composition** refusals below are thrown while the
 * registry is sealed — after the last module registered, before any boot hook
 * — so a deployment that cannot be ordered or that hooks something nobody
 * offers never serves a request. Every one names the modules, the hook id and
 * the action, because that is all an operator reading a refused boot has.
 *
 * The **run-time** refusals are `HttpError`s the Command Bus throws inside the
 * Command's transaction, so the write rolls back with them.
 */

/** `<module>#<id>`, the spelling every message and the execution plan use. */
export function hookLabel(moduleId: string, hookId: string): string {
  return `${moduleId}#${hookId}`;
}

/** A hook on an action no composed module declares hookable. */
export class UndeclaredHookableActionError extends Error {
  constructor(
    readonly moduleId: string,
    readonly hookId: string,
    readonly action: string,
  ) {
    super(
      `[command-hooks] module '${moduleId}' registers hook '${hookId}' on '${action}', which no ` +
        'composed module declares hookable. A hook attaches only to an action its owner lists in ' +
        "its manifest's `hookableActions` and publishes as a ref in @endora-commerce/contracts — " +
        'check the ref, and that the module owning the action is composed.',
    );
    this.name = 'UndeclaredHookableActionError';
  }
}

/** A hook for a phase the owner's declaration does not offer. */
export class HookPhaseNotOfferedError extends Error {
  constructor(
    readonly moduleId: string,
    readonly hookId: string,
    readonly action: string,
    readonly phase: string,
    readonly owner: string,
    readonly offered: readonly string[],
  ) {
    super(
      `[command-hooks] module '${moduleId}' registers hook '${hookId}' on '${action}' for ` +
        `'${phase}', but its owner '${owner}' offers only ${offered.map((p) => `'${p}'`).join(', ')}. ` +
        'The phases are part of the owner’s published contract; ask the owner to offer the phase.',
    );
    this.name = 'HookPhaseNotOfferedError';
  }
}

/** One action declared hookable by two modules. */
export class DuplicateHookableActionError extends Error {
  constructor(
    readonly action: string,
    readonly owners: readonly string[],
    readonly hooks: readonly string[],
  ) {
    super(
      `[command-hooks] '${action}' is declared hookable by ${owners.map((o) => `'${o}'`).join(' and ')}. ` +
        'An action has one owner — the module whose Command writes it.' +
        (hooks.length > 0 ? ` Hooks registered on it: ${hooks.join(', ')}.` : ''),
    );
    this.name = 'DuplicateHookableActionError';
  }
}

/** One module registering two hooks with one id. */
export class DuplicateCommandHookError extends Error {
  constructor(
    readonly moduleId: string,
    readonly hookId: string,
    readonly action: string,
  ) {
    super(
      `[command-hooks] module '${moduleId}' registers hook '${hookId}' twice (the second on ` +
        `'${action}'). A hook id is unique within its module.`,
    );
    this.name = 'DuplicateCommandHookError';
  }
}

/** A hook module whose manifest dependencies do not reach the action's owner. */
export class HookOwnerNotDependedOnError extends Error {
  constructor(
    readonly moduleId: string,
    readonly hookId: string,
    readonly action: string,
    readonly owner: string,
  ) {
    super(
      `[command-hooks] module '${moduleId}' registers hook '${hookId}' on '${action}', owned by ` +
        `'${owner}', but '${owner}' is not among '${moduleId}'s dependencies. Add '${owner}' to its ` +
        'manifest `dependencies`: a hook runs inside the owner’s write, so the owner must be installed ' +
        'and ordered before it.',
    );
    this.name = 'HookOwnerNotDependedOnError';
  }
}

/** Two hook modules on one action and phase that no dependency path and no deployment order rank. */
export class UnorderedCommandHooksError extends Error {
  constructor(
    readonly action: string,
    readonly phase: string,
    readonly modules: readonly [string, string],
    readonly hooks: readonly string[],
  ) {
    const [a, b] = modules;
    super(
      `[command-hooks] modules '${a}' and '${b}' both hook '${action}' (${phase}: ${hooks.join(', ')}), ` +
        'and neither depends on the other, so nothing decides which runs first. Either make one ' +
        "depend on the other in its manifest, or declare the order in the deployment's " +
        `divergence.ts: commandHookOrder: { '${action}': ['${a}', '${b}'] } — first runs first.`,
    );
    this.name = 'UnorderedCommandHooksError';
  }
}

/** A deployment order that contradicts a dependency path. */
export class CommandHookOrderContradictionError extends Error {
  constructor(
    readonly action: string,
    readonly declared: readonly string[],
    readonly dependency: { readonly before: string; readonly after: string },
  ) {
    super(
      `[command-hooks] the deployment's commandHookOrder for '${action}' (${declared.join(' → ')}) ` +
        `runs '${dependency.after}' before '${dependency.before}', but '${dependency.after}' depends ` +
        `on '${dependency.before}', so '${dependency.before}' runs first. The dependency graph is the ` +
        'order; commandHookOrder only breaks ties it leaves open. Remove or reverse the entry.',
    );
    this.name = 'CommandHookOrderContradictionError';
  }
}

/**
 * The optional readability subclass for a veto (R-9). Any `HttpError` vetoes;
 * this one only says so at the throw. The code must be one the hook's module
 * declares in `errorCodes` and translates.
 */
export class CommandHookRefusal extends HttpError {}

// ---- run-time refusals ----------------------------------------------------

export function extensionUnclaimed(action: string, keys: readonly string[]): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED,
    `No present hook module on '${action}' claims the extension input ${keys.map((k) => `'${k}'`).join(', ')}.`,
    keys.map((key) => ({
      path: `extensions.${key}`,
      issue: `no present module hooks '${action}' under this key`,
    })),
  );
}

export function hookCycle(action: string, chain: readonly string[]): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.COMMAND_HOOK_CYCLE,
    chain.includes(action)
      ? `Command hook cycle: '${action}' reappears in its own hook chain (${[...chain, action].join(' → ')}).`
      : `Command hook nesting deeper than ${COMMAND_HOOK_MAX_DEPTH} (${[...chain, action].join(' → ')}).`,
  );
}

export function hookDataMissing(action: string, member: 'hookData' | 'outboxData' = 'hookData'): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.COMMAND_HOOK_DATA_MISSING,
    `The Command '${action}' is declared hookable and supplies no ${member}.`,
  );
}

/**
 * A present slot projection reached a Command that does not implement
 * `fieldInput` (`specs/193-admin-form-extensions/` issue #2080, D-300.73). An
 * owner defect — the seal refuses a projection onto a writer that did not
 * register `derivedInput`, and the owner's writer test holds the Command — so
 * a 500, before anything is written.
 */
export function fieldInputMissing(action: string, hook: string): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.COMMAND_FIELD_INPUT_MISSING,
    `The Command '${action}' implements no fieldInput, and the slot projection of '${hook}' derives a value into it.`,
  );
}

/**
 * The owner's `fieldInput.derive` refused a derived value (issue #2080,
 * D-300.73): the slot module's `project` produced a value outside core's
 * contract. Names each projection that derived on the Command and its core
 * key, never a value.
 */
export function fieldProjectionInvalid(action: string, derived: readonly { readonly hook: string; readonly key: string }[]): HttpError {
  return new HttpError(
    500,
    ERROR_CODES.FIELD_PROJECTION_INVALID,
    `The owner of '${action}' refused a value derived by a slot projection: ` +
      derived.map(({ hook, key }) => `'${hook}' onto '${key}'`).join(', ') +
      '. The projection produces a value outside the core field’s contract.',
  );
}

/**
 * Two modules list one action in `buyerSelfServiceActions`
 * (`specs/193-admin-form-extensions/` D-300.10, issue #2027). The action has
 * one owner, so the composition refuses rather than picking one.
 */
export class DuplicateBuyerSelfServiceActionError extends Error {
  constructor(
    readonly action: string,
    readonly moduleIds: readonly string[],
  ) {
    super(
      `[command-hooks] buyer self-service action '${action}' is declared by ${moduleIds.map((id) => `'${id}'`).join(' and ')}. ` +
        'An action is the owner module’s: only the module that runs it lists it in buyerSelfServiceActions.',
    );
    this.name = 'DuplicateBuyerSelfServiceActionError';
  }
}

/**
 * A Command set `buyerSelfService` on an action no composed module lists
 * in `buyerSelfServiceActions` (D-300.10, issue #2027). Thrown before the
 * Command runs, so nothing is written: the flag skips the field-rule check,
 * and an undeclared opt-out — a worker, an import, a callback — fails closed.
 * A defect, not a client error, so it answers 500.
 */
export class UndeclaredBuyerSelfServiceActionError extends Error {
  constructor(readonly action: string) {
    super(
      `[command-hooks] the Command '${action}' sets buyerSelfService, and no composed module lists '${action}' in ` +
        'its manifest buyerSelfServiceActions. Declare the action in its owner’s manifest, or drop the flag.',
    );
    this.name = 'UndeclaredBuyerSelfServiceActionError';
  }
}

/**
 * A `fieldSlotHook` declares `projects` in a composition that mounts no form
 * registry (issue #2203). The projection step is attached through the form
 * registry, so without one the projection would never apply; the composition
 * refuses before the boot phase instead. Names every module and hook, in the
 * registry's sorted order.
 */
export class SlotProjectionWithoutFormRegistryError extends Error {
  constructor(readonly projections: readonly { readonly moduleId: string; readonly hookId: string }[]) {
    const [only] = projections;
    super(
      (projections.length === 1 && only !== undefined
        ? `[kernel] module '${only.moduleId}' declares a slot projection (hook '${only.hookId}')`
        : `[kernel] ${projections.map(({ moduleId, hookId }) => `module '${moduleId}' (hook '${hookId}')`).join(', ')} declare slot projections`) +
        ', but this composition root mounts no form registry.',
    );
    this.name = 'SlotProjectionWithoutFormRegistryError';
  }
}

/** Why a Command's `hookAction` was refused (issue #1887). */
export type InvalidHookActionReason = 'syntax' | 'namespace' | 'undeclared';

/**
 * A Command set a `hookAction` the bus cannot accept (issue #1887): not
 * hookable-action syntax, in another namespace than its audit `action`, or —
 * on a bus with a hook registry — declared hookable by no composed module.
 * The Command carries no owner module and nothing declares an audit action,
 * so the namespace (the leading segment, `order` in `order.place_on_behalf`)
 * is what ties hook identity to admission identity; the declaration catches
 * a typo that would otherwise run no hooks at all. Thrown before the Command
 * runs, so nothing is written. A defect, not a client error, so it answers 500.
 */
export class InvalidHookActionError extends Error {
  constructor(
    readonly action: string,
    readonly hookAction: string,
    readonly reason: InvalidHookActionReason,
  ) {
    const why = {
      syntax: 'which is not a hookable action (lower-case, dot-separated, at least two segments)',
      namespace: `which is not in the namespace '${action.split('.')[0]}' of its audit action`,
      undeclared: "which no composed module lists in its manifest's hookableActions",
    }[reason];
    super(
      `[command-hooks] the Command '${action}' sets hookAction '${hookAction}', ${why}. A hookAction names ` +
        'the hookable action its owner declares, in the same namespace as the audit action; omit it when ' +
        'the two are the same.',
    );
    this.name = 'InvalidHookActionError';
  }
}
