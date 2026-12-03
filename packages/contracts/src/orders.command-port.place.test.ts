import { describe, expectTypeOf, it } from 'vitest';
import type { AggregateCommandOptions } from './aggregate-ports.js';
import type {
  OrderCommandPort,
  OrderCustomerContext,
  OrderPlacementPort,
  OrderPlaceOptions,
  PlacedOrderRecord,
  PlaceOrderRequest,
} from './orders.js';

/**
 * `specs/186-aggregate-ports/` T097 (US11, issue #1887) — `place` on the Order
 * aggregate port: the customer, the checkout's request (the payer is
 * `payerOrganizationId` on it), and options that are the aggregate ports' own
 * plus the placement options `OrderPlacementPort.placeOrder` took, so a
 * caller of the deprecated method moves by renaming the port.
 */
describe('OrderCommandPort.place (186 US11)', () => {
  it('takes the customer, the checkout request and the placement options, and answers the placed record', () => {
    expectTypeOf<OrderCommandPort['place']>().toEqualTypeOf<
      (ctx: OrderCustomerContext, request: PlaceOrderRequest, options?: OrderPlaceOptions) => Promise<PlacedOrderRecord>
    >();
  });

  it('extends the aggregate ports’ options with the placement’s own', () => {
    expectTypeOf<OrderPlaceOptions>().toMatchTypeOf<AggregateCommandOptions>();
    expectTypeOf<keyof OrderPlaceOptions>().toEqualTypeOf<
      keyof AggregateCommandOptions | 'language' | 'languageTag' | 'workingBasketId'
    >();
  });

  it('names the payer on the request, never on the options', () => {
    expectTypeOf<PlaceOrderRequest['payerOrganizationId']>().toEqualTypeOf<string | undefined>();
  });

  it('accepts every argument the deprecated placeOrder accepts', () => {
    type Legacy = Parameters<OrderPlacementPort['placeOrder']>;
    expectTypeOf<Legacy[0]>().toEqualTypeOf<Parameters<OrderCommandPort['place']>[0]>();
    expectTypeOf<Legacy[1]>().toEqualTypeOf<Parameters<OrderCommandPort['place']>[1]>();
    expectTypeOf<NonNullable<Legacy[2]>>().toMatchTypeOf<OrderPlaceOptions>();
    expectTypeOf<ReturnType<OrderPlacementPort['placeOrder']>>().toEqualTypeOf<ReturnType<OrderCommandPort['place']>>();
  });
});
