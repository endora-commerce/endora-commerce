import { describe, expect, it } from 'vitest';
import {
  adminOrderStatusListResponseSchema,
  orderStatusOptionSchema,
} from '../src/payment-methods.js';

/**
 * Issue #3976 — `GET /api/v1/admin/order-statuses` answers the shop's own
 * statuses, named the way the shop names them, in lifecycle order. The option
 * carried an English `label` made from the code; the names are operator content
 * and the reader picks its language (`orderStatusName`).
 */
describe('orderStatusOptionSchema (#3976)', () => {
  const option = {
    code: 'awaiting_pickup',
    name: { en: 'Awaiting pickup', pl: 'Czeka na odbiór' },
    defaultName: 'Awaiting pickup',
    isTerminal: false,
  };

  it('carries the code, every name, the default name and whether the status is terminal', () => {
    expect(orderStatusOptionSchema.parse(option)).toEqual(option);
  });

  it('has no label any more', () => {
    expect(orderStatusOptionSchema.safeParse({ code: 'new', label: 'New' }).success).toBe(false);
    expect(orderStatusOptionSchema.parse({ ...option, label: 'ignored' })).not.toHaveProperty('label');
  });

  it('is the list answer of the admin route', () => {
    expect(adminOrderStatusListResponseSchema.parse({ data: [option] })).toEqual({ data: [option] });
  });
});
