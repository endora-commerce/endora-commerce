import { describe, expect, it } from 'vitest';
import { ERROR_CODES, defineModuleManifest, type BuyerSelfServiceCallGrant, type ModuleManifest } from '@endora-commerce/contracts';
import {
  BuyerSelfServiceCallGrantCompositionError,
  BuyerSelfServiceCallGrantRegistry,
  type BuyerSelfServiceCallDeclaration,
} from '../commands/buyer-self-service-call-grant.js';
import { CommandHookRegistry } from '../commands/hooks/registry.js';
import { EventBus } from '../events/index.js';
import { composeModules, type ModuleEntry } from './compose.js';
import { createRootContainer } from './container.js';
import { buyerSelfServiceCallsFrom } from './lifecycle/command-hook-inputs.js';
import type { ModuleContext } from './module-context.js';

/**
 * `specs/189-command-middleware/` D-296.15, FR-067 (issue #2207): the composer
 * seals the buyer-self-service call grants in the same step as the owner
 * grants, before the first module registers. A caller receives its grant from
 * `ctx.buyerSelfServiceCallGrant(action)` and an owner its check from
 * `ctx.buyerSelfServiceCallCheck(action)`, both by closure, never through the
 * container; a wrong declaration or ask refuses the composition before boot.
 */

const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const OWNED = [{ moduleId: 'widgets', action: 'widget.register' }];
const CALLS: readonly BuyerSelfServiceCallDeclaration[] = [{ moduleId: 'gadgets', action: 'widget.register', edges: ['widgets'] }];

function compose(
  asks: Readonly<Record<string, (ctx: ModuleContext) => void>>,
  calls: readonly BuyerSelfServiceCallDeclaration[] = CALLS,
  registry = new BuyerSelfServiceCallGrantRegistry(),
) {
  const container = createRootContainer();
  const entries: ModuleEntry[] = ['widgets', 'gadgets'].map((id) => ({
    id,
    version: '1.0.0',
    registerModule: (ctx) => asks[id]?.(ctx),
  }));
  composeModules(entries, {
    container,
    eventBus: new EventBus(),
    log: quiet,
    commandHookRegistry: new CommandHookRegistry(),
    commandHooks: {
      hookableActions: [],
      moduleDependencies: { widgets: [], gadgets: ['widgets'] },
      commandHookOrder: {},
      buyerSelfServiceActions: OWNED,
      buyerSelfServiceCalls: calls,
    },
    buyerSelfServiceCallGrantRegistry: registry,
  });
  return { registry, container };
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('composeModules — buyer-self-service call grants (189 D-296.15, FR-067, #2207)', () => {
  it("hands the caller its grant and the owner its check while they register, and the check passes that grant", () => {
    let grant: BuyerSelfServiceCallGrant | undefined;
    let check: ((claim: unknown) => void) | undefined;
    const { registry, container } = compose({
      widgets: (ctx) => void (check = ctx.buyerSelfServiceCallCheck('widget.register')),
      gadgets: (ctx) => void (grant = ctx.buyerSelfServiceCallGrant('widget.register')),
    });
    expect(Object.isFrozen(grant)).toBe(true);
    expect(grant).toEqual({ action: 'widget.register', moduleId: 'gadgets' });
    expect(registry.isBound('widget.register', grant)).toBe(true);
    expect(() => check!(grant)).not.toThrow();
    expect(thrownBy(() => check!(true))).toMatchObject({ statusCode: 500, code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND });
    // Never through the container: nothing registered resolves to the grant or the check.
    for (const name of Object.keys(container.registrations)) {
      let resolved: unknown;
      try {
        resolved = container.resolve(name);
      } catch {
        continue;
      }
      expect(resolved, name).not.toBe(grant);
      expect(resolved, name).not.toBe(check);
    }
  });

  it.each([
    ['undeclared', { moduleId: 'gadgets', action: 'widget.update', edges: ['widgets'] }],
    ['own', { moduleId: 'widgets', action: 'widget.register', edges: [] }],
    ['no-edge', { moduleId: 'gadgets', action: 'widget.register', edges: [] }],
  ] as const)('refuses a %s declaration before the first module registers', (reason, call) => {
    let registered = false;
    const thrown = thrownBy(() => compose({ widgets: () => void (registered = true) }, [call]));
    expect(thrown).toBeInstanceOf(BuyerSelfServiceCallGrantCompositionError);
    expect(thrown).toMatchObject({ reason });
    expect(registered).toBe(false);
  });

  it('refuses the composition when a caller asks for a grant it did not declare', () => {
    const thrown = thrownBy(() => compose({ gadgets: (ctx) => void ctx.buyerSelfServiceCallGrant('widget.register') }, []));
    expect(thrown).toBeInstanceOf(BuyerSelfServiceCallGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: 'gadgets', reason: 'unlisted' });
  });

  it('refuses the composition when a module asks for the check of an action it does not own', () => {
    const thrown = thrownBy(() => compose({ gadgets: (ctx) => void ctx.buyerSelfServiceCallCheck('widget.register') }));
    expect(thrown).toBeInstanceOf(BuyerSelfServiceCallGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: 'gadgets', reason: 'not-owner', owner: 'widgets' });
  });

  it('a grant another composition minted does not pass this composition’s check', () => {
    let foreign: BuyerSelfServiceCallGrant | undefined;
    compose({ gadgets: (ctx) => void (foreign = ctx.buyerSelfServiceCallGrant('widget.register')) });
    let check: ((claim: unknown) => void) | undefined;
    compose({ widgets: (ctx) => void (check = ctx.buyerSelfServiceCallCheck('widget.register')) });
    expect(thrownBy(() => check!(foreign))).toMatchObject({ code: ERROR_CODES.COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND });
  });

  it('seals a registry of its own when the root passes none, and declares no call when the root hands none', () => {
    let grant: BuyerSelfServiceCallGrant | undefined;
    composeModules([{ id: 'gadgets', version: '1.0.0', registerModule: (ctx) => void (grant = ctx.buyerSelfServiceCallGrant('widget.register')) }], {
      container: createRootContainer(),
      eventBus: new EventBus(),
      log: quiet,
      commandHooks: { hookableActions: [], moduleDependencies: {}, commandHookOrder: {}, buyerSelfServiceActions: OWNED, buyerSelfServiceCalls: CALLS },
    });
    expect(grant).toEqual({ action: 'widget.register', moduleId: 'gadgets' });
    expect(() =>
      composeModules([{ id: 'gadgets', version: '1.0.0', registerModule: (ctx) => void ctx.buyerSelfServiceCallGrant('widget.register') }], {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: quiet,
      }),
    ).toThrow(BuyerSelfServiceCallGrantCompositionError);
  });
});

describe('buyerSelfServiceCallsFrom (189 D-296.15)', () => {
  const base = { name: 'Fixture module', version: '1.0.0', dependencies: [] };
  const manifest = (fields: Partial<ModuleManifest> & { id: string }): ModuleManifest =>
    defineModuleManifest({ ...base, ...fields } as ModuleManifest);

  it("pairs each listed call with the caller's dependencies, acknowledged dependencies and refuses-without edges", () => {
    const calls = buyerSelfServiceCallsFrom([
      manifest({ id: 'widgets', buyerSelfServiceActions: ['widget.register'] }),
      manifest({
        id: 'gadgets',
        dependencies: ['widgets'],
        acknowledgedDependencies: [{ moduleId: 'sprockets', port: 'sprocketPort', reason: 'A mutual pair.' }],
        nonBindingDependencies: [
          { moduleId: 'cogs', name: 'cogPort', kind: 'refuses-without', whenAbsent: 'Cogs refuse.', reason: 'A gated read.' },
          { moduleId: 'levers', name: 'leverPort', kind: 'degrades-without', whenAbsent: 'Fewer levers.', reason: 'A read.' },
        ],
        buyerSelfServiceCalls: ['widget.register'],
      }),
    ]);
    expect(calls).toEqual([{ moduleId: 'gadgets', action: 'widget.register', edges: ['cogs', 'sprockets', 'widgets'] }]);
  });

  it('contributes nothing for a module that lists no calls', () => {
    expect(buyerSelfServiceCallsFrom([manifest({ id: 'widgets', buyerSelfServiceActions: ['widget.register'] })])).toEqual([]);
  });
});
