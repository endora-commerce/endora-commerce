import type { CommandBus } from '@endora-commerce/platform/commands';
import { ERROR_CODES, isUuidShape, moneySum, type RecordExtraPaymentReturnRequest, type RecordOverpaymentReturnRequest } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import {
  makeRecordExtraPaymentReturnCommand,
  makeRecordOverpaymentReturnCommand,
  makeWithdrawExtraPaymentReturnCommand,
  makeWithdrawOverpaymentReturnCommand,
  overpaymentReturnRefused,
} from '../commands/order-overpayment-return.command.js';
import type { Order } from '../entities/order.entity.js';
import type { OrderAmountDueService } from './order-amount-due-service.js';

/** Issue #3765 — the caller has loaded the order through the administrator's scope. */
export class OrderOverpaymentReturnService {
  constructor(
    private readonly deps: {
      readonly commandBus: Pick<CommandBus, 'run'>;
      readonly amountDue: Pick<OrderAmountDueService, 'of' | 'secondPayment' | 'openPaymentBesideTheMark'>;
      /** The zone the order's sales channel reads its dates in. */
      readonly timeZone: (salesChannelId: string) => Promise<string>;
    },
  ) {}

  async record(order: Order, input: RecordOverpaymentReturnRequest): Promise<void> {
    await this.#assertNotInTheFuture(order, input.returnedOn);
    await this.deps.commandBus.run(
      makeRecordOverpaymentReturnCommand({ owed: (locked) => this.#owed(locked) }, order.id, input),
    );
  }

  async withdraw(order: Order, returnId: string): Promise<void> {
    if (!isUuidShape(returnId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'The order has no such record.');
    await this.deps.commandBus.run(makeWithdrawOverpaymentReturnCommand(order.id, returnId));
  }

  /** Issue #3952 — the gateway's payment of an order marked as paid by hand was given back another way. */
  async recordExtraPayment(order: Order, input: RecordExtraPaymentReturnRequest): Promise<void> {
    await this.#assertNotInTheFuture(order, input.returnedOn);
    await this.deps.commandBus.run(
      makeRecordExtraPaymentReturnCommand({ openPaymentId: (locked) => this.deps.amountDue.openPaymentBesideTheMark(locked) }, order.id, input),
    );
  }

  async withdrawExtraPayment(order: Order, returnId: string): Promise<void> {
    if (!isUuidShape(returnId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'The order has no such record.');
    await this.deps.commandBus.run(makeWithdrawExtraPaymentReturnCommand(order.id, returnId));
  }

  async #assertNotInTheFuture(order: Order, day: string): Promise<void> {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: await this.deps.timeZone(order.salesChannelId), dateStyle: 'short' });
    if (day > today.format(new Date())) throw overpaymentReturnRefused({ code: 'future_date' });
  }

  /** What a return lowered (issue #3765) and what a second payment brought (issue #3807), together. */
  async #owed(order: Order): Promise<string> {
    const [due, second] = [await this.deps.amountDue.of(order), await this.deps.amountDue.secondPayment(order)];
    return moneySum([due?.overpaid?.owed ?? 0, second?.owed ?? 0]);
  }
}
