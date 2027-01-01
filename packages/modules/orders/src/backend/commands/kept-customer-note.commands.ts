import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, keptDataDeleteAfter, type KeptCustomerNoteReadReason } from '@endora-commerce/contracts';
import type { Command, ErasureGrant } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ORDER_STATUS_COMPLETED } from '../domain/order-status-graph.js';
import { OrderKeptCustomerNote } from '../entities/order-kept-customer-note.entity.js';
import { Order } from '../entities/order.entity.js';

/** As the manifest's `erasureActions` lists it. */
export const PUT_AWAY_CUSTOMER_NOTE_ACTION = 'order.customer_note.put_away';
export const READ_KEPT_CUSTOMER_NOTE_ACTION = 'order.customer_note.read';

/**
 * `order.customer_note.put_away` (issue #3938): moves the note of a completed order out of the order, or
 * deletes it when its period is over already. The caller has found the customer's account anonymized.
 *
 * Decided on the locked row: an order that is not completed any more, and a note another run moved, are left
 * as they are and record nothing. The entry says what happened and never what the note said.
 */
export function makePutAwayCustomerNoteCommand(input: {
  readonly orderId: string;
  readonly retentionYears: number;
  readonly now: Date;
  readonly erasure: ErasureGrant;
}): Command<'kept' | 'deleted' | null> {
  const { orderId, retentionYears, now } = input;
  return {
    action: PUT_AWAY_CUSTOMER_NOTE_ACTION,
    objectType: 'order',
    objectId: orderId,
    erasure: input.erasure,
    run: async ({ em }) => {
      const order = await em.findOne(Order, { id: orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
      const note = order?.customerNote ?? null;
      if (!order || note === null || order.customerNoteSource !== 'customer' || order.status !== ORDER_STATUS_COMPLETED) {
        return { result: null, skipAudit: true };
      }
      const orderEndedAt = order.completedAt ?? order.updatedAt;
      const outcome = keptDataDeleteAfter(orderEndedAt, retentionYears) <= now ? 'deleted' : 'kept';
      order.customerNote = null;
      if (outcome === 'kept') {
        em.persist(
          Object.assign(new OrderKeptCustomerNote(), {
            orderId,
            note,
            orderStatus: order.status,
            orderEndedAt,
            putAwayAt: now,
            retentionYears,
          }),
        );
      }
      return { result: outcome, before: { customerNote: 'on_order' }, after: { customerNote: outcome } };
    },
  };
}

/** `order.customer_note.read`: answers the note, once the reading is recorded with its reason. */
export function makeReadKeptCustomerNoteCommand(
  orderId: string,
  reason: KeptCustomerNoteReadReason,
): Command<string> {
  return {
    action: READ_KEPT_CUSTOMER_NOTE_ACTION,
    objectType: 'order',
    objectId: orderId,
    run: async ({ em }) => {
      const kept = await em.findOne(OrderKeptCustomerNote, { orderId });
      if (!kept) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'The order has no note that was put away.');
      return { result: kept.note, before: null, after: { reason } };
    },
  };
}
