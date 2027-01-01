import { describe, expect, it, vi } from 'vitest';
import type { CartMergeOutcome, CustomerSignInStep, CustomerSignInStepInput } from '@endora-commerce/contracts';
import { completeCustomerSignIn, completeCustomerSignInOf, type OrganizationsLoginHook } from './complete-customer-sign-in.js';
import { CustomerSignInStepRegistry } from './services/customer-sign-in-step-registry.js';

const CART_ID = '00000000-0000-4000-8000-00000000c001';

function outcome(name: CartMergeOutcome['outcome']): CartMergeOutcome {
  return { outcome: name, movedLineCount: 1, summedLineCount: 0, destinationCartId: CART_ID };
}

function step(code: string, run: CustomerSignInStep['run']): CustomerSignInStep {
  return { code, contributorModuleId: code.split('.')[0]!, run };
}

function signIn(
  steps: CustomerSignInStep[],
  options: { hook?: OrganizationsLoginHook; present?: (id: string) => boolean } = {},
) {
  const registry = new CustomerSignInStepRegistry(options.present ?? (() => true));
  for (const each of steps) registry.register(each);
  const error = vi.fn();
  return {
    registry,
    error,
    complete: (input: { cookies?: Record<string, string>; salesChannelId?: string | null } = {}) =>
      completeCustomerSignIn(
        { steps: () => registry.present(), contributedHook: () => options.hook ?? null },
        {
          customerAccountId: 'c1',
          organizationId: 'o1',
          cookies: { b2b_cart_anon: 'anon-1', compare_token: 'cmp-1' },
          log: { error },
          ...input,
        },
      ),
  };
}

describe('completeCustomerSignIn — the registered steps (#3096)', () => {
  it('names the merge as `basketMerge`, and never as `cartMerge`', async () => {
    const { complete } = signIn([step('carts.merge', async () => ({ cartMerge: outcome('adopted') }))]);
    expect(await complete()).toEqual({
      basketMerge: { outcome: 'adopted', destinationCartId: CART_ID },
      cartMerge: null,
      clearAnonymousCartCookie: true,
    });
  });

  it.each(['noop_no_anon', 'skipped_permission'] as const)('keeps the guest cookie after %s', async (name) => {
    const { complete } = signIn([step('carts.merge', async () => ({ cartMerge: outcome(name) }))]);
    expect(await complete()).toEqual({
      basketMerge: { outcome: 'noop', destinationCartId: CART_ID },
      cartMerge: null,
      clearAnonymousCartCookie: false,
    });
  });

  it('answers nothing merged when no step is registered', async () => {
    expect(await signIn([]).complete()).toEqual({ basketMerge: null, cartMerge: null, clearAnonymousCartCookie: false });
  });

  it('logs a failing step and runs the others', async () => {
    const { complete, error } = signIn([
      step('a.fails', async () => {
        throw new Error('boom');
      }),
      step('carts.merge', async () => ({ cartMerge: outcome('merged') })),
    ]);
    expect((await complete()).basketMerge?.outcome).toBe('merged');
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]).toEqual([
      expect.objectContaining({ step: 'a.fails', customerAccountId: 'c1', hadAnonToken: true }),
      'customer_sign_in_step_failed',
    ]);
  });

  it('asks presence at every sign-in, and skips a step whose module is off without a log line', async () => {
    let on = false;
    const run = vi.fn(async () => undefined);
    const { complete, error } = signIn([step('comparisons.adopt', run)], { present: () => on });
    await complete();
    expect(run).not.toHaveBeenCalled();
    on = true;
    await complete();
    expect(run).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
  });

  /** Issue #1188 — a federated sign-in names the channel it was started on; every other names none. */
  it.each([
    ['channel-a', 'channel-a'],
    [null, null],
    [undefined, null],
  ])('hands the channel %s to a step as %s', async (salesChannelId, expected) => {
    const seen: CustomerSignInStepInput[] = [];
    const { complete } = signIn([step('carts.merge', async (input) => void seen.push(input))]);
    await complete(salesChannelId === undefined ? {} : { salesChannelId });
    expect(seen).toEqual([
      {
        customerAccountId: 'c1',
        organizationId: 'o1',
        cookies: { b2b_cart_anon: 'anon-1', compare_token: 'cmp-1' },
        salesChannelId: expected,
      },
    ]);
  });
});

describe('completeCustomerSignIn — a hook the composition still contributes', () => {
  it('runs before the steps, with the arguments it always had, and its merge is answered as `basketMerge`', async () => {
    const order: string[] = [];
    const hook = vi.fn<OrganizationsLoginHook>(async () => {
      order.push('hook');
      return { cartMerge: outcome('merged') };
    });
    const { complete } = signIn(
      [
        step('carts.merge', async () => {
          order.push('step');
          return { cartMerge: outcome('noop_no_anon') };
        }),
      ],
      { hook },
    );
    expect(await complete({ salesChannelId: 'channel-a' })).toEqual({
      basketMerge: { outcome: 'merged', destinationCartId: CART_ID },
      cartMerge: null,
      clearAnonymousCartCookie: true,
    });
    expect(order).toEqual(['hook', 'step']);
    expect(hook).toHaveBeenCalledWith({
      customerAccountId: 'c1',
      organizationId: 'o1',
      anonymousCartToken: 'anon-1',
      anonymousCompareToken: 'cmp-1',
      salesChannelId: 'channel-a',
    });
  });

  it('names no channel to the hook when the sign-in names none', async () => {
    const hook = vi.fn<OrganizationsLoginHook>(async () => ({}));
    await signIn([], { hook }).complete({ cookies: {} });
    expect(hook).toHaveBeenCalledWith({ customerAccountId: 'c1', organizationId: 'o1' });
  });

  it('does not keep the steps from running when it fails', async () => {
    const { complete, error } = signIn([step('carts.merge', async () => ({ cartMerge: outcome('adopted') }))], {
      hook: async () => {
        throw new Error('boom');
      },
    });
    expect((await complete()).basketMerge?.outcome).toBe('adopted');
    expect(error.mock.calls[0]?.[0]).toMatchObject({ step: 'organizationsLoginHook' });
  });
});

describe('completeCustomerSignIn — two answers about the guest basket', () => {
  /** The one that consumed the basket wins, whichever of the two it is; only that clears the cookie. */
  it.each([
    ['noop_no_anon', 'adopted', 'adopted', true],
    ['skipped_permission', 'merged', 'merged', true],
    ['noop_no_anon', 'noop_empty', 'noop', true],
    ['noop_empty', 'noop_no_anon', 'noop', true],
    ['skipped_permission', 'noop_no_anon', 'noop', false],
  ] as const)('hook %s, step %s: answers %s, clears the cookie: %s', async (fromHook, fromStep, answered, cleared) => {
    const { complete } = signIn([step('carts.merge', async () => ({ cartMerge: outcome(fromStep) }))], {
      hook: async () => ({ cartMerge: outcome(fromHook) }),
    });
    expect(await complete()).toEqual({
      basketMerge: { outcome: answered, destinationCartId: CART_ID },
      cartMerge: null,
      clearAnonymousCartCookie: cleared,
    });
  });
});

describe('a sign-in whose completion cannot even start', () => {
  const nothing = { basketMerge: null, cartMerge: null, clearAnonymousCartCookie: false };
  const fail = () => {
    throw new Error('boom');
  };
  const input = { customerAccountId: 'c1', cookies: {} };

  it.each([
    ['organizationsLoginHook', { contributedHook: fail, steps: () => [] }],
    ['customerSignInStepRegistry', { contributedHook: () => null, steps: fail }],
  ])('still completes, and logs, when reading %s throws', async (step, signInSteps) => {
    const error = vi.fn();
    await expect(
      completeCustomerSignIn(signInSteps, { ...input, organizationId: null, log: { error } }),
    ).resolves.toEqual(nothing);
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ step }), 'customer_sign_in_step_failed');
  });

  it.each([
    ['throws', fail],
    ['rejects', async () => fail()],
  ])('still completes, and logs, when the account lookup %s', async (_how, findAccount) => {
    const error = vi.fn();
    const steps = vi.fn(() => []);
    await expect(
      completeCustomerSignInOf({ contributedHook: () => null, steps }, findAccount, { ...input, log: { error } }),
    ).resolves.toEqual(nothing);
    expect(steps).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'customerAccountReadPort' }),
      'customer_sign_in_step_failed',
    );
  });
});

describe('CustomerSignInStepRegistry', () => {
  it('refuses a code that does not name its module, and a second step under one code', () => {
    const registry = new CustomerSignInStepRegistry(() => true);
    const first = step('carts.merge', async () => undefined);
    registry.register(first);
    registry.register(first);
    expect(registry.present()).toEqual([first]);
    expect(() => registry.register(step('carts.merge', async () => undefined))).toThrow(/already registered/);
    expect(() => registry.register({ ...first, code: 'orders.merge' })).toThrow(/carts\.<snake_case>/);
  });

  it('answers the steps by code, whatever the order they were registered in', () => {
    const registry = new CustomerSignInStepRegistry(() => true);
    for (const code of ['b.two', 'a.one']) registry.register(step(code, async () => undefined));
    expect(registry.present().map((each) => each.code)).toEqual(['a.one', 'b.two']);
  });
});
