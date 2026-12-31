import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape, type OrderReadPort, type PaymentMethodReadPort, type PaymentReadPort } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { OrderPaymentStatusLockPort } from '@endora-commerce/mod-orders/ports';
import { Payment } from '../entities/payment.entity.js';
import { paymentsErrorCodes } from '../../manifest.js';

export const PAYMENT_ATTEMPT_CLOSE_ACTION = 'order.payment_attempt.close';

/**
 * An operator closes a payment attempt the gateway never reported on (issue #3807), so that the
 * buyer's next try opens a new one. The gateway is not told: the buyer may still finish on its page,
 * and that payment is then recorded as any other, on this attempt and on the order.
 *
 * The order keeps its payment status, because nothing was declined. Its row is locked first, as a
 * reported success locks it, so a close and a success of one attempt never cross: the second sees
 * what the first wrote, a success wins over a close, and a close of a paid attempt is refused.
 */
export class PaymentAttemptCloseService {
  constructor(
    private readonly deps: {
      readonly orderRead: OrderReadPort;
      readonly payments: Pick<PaymentReadPort, 'findById'>;
      readonly methods: Pick<PaymentMethodReadPort, 'findById'>;
      readonly orderLock: OrderPaymentStatusLockPort;
      readonly commandBus: () => CommandBus;
    },
  ) {}

  async close(orderId: string, paymentId: string): Promise<Payment> {
    // The tenant boundary: `Payment` carries no organization, the order's read does.
    if (!(await this.deps.orderRead.findById(orderId))) throw orderNotFound();
    const attempt = isUuidShape(paymentId) ? await this.deps.payments.findById(paymentId) : null;
    if (attempt?.orderId !== orderId) throw paymentNotFound();
    // A transfer has no page to be stuck on: it simply waits, and the buyer has nothing to start again.
    if ((await this.deps.methods.findById(attempt.paymentMethodId))?.kind !== 'gateway') {
      throw new HttpError(
        409,
        paymentsErrorCodes.PAYMENT_ATTEMPT_NOT_AT_GATEWAY,
        'Only a payment attempt at a gateway can be closed.',
        { orderId, paymentId },
      );
    }
    return this.deps.commandBus().run(this.#command(orderId, paymentId));
  }

  #command(orderId: string, paymentId: string): Command<Payment> {
    return {
      action: PAYMENT_ATTEMPT_CLOSE_ACTION,
      objectType: 'order',
      objectId: orderId,
      run: async ({ em }) => {
        if ((await this.deps.orderLock.lockPaymentRecorded(em, orderId)) === null) throw orderNotFound();
        const payment = await em.findOne(
          Payment,
          { id: paymentId, orderId },
          { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true },
        );
        if (!payment) throw paymentNotFound();
        if (payment.status !== 'awaiting_payment') {
          throw new HttpError(
            409,
            paymentsErrorCodes.PAYMENT_ATTEMPT_ENDED,
            'This payment attempt already has a result, so it cannot be closed.',
            { orderId, paymentId, status: payment.status },
          );
        }
        payment.status = 'failed';
        payment.closedAt = new Date();
        await em.flush();
        return {
          result: payment,
          before: { paymentId, attemptNo: payment.attemptNo, status: 'awaiting_payment' },
          after: { paymentId, attemptNo: payment.attemptNo, status: payment.status },
        };
      },
    };
  }
}

const orderNotFound = (): HttpError => new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
const paymentNotFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'The order has no such payment.');
