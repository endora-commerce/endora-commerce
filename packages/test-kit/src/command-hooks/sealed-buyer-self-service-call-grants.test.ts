import { describe, expect, it } from 'vitest';
import type { BuyerSelfServiceCallGrant } from '@endora-commerce/contracts';
import { composeModuleForTest } from '../module/index.js';
import { sealedBuyerSelfServiceCallGrants } from './index.js';

/**
 * `specs/189-command-middleware/` D-296.15 (issue #2207): the test kit seals
 * the buyer-self-service call grants the way `composeModules` does, so an
 * owner's port test checks a caller's real grant, and a caller's test composes
 * with the grant its `registerModule` asks for.
 */

const OWNERS = [{ moduleId: 'widgets', action: 'widget.register' }] as const;
const CALLS = [{ moduleId: 'gadgets', action: 'widget.register' }] as const;

describe('sealedBuyerSelfServiceCallGrants (189 D-296.15)', () => {
  it("hands out the caller's grant, which the owner's check passes and which binds on the registry", () => {
    const sealed = sealedBuyerSelfServiceCallGrants({ owners: OWNERS, calls: CALLS });
    const grant = sealed.grantOf('gadgets', 'widget.register');
    expect(grant).toEqual({ action: 'widget.register', moduleId: 'gadgets' });
    expect(sealed.registry.isBound('widget.register', grant)).toBe(true);
    expect(() => sealed.checkOf('widget.register')(grant)).not.toThrow();
  });

  it('refuses through the check what a composed port refuses: a bare `true` and a copy', () => {
    const sealed = sealedBuyerSelfServiceCallGrants({ owners: OWNERS, calls: CALLS });
    const check = sealed.checkOf('widget.register');
    expect(() => check(true)).toThrow(expect.objectContaining({ code: 'COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND' }));
    expect(() => check({ ...sealed.grantOf('gadgets', 'widget.register') })).toThrow(
      expect.objectContaining({ code: 'COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND' }),
    );
  });

  it("defaults a call's edges to the action's owner, and keeps the composer's refusals", () => {
    expect(() => sealedBuyerSelfServiceCallGrants({ owners: OWNERS, calls: [{ moduleId: 'gadgets', action: 'widget.update' }] })).toThrow(
      /not listed in any composed manifest's buyerSelfServiceActions/,
    );
    expect(() =>
      sealedBuyerSelfServiceCallGrants({ owners: OWNERS, calls: [{ moduleId: 'gadgets', action: 'widget.register', edges: [] }] }),
    ).toThrow(/is not one of its dependencies/);
  });

  it('fails for a call or an owner action it was not sealed with', () => {
    const sealed = sealedBuyerSelfServiceCallGrants({ owners: OWNERS, calls: CALLS });
    expect(() => sealed.grantOf('acme', 'widget.register')).toThrow(/does not list in buyerSelfServiceCalls/);
    expect(() => sealed.checkOf('widget.update')).toThrow(/not listed in any composed manifest/);
  });
});

describe('composeModuleForTest — buyer-self-service call grants (189 D-296.15)', () => {
  it("hands a caller the grant of the registry it is given, and an owner its own action's check", () => {
    const sealed = sealedBuyerSelfServiceCallGrants({ owners: OWNERS, calls: CALLS });
    let grant: BuyerSelfServiceCallGrant | undefined;
    const caller = composeModuleForTest({
      module: { id: 'gadgets', registerModule: (ctx) => void (grant = ctx.buyerSelfServiceCallGrant('widget.register')) },
      buyerSelfServiceCallGrantRegistry: sealed.registry,
    });
    let check: ((claim: unknown) => void) | undefined;
    const owner = composeModuleForTest({
      module: {
        id: 'widgets',
        buyerSelfServiceActions: ['widget.register'],
        registerModule: (ctx) => void (check = ctx.buyerSelfServiceCallCheck('widget.register')),
      },
      buyerSelfServiceCallGrantRegistry: sealed.registry,
    });
    try {
      expect(caller.buyerSelfServiceCallGrantRegistry).toBe(sealed.registry);
      expect(() => check!(grant)).not.toThrow();
    } finally {
      caller.dispose();
      owner.dispose();
    }
  });

  it("seals one from the module's own actions when the test passes none: its check composes, a call it asks for refuses", () => {
    const owner = composeModuleForTest({
      module: { id: 'widgets', buyerSelfServiceActions: ['widget.register'], registerModule: (ctx) => void ctx.buyerSelfServiceCallCheck('widget.register') },
    });
    owner.dispose();
    expect(() =>
      composeModuleForTest({ module: { id: 'gadgets', registerModule: (ctx) => void ctx.buyerSelfServiceCallGrant('widget.register') } }),
    ).toThrow(/does not list in buyerSelfServiceCalls/);
  });
});
