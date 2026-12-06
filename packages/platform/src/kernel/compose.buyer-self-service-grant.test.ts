import { describe, expect, it } from 'vitest';
import {
  BuyerSelfServiceGrantCompositionError,
  BuyerSelfServiceGrantRegistry,
  type BuyerSelfServiceGrant,
} from '../commands/buyer-self-service-grant.js';
import { CommandHookRegistry } from '../commands/hooks/registry.js';
import { EventBus } from '../events/index.js';
import { composeModules, type ModuleEntry } from './compose.js';
import { createRootContainer } from './container.js';
import type { ModuleContext } from './module-context.js';

/**
 * `specs/189-command-middleware/` D-296.14, FR-065 (issue #2172): the composer
 * seals the buyer-self-service grant registry from the manifests'
 * `buyerSelfServiceActions` — the list the root already hands the hook seal —
 * before the first module registers, so `ctx.buyerSelfServiceGrant(action)` is
 * judged at the call. A module receives its grant by closure, never through the
 * container; asking for an undeclared action or another module's refuses the
 * composition before the boot phase.
 */

const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const DECLARED = [
  { moduleId: 'widgets', action: 'widget.register' },
  { moduleId: 'gadgets', action: 'gadget.register' },
];

function compose(asks: Readonly<Record<string, (ctx: ModuleContext) => void>>, registry = new BuyerSelfServiceGrantRegistry()) {
  const container = createRootContainer();
  const entries: ModuleEntry[] = ['widgets', 'gadgets'].map((id) => ({
    id,
    version: '1.0.0',
    registerModule: (ctx) => asks[id]?.(ctx),
  }));
  const composed = composeModules(entries, {
    container,
    eventBus: new EventBus(),
    log: quiet,
    commandHookRegistry: new CommandHookRegistry(),
    commandHooks: {
      hookableActions: [],
      moduleDependencies: { widgets: [], gadgets: [] },
      commandHookOrder: {},
      buyerSelfServiceActions: DECLARED,
    },
    buyerSelfServiceGrantRegistry: registry,
  });
  return { composed, registry, container };
}

describe('composeModules — buyer-self-service grants (189 D-296.14, FR-065, #2172)', () => {
  it('hands the declaring module its grant through ctx.buyerSelfServiceGrant while it registers, bound on the shared registry', () => {
    let grant: BuyerSelfServiceGrant | undefined;
    const { registry, container } = compose({ widgets: (ctx) => void (grant = ctx.buyerSelfServiceGrant('widget.register')) });
    expect(Object.isFrozen(grant)).toBe(true);
    expect(grant).toMatchObject({ action: 'widget.register', moduleId: 'widgets' });
    expect(registry.isBound('widget.register', grant)).toBe(true);
    // Never through the container: nothing registered resolves to the grant.
    for (const name of Object.keys(container.registrations)) {
      let resolved: unknown;
      try {
        resolved = container.resolve(name);
      } catch {
        continue;
      }
      expect(resolved, name).not.toBe(grant);
    }
  });

  it('refuses the composition, before the boot phase, when a module asks for an action no manifest declares', () => {
    let booted = false;
    let thrown: unknown;
    try {
      compose({
        widgets: (ctx) => {
          ctx.onBoot(() => void (booted = true));
          ctx.buyerSelfServiceGrant('widget.update');
        },
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BuyerSelfServiceGrantCompositionError);
    expect(thrown).toMatchObject({ moduleId: 'widgets', action: 'widget.update', reason: 'undeclared' });
    expect(booted).toBe(false);
  });

  it("refuses the composition when a module asks for another module's action — module A cannot hold module B's grant", () => {
    expect(() => compose({ gadgets: (ctx) => void ctx.buyerSelfServiceGrant('widget.register') })).toThrow(BuyerSelfServiceGrantCompositionError);
    expect(() => compose({ gadgets: (ctx) => void ctx.buyerSelfServiceGrant('widget.register') })).toThrow(/declared by 'widgets'/);
  });

  it('seals a registry of its own when the root passes none, so a module still composes', () => {
    let grant: BuyerSelfServiceGrant | undefined;
    composeModules(
      [{ id: 'widgets', version: '1.0.0', registerModule: (ctx) => void (grant = ctx.buyerSelfServiceGrant('widget.register')) }],
      {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: quiet,
        commandHooks: { hookableActions: [], moduleDependencies: { widgets: [] }, commandHookOrder: {}, buyerSelfServiceActions: [DECLARED[0]!] },
      },
    );
    expect(grant).toMatchObject({ action: 'widget.register', moduleId: 'widgets' });
  });

  it('declares nothing when the root hands no commandHooks: every ask refuses', () => {
    expect(() =>
      composeModules([{ id: 'widgets', version: '1.0.0', registerModule: (ctx) => void ctx.buyerSelfServiceGrant('widget.register') }], {
        container: createRootContainer(),
        eventBus: new EventBus(),
        log: quiet,
      }),
    ).toThrow(BuyerSelfServiceGrantCompositionError);
  });
});
