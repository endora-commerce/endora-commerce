import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AddressServicePort,
  CartWritePort,
  CustomerAccountReadPort,
  TransactionalEmailSendInput,
} from '@endora-commerce/contracts';
import { buildAdminCreatedOrderEmail } from '../email-templates/admin-created-order.js';
import { ADMIN_CREATED_ORDER_DEFAULT } from '../email-templates/secondary-defaults.js';
import { OrderCreationAdminService } from './order-creation-admin-service.js';
import type { OrderService } from './order-service.js';

/**
 * Issue #3838 — the e-mail about an order staff placed for the buyer sent them to "pay for it at
 * checkout". The order exists: the message says who placed it and links to it, and nothing of paying.
 */

const CHANNEL = '00000000-0000-4000-8000-0000000000c1';

async function sentFor(orderPageUrl: (() => Promise<string | null>) | undefined): Promise<TransactionalEmailSendInput> {
  const send = vi.fn(async (_input: TransactionalEmailSendInput) => ({ status: 'sent' as const }));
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
      placeOrder: async () => ({ id: 'order-1', businessId: 'ORD-1', salesChannelId: CHANNEL, language: 'pl-PL' }),
      assertMethodsAllowedForOrganization: async () => undefined,
      assertMethodsOfferedInChannel: async () => undefined,
    } as unknown as OrderService,
    {} as AddressServicePort,
    {
      findById: async () => ({ id: 'c1', organizationId: 'o1', email: 'buyer@example.com', preferredLanguage: 'pl-PL' }),
    } as unknown as CustomerAccountReadPort,
    { listChannelsForEntity: async () => [{ id: CHANNEL, active: true }] } as never,
    { findByIds: async () => [] },
    undefined,
    () => ({ send }) as never,
    undefined,
    { assertLinesInCategory: async () => undefined },
    undefined,
    orderPageUrl,
  );
  await svc.create('admin-1', {
    customerAccountId: 'c1',
    salesChannelId: CHANNEL,
    items: [{ productId: '00000000-0000-4000-8000-000000000101', quantity: 1 }],
    deliveryMethodId: 'd1',
    paymentMethodId: 'p1',
    deliveryAddressId: 'a1',
    billingAddressId: 'a1',
  } as never);
  expect(send).toHaveBeenCalledTimes(1);
  return send.mock.calls[0]![0];
}

describe('the e-mail about an order staff placed for a buyer', () => {
  it('links to that order in the shop and language it was placed in', async () => {
    const orderPageUrl = vi.fn(async () => 'https://shop.example.com/pl/orders/order-1');
    const sent = await sentFor(orderPageUrl);
    expect(sent.code).toBe('admin_created_order');
    expect(sent.language).toBe('pl-PL');
    expect(orderPageUrl).toHaveBeenCalledWith('order-1', CHANNEL, 'pl-PL');
    expect(sent.variables).toEqual({
      order: { id: 'order-1', businessId: 'ORD-1', url: 'https://shop.example.com/pl/orders/order-1' },
    });
  });

  it('goes out without the link when its address cannot be read', async () => {
    expect((await sentFor(async () => null)).variables).toMatchObject({ order: { url: '' } });
    expect((await sentFor(undefined)).variables).toMatchObject({ order: { url: '' } });
    const failing = async (): Promise<string> => Promise.reject(new Error('settings are away'));
    expect((await sentFor(failing)).variables).toMatchObject({ order: { url: '' } });
  });

  it('says nothing of paying, in either language', () => {
    const { languages } = ADMIN_CREATED_ORDER_DEFAULT.defaultContent as { languages: Record<string, unknown> };
    expect(JSON.stringify(languages['en-US'])).toContain('{{var order.url}}');
    expect(JSON.stringify(languages['en-US'])).not.toMatch(/checkout|pay for/i);
    expect(JSON.stringify(languages['pl-PL'])).toContain('{{var order.url}}');
    expect(JSON.stringify(languages['pl-PL'])).not.toMatch(/opłac|kasie/i);
    const legacy = buildAdminCreatedOrderEmail({ to: 'b@example.com', businessId: 'ORD-1', orderId: 'order-1', url: 'https://x/orders/1' });
    expect(legacy.text).toContain('https://x/orders/1');
    expect(legacy.text).not.toMatch(/checkout/);
  });
});
