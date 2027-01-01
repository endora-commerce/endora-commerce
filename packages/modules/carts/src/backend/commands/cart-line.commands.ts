import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { Cart} from '../entities/cart.entity.js';
import { type CartApprovalStatus } from '../entities/cart.entity.js';
import type { CartAuditActorType, CartAuditEntry } from '../entities/cart-audit-entry.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import { stageCartHistory, type CartAuditRecordInput } from '../services/cart-audit-service.js';
import type { COUPON_DROPPED } from '../services/cart-approval-return.js';
import {
  valuedCartContents,
  type AutomaticCartApproval,
  type CartApprovalValuation,
} from '../services/cart-approval-valuation.js';
import type { DroppedCoupon } from '../services/cart-coupon-check.js';
import { lockCart } from './cart-row-lock.js';

/**
 * The writes to a cart's lines, as Commands (issue #2474): a line added, a
 * quantity changed, a line removed and the guest basket merged in at sign-in —
 * and the approval re-arm a content change causes, as a child Command of the
 * write that causes it. A basket opened with lines is `cart-open.commands.ts`.
 *
 * Each Command stages the cart's history row (`cart_audit_entries`, through
 * {@link stageCartHistory}) on its own transaction, where the Command Bus writes
 * the one audit-log entry: `cart.<action>` about the cart, with the request's
 * actor and network details. A line write's entry carries no state, as the
 * hand-written one carried none; the product, the quantities and the counts stay
 * on the history row (`specs/conventions/audit-state.md` §3, `CARTS_AUDIT_KEYS`).
 *
 * `price_lists` and `catalog` are asked by the caller **before** the
 * transaction opens: the Command is handed the plan, prices included. It locks
 * the cart and re-reads the line it writes, and when the line is not the one
 * the plan was made from — another request changed it in between — it throws
 * {@link StaleCartLinePlan} before it writes anything, and the caller plans
 * again from what is there now.
 */

/**
 * The line a Command was planned from is not the line there is (issue #2474):
 * the caller plans again. Thrown before the Command writes anything, so the
 * transaction rolls back empty.
 */
export class StaleCartLinePlan extends Error {
  constructor() {
    super('[carts] the line changed between its price and its write');
    this.name = 'StaleCartLinePlan';
  }
}

/**
 * The cart is not the one its value was worked out for: the caller values it
 * again. The transaction rolls back, so nothing of the change is kept.
 */
export class StaleCartValuation extends Error {
  constructor() {
    super('[carts] the cart changed between its valuation and its write');
    this.name = 'StaleCartValuation';
  }
}

/** The cart kept changing, or was closed, while a change of it was being made: nothing is written. */
export class CartChangedMeanwhile extends HttpError {
  constructor() {
    super(
      409,
      ERROR_CODES.VERSION_CONFLICT,
      'The cart was changed by another request while this change was being made. Try again.',
    );
  }
}

/**
 * The cart was completed or rejected after the caller read it, so a change of
 * what it holds is refused. An add is made again in the buyer's next cart, and a
 * caller that keeps a basket up to date on the system's behalf skips the change.
 */
export class CartNoLongerOpen extends CartChangedMeanwhile {}

/** Whether the cart's life is over: an order was placed from it, or it was rejected. */
export function cartIsClosed(cart: Pick<Cart, 'status'>): boolean {
  return cart.status === 'completed' || cart.status === 'rejected';
}

/** Whether a change of the cart's contents moves its approval. */
export function cartIsInApproval(cart: Pick<Cart, 'approvalStatus'>): boolean {
  return cart.approvalStatus === 'approved' || cart.approvalStatus === 'pending';
}

/** The price a line is written at, resolved by the caller before the Command. */
export interface CartLinePrice {
  readonly unitPrice: string;
  readonly currency: string;
  readonly priceSource: Exclude<CartItem['priceSource'], undefined>;
}

/** Who the cart's history row names, as the hand-written row named them. */
export interface CartHistoryActor {
  readonly actorType: CartAuditActorType;
  readonly actorId?: string;
}

/**
 * The approval transition of a content change, made on `cart` — or `null` when
 * the cart is in no approval to re-arm.
 *
 *   approved → not_required  the buyer changed it: the approval is withdrawn
 *                            until they send the cart again (issue #3633)
 *   approved → pending       the system changed it: its approver decides again,
 *                            unless the Organization's approval limit covers it
 *                            (`withinLimit`): it then needs no approval
 *   pending  → not_required  the submission is withdrawn (issue #649)
 */
function applyApprovalReArm(
  cart: Cart,
  by: 'buyer' | 'system',
  withinLimit = false,
): { from: CartApprovalStatus; to: CartApprovalStatus } | null {
  const from = cart.approvalStatus;
  if (from !== 'approved' && from !== 'pending') return null;
  const to = from === 'approved' && by === 'system' && !withinLimit ? 'pending' : 'not_required';
  cart.submittedForApprovalAt = to === 'pending' ? new Date() : null;
  // What the approval covered no longer describes the basket.
  if (from === 'approved') cart.approvedContentsFingerprint = null;
  cart.approvalStatus = to;
  return { from, to };
}

/** Why the system changed a cart, kept on the history row as its metadata; the buyer and the approver are told from it. */
export type CartSystemChange =
  | ({ readonly cause: typeof COUPON_DROPPED } & DroppedCoupon)
  | { readonly cause: 'prices_updated' };

/**
 * The approval the limit gives the cart as the system left it, from the value worked
 * out before the transaction. The cart is locked and the change is on it, so other
 * contents than those valued are refused ({@link StaleCartValuation}).
 */
async function automaticApprovalOf(
  em: EntityManager,
  cart: Cart,
  valuation: CartApprovalValuation | undefined,
): Promise<AutomaticCartApproval | null> {
  if (!valuation) return null;
  const items = await em.find(CartItem, { cartId: cart.id });
  if (valuation.contents !== valuedCartContents(cart, items)) throw new StaleCartValuation();
  return valuation.automatic;
}

/**
 * `cart.approval_resubmission_required` — the re-arm of a content change, run by the write's Command as its child on the same transaction, with
 * an entry of its own carrying the state codes (`{ state }`), as the
 * hand-written entry did. `cart` is the one the parent locked.
 */
export function makeCartApprovalReArmCommand(input: {
  readonly cart: Cart;
  readonly customerAccountId: string;
  /** Set when the system made the change: the history row is its own then, and says why. */
  readonly system?: CartSystemChange;
  /** The cart as the system leaves it, valued against the Organization's approval limit; absent, there is no limit. */
  readonly valuation?: CartApprovalValuation | undefined;
}): Command<CartAuditEntry | null> {
  return {
    action: 'cart.approval_resubmission_required',
    objectType: 'cart',
    objectId: input.cart.id,
    async run({ em }) {
      const automatic =
        input.system && input.cart.approvalStatus === 'approved'
          ? await automaticApprovalOf(em, input.cart, input.valuation)
          : null;
      const moved = applyApprovalReArm(input.cart, input.system ? 'system' : 'buyer', automatic !== null);
      if (!moved) return { result: null, skipAudit: true };
      const row = stageCartHistory(em, {
        cartId: input.cart.id,
        ...(input.system
          ? { actorType: 'system', metadata: { ...input.system, ...automatic } }
          : { actorType: 'customer', actorId: input.customerAccountId }),
        // Nobody has to send it again: the limit covers what the system made of it.
        action: automatic ? 'approval_policy_reset' : 'approval_resubmission_required',
        fromState: moved.from,
        toState: moved.to,
      });
      return { result: row, before: { state: moved.from }, after: { state: moved.to } };
    },
  };
}

/**
 * A change of what the cart `cart` holds, written on the manager it is handed and
 * never flushed by it. `false`: the cart already held it, so no approval moves.
 */
export type CartContentsWrite = (em: EntityManager, cart: Cart) => void | false | Promise<void | false>;

/**
 * The same action, for a content change that has no Command of its own — a
 * coupon, the payer, the lines a reorder or a quote seeds, a stored price
 * brought up to date. The cart is read again under a lock, `write` makes the
 * change on it, and the change, the re-arm, its history row and its entry
 * commit together. A cart that left approval since the caller read it is
 * written all the same and records nothing; one that was closed is refused.
 */
export function makeCartContentsReArmCommand(input: {
  readonly cartId: string;
  readonly customerAccountId: string;
  readonly write: CartContentsWrite;
  readonly system?: CartSystemChange;
  readonly valuation?: CartApprovalValuation | undefined;
}): Command<Cart> {
  return {
    action: 'cart.approval_resubmission_required',
    objectType: 'cart',
    objectId: input.cartId,
    async run(ctx) {
      const cart = await lockedOpenCart(ctx.em, input.cartId);
      if ((await input.write(ctx.em, cart)) === false) return { result: cart, skipAudit: true };
      const { result: row, ...entry } = await makeCartApprovalReArmCommand({
        cart,
        customerAccountId: input.customerAccountId,
        ...(input.system ? { system: input.system } : {}),
        valuation: input.valuation,
      }).run(ctx);
      return row ? { ...entry, result: cart } : { result: cart, skipAudit: true };
    },
  };
}

/**
 * Runs the re-arm as a child when a buyer's change reaches a cart in approval,
 * answering its history row — `null` when there is none. A guest's basket has
 * no approval.
 */
async function reArmChild(
  ctx: CommandContext,
  cart: Cart,
  customerAccountId: string | undefined,
): Promise<CartAuditEntry | null> {
  if (!customerAccountId) return null;
  if (!cartIsInApproval(cart)) return null;
  if (!ctx.run) throw new Error('[carts] the approval re-arm runs as a child Command, and this context runs none');
  return ctx.run(makeCartApprovalReArmCommand({ cart, customerAccountId }));
}

/**
 * The write's own history row, staged after the re-arm's — the one place a
 * history row's time is set by hand.
 *
 * The cart's history (`cart_audit_entries`) is read in `occurred_at` order and
 * has no sequence column, and the re-arm was always recorded before the change
 * that caused it. Both rows are staged in one transaction now, often within one
 * millisecond, so the write's row is stamped `max(now, re-arm + 1 ms)`: never
 * before its re-arm, and never earlier than the clock.
 */
function stageHistoryAfter(em: EntityManager, input: CartAuditRecordInput, reArm: CartAuditEntry | null): void {
  const row = stageCartHistory(em, input);
  if (!reArm) return;
  row.occurredAt = new Date(Math.max(Date.now(), row.occurredAt.getTime(), reArm.occurredAt.getTime() + 1));
}

/**
 * The cart, read again on `em`'s transaction and locked until it ends, so that
 * what is decided on its status and its approval holds until the write. Refuses
 * a cart that is closed ({@link CartNoLongerOpen}).
 */
export async function lockedOpenCart(em: EntityManager, cartId: string): Promise<Cart> {
  const cart = await lockCart(em, { id: cartId });
  if (!cart) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart not found.');
  if (cartIsClosed(cart)) throw new CartNoLongerOpen();
  return cart;
}

/**
 * A basket seeded from an accepted Quote Request stops being that request's
 * basket when its last line goes (`specs/143-crm-sales-opportunities/`,
 * FR-101). Adding to it and changing a quantity do not touch the mark.
 */
async function forgetSourceWhenEmptied(em: EntityManager, cart: Cart): Promise<void> {
  if (!cart.sourceQuoteRequestId) return;
  await em.flush();
  if ((await em.count(CartItem, { cartId: cart.id })) > 0) return;
  cart.sourceQuoteRequestId = null;
}

function setPrice(line: CartItem, price: CartLinePrice): void {
  line.unitPrice = price.unitPrice;
  line.currency = price.currency;
  line.priceSource = price.priceSource;
}

/** What a line added does, planned with its price before the Command runs. */
export type CartLineAddPlan =
  | {
      /** The line of the same product, variant and unit, taken from `fromQuantity` to `quantity`. */
      readonly kind: 'bump';
      readonly itemId: string;
      readonly fromQuantity: number;
      readonly quantity: number;
      readonly price: CartLinePrice;
    }
  | {
      /** A new line; `separate` when it is written beside an equal one (`keepRepeatedLines`). */
      readonly kind: 'create';
      readonly separate: boolean;
      readonly fields: {
        readonly productId: string;
        readonly variantId: string | null;
        readonly packagingUnitId: string | null;
        readonly packagingUnitName?: string;
        readonly packagingUnitBaseQuantity?: number;
        readonly quantity: number;
        readonly createdAt?: Date;
      };
      readonly price: CartLinePrice;
      /** The line cap the caller judged the plan against. */
      readonly lineCap: number;
    };

/** The line a `create` plan describes, staged on `em`; the caller flushes. */
export function stagePlannedLine(
  em: EntityManager,
  cartId: string,
  plan: Extract<CartLineAddPlan, { kind: 'create' }>,
): void {
  const { createdAt, ...fields } = plan.fields;
  const line = em.create(CartItem, {
    cartId,
    productId: fields.productId,
    ...(fields.variantId ? { variantId: fields.variantId } : {}),
    ...(fields.packagingUnitId
      ? {
          packagingUnitId: fields.packagingUnitId,
          packagingUnitName: fields.packagingUnitName ?? null,
          packagingUnitBaseQuantity: fields.packagingUnitBaseQuantity ?? null,
        }
      : {}),
    quantity: fields.quantity,
    unitPrice: plan.price.unitPrice,
    currency: plan.price.currency,
    priceSource: plan.price.priceSource,
    ...(createdAt ? { createdAt } : {}),
  });
  em.persist(line);
}

/** `cart.line_added` — one line put in a cart: bumped onto its equal, or created. */
export function makeCartLineAddedCommand(input: {
  readonly cartId: string;
  readonly plan: CartLineAddPlan;
  /** The buyer whose change re-arms an approval; absent for a guest. */
  readonly customerAccountId?: string;
  readonly history: CartHistoryActor & { readonly metadata: Record<string, unknown> };
}): Command<void> {
  const { plan } = input;
  return {
    action: 'cart.line_added',
    objectType: 'cart',
    objectId: input.cartId,
    async run(ctx) {
      const { em } = ctx;
      const cart = await lockedOpenCart(em, input.cartId);
      if (plan.kind === 'bump') {
        const line = await em.findOne(
          CartItem,
          { id: plan.itemId, cartId: cart.id },
          { lockMode: LockMode.PESSIMISTIC_WRITE },
        );
        if (!line || line.quantity !== plan.fromQuantity) throw new StaleCartLinePlan();
        line.quantity = plan.quantity;
        setPrice(line, plan.price);
      } else {
        const { fields } = plan;
        if (!plan.separate) {
          const equal = await em.findOne(CartItem, {
            cartId: cart.id,
            productId: fields.productId,
            variantId: fields.variantId,
            packagingUnitId: fields.packagingUnitId,
          });
          if (equal) throw new StaleCartLinePlan();
        }
        if ((await em.count(CartItem, { cartId: cart.id })) >= plan.lineCap) throw new StaleCartLinePlan();
        stagePlannedLine(em, cart.id, plan);
      }
      cart.lastActivityAt = new Date();
      const reArm = await reArmChild(ctx, cart, input.customerAccountId);
      stageHistoryAfter(
        em,
        {
          cartId: cart.id,
          actorType: input.history.actorType,
          ...(input.history.actorId ? { actorId: input.history.actorId } : {}),
          action: 'line_added',
          metadata: input.history.metadata,
        },
        reArm,
      );
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/**
 * `cart.line_qty_changed` — a line set to a new quantity, at the price planned
 * for it; `cart.line_removed` when the quantity is 0 or less, which removes it.
 */
export function makeCartLineQuantityCommand(input: {
  readonly cartId: string;
  readonly itemId: string;
  readonly fromQuantity: number;
  readonly quantity: number;
  /** The price at `quantity`; `null` when the quantity does not change or the line goes. */
  readonly price: CartLinePrice | null;
  readonly customerAccountId?: string;
  readonly history: CartHistoryActor;
}): Command<void> {
  const removes = input.quantity <= 0;
  return {
    action: removes ? 'cart.line_removed' : 'cart.line_qty_changed',
    objectType: 'cart',
    objectId: input.cartId,
    async run(ctx) {
      const { em } = ctx;
      const cart = await lockedOpenCart(em, input.cartId);
      const line = await em.findOne(
        CartItem,
        { id: input.itemId, cartId: cart.id },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!line) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart item not found.');
      if (line.quantity !== input.fromQuantity) throw new StaleCartLinePlan();
      if (removes) {
        em.remove(line);
      } else if (input.quantity !== input.fromQuantity) {
        if (!input.price) throw new Error('[carts] a new quantity is written at the price planned for it');
        line.quantity = input.quantity;
        setPrice(line, input.price);
      }
      cart.lastActivityAt = new Date();
      // A quantity set to what it already was changes nothing to approve.
      const reArm =
        input.quantity !== input.fromQuantity ? await reArmChild(ctx, cart, input.customerAccountId) : null;
      if (removes) await forgetSourceWhenEmptied(em, cart);
      stageHistoryAfter(
        em,
        {
          cartId: cart.id,
          actorType: input.history.actorType,
          ...(input.history.actorId ? { actorId: input.history.actorId } : {}),
          action: removes ? 'line_removed' : 'line_qty_changed',
          metadata: {
            productId: line.productId,
            ...(line.variantId ? { variantId: line.variantId } : {}),
            oldQuantity: input.fromQuantity,
            newQuantity: input.quantity,
          },
        },
        reArm,
      );
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/** `cart.line_removed` — a line taken out of its cart. */
export function makeCartLineRemovedCommand(input: {
  readonly cartId: string;
  readonly itemId: string;
  readonly customerAccountId?: string;
  readonly history: CartHistoryActor;
}): Command<void> {
  return {
    action: 'cart.line_removed',
    objectType: 'cart',
    objectId: input.cartId,
    async run(ctx) {
      const { em } = ctx;
      const cart = await lockedOpenCart(em, input.cartId);
      const line = await em.findOne(
        CartItem,
        { id: input.itemId, cartId: cart.id },
        { lockMode: LockMode.PESSIMISTIC_WRITE },
      );
      if (!line) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Cart item not found.');
      em.remove(line);
      cart.lastActivityAt = new Date();
      const reArm = await reArmChild(ctx, cart, input.customerAccountId);
      await forgetSourceWhenEmptied(em, cart);
      stageHistoryAfter(
        em,
        {
          cartId: cart.id,
          actorType: input.history.actorType,
          ...(input.history.actorId ? { actorId: input.history.actorId } : {}),
          action: 'line_removed',
          metadata: {
            productId: line.productId,
            ...(line.variantId ? { variantId: line.variantId } : {}),
            quantity: line.quantity,
          },
        },
        reArm,
      );
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/** One guest line in a sign-in merge, planned with its price before the Command runs. */
export type CartMergeLinePlan =
  | {
      /** The guest line moves to the customer's basket as it is, at `price`. */
      readonly kind: 'move';
      readonly itemId: string;
      readonly quantity: number;
      readonly price: CartLinePrice;
    }
  | {
      /**
       * The guest line is summed into the customer's equal line `intoItemId`,
       * which then holds `intoQuantity` at `price` — the total of every guest
       * line summed into it.
       */
      readonly kind: 'sum';
      readonly itemId: string;
      readonly quantity: number;
      readonly intoItemId: string;
      readonly intoQuantity: number;
      readonly price: CartLinePrice;
    };

/**
 * `cart.cart_merged_from_anon` — the guest basket's lines moved or summed into
 * the customer's basket at sign-in (feature 037), and the guest basket closed.
 * An empty guest basket is closed with no entry (`noop_empty`, R-08), as before.
 *
 * The plan was made from both baskets' lines as they were (`guestLines`,
 * `destinationLines`); the Command locks both baskets and their lines and
 * writes only when they are still exactly those.
 */
export function makeCartMergedFromAnonCommand(input: {
  readonly anonCartId: string;
  readonly anonToken: string;
  readonly destinationCartId: string;
  readonly customerAccountId: string;
  readonly lines: readonly CartMergeLinePlan[];
  readonly destinationLines: ReadonlyArray<{ readonly id: string; readonly quantity: number }>;
  readonly outcome: 'adopted' | 'merged' | 'noop_empty';
  readonly metadata: Record<string, unknown>;
}): Command<void> {
  return {
    action: 'cart.cart_merged_from_anon',
    objectType: 'cart',
    objectId: input.destinationCartId,
    async run(ctx) {
      const { em } = ctx;
      const anon = await lockCart(em, { id: input.anonCartId });
      if (!anon || anon.status !== 'active' || anon.anonymousCartToken !== input.anonToken) {
        throw new StaleCartLinePlan();
      }
      const destination = await lockedOpenCart(em, input.destinationCartId).catch((err: unknown) => {
        // Ordered from meanwhile: planned again, into the customer's next basket.
        throw err instanceof CartNoLongerOpen ? new StaleCartLinePlan() : err;
      });
      const lock = { lockMode: LockMode.PESSIMISTIC_WRITE } as const;
      const guestLines = await em.find(CartItem, { cartId: anon.id }, lock);
      const destinationLines = await em.find(CartItem, { cartId: destination.id }, lock);
      if (
        !sameLines(guestLines, input.lines) ||
        !sameLines(destinationLines, input.destinationLines)
      ) {
        throw new StaleCartLinePlan();
      }
      const guest = new Map(guestLines.map((line) => [line.id, line]));
      const held = new Map(destinationLines.map((line) => [line.id, line]));
      for (const plan of input.lines) {
        if (plan.kind === 'sum') {
          const into = held.get(plan.intoItemId)!;
          into.quantity = plan.intoQuantity;
          setPrice(into, plan.price);
        } else {
          const line = guest.get(plan.itemId)!;
          line.cartId = destination.id;
          setPrice(line, plan.price);
        }
      }
      // The guest basket is closed, never left `active` for the abandonment
      // sweep, and its token is spent so a second sign-in cannot merge it again.
      anon.status = 'completed';
      anon.anonymousCartToken = null;
      if (input.outcome === 'noop_empty') {
        await em.flush();
        return { result: undefined, skipAudit: true };
      }
      const reArm = await reArmChild(ctx, destination, input.customerAccountId);
      stageHistoryAfter(
        em,
        { cartId: destination.id, actorType: 'system', action: 'cart_merged_from_anon', metadata: input.metadata },
        reArm,
      );
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/** Whether `lines` are exactly the planned ones, by id and quantity. */
function sameLines(
  lines: readonly CartItem[],
  planned: ReadonlyArray<{ readonly id?: string; readonly itemId?: string; readonly quantity: number }>,
): boolean {
  const expected = new Map(planned.map((line) => [line.id ?? line.itemId!, line.quantity]));
  return lines.length === expected.size && lines.every((line) => expected.get(line.id) === line.quantity);
}
