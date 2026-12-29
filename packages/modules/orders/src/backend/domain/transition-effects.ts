import type { OrderTransitionEffectKind } from '@endora-commerce/contracts';
import type { OrderTransitionEffectReason } from '../entities/order-transition-effect.entity.js';
import { mayHoldCreditLimitReservation } from './credit-limit-reservation.js';
import { sentStatusCodes } from './sent-statuses.js';

/**
 * Which follow-ups a transition owes — decided from state `orders` owns, and
 * from nothing else (`specs/142-order-transition-atomicity/`, D2).
 *
 * `orders` decides *that* something is owed: the status it is writing and
 * `paymentMethodSnapshot.kind`, its own record of whether placement drew
 * credit. The owner decides *how* it is released, behind its port. Neither
 * function here asks whether the owner is present — a release is owed whether
 * or not its owner can perform it right now, and writing the row regardless is
 * exactly what lets a module that is switched off give the stock or the credit
 * back once it returns.
 *
 * Pure, so the rule can be read and tested without a database.
 */

export interface OwedEffect {
  readonly effect: OrderTransitionEffectKind;
  readonly reason: OrderTransitionEffectReason;
}

/** The order facts the rule reads. An `Order` entity satisfies it. */
export interface EffectSubject {
  paymentMethodSnapshot?: { kind?: string } | null;
  /** When the order was first seen sent (issue #3841); `null` or absent = not yet. */
  sentAt?: Date | null;
}

/**
 * The module each release belongs to — the one whose presence decides whether
 * the release can run now or has to wait.
 */
const EFFECT_OWNERS: Readonly<Record<OrderTransitionEffectKind, string>> = {
  'stock.release': 'inventory',
  'credit.release': 'credit_limits',
  'stock.consume': 'inventory',
};

export function ownerOfEffect(effect: OrderTransitionEffectKind): string {
  return EFFECT_OWNERS[effect];
}

/** Where a lifecycle transition starts and ends, and which statuses count as sent. */
export interface StatusTransitionContext {
  /** The status the order leaves. */
  readonly from?: string;
  /** `orders.stock.sent_status` and `completed`; the seeded pair when absent. */
  readonly sentStatusCodes?: ReadonlySet<string>;
}

/**
 * Issue #3841 — whether this transition is the first time the platform sees the order sent: it
 * enters a sent status, or it leaves one while `sentAt` is still unstamped — an order sent before
 * the column existed. An order already stamped is never seen sent again, so going back from sent
 * and entering it again takes nothing a second time.
 */
export function isFirstSeenSent(order: EffectSubject, to: string, context: StatusTransitionContext = {}): boolean {
  if (order.sentAt != null) return false;
  const sent = context.sentStatusCodes ?? sentStatusCodes();
  return sent.has(to) || (context.from !== undefined && sent.has(context.from));
}

/**
 * A lifecycle transition to `to`.
 *
 * Keyed to the `cancelled` system status, as the hook this replaces was: a
 * deployment that adds terminal statuses of its own does not widen it. The
 * stock release is owed by **every** cancellation — also by an order placed
 * while `inventory` was off, whose release then completes having released
 * nothing — because `orders` cannot know what `inventory` holds without asking
 * it. The credit release is owed only by an order that can hold a reservation.
 *
 * The first time an order is seen sent ({@link isFirstSeenSent}) owes taking its sold pieces off
 * the stock (`stock.consume`, issue #3841) — whether or not the operator's switch is on, which the
 * follow-up reads when it runs. A cancellation from a sent status owes it beside the release, and
 * the one stock handler consumes before it releases.
 *
 * The lifecycle status `paid` owes nothing: only the *payment* status releases
 * credit, and this feature keeps that asymmetry rather than widening it.
 */
export function effectsOwedByStatusTransition(
  order: EffectSubject,
  to: string,
  context: StatusTransitionContext = {},
): OwedEffect[] {
  const owed: OwedEffect[] = [];
  if (isFirstSeenSent(order, to, context)) owed.push({ effect: 'stock.consume', reason: 'order_sent' });
  if (to !== 'cancelled') return owed;
  owed.push({ effect: 'stock.release', reason: 'order_cancelled' });
  if (mayHoldCreditLimitReservation(order)) {
    owed.push({ effect: 'credit.release', reason: 'order_cancelled' });
  }
  return owed;
}

/** A payment-status change to `to`. */
export function effectsOwedByPaymentStatusChange(order: EffectSubject, to: string): OwedEffect[] {
  if (to !== 'paid' || !mayHoldCreditLimitReservation(order)) return [];
  return [{ effect: 'credit.release', reason: 'invoice_paid' }];
}
