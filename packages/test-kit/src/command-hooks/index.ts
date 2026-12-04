/**
 * `@endora-commerce/test-kit/command-hooks` — the owner-side proof for a
 * hookable Command, and a recording hook for the hook-author side
 * (`specs/176-command-hooks-outbox/` T027, T036; research R-19).
 *
 * There is no static check for "a Command declared hookable supplies its
 * data": the bus refuses one that does not at run time
 * (`500 COMMAND_HOOK_DATA_MISSING`), and this helper turns that refusal into a
 * red test in the owner's own suite. `contracts/command-hooks-api.md` §6 asks
 * every owner to call it from each declared Command's tests.
 */

import { AssertionError } from 'node:assert';
import { outboxDataViolations, type BuyerSelfServiceCallGrant, type HookableActionRef, type OutboxData } from '@endora-commerce/contracts';
import type { BuyerSelfServiceGrant, Command, CommandHookContext, CommandHookEntry } from '@endora-commerce/platform/commands';
import { BuyerSelfServiceCallGrantRegistry, BuyerSelfServiceGrantRegistry, CommandHookRegistry } from '@endora-commerce/platform/composition';

export interface ExpectHookableCommandOptions<TResult> {
  /**
   * A result to feed `hookData` and `outboxData`. With it the helper also holds
   * the outbox data to `audit-state.md` list 1 — scalars or arrays of scalars,
   * never a nested object — and to the sentinels below.
   */
  readonly result?: TResult;
  /** Values that must not appear in the outbox data (a name, a tax id, an e-mail). */
  readonly sentinels?: readonly string[];
}

function fail(message: string): never {
  throw new AssertionError({ message });
}

/**
 * Fail unless `command` is a Command `ref` may be hooked on: same hook key
 * (`hookAction ?? action`) and object type, `hookData` for a `beforeCommit`
 * declaration, `outboxData` for an `afterCommit` one, and — given a result —
 * outbox data that is list 1 only.
 */
export function expectHookableCommand<TResult>(
  command: Command<TResult>,
  ref: HookableActionRef<unknown, OutboxData>,
  options: ExpectHookableCommandOptions<TResult> = {},
): void {
  // The ref names the Command's hook key — `hookAction` when set, else the
  // audit action — exactly as the bus looks the hooks up (issue #1887).
  if (command.hookAction !== undefined) {
    if (command.hookAction !== ref.action) {
      fail(
        `expectHookableCommand: the Command's hook action is '${command.hookAction}' (audit action ` +
          `'${command.action}'), the ref declares '${ref.action}'.`,
      );
    }
  } else if (command.action !== ref.action) {
    fail(`expectHookableCommand: the Command's action is '${command.action}', the ref declares '${ref.action}'.`);
  }
  if (command.objectType !== ref.objectType) {
    fail(
      `expectHookableCommand: '${ref.action}' declares object type '${ref.objectType}', the Command ` +
        `records '${command.objectType}'.`,
    );
  }
  if (ref.phases.includes('beforeCommit') && typeof command.hookData !== 'function') {
    fail(
      `expectHookableCommand: '${ref.action}' is declared hookable for beforeCommit and the Command ` +
        'supplies no hookData — the bus answers every hooked run with 500 COMMAND_HOOK_DATA_MISSING.',
    );
  }
  if (ref.phases.includes('afterCommit') && typeof command.outboxData !== 'function') {
    fail(
      `expectHookableCommand: '${ref.action}' is declared hookable for afterCommit and the Command ` +
        'supplies no outboxData.',
    );
  }
  if (!('result' in options)) return;
  const result = options.result as TResult;
  if (command.hookData) command.hookData(result);
  if (!command.outboxData) return;
  const data = command.outboxData(result);
  // The bus's own guard (FR-031), so an owner whose test is green is an owner
  // whose hooked Command the bus does not refuse.
  const violations = outboxDataViolations(data);
  if (violations.length > 0) {
    fail(
      `expectHookableCommand: '${ref.action}' outbox data is not list 1: ` +
        violations.map((violation) => `'${violation.key}' (${violation.issue})`).join(', ') +
        '. Outbox rows carry ids, codes, booleans, counts, dates and field names ' +
        '(specs/conventions/audit-state.md list 1); a handler re-reads anything else through the owner.',
    );
  }
  const serialised = JSON.stringify(data);
  for (const sentinel of options.sentinels ?? []) {
    if (serialised.includes(sentinel)) {
      fail(`expectHookableCommand: '${ref.action}' outbox data carries the sentinel ${JSON.stringify(sentinel)}.`);
    }
  }
}

/** One call a recording hook saw. */
export interface RecordedCommandHookCall {
  readonly action: string;
  readonly objectId: string;
  readonly data: unknown;
  readonly extension: unknown;
}

export interface RecordingCommandHooks {
  /** Every call, in order, across every entry this recorder built. */
  readonly calls: RecordedCommandHookCall[];
  /**
   * A `beforeCommit` entry on `ref` that records its call and then runs `then`
   * (which may write, run a child or veto). Hand the result to `ctx.commandHooks`.
   */
  on<TData>(
    ref: HookableActionRef<TData, OutboxData>,
    options?: { readonly id?: string; readonly then?: (ctx: CommandHookContext<TData>) => Promise<void> | void },
  ): Extract<CommandHookEntry<HookableActionRef<TData, OutboxData>>, { phase: 'beforeCommit' }>;
}

/** A recorder for a fixture hook module's `beforeCommit` hooks. */
export function recordingCommandHooks(): RecordingCommandHooks {
  const calls: RecordedCommandHookCall[] = [];
  return {
    calls,
    on(ref, options = {}) {
      return {
        id: options.id ?? `record-${ref.action.replace(/[._]+/g, '-')}`,
        on: ref,
        phase: 'beforeCommit',
        handler: async (ctx) => {
          calls.push({ action: ref.action, objectId: ctx.objectId, data: ctx.data, extension: ctx.extension });
          await options.then?.(ctx);
        },
      };
    },
  };
}

/** What {@link sealedCommandHookRegistry} composes: the declarations, the graph and the hooks. */
export interface SealedCommandHookRegistryInput {
  /** The owners' declarations, as `hookableActionsFrom(manifests)` derives them. */
  readonly hookableActions: ReadonlyArray<{
    readonly moduleId: string;
    readonly action: string;
    readonly objectType: string;
    readonly phases: ReadonlyArray<'beforeCommit' | 'afterCommit'>;
  }>;
  /** Each hook module's transitive dependencies; the owner must be among them. */
  readonly moduleDependencies: Readonly<Record<string, readonly string[]>>;
  /** The hooks, per registering module, in registration order. */
  readonly hooks: ReadonlyArray<{ readonly moduleId: string; readonly entries: readonly CommandHookEntry[] }>;
  readonly commandHookOrder?: Readonly<Record<string, readonly string[]>>;
  /** Presence per call; defaults to every module present. */
  readonly isPresent?: (moduleId: string) => boolean;
  /**
   * The owners' `buyerSelfServiceActions`, as `buyerSelfServiceActionsFrom(manifests)`
   * derives them (`specs/193-admin-form-extensions/` D-300.10, #2027). The bus
   * refuses `Command.buyerSelfService` on any action not listed here, so an
   * owner whose Command sets it passes its manifest's list — and seals
   * {@link sealedBuyerSelfServiceGrants} with the same list, which mints the
   * grant the Command carries (`specs/189-command-middleware/` D-296.14).
   */
  readonly buyerSelfServiceActions?: ReadonlyArray<{ readonly moduleId: string; readonly action: string }>;
}

/**
 * A command-hook registry composed and sealed the way `composeModules` seals
 * the platform's — for an owner's unit test that runs its Command on a real
 * `CommandBus` (`new CommandBus(orm, audit, events, { hooks })`) without
 * composing the platform. Every composition refusal is the platform's own.
 */
export function sealedCommandHookRegistry(input: SealedCommandHookRegistryInput): CommandHookRegistry {
  const registry = new CommandHookRegistry(input.isPresent ? { isPresent: input.isPresent } : {});
  for (const { moduleId, entries } of input.hooks) registry.register(moduleId, entries);
  registry.seal({
    hookableActions: input.hookableActions.map((declaration) => ({ ...declaration, phases: [...declaration.phases] })),
    moduleDependencies: input.moduleDependencies,
    commandHookOrder: input.commandHookOrder ?? {},
    ...(input.buyerSelfServiceActions === undefined ? {} : { buyerSelfServiceActions: input.buyerSelfServiceActions }),
  });
  return registry;
}

/** What {@link sealedBuyerSelfServiceGrants} sealed: hand `registry` to the bus, `grantOf(action)` to the factory. */
export interface SealedBuyerSelfServiceGrants {
  /** Pass as the bus's `buyerSelfServiceGrants`. */
  readonly registry: BuyerSelfServiceGrantRegistry;
  /** The grant minted for a declared action, as its owner's `ctx.buyerSelfServiceGrant(action)` answers it. */
  grantOf(action: string): BuyerSelfServiceGrant;
}

/**
 * A buyer-self-service grant registry sealed the way `composeModules` seals the
 * platform's (`specs/189-command-middleware/` D-296.14), for an owner's unit
 * test that runs a buyer's own Command on a real `CommandBus` without composing
 * the platform: `new CommandBus(orm, audit, events, { hooks, buyerSelfServiceGrants: registry })`
 * and the factory given `grantOf(action)`. Seal it with the list the hook
 * registry is sealed with. A grant from it binds on that bus only, never on a
 * composed one.
 */
export function sealedBuyerSelfServiceGrants(
  declarations: ReadonlyArray<{ readonly moduleId: string; readonly action: string }>,
): SealedBuyerSelfServiceGrants {
  const registry = new BuyerSelfServiceGrantRegistry();
  registry.seal(declarations);
  return {
    registry,
    grantOf(action) {
      const owner = declarations.find((declaration) => declaration.action === action);
      if (owner === undefined) {
        throw new AssertionError({
          message: `sealedBuyerSelfServiceGrants: '${action}' is not one of the actions this registry was sealed with.`,
        });
      }
      return registry.grant(owner.moduleId, action);
    },
  };
}

/** What {@link sealedBuyerSelfServiceCallGrants} seals: the owners' actions and the callers' calls. */
export interface SealedBuyerSelfServiceCallGrantsInput {
  /** The owners' `buyerSelfServiceActions`, as `buyerSelfServiceActionsFrom(manifests)` derives them. */
  readonly owners: ReadonlyArray<{ readonly moduleId: string; readonly action: string }>;
  /**
   * The callers' `buyerSelfServiceCalls`. `edges` are the caller's manifest
   * edges the composer judges the owner against; absent, the action's owner
   * alone — the edge a real caller already declares to resolve the port.
   */
  readonly calls: ReadonlyArray<{ readonly moduleId: string; readonly action: string; readonly edges?: readonly string[] }>;
}

/** What {@link sealedBuyerSelfServiceCallGrants} sealed. */
export interface SealedBuyerSelfServiceCallGrants {
  /** Pass to `composeModuleForTest` as `buyerSelfServiceCallGrantRegistry`. */
  readonly registry: BuyerSelfServiceCallGrantRegistry;
  /** The caller's grant, as its `ctx.buyerSelfServiceCallGrant(action)` answers it. */
  grantOf(moduleId: string, action: string): BuyerSelfServiceCallGrant;
  /** The owner's check, as its `ctx.buyerSelfServiceCallCheck(action)` answers it. */
  checkOf(action: string): (claim: unknown) => void;
}

/**
 * A buyer-self-service call grant registry sealed the way `composeModules`
 * seals the platform's (`specs/189-command-middleware/` D-296.15), with its
 * refusals: an owner's port test hands its service `checkOf(action)` and calls
 * it with `grantOf(caller, action)`; a caller's test hands `registry` to
 * `composeModuleForTest`, or the grant to the service it builds by hand. A
 * grant from it passes only a check from the same registry.
 */
export function sealedBuyerSelfServiceCallGrants(input: SealedBuyerSelfServiceCallGrantsInput): SealedBuyerSelfServiceCallGrants {
  const registry = new BuyerSelfServiceCallGrantRegistry();
  const ownerOf = (action: string) => input.owners.find((owner) => owner.action === action)?.moduleId;
  registry.seal({
    owners: input.owners,
    calls: input.calls.map((call) => {
      const owner = ownerOf(call.action);
      return { moduleId: call.moduleId, action: call.action, edges: call.edges ?? (owner === undefined ? [] : [owner]) };
    }),
  });
  return {
    registry,
    grantOf: (moduleId, action) => registry.grant(moduleId, action),
    checkOf(action) {
      return registry.check(ownerOf(action) ?? '(no owner)', action);
    },
  };
}
