import type { EntityManager } from '@mikro-orm/postgresql';
import { Organization } from './package-entities.js';
import { Address, Cart, CartItem, DeliveryMethod, Invoice, PaymentMethod } from './package-entities.js';
import { StockLevel } from './package-entities.js';
import { DEFAULT_WAREHOUSE_ID } from '@endora-commerce/mod-inventory/backend';
import { CustomerAccount } from './package-entities.js';
import { hashPassword } from '@endora-commerce/platform/kernel';
import {
  TEST_CUSTOMER_ID,
  TEST_ORGANIZATION_ID,
} from './test-actors.js';
import { SEED_PRODUCT_101_ID } from './seed-catalog.js';
import { STUB_CUSTOMER_PASSWORD } from './seed-organizations.js';
import { Order } from './package-entities.js';
import { bindOrganizationsToFixtureChannelsSql } from './sales-channel-access.js';
import { systemDefaultSalesChannelId } from './sales-channel-fixtures.js';
import { predefinedRoleIdOf } from './seed-organization-roles.js';

/**
 * Deterministic fixture IDs referenced by the US2 contract tests.
 */
export const SEED_DELIVERY_METHOD_ID = '00000000-0000-4000-8000-0000000000e1';
export const SEED_PAYMENT_METHOD_ID = '00000000-0000-4000-8000-0000000000f1';
export const SEED_ADDRESS_DELIVERY_ID = '00000000-0000-4000-8000-0000000000d1';
export const SEED_ADDRESS_BILLING_ID = '00000000-0000-4000-8000-0000000000d2';

export const RFQ_SHIPPED_ORDER_ID = '00000000-0000-4000-8000-0000000003ff';
export const RFQ_ORDER_INVOICE_PENDING_ID = '00000000-0000-4000-8000-000000000301';
export const RFQ_ORDER_INVOICE_READY_ID = '00000000-0000-4000-8000-000000000302';

export const TEST_RACE_CUSTOMER_A_ID = '00000000-0000-4000-8000-000000000aa1';
export const TEST_RACE_CUSTOMER_B_ID = '00000000-0000-4000-8000-000000000aa2';
export const TEST_SUSPENDED_CUSTOMER_ID = '00000000-0000-4000-8000-0000000000a4';
export const TEST_SUSPENDED_ORGANIZATION_ID = '00000000-0000-4000-8000-0000000000ab';

/**
 * Minimum commerce fixtures shared across every US2 test:
 *   - one DeliveryMethod (courier), one PaymentMethod (bank_transfer).
 *   - two addresses bound to the test Organization (one delivery + one billing).
 *   - a StockLevel for SEED_PRODUCT_101_ID with onHand=100.
 */
export async function seedUs2Commerce(em: EntityManager): Promise<void> {
  const delivery = em.create(DeliveryMethod, {
    id: SEED_DELIVERY_METHOD_ID,
    code: 'in_person_pickup',
    name: { 'en-US': 'In-person pickup', 'pl-PL': 'Odbiór osobisty' },
    cost: '0.00',
    currency: 'PLN',
    // Feature 035 — shipping adapter backing this delivery method.
    adapter: 'personal_pickup',
  });
  const payment = em.create(PaymentMethod, {
    id: SEED_PAYMENT_METHOD_ID,
    code: 'bank_transfer',
    name: { 'en-US': 'Bank transfer', 'pl-PL': 'Przelew bankowy' },
    kind: 'bank_transfer',
    adapter: 'bank_transfer',
    statusOnPending: 'new',
    statusOnSuccess: 'paid',
    statusOnFailure: 'cancelled',
  });
  await em.persist([delivery, payment]).flush();

  const deliveryAddress = em.create(Address, {
    id: SEED_ADDRESS_DELIVERY_ID,
    organizationId: TEST_ORGANIZATION_ID,
    kind: 'delivery',
    recipientName: 'Stub Customer',
    street: 'ul. Odbioru 1',
    city: 'Warszawa',
    postalCode: '00-100',
    country: 'PL',
    isDefault: true,
  });
  const billingAddress = em.create(Address, {
    id: SEED_ADDRESS_BILLING_ID,
    organizationId: TEST_ORGANIZATION_ID,
    kind: 'billing',
    recipientName: 'Stub Customer',
    street: 'ul. Rozliczeń 2',
    city: 'Warszawa',
    postalCode: '00-101',
    country: 'PL',
    isDefault: true,
  });
  await em.persist([deliveryAddress, billingAddress]).flush();

  const stock = em.create(StockLevel, {
    productId: SEED_PRODUCT_101_ID,
    warehouseId: '00000000-0000-4000-8000-00000000d017',
    onHand: 100,
    reserved: 0,
  });
  await em.persist(stock).flush();
}

/**
 * Tops up the stock of exactly the products a file places orders for, so no
 * placement in it is refused on availability (issue #607).
 *
 * The statement it replaces, `update "stock_levels" set "on_hand" = 100000`,
 * rewrote every stock level in the database — rows other files had seeded and
 * were about to assert over. Naming the products is the scope: a file passes
 * the ones it orders, and nobody else's stock moves. An empty list is refused
 * rather than read as "every product", which is the shape this exists to end.
 */
export async function topUpStock(
  em: EntityManager,
  productIds: readonly string[],
  onHand = 100_000,
): Promise<void> {
  if (productIds.length === 0) {
    throw new Error('topUpStock: name the products this file places orders for');
  }
  const placeholders = productIds.map(() => '?').join(', ');
  await em
    .getConnection()
    .execute(`update "stock_levels" set "on_hand" = ? where "product_id" in (${placeholders})`, [onHand, ...productIds]);
}

/** `onHand` pieces of a product in the default warehouse, which it may have no stock row in yet. */
export async function putOnShelf(em: EntityManager, productId: string, onHand = 5): Promise<void> {
  const connection = em.getConnection();
  await connection.execute(`delete from stock_levels where product_id = ? and variant_id is null and warehouse_id = ?`, [productId, DEFAULT_WAREHOUSE_ID]);
  await connection.execute(
    `insert into stock_levels (id, product_id, warehouse_id, on_hand, reserved, created_at, updated_at) values (gen_random_uuid(), ?, ?, ?, 0, now(), now())`,
    [productId, DEFAULT_WAREHOUSE_ID, onHand],
  );
}

/**
 * T099 fixture — a second Organization in status=suspended plus a customer
 * account tied to the `stub-customer-session-suspended` cookie (added below to
 * the stub map). Placing an order must return 423.
 */
export async function seedSuspendedOrganization(em: EntityManager): Promise<void> {
  const passwordHash = await hashPassword(STUB_CUSTOMER_PASSWORD);
  const org = em.create(Organization, {
    id: TEST_SUSPENDED_ORGANIZATION_ID,
    name: 'Suspended Co',
    taxId: 'PL0000000098',
    // Feature 026 (Organizations) renamed `suspended` → `blocked`; the
    // existing fixture name + test semantics are preserved (cannot-transact),
    // only the literal value changes.
    status: 'blocked',
    vatStatus: 'vat_payer',
    registeredAddress: {
      street: 'ul. Wstrzymanych 1',
      city: 'Warszawa',
      postalCode: '00-700',
      country: 'PL',
    },
  });
  await em.persist(org).flush();
  // Feature 154 — an Organization with no sales channel may not shop anywhere;
  // bind the stores the harness seeds.
  await bindOrganizationsToFixtureChannelsSql(em, [TEST_SUSPENDED_ORGANIZATION_ID]);
  const customer = em.create(CustomerAccount, {
    id: TEST_SUSPENDED_CUSTOMER_ID,
    organizationId: TEST_SUSPENDED_ORGANIZATION_ID,
    email: 'suspended@example.com',
    passwordHash,
    firstName: 'Suspended',
    lastName: 'Customer',
    organizationRoleId: await predefinedRoleIdOf(em, TEST_SUSPENDED_ORGANIZATION_ID, 'administrator'),
    emailVerifiedAt: new Date(),
  });
  // Needs a non-empty cart so the order-place path passes the CART_EMPTY check
  // and reaches the suspended guard.
  await em.persist(customer).flush();
  const cart = em.create(Cart, {
    customerAccountId: customer.id,
    organizationId: org.id,
    status: 'active',
    salesChannelId: await systemDefaultSalesChannelId(em),
  });
  await em.persist(cart).flush();
  const item = em.create(CartItem, {
    cartId: cart.id,
    productId: SEED_PRODUCT_101_ID,
    quantity: 1,
    unitPrice: '19.99',
    currency: 'PLN',
  });
  await em.persist(item).flush();
}

/**
 * T100 fixture — two customers with one-item carts each pointing at the same
 * stock-1 product. Exactly one order wins.
 */
export async function seedStockRaceFixture(em: EntityManager): Promise<void> {
  const passwordHash = await hashPassword(STUB_CUSTOMER_PASSWORD);
  const a = em.create(CustomerAccount, {
    id: TEST_RACE_CUSTOMER_A_ID,
    organizationId: TEST_ORGANIZATION_ID,
    email: 'race-a@example.com',
    passwordHash,
    firstName: 'Race',
    lastName: 'A',
    organizationRoleId: await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'member'),
    emailVerifiedAt: new Date(),
  });
  const b = em.create(CustomerAccount, {
    id: TEST_RACE_CUSTOMER_B_ID,
    organizationId: TEST_ORGANIZATION_ID,
    email: 'race-b@example.com',
    passwordHash,
    firstName: 'Race',
    lastName: 'B',
    organizationRoleId: await predefinedRoleIdOf(em, TEST_ORGANIZATION_ID, 'member'),
    emailVerifiedAt: new Date(),
  });
  await em.persist([a, b]).flush();

  // Cap stock at 1 — overwrite whatever seedUs2Commerce wrote.
  await em.getConnection().execute(
    `update stock_levels set on_hand = 1, reserved = 0 where product_id = ?`,
    [SEED_PRODUCT_101_ID],
  );

  const salesChannelId = await systemDefaultSalesChannelId(em);
  for (const cust of [a, b]) {
    const cart = em.create(Cart, {
      customerAccountId: cust.id,
      organizationId: TEST_ORGANIZATION_ID,
      status: 'active',
      salesChannelId,
    });
    await em.persist(cart).flush();
    const item = em.create(CartItem, {
      cartId: cart.id,
      productId: SEED_PRODUCT_101_ID,
      quantity: 1,
      unitPrice: '19.99',
      currency: 'PLN',
    });
    await em.persist(item).flush();
  }
}

/**
 * Cart seed for the primary stub customer — used by T098 (empty) inverse and T103 happy path.
 *
 * The basket is the one of `salesChannelId`, the system default unless a test
 * places on another channel: a customer holds one basket per channel and an
 * order is placed from the basket of its own (`specs/154-sales-channel-access/`).
 * An active basket the customer already holds on that channel is replaced —
 * `carts_one_active_per_customer_per_channel` admits one, and a seed that left
 * the old one beside the new would have no basket to write.
 */
export async function seedCartForStubCustomer(
  em: EntityManager,
  salesChannelId?: string,
): Promise<void> {
  const channelId = salesChannelId ?? (await systemDefaultSalesChannelId(em));
  const previous = await em.find(Cart, {
    customerAccountId: TEST_CUSTOMER_ID,
    salesChannelId: channelId,
    status: 'active',
  });
  if (previous.length > 0) {
    const ids = previous.map((c) => c.id);
    await em.nativeDelete(CartItem, { cartId: { $in: ids } });
    await em.nativeDelete(Cart, { id: { $in: ids } });
  }
  const cart = em.create(Cart, {
    customerAccountId: TEST_CUSTOMER_ID,
    organizationId: TEST_ORGANIZATION_ID,
    status: 'active',
    salesChannelId: channelId,
  });
  await em.persist(cart).flush();
  const item = em.create(CartItem, {
    cartId: cart.id,
    productId: SEED_PRODUCT_101_ID,
    quantity: 2,
    unitPrice: '19.99',
    currency: 'PLN',
  });
  await em.persist(item).flush();
}

/** T101 fixture — an Order already in status=shipped. Admin shipped→new → 409. */
export async function seedShippedOrder(em: EntityManager): Promise<void> {
  const order = em.create(Order, {
    id: RFQ_SHIPPED_ORDER_ID,
    organizationId: TEST_ORGANIZATION_ID,
    placedByCustomerAccountId: TEST_CUSTOMER_ID,
    salesChannelId: '00000000-0000-4000-8000-0000000000c1',
    status: 'shipment_sent',
    paymentStatus: 'paid',
    deliveryAddress: {
      recipientName: 'Stub', street: 'ul. Odbioru 1', city: 'Warszawa',
      postalCode: '00-100', country: 'PL',
    },
    billingAddress: {
      recipientName: 'Stub', street: 'ul. Rozliczeń 2', city: 'Warszawa',
      postalCode: '00-101', country: 'PL',
    },
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    deliveryMethodSnapshot: { code: 'in_person_pickup', name: 'Pickup', cost: 0 },
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
    paymentMethodSnapshot: { code: 'bank_transfer', name: 'BT', kind: 'bank_transfer' },
    subtotal: '39.98',
    taxTotal: '9.20',
    deliveryTotal: '0.00',
    total: '49.18',
    currency: 'PLN',
    placedAt: new Date(),
  });
  await em.persist(order).flush();
}

/** T102 fixture — two Orders plus their invoice rows in different states. */
export async function seedOrdersForInvoiceTests(em: EntityManager): Promise<void> {
  const baseOrder = (id: string) =>
    em.create(Order, {
      id,
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: '00000000-0000-4000-8000-0000000000c1',
      status: 'paid',
      paymentStatus: 'paid',
      deliveryAddress: {
        recipientName: 'Stub', street: 'ul. Odbioru 1', city: 'Warszawa',
        postalCode: '00-100', country: 'PL',
      },
      billingAddress: {
        recipientName: 'Stub', street: 'ul. Rozliczeń 2', city: 'Warszawa',
        postalCode: '00-101', country: 'PL',
      },
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      deliveryMethodSnapshot: { code: 'in_person_pickup', name: 'Pickup', cost: 0 },
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      paymentMethodSnapshot: { code: 'bank_transfer', name: 'BT', kind: 'bank_transfer' },
      subtotal: '19.99',
      taxTotal: '4.60',
      deliveryTotal: '0.00',
      total: '24.59',
      currency: 'PLN',
      placedAt: new Date(),
    });

  const pendingOrder = baseOrder(RFQ_ORDER_INVOICE_PENDING_ID);
  const readyOrder = baseOrder(RFQ_ORDER_INVOICE_READY_ID);
  await em.persist([pendingOrder, readyOrder]).flush();

  const pendingInvoice = em.create(Invoice, {
    orderId: pendingOrder.id,
    kind: 'proforma',
    number: 'INV-TEST-PENDING',
    currency: 'PLN',
    total: '24.59',
    status: 'pending',
  });
  const readyInvoice = em.create(Invoice, {
    orderId: readyOrder.id,
    kind: 'invoice',
    number: 'INV-TEST-READY',
    currency: 'PLN',
    total: '24.59',
    status: 'ready',
  });
  await em.persist([pendingInvoice, readyInvoice]).flush();
}
