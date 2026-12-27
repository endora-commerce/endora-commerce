import { describe, expect, it, vi } from 'vitest';

const ambient: { context: unknown } = { context: undefined };
vi.mock('@endora-commerce/platform/tenancy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/tenancy')>()),
  getTenantContext: () => ambient.context,
}));

const { OrderCommandService } = await import('./order-command-port.js');

/** Issue #2389 — `orderCommandPort.place` decides its caller before anything else. */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a9';
const CTX = { customerAccountId: '00000000-0000-4000-8000-0000000000c1', organizationId: '00000000-0000-4000-8000-0000000000b1' };
const BASKET = '00000000-0000-4000-8000-0000000000f1';
const REQUEST = {
  deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
  billingAddressId: '00000000-0000-4000-8000-0000000000d2',
  deliveryMethodId: '00000000-0000-4000-8000-0000000000d3',
  paymentMethodId: '00000000-0000-4000-8000-0000000000d4',
} as never;

function rig() {
  const placeOrder = vi.fn(async () => ({ id: '00000000-0000-4000-8000-0000000000e1', nextAction: null }));
  const discardRefusedWorkingBasket = vi.fn(async () => undefined);
  const service = new OrderCommandService({
    emFactory: () => ({}) as never,
    commandBus: { run: vi.fn() } as never,
    transitions: () => ({ apply: vi.fn() }) as never,
    graph: () => ({ loadGraph: vi.fn() }) as never,
    orders: () => ({ placeOrder, transitionPaymentStatus: vi.fn(), discardRefusedWorkingBasket }) as never,
    comments: () => ({ addByAdmin: vi.fn() }) as never,
  });
  return { service, placeOrder, discardRefusedWorkingBasket };
}

describe('orderCommandPort.place — who may call it (issue #2389)', () => {
  it.each([
    ['an administrator', { mode: 'all', actor: { kind: 'admin', id: ADMIN_ID } }],
    ['a job acting for an administrator', { mode: 'system', actor: { kind: 'admin', id: ADMIN_ID } }],
    ['an administrator with no id', { mode: 'all', actor: { kind: 'admin' } }],
  ])('refuses %s, before a malformed source is judged', async (_label, context) => {
    ambient.context = context;
    const { service, placeOrder } = rig();
    const error = await service.place(CTX, REQUEST, { source: 'Not A Code' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    expect((error as { details?: unknown }).details).toBeUndefined();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('is not lifted by an administrator named in ctx, and removes the working basket it was given', async () => {
    ambient.context = { mode: 'all', actor: { kind: 'admin', id: ADMIN_ID } };
    const { service, placeOrder, discardRefusedWorkingBasket } = rig();
    const ctx = { ...CTX, impersonatorAdminUserId: ADMIN_ID };
    await expect(service.place(ctx, REQUEST, { workingBasketId: BASKET })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(placeOrder).not.toHaveBeenCalled();
    expect(discardRefusedWorkingBasket).toHaveBeenCalledWith(ctx, BASKET);
  });

  it.each([
    ['a customer', { mode: 'single-org', actor: { kind: 'customer', id: CTX.customerAccountId } }],
    [
      'an administrator impersonating a customer',
      {
        mode: 'single-org',
        actor: { kind: 'customer', id: CTX.customerAccountId },
        impersonation: { realAdminUserId: ADMIN_ID, impersonatedCustomerAccountId: CTX.customerAccountId },
      },
    ],
    ['an API key', { mode: 'single-org', actor: { kind: 'api_key', id: ADMIN_ID } }],
    ['the system', { mode: 'system', actor: { kind: 'system' } }],
  ])('places for %s', async (_label, context) => {
    ambient.context = context;
    const { service, placeOrder } = rig();
    await service.place(CTX, REQUEST);
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });
});
