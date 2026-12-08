import { describe, expect, it, vi } from 'vitest';

const ambient: { actor: unknown } = { actor: null };
vi.mock('@endora-commerce/platform/tenancy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/tenancy')>()),
  getTenantContext: () => (ambient.actor ? { actor: ambient.actor } : undefined),
}));

const { OrderCommandService } = await import('./order-command-port.js');

/**
 * `specs/202-product-visibility-rules/` T093 (FR-090, FR-091; contracts/ports.md §6; checkpoint
 * 3c) — `admitRuleExcluded` is an option of `OrderService.placeOrder`'s **internal** options only.
 * `orderCommandPort.place` never hands it on, whatever the options it is given and whoever acts:
 * a quote-bound basket placed through the port is admitted by the vouched quote inside
 * `placeOrder` (T089's case), never by a flag the caller could set.
 */
const CTX = { customerAccountId: '00000000-0000-4000-8000-0000000000c1', organizationId: '00000000-0000-4000-8000-0000000000b1' };
const REQUEST = {
  deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
  billingAddressId: '00000000-0000-4000-8000-0000000000d2',
  deliveryMethodId: '00000000-0000-4000-8000-0000000000d3',
  paymentMethodId: '00000000-0000-4000-8000-0000000000d4',
};

function rig() {
  const placeOrder = vi.fn(async (_ctx: unknown, _req: unknown, _options: Record<string, unknown>) => ({
    id: '00000000-0000-4000-8000-0000000000e1',
    nextAction: null,
  }));
  const service = new OrderCommandService({
    emFactory: () => ({}) as never,
    commandBus: { run: vi.fn() } as never,
    transitions: () => ({ apply: vi.fn() }) as never,
    graph: () => ({ loadGraph: vi.fn() }) as never,
    orders: () => ({ placeOrder, transitionPaymentStatus: vi.fn(), discardRefusedWorkingBasket: vi.fn() }) as never,
    comments: () => ({ addByAdmin: vi.fn() }) as never,
  });
  return { service, placeOrder };
}

const ACTORS = [
  ['a customer', { kind: 'customer', id: CTX.customerAccountId }],
  ['an administrator', { kind: 'admin', id: '00000000-0000-4000-8000-0000000000a9' }],
  ['the system', { kind: 'system' }],
] as const;

describe('orderCommandPort.place never hands placeOrder admitRuleExcluded (spec 202, T093)', () => {
  it.each(ACTORS)('under %s, whatever the options', async (_label, actor) => {
    const { service, placeOrder } = rig();
    ambient.actor = actor;
    await service.place(CTX, REQUEST as never, {
      language: 'pl',
      languageTag: 'pl-PL',
      workingBasketId: '00000000-0000-4000-8000-0000000000f1',
      source: 'test',
      // Not a field of `OrderPlaceOptions`: an in-process caller that forces it in is ignored.
      ...({ admitRuleExcluded: true, atChannelDefaultLanguage: true, origin: { kind: 'admin' } } as object),
    });
    expect(placeOrder).toHaveBeenCalledTimes(1);
    const options = placeOrder.mock.calls[0]![2];
    expect(options).not.toHaveProperty('admitRuleExcluded');
    expect(options).not.toHaveProperty('atChannelDefaultLanguage');
    expect(options).not.toHaveProperty('origin');
  });
});
