import type {
  OrderReadPort,
  PaymentMethodReadPort,
  PaymentRefundRoute,
  PaymentRefundRouteReadPort,
} from '@endora-commerce/contracts';
import { gatewayRefundRegistry } from './registry-singleton.js';
import { orderAdapterKey } from './payment-refund.js';

/** `paymentRefundRouteReadPort` — how an order's payment can be given back (issue #905). */
export class PaymentRefundRouteReadService implements PaymentRefundRouteReadPort {
  constructor(
    private readonly orderRead: OrderReadPort,
    private readonly paymentMethodRead: PaymentMethodReadPort,
  ) {}

  async findByOrderId(orderId: string): Promise<PaymentRefundRoute> {
    const order = await this.orderRead.findById(orderId);
    switch (order?.paymentMethodSnapshot?.kind) {
      case 'bank_transfer':
        return 'bank_transfer';
      case 'credit_limit':
        return 'same_means';
      case 'gateway': {
        const adapterKey = await orderAdapterKey(order, this.paymentMethodRead);
        // A gateway whose module is switched off is meant to be back, and refunds then.
        const refunds =
          gatewayRefundRegistry.resolve(adapterKey) || gatewayRefundRegistry.absentOwnerFor(adapterKey) !== null;
        return refunds ? 'same_means' : 'other_means';
      }
      default:
        return 'other_means';
    }
  }
}
