import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import { enterSystemScope, type AuditPort } from '@endora-commerce/platform/kernel';
import { composeModuleForTest } from '../module/index.js';
import { sealedBuyerSelfServiceGrants, sealedCommandHookRegistry } from './index.js';

/**
 * `specs/189-command-middleware/` D-296.14 (issue #2172): the test kit seals
 * the buyer-self-service grant registry the way `composeModules` does, so an
 * owner's unit test runs its buyer's own Command on a real bus with the grant
 * its `registerModule` would receive.
 */

const DECLARED = [{ moduleId: 'widgets', action: 'widget.register' }] as const;

function bus(grants: ReturnType<typeof sealedBuyerSelfServiceGrants>): CommandBus {
  const em = {
    async transactional<T>(cb: (em: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = { recordWithin: () => ({}) as never } as unknown as AuditPort;
  const hooks = sealedCommandHookRegistry({ hookableActions: [], moduleDependencies: { widgets: [] }, hooks: [], buyerSelfServiceActions: DECLARED });
  return new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>(), { hooks, buyerSelfServiceGrants: grants.registry });
}

const register = (buyerSelfService?: Command<string>['buyerSelfService']): Command<string> => ({
  action: 'widget.register',
  objectType: 'widget',
  objectId: 'w-1',
  ...(buyerSelfService ? { buyerSelfService } : {}),
  run: async () => ({ result: 'registered' }),
});

describe('sealedBuyerSelfServiceGrants (189 D-296.14)', () => {
  it('binds the grant it hands out on a real bus, and the bus refuses a bare `true`', async () => {
    const grants = sealedBuyerSelfServiceGrants(DECLARED);
    const b = bus(grants);
    await expect(enterSystemScope('test', () => b.run(register(grants.grantOf('widget.register'))))).resolves.toBe('registered');
    const bare = true as unknown as Command<string>['buyerSelfService'];
    await expect(enterSystemScope('test', () => b.run(register(bare)))).rejects.toMatchObject({ code: 'COMMAND_BUYER_SELF_SERVICE_UNBOUND' });
  });

  it('fails for an action it was not sealed with', () => {
    expect(() => sealedBuyerSelfServiceGrants(DECLARED).grantOf('widget.update')).toThrow(/not one of the actions/);
  });
});

describe('composeModuleForTest — buyer-self-service grants (189 D-296.14)', () => {
  it("hands the module the grant of its manifest's action while it registers, and refuses any other", () => {
    let asked: unknown;
    const composed = composeModuleForTest({
      module: {
        id: 'widgets',
        buyerSelfServiceActions: ['widget.register'],
        registerModule: (ctx) => void (asked = ctx.buyerSelfServiceGrant('widget.register')),
      },
    });
    try {
      expect(composed.buyerSelfServiceGrantRegistry.isBound('widget.register', asked)).toBe(true);
    } finally {
      composed.dispose();
    }
    expect(() =>
      composeModuleForTest({ module: { id: 'widgets', registerModule: (ctx) => void ctx.buyerSelfServiceGrant('widget.register') } }),
    ).toThrow(/not listed in any composed manifest/);
  });
});
