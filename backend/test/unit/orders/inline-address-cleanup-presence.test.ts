import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AddressServicePort, CartWritePort, CustomerAccountReadPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '../../../src/kernel/lifecycle/plugin-helpers.js';
import { OrderCreationAdminService } from '../../../../packages/modules/orders/src/backend/services/order-creation-admin-service.js';
import { OrderApiIntakeService } from '../../../../packages/modules/orders/src/backend/services/order-api-intake-service.js';
import type { OrderService } from '../../../../packages/modules/orders/src/backend/services/order-service.js';

/**
 * Issue #197 — the one-time inline address both placement surfaces create is
 * dropped again afterwards in a `try { … } catch`. The tolerance is the narrow
 * kind AGENTS.md sanctions (a leftover soft-deletable row is harmless), but a
 * *bare* catch also swallows `ModuleDisabledError`, which turns the port's
 * fail-closed seam into fail-open. The two suites below pin both halves: the
 * presence answer reaches the caller, an ordinary cleanup failure does not.
 *
 * `addresses` is non-deactivatable today, so `check:port-catches` reports both
 * sites as D-63 `OWNER LOCKED` rather than as violations. That classification
 * is derived from the manifest on every run — these tests are what keeps the
 * seam honest the day the manifest changes.
 */

const ORG_ID = '00000000-0000-4000-8000-000000000010';
const CUSTOMER_ID = '00000000-0000-4000-8000-000000000011';
const CHANNEL_ID = '00000000-0000-4000-8000-000000000012';
const ADDRESS_ID = '00000000-0000-4000-8000-000000000013';
const ORDER_ID = '00000000-0000-4000-8000-000000000014';

const inlineAddress = {
  recipientName: 'Jan Kowalski',
  street: 'ul. Testowa 1',
  city: 'Warszawa',
  postalCode: '00-001',
  country: 'PL',
  saveToAddressBook: false,
};

/** A `deleteAddress` that fails the way the argument is about. */
function addressServiceFailingCleanupWith(error: unknown): AddressServicePort {
  return {
    list: async () => [],
    createAddress: async (organizationId, input) => ({
      id: ADDRESS_ID,
      organizationId,
      kind: input.kind,
      recipientName: input.recipientName,
      street: input.street,
      city: input.city,
      postalCode: input.postalCode,
      country: input.country,
      phone: input.phone ?? null,
      isDefault: false,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    }),
    updateAddress: async () => {
      throw new Error('not used');
    },
    deleteAddress: async () => {
      throw error;
    },
    anonymizeForOrganization: async () => {
      throw new Error('not used');
    },
  };
}

const cartService = {
  addItem: async () => undefined,
  // Feature 155 (R8) — the batch admin create builds its basket with; every line admitted.
  addItems: async (_actor: unknown, lines: readonly unknown[]) => ({
    cart: {},
    items: [],
    outcomes: lines.map((_line, index) => ({ index, status: 'added' })),
  }),
} as unknown as CartWritePort;

const placedOrder = { id: ORDER_ID, businessId: 'ORD-1' };

const orderService = {
  placeOrder: async () => placedOrder,
  // Both services ask the Organization's method allow-lists before they touch
  // the basket; these cases are about the address cleanup, so nothing is
  // restricted.
  assertMethodsAllowedForOrganization: async () => undefined,
  // Both services ask whether the chosen methods are offered in the order's
  // channel before they touch the customer's basket; here they are.
  assertMethodsOfferedInChannel: async () => undefined,
} as unknown as OrderService;

describe('OrderCreationAdminService — inline-address cleanup', () => {
  const customerAccountRead = {
    findById: async () => ({ id: CUSTOMER_ID, organizationId: ORG_ID, email: null }),
  } as unknown as CustomerAccountReadPort;

  const emFactory = () =>
    ({
      // The order's sales channel exists — the only row this service reads.
      findOne: async () => ({ id: CHANNEL_ID }),
      persist: () => undefined,
      create: () => ({}),
      flush: async () => undefined,
    }) as unknown as EntityManager;

  const OPERATOR_ID = '00000000-0000-4000-8000-0000000000d1';
  const serviceWith = (cleanupError: unknown) =>
    new OrderCreationAdminService(
      emFactory,
      cartService,
      orderService,
      addressServiceFailingCleanupWith(cleanupError),
      customerAccountRead,
      // Issue #515 — the order's channel is one of the Organization's active channels.
      { listChannelsForEntity: async () => [{ id: CHANNEL_ID, active: true }] },
      // Issue #829 — no line is archived.
      { findByIds: async () => [] },
      undefined,
      undefined,
      undefined,
      // Spec 202 — the operator may order every line.
      { assertLinesInCategory: async () => undefined },
    );

  const input = {
    customerAccountId: CUSTOMER_ID,
    salesChannelId: CHANNEL_ID,
    items: [{ productId: '00000000-0000-4000-8000-000000000020', quantity: 1 }],
    deliveryMethodId: '00000000-0000-4000-8000-000000000021',
    paymentMethodId: '00000000-0000-4000-8000-000000000022',
    deliveryAddress: inlineAddress,
    billingAddressId: '00000000-0000-4000-8000-000000000023',
  };

  it('lets a switched-off `addresses` reach the caller instead of swallowing it', async () => {
    await expect(serviceWith(new ModuleDisabledError('addresses')).create(OPERATOR_ID, input)).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
  });

  it('still tolerates an ordinary cleanup failure — the order is placed', async () => {
    const order = await serviceWith(new Error('transient delete failure')).create(OPERATOR_ID, input);
    expect(order.id).toBe(ORDER_ID);
  });
});

describe('OrderApiIntakeService — inline-address cleanup', () => {
  const product = {
    id: '00000000-0000-4000-8000-000000000030',
    sku: 'SKU-1',
    attributeValues: { defaultPrice: 10 },
  };

  const emFactory = () =>
    ({
      findOne: async (entity: unknown) => {
        const name = (entity as { name?: string }).name ?? '';
        if (name === 'SalesChannel') return { id: CHANNEL_ID, defaultCurrency: 'PLN' };
        return null;
      },
      create: (_entity: unknown, data: Record<string, unknown>) => ({
        id: '00000000-0000-4000-8000-000000000040',
        ...data,
      }),
      persist: () => ({ flush: async () => undefined }),
      flush: async () => undefined,
    }) as unknown as EntityManager;

  const serviceWith = (cleanupError: unknown) =>
    new OrderApiIntakeService({
      emFactory,
      cartService,
      orderService,
      addressService: addressServiceFailingCleanupWith(cleanupError),
      catalogProductRead: {
        findBySkus: async () => [product],
      } as never,
      organizationDetails: {
        findById: async () => null,
      } as never,
      salesChannelMembership: {
        listChannelsForEntity: async () => [{ id: CHANNEL_ID, active: true }],
      } as never,
      catalogAvailability: {
        filterAvailable: async (ids: readonly string[]) => new Set(ids),
      },
      // Feature 160 — the intake prices its lines in one batched resolution.
      pricingService: {
        resolveLinePrices: async (input: { lines: Array<{ key: string }> }) =>
          new Map(input.lines.map((line) => [line.key, { amount: '10.0000', currency: 'PLN' }])),
      } as never,
    });

  const binding = {
    apiKeyId: '00000000-0000-4000-8000-000000000050',
    organizationId: ORG_ID,
    salesChannelId: CHANNEL_ID,
    customerAccountId: CUSTOMER_ID,
  };

  const body = {
    lines: [{ sku: 'SKU-1', quantity: 1 }],
    deliveryMethodId: '00000000-0000-4000-8000-000000000021',
    paymentMethodId: '00000000-0000-4000-8000-000000000022',
    deliveryAddress: inlineAddress,
    billingAddressId: '00000000-0000-4000-8000-000000000023',
  } as never;

  it('lets a switched-off `addresses` reach the caller instead of swallowing it', async () => {
    await expect(
      serviceWith(new ModuleDisabledError('addresses')).place(binding, 'idem-key-1', body),
    ).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('still tolerates an ordinary cleanup failure — the order is placed', async () => {
    const result = await serviceWith(new Error('transient delete failure')).place(
      binding,
      'idem-key-2',
      body,
    );
    expect(result.order.id).toBe(ORDER_ID);
  });
});
