import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  returnCaseDetailSchema,
  setDeliveryRefusedRequestSchema,
  type CorrectiveInvoiceInput,
  type OrderRefundedCharges,
  type OrderReturnedQuantity,
  type SetDeliveryRefusedRequest,
} from './returns.js';

/**
 * Issue #2787 (PR 2) — a return case can be marked *Parcel refused — never
 * delivered*. Every addition is optional, so a reader or an implementation
 * built for 0.116.0 keeps compiling and keeps meaning what it meant.
 */
describe('the refused parcel (#2787)', () => {
  it('marks the returned quantities and the charges a refused parcel gave back, optionally', () => {
    expectTypeOf<OrderReturnedQuantity['deliveryRefused']>().toEqualTypeOf<true | undefined>();
    expectTypeOf<OrderRefundedCharges['deliveryRefused']>().toEqualTypeOf<{ delivery: string; surcharge: string } | undefined>();
    const before: OrderReturnedQuantity = { orderItemId: 'oi-1', quantity: 1, discount: '0.00' };
    const after: OrderReturnedQuantity = { ...before, deliveryRefused: true };
    expect(after.quantity).toBe(before.quantity);
  });

  it('lets a correction say the goods were never delivered, optionally', () => {
    expectTypeOf<CorrectiveInvoiceInput['deliveryRefused']>().toEqualTypeOf<true | undefined>();
  });

  it('accepts the flag as a boolean and nothing else', () => {
    expectTypeOf<SetDeliveryRefusedRequest>().toEqualTypeOf<{ deliveryRefused: boolean }>();
    expect(setDeliveryRefusedRequestSchema.parse({ deliveryRefused: true })).toEqual({ deliveryRefused: true });
    expect(setDeliveryRefusedRequestSchema.safeParse({ deliveryRefused: 'yes' }).success).toBe(false);
    expect(setDeliveryRefusedRequestSchema.safeParse({}).success).toBe(false);
  });

  it('shows the flag on the case detail, optionally on the wire', () => {
    expect(returnCaseDetailSchema.shape.deliveryRefused.safeParse(undefined).success).toBe(true);
    expect(returnCaseDetailSchema.shape.deliveryRefused.safeParse(true).success).toBe(true);
    expect(returnCaseDetailSchema.shape.deliveryRefused.safeParse('true').success).toBe(false);
  });
});
