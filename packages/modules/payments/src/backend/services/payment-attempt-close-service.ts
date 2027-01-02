import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape, settlementMismatchesOf, type OrderReadPort, type PaymentMethodReadPort, type PaymentReadPort } from '@endora-commerce/contracts';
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

  /**
   * Issue #3886 — ends the attempt a return made outdated, because the buyer starts one for the lower
   * amount. Its caller has checked that the order is the buyer's. Money the provider reported for the
   * attempt in the meantime keeps it open: it may be the buyer's payment.
   */
  async closeOutdated(orderId: string, paymentId: string): Promise<void> {
    await this.deps.commandBus().run(
      this.#command(orderId, paymentId, (payment) => {
        if (settlementMismatchesOf(payment.providerDetails).length > 0) throw amountLowered();
      }),
    );
  }

  #command(orderId: string, paymentId: string, assertClosable?: (payment: Payment) => void): Command<Payment> {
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
        assertClosable?.(payment);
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

/** Issue #3757 — a return lowered what is left to pay, and the rest cannot be taken online. */
export const amountLowered = (): HttpError =>
  new HttpError(
    409,
    paymentsErrorCodes.PAYMENT_AMOUNT_LOWERED,
    'A return lowered what is left to pay for this order, and the rest cannot be paid online.',
  );
/** The money term of both retries: nothing is left for the buyer to pay. */
export const notDue = (): HttpError =>
  new HttpError(409, paymentsErrorCodes.PAYMENT_NOT_DUE, 'This order is not awaiting payment.');
/** Issue #3886 — the operator's retry leaves an open attempt of another amount to the operator. */
export const openAttemptOfAnotherAmount = (orderId: string, paymentId: string): HttpError =>
  new HttpError(
    409,
    paymentsErrorCodes.PAYMENT_AMOUNT_LOWERED,
    'An open attempt still asks for the amount before the return. Close it first.',
    { code: 'close_first', orderId, paymentId },
  );
/** Issue #3886 — what is left to pay is not what the payment was being started for. */
export const amountChanged = (): HttpError =>
  new HttpError(409, paymentsErrorCodes.PAYMENT_AMOUNT_CHANGED, 'The amount to pay has changed, so no payment was started.');
const orderNotFound = (): HttpError => new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
const paymentNotFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'The order has no such payment.');
