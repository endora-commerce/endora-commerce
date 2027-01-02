import { describe, expect, it, vi } from 'vitest';

/**
 * Review of issue #3976 — the delivery-method form reads its order statuses
 * from `delivery_methods`' own route. It read `payment_methods`'
 * `GET /api/v1/admin/order-statuses`, so switching `payment_methods` off left
 * the delivery form with no statuses to choose from.
 */

const calls = vi.hoisted(() => [] as string[]);
vi.mock('@endora-commerce/admin-kit/lib', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    apiClient: {
      get: async (path: string) => {
        calls.push(path);
        return { data: [] };
      },
    },
  };
});

const { deliveryMethodsClient } = await import(
  '../../../../packages/modules/delivery_methods/src/admin/api/delivery-methods-client'
);

describe('deliveryMethodsClient.orderStatuses', () => {
  it('reads the statuses from the delivery-methods route, not the payment-methods one', async () => {
    await deliveryMethodsClient.orderStatuses();
    expect(calls).toEqual(['/api/v1/admin/delivery-methods/order-statuses']);
  });
});
