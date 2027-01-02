import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderCommentAutomaticStatusNote, OrderCommentSystemNote } from '@endora-commerce/contracts';
import { OrderComment } from '../entities/order-comment.entity.js';
import { Order } from '../entities/order.entity.js';
import type { OrderStatusGraph } from '../domain/order-status-graph.js';

/**
 * Issue #3976 — the internal note an automatic status move that could not be
 * made leaves on the order.
 *
 * A payment or a shipment asks `orderCommandPort.applyStatus` for the status its
 * method names, after its own commit. When the status does not exist or the
 * configured lifecycle does not lead there, the order stays where it is — and
 * until this note the only trace was a `log.warn` in the calling module, so an
 * operator saw an order that was paid and not moved with nothing on it saying
 * why.
 *
 * The note is an author-less **system note** in the order's comments
 * (`orderCommentAutomaticStatusNoteSchema`), the same kind feature 162 writes:
 * internal, never notifying, never listed to the buyer
 * (`OrderCommentService.listForCustomer` filters every system note out, and the
 * buyer's serializer drops the field). `body` is the English fallback; the
 * admin renders the note in its reader's language.
 */

/** The two callers whose refusals leave a note: the automatic ones. */
export type AutomaticStatusSource = OrderCommentAutomaticStatusNote['source'];

const AUTOMATIC_SOURCES: ReadonlySet<string> = new Set<AutomaticStatusSource>(['payment', 'shipment']);

export function isAutomaticStatusSource(source: string | undefined): source is AutomaticStatusSource {
  return source !== undefined && AUTOMATIC_SOURCES.has(source);
}

const WHAT: Record<AutomaticStatusSource, { event: string; method: string }> = {
  payment: { event: 'A payment was recorded', method: 'payment method' },
  shipment: { event: 'A shipment was recorded', method: 'delivery method' },
};

/** The English fallback sentence of a note. `nameOf` names a status by its code. */
export function automaticStatusNoteBody(note: OrderCommentAutomaticStatusNote, nameOf: (code: string) => string): string {
  const what = WHAT[note.source];
  const method = note.method ? `${what.method} "${note.method.name}"` : `the ${what.method}`;
  const from = nameOf(note.from);
  const problem =
    note.refusal === 'unknown_status' ? 'does not exist' : `cannot be reached from "${from}"`;
  return `${what.event}, but the order status "${nameOf(note.to)}" set on ${method} ${problem}. The order stays in "${from}".`;
}

/**
 * Whether `note` already says this: one note per order, source, target and
 * current status, so a re-delivered webhook or a retried shipment event adds
 * none, while the same refusal from another status is a new fact.
 */
export function automaticStatusNoteMatches(
  note: OrderCommentSystemNote | null | undefined,
  key: { source: AutomaticStatusSource; to: string; from: string },
): boolean {
  return (
    note?.kind === 'automatic_status_not_applied' &&
    note.source === key.source &&
    note.to === key.to &&
    note.from === key.from
  );
}

/**
 * Writes the note on `tx`, or nothing when it is not owed: the order is gone,
 * has moved since the refusal was decided, is already further on than `to`, or
 * already carries this note. The order row is locked first, so two deliveries
 * of one webhook decide one after the other and the second finds the first's
 * note.
 */
export async function recordAutomaticStatusNote(
  tx: EntityManager,
  graph: OrderStatusGraph,
  input: {
    orderId: string;
    source: AutomaticStatusSource;
    refusal: OrderCommentAutomaticStatusNote['refusal'];
    to: string;
    from: string;
  },
): Promise<boolean> {
  const order = await tx.findOne(Order, { id: input.orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
  if (!order || order.status !== input.from) return false;
  if (graph.hasMovedPast(order.status, input.to)) return false;

  const existing = await tx.find(
    OrderComment,
    { orderId: input.orderId, systemNote: { $ne: null } },
    { fields: ['id', 'systemNote'] },
  );
  if (existing.some((comment) => automaticStatusNoteMatches(comment.systemNote, input))) return false;

  const snapshot = input.source === 'payment' ? order.paymentMethodSnapshot : order.deliveryMethodSnapshot;
  const names = input.source === 'payment' ? order.paymentMethodSnapshot?.names : undefined;
  const systemNote: OrderCommentAutomaticStatusNote = {
    kind: 'automatic_status_not_applied',
    source: input.source,
    refusal: input.refusal,
    to: input.to,
    from: input.from,
    method: snapshot ? { code: snapshot.code, name: snapshot.name, ...(names ? { names: { ...names } } : {}) } : null,
  };
  const nameOf = (code: string): string => {
    const status = graph.get(code);
    return status ? status.defaultName || status.code : code;
  };
  // command-coverage-ignore: order comments are an append-only communication
  // thread, not audited domain state (order-comment-service.ts); the note says a
  // status was NOT changed, and `applyStatus` audits a refusal nowhere.
  tx.create(OrderComment, {
    orderId: input.orderId,
    authorAdminUserId: null,
    authorCustomerAccountId: null,
    body: automaticStatusNoteBody(systemNote, nameOf),
    isCustomerVisible: false,
    notifyCustomer: false,
    systemNote,
  });
  await tx.flush();
  return true;
}
