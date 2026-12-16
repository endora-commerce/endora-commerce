import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type AddressServicePort,
  type CartWritePort,
  type CustomerAccountReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { OrderCreationAdminService } from './order-creation-admin-service.js';
import type { OrderService } from './order-service.js';

/**
 * Issue #1949 — after a refused admin order, the inline addresses the request
 * wrote to the Organization's book are removed again (PR #1938). That cleanup
 * is best-effort, but a failure of it must not be silent: a saved copy left in
 * the book with nothing recording why is what the issue reports. Each failed
 * removal is a structured warning naming the Organization, the address and the
 * error, while the refusal itself still reaches the caller unchanged and a
 * switched-off `addresses` still travels on (issue #197). Service-free.
 */

const ORG_ID = '00000000-0000-4000-8000-0000000019a1';
const CUSTOMER_ID = '00000000-0000-4000-8000-0000000019b1';
const CHANNEL_ID = '00000000-0000-4000-8000-0000000019c1';
const SAVED_ADDRESS_ID = '00000000-0000-4000-8000-0000000019d1';
const ONE_TIME_ADDRESS_ID = '00000000-0000-4000-8000-0000000019d2';
/** Spec 202 (`202-product-visibility-rules`) — the administrator creating the order is required. */
const OPERATOR_ID = '00000000-0000-4000-8000-0000000019e1';

const refusal = new HttpError(
  400,
  ERROR_CODES.ORDER_PAYMENT_METHOD_UNAVAILABLE,
  'Payment method is not active.',
);

function build(options: {
  cleanupError: unknown;
  placeOrder: () => Promise<unknown>;
}) {
  const log: PlatformLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const ids = [SAVED_ADDRESS_ID, ONE_TIME_ADDRESS_ID];
  const deleteAddress = vi.fn(async () => {
    throw options.cleanupError;
  });
  const svc = new OrderCreationAdminService(
    () => ({ persist: () => undefined, create: () => ({}), flush: async () => undefined }) as unknown as EntityManager,
    {
      addItems: async (_actor: unknown, lines: readonly unknown[]) => ({
        cart: { id: 'working-1' },
        items: [],
        outcomes: lines.map((_line, index) => ({ index, status: 'added' })),
      }),
    } as unknown as CartWritePort,
    {
      placeOrder: options.placeOrder,
      assertMethodsAllowedForOrganization: async () => undefined,
      assertMethodsOfferedInChannel: async () => undefined,
    } as unknown as OrderService,
    {
      createAddress: async () => ({ id: ids.shift() }),
      deleteAddress,
    } as unknown as AddressServicePort,
    {
      findById: async () => ({ id: CUSTOMER_ID, organizationId: ORG_ID, email: null }),
    } as unknown as CustomerAccountReadPort,
    { listChannelsForEntity: async () => [{ id: CHANNEL_ID, active: true }] },
    { findByIds: async () => [] },
    undefined,
    undefined,
    undefined,
    // Spec 202 (`202-product-visibility-rules`) — the operator may order every line.
    { assertLinesInCategory: async () => undefined },
    log,
  );
  return { svc, log, deleteAddress };
}

const inline = (recipientName: string, saveToAddressBook: boolean) => ({
  recipientName,
  street: 'ul. Testowa 1',
  city: 'Warszawa',
  postalCode: '00-001',
  country: 'PL',
  saveToAddressBook,
});

const input = {
  customerAccountId: CUSTOMER_ID,
  salesChannelId: CHANNEL_ID,
  items: [{ productId: '00000000-0000-4000-8000-0000000019e1', quantity: 1 }],
  deliveryMethodId: '00000000-0000-4000-8000-0000000019f1',
  paymentMethodId: '00000000-0000-4000-8000-0000000019f2',
  deliveryAddress: inline('Saved Sam', true),
  billingAddress: inline('One-Time Tina', false),
};

describe('OrderCreationAdminService.create — a failed inline-address cleanup is logged', () => {
  it('warns once per address it could not remove after a refusal, and the refusal reaches the caller', async () => {
    const cleanupError = new Error('transient delete failure');
    const { svc, log, deleteAddress } = build({
      cleanupError,
      placeOrder: async () => {
        throw refusal;
      },
    });

    await expect(svc.create(OPERATOR_ID, input)).rejects.toBe(refusal);

    expect(deleteAddress).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(
      {
        organizationId: ORG_ID,
        addressId: SAVED_ADDRESS_ID,
        reason: 'order_refused',
        error: 'transient delete failure',
      },
      expect.stringContaining('[orders]'),
    );
    expect(log.warn).toHaveBeenCalledWith(
      {
        organizationId: ORG_ID,
        addressId: ONE_TIME_ADDRESS_ID,
        reason: 'order_refused',
        error: 'transient delete failure',
      },
      expect.stringContaining('[orders]'),
    );
  });

  it('warns when the one-time address cannot be removed after a placed order, which still succeeds', async () => {
    const { svc, log } = build({
      cleanupError: new Error('transient delete failure'),
      placeOrder: async () => ({ id: 'order-1', businessId: 'ORD-1' }),
    });

    const order = await svc.create(OPERATOR_ID, input);

    expect(order.id).toBe('order-1');
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.warn).toHaveBeenCalledWith(
      {
        organizationId: ORG_ID,
        addressId: ONE_TIME_ADDRESS_ID,
        reason: 'one_time_address',
        error: 'transient delete failure',
      },
      expect.stringContaining('[orders]'),
    );
  });

  it('lets a switched-off `addresses` reach the caller without a cleanup warning', async () => {
    const { svc, log } = build({
      cleanupError: new ModuleDisabledError('addresses'),
      placeOrder: async () => {
        throw refusal;
      },
    });

    await expect(svc.create(OPERATOR_ID, input)).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
