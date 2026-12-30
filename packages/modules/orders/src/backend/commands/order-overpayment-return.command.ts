import { LockMode } from '@mikro-orm/core';
import {
  compareDecimals,
  decimalText,
  ERROR_CODES,
  moneySum,
  type OrderAmountDue,
  type OverpaymentReturnRefusalDetails,
  type RecordOverpaymentReturnRequest,
} from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Order } from '../entities/order.entity.js';
import { OrderOverpaymentReturn } from '../entities/order-overpayment-return.entity.js';

export const ORDER_OVERPAYMENT_RETURN_RECORD_ACTION = 'order.overpayment_return.record';
export const ORDER_OVERPAYMENT_RETURN_WITHDRAW_ACTION = 'order.overpayment_return.withdraw';

/**
 * `order.overpayment_return.record` (issue #3765). What is owed is read under the order's lock, so of
 * two records of one difference the second is refused. Audited by the record's id: names only.
 */
export function makeRecordOverpaymentReturnCommand(
  deps: { readonly amountDue: (order: Order) => Promise<OrderAmountDue | null> },
  orderId: string,
  input: RecordOverpaymentReturnRequest,
): Command<void> {
  return {
    action: ORDER_OVERPAYMENT_RETURN_RECORD_ACTION,
    objectType: 'order',
    objectId: orderId,
    run: async ({ em, actor }) => {
      const order = await lockedOrder(em, orderId);
      const owed = (await deps.amountDue(order))?.overpaid?.owed ?? 0;
      if (owed <= 0) throw overpaymentReturnRefused({ code: 'nothing_owed' });
      if (compareDecimals(input.amount, owed) > 0) {
        throw overpaymentReturnRefused({ code: 'more_than_owed', owed: moneySum([owed]), currency: order.currency });
      }
      const row = em.create(OrderOverpaymentReturn, {
        orderId,
        amount: decimalText(input.amount),
        returnedOn: input.returnedOn,
        recordedByAdminUserId: actor.actorAdminUserId ?? null,
      });
      await em.flush();
      return { result: undefined, before: { overpaymentReturnId: null }, after: { overpaymentReturnId: row.id } };
    },
  };
}

/** `order.overpayment_return.withdraw` — the record was a mistake. Withdrawn again, it writes nothing. */
export function makeWithdrawOverpaymentReturnCommand(orderId: string, returnId: string): Command<void> {
  return {
    action: ORDER_OVERPAYMENT_RETURN_WITHDRAW_ACTION,
    objectType: 'order',
    objectId: orderId,
    run: async ({ em, actor }) => {
      await lockedOrder(em, orderId);
      const row = await em.findOne(OrderOverpaymentReturn, { id: returnId, orderId }, { refresh: true });
      if (!row) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'The order has no such record.');
      if (row.withdrawnAt) return { result: undefined, skipAudit: true };
      row.withdrawnAt = new Date();
      row.withdrawnByAdminUserId = actor.actorAdminUserId ?? null;
      await em.flush();
      return { result: undefined, before: { overpaymentReturnId: row.id }, after: { overpaymentReturnId: null } };
    },
  };
}

type CommandEm = Parameters<Command<void>['run']>[0]['em'];

async function lockedOrder(em: CommandEm, orderId: string): Promise<Order> {
  const order = await em.findOne(Order, { id: orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
  if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
  return order;
}

export function overpaymentReturnRefused(details: OverpaymentReturnRefusalDetails): HttpError {
  return new HttpError(409, ERROR_CODES.ORDER_OVERPAYMENT_RETURN_REFUSED, 'The returned difference is not recorded.', details);
}
