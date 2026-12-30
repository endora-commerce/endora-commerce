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
  /** When the order first entered a sent status here (issue #3841); `null` or absent = not yet. */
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
 * Issue #3841 — whether this transition enters a sent status from one that is not. That entry, and
 * only that one, owes taking the order's pieces off the stock: an order that moves between sent
 * statuses or leaves one owes nothing. So an order already in a sent status without having entered
 * it here — sent before the upgrade, or placed straight into a sent status — is left as it is
 * until it is sent again from a status that is not sent; the orders sent before the upgrade are
 * settled by #3898. Entering again after going back owes the consume again, and `inventory` takes
 * nothing twice: an allocation already consumed is not consumed again.
 */
export function entersSentStatus(to: string, context: StatusTransitionContext = {}): boolean {
  const sent = context.sentStatusCodes ?? sentStatusCodes();
  return sent.has(to) && !(context.from !== undefined && sent.has(context.from));
}

/**
 * Whether the transition stamps `sentAt`: at the first entry that owes the consume. An order that
 * only moves between sent statuses stays unstamped, which is how the settling of #3898 tells an
 * order sent before the upgrade.
 */
export function stampsSentAt(order: EffectSubject, to: string, context: StatusTransitionContext = {}): boolean {
  return order.sentAt == null && entersSentStatus(to, context);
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
 * Entering a sent status from one that is not ({@link entersSentStatus}) owes taking the order's
 * sold pieces off the stock (`stock.consume`, issue #3841) — whether or not the operator's switch
 * is on, which the follow-up reads when it runs. A cancellation owes only the release; the one
 * stock handler consumes first what a consume still owes.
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
  if (entersSentStatus(to, context)) owed.push({ effect: 'stock.consume', reason: 'order_sent' });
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
