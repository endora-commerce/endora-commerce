import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { Address, PaymentMethod } from '../../helpers/package-entities.js';

/**
 * A real channel: an admin-created order naming no channel is refused with 404.
 * Set in `beforeAll`.
 */
let orderChannelId: string;

/**
 * Issue #1949 — a payment method that exists, is bound to no channel and is
 * switched off. The admin service's own gates (the Organization's allow-lists,
 * the channel's offer) admit it, so the inline addresses are written and it is
 * `placeOrder` that refuses. Set in `beforeAll`.
 */
let inactivePaymentMethodId: string;

interface OrderBody {
  data: {
    id: string;
    deliveryAddress: { recipientName: string; street: string; city: string };
    billingAddress: { recipientName: string };
  };
}

/**
 * Feature 038 (US3) — the sales rep can type a brand-new address inline. The
 * address is always snapshotted onto the order; the `saveToAddressBook` flag
 * controls whether it also persists to the org address book for reuse.
 */
describe('Admin create order with inline addresses (US3)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    orderChannelId = await systemDefaultSalesChannelId(h.em());
    const em = h.em().fork();
    const method = em.create(PaymentMethod, {
      code: `inactive_${randomUUID().slice(0, 8)}`,
      name: { default: 'Switched-off transfer' },
      kind: 'bank_transfer',
      adapter: 'bank_transfer',
      status: 'inactive',
      statusOnPending: 'new',
      statusOnSuccess: 'paid',
      statusOnFailure: 'cancelled',
    });
    await em.flush();
    inactivePaymentMethodId = method.id;
  });
  afterAll(async () => {
    if (inactivePaymentMethodId) {
      await h.em().fork().nativeDelete(PaymentMethod, { id: inactivePaymentMethodId });
    }
    await teardownBackendServer(h);
  });

  /**
   * The test's own recipients in the Organization's book: every row written,
   * soft-deleted or not, and the live ones among them — both answered by the
   * database, so a removal is told apart from a write that never happened.
   */
  const bookRowsFor = async (recipients: readonly string[]) => {
    const where = { organizationId: TEST_ORGANIZATION_ID, recipientName: { $in: [...recipients] } };
    const [written, live] = await Promise.all([
      h.em().fork().find(Address, where),
      h.em().fork().find(Address, { ...where, deletedAt: null }),
    ]);
    return {
      written: written.map((a) => a.recipientName).sort(),
      live: live.map((a) => a.recipientName),
    };
  };

  it('saves a new address when flagged, and keeps a non-saved one off the book', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: orderChannelId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddress: {
          recipientName: 'Transient Tina',
          street: 'One-Time St 1',
          city: 'Warsaw',
          postalCode: '00-001',
          country: 'PL',
          saveToAddressBook: false,
        },
        billingAddress: {
          recipientName: 'Saved Sam',
          street: 'Keep Ave 2',
          city: 'Krakow',
          postalCode: '30-002',
          country: 'PL',
          saveToAddressBook: true,
        },
      },
    });
    expect(res.statusCode).toBe(201);
    const { data } = res.json() as OrderBody;

    // The order keeps a standalone snapshot of BOTH typed addresses.
    expect(data.deliveryAddress.recipientName).toBe('Transient Tina');
    expect(data.deliveryAddress.street).toBe('One-Time St 1');
    expect(data.billingAddress.recipientName).toBe('Saved Sam');

    // The saved (billing) address remains in the org book; the one-time
    // (delivery) address was soft-deleted and no longer appears.
    const live = await h
      .em()
      .find(Address, { organizationId: TEST_ORGANIZATION_ID, deletedAt: null });
    const recipients = live.map((a) => a.recipientName);
    expect(recipients).toContain('Saved Sam');
    expect(recipients).not.toContain('Transient Tina');
  });

  it('leaves no address in the book when the basket refuses the order, saved or not', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: orderChannelId,
        // An unknown product is refused by the basket, after the inline addresses are written.
        items: [{ productId: '00000000-0000-4000-8000-00000000f00d', quantity: 1 }],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddress: {
          recipientName: 'Refused Rita',
          street: 'Nowhere St 4',
          city: 'Poznan',
          postalCode: '60-004',
          country: 'PL',
          saveToAddressBook: true,
        },
        billingAddress: {
          recipientName: 'Refused Rob',
          street: 'Nowhere St 5',
          city: 'Poznan',
          postalCode: '60-005',
          country: 'PL',
          saveToAddressBook: false,
        },
      },
    });
    expect(res.statusCode).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe('PRODUCT_NOT_FOUND');

    // Both were written before the basket refused, and both were removed again.
    const book = await bookRowsFor(['Refused Rita', 'Refused Rob']);
    expect(book.written).toEqual(['Refused Rita', 'Refused Rob']);
    expect(book.live).toEqual([]);
  });

  it('leaves no address in the book when placement itself refuses the order, saved or not', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: orderChannelId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        // Switched off: refused by `placeOrder`, after the basket and the inline addresses are written.
        paymentMethodId: inactivePaymentMethodId,
        deliveryAddress: {
          recipientName: 'Placement-Refused Paula',
          street: 'Nowhere St 6',
          city: 'Lodz',
          postalCode: '90-006',
          country: 'PL',
          saveToAddressBook: true,
        },
        billingAddress: {
          recipientName: 'Placement-Refused Piotr',
          street: 'Nowhere St 7',
          city: 'Lodz',
          postalCode: '90-007',
          country: 'PL',
          saveToAddressBook: false,
        },
      },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe('ORDER_PAYMENT_METHOD_UNAVAILABLE');

    // Both were written before placement refused, and both were removed again.
    const book = await bookRowsFor(['Placement-Refused Paula', 'Placement-Refused Piotr']);
    expect(book.written).toEqual(['Placement-Refused Paula', 'Placement-Refused Piotr']);
    expect(book.live).toEqual([]);
  });

  it('rejects supplying both an id and an inline address for the same side', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: orderChannelId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: '00000000-0000-4000-8000-0000000000d1',
        deliveryAddress: {
          recipientName: 'Both Bob',
          street: 'Conflict Rd 3',
          city: 'Gdansk',
          postalCode: '80-003',
          country: 'PL',
          saveToAddressBook: false,
        },
        billingAddressId: '00000000-0000-4000-8000-0000000000d2',
      },
    });
    expect(res.statusCode).toBe(400);
  });
});
