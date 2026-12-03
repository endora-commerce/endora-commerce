// `orders`' hookable action — issue #1887, on the mechanism of
// `specs/176-command-hooks-outbox/` (`contracts/command-hooks-api.md` §6) and
// `Command.hookAction` (`specs/186-aggregate-ports/` research R-24.6).
//
// Placing an order is one write reachable four ways — a buyer's own order, an
// order an administrator placed for a customer (the admin create, or a buyer
// session the administrator impersonates), an order an integration placed
// with an API key, and an order platform code placed with no buyer or
// administrator present — recorded under three audit actions: `order.place`
// (the buyer's and the last), `order.place_on_behalf` and
// `order.place_via_api_key`. They share **one** hookable action,
// `order.place`, and the data says which path it was (`origin`).
//
// The action string, the object type, the phases and the data types are a
// public contract: changing one is a changeset on `@endora-commerce/contracts`.
// The action id and object type are frozen; `phases`, the hook data and the
// outbox data are additive-only (`specs/conventions/contract-surface.md`).
//
// A hook registered on `beforeCommit` runs inside the placement's transaction,
// **last**: after the order, its lines, the stock allocation, the credit
// reservation, the promotion usage rows, the payment row, the proforma and the
// cart's completion are written. Throwing an `HttpError` (`CommandHookRefusal`)
// rolls all of it back, and the caller receives that status, code and details.
//
// **Ids and codes only.** A hook that needs the lines, the amounts or the
// buyer re-reads the order through `orderReadPort` after the commit.

import { hookableAction } from './command-hooks.js';

/**
 * Which path placed the order. Decided by who is acting — the API key the
 * placement was made with, the impersonating administrator, and the actor of
 * the ambient tenant context — never by the entry point a caller names:
 *
 *  - `storefront` — the buyer's own order, placed under the buyer's own actor
 *    (checkout, one-click, reorder);
 *  - `on_behalf` — an administrator placed it for a customer: the admin create,
 *    or a buyer session the administrator impersonates;
 *  - `api_key` — an integration placed it with an API key (the external order
 *    intake);
 *  - `integration` — platform code placed it with neither a buyer, an
 *    impersonating administrator nor an API key acting: a `system` actor (a
 *    worker, a port call from another module), or an `admin` actor without an
 *    impersonation (work queued by an administrator, finished for them). Its
 *    audit action is `order.place`.
 *
 * **More origins may be added** (the type is additive-only). A hook must not
 * assume this list is complete: it treats an origin it does not know as an
 * `integration` — platform code placing the order — which is the safe reading,
 * since no buyer, impersonating administrator or API key is vouched for by it
 * (`specs/conventions/contract-surface.md` § *Closed sets a consumer reads*,
 * owner ruling D-302).
 *
 * @extensible unknown values: treat it as integration.
 */
export type OrderPlaceOrigin = 'storefront' | 'on_behalf' | 'api_key' | 'integration';

/** One promotion the placement applied, and the coupon that applied it (`null` for an automatic one). */
export interface OrderPlaceAppliedPromotion {
  readonly promotionId: string;
  readonly couponId: string | null;
}

/**
 * `order.place` — the `beforeCommit` data, read on the placement's open
 * transaction. Held in memory and never stored.
 */
export interface OrderPlaceHookData {
  readonly origin: OrderPlaceOrigin;
  readonly orderId: string;
  /** The Organization the order was placed for. */
  readonly organizationId: string;
  /** The sales channel the order was placed in. */
  readonly salesChannelId: string;
  /** ISO-4217 code of the order's currency. */
  readonly currency: string;
  /**
   * The promotions the placement applied, in application order. Their usage
   * rows are already written on the transaction, so a refusal removes them too.
   */
  readonly appliedPromotions: readonly OrderPlaceAppliedPromotion[];
}

/**
 * `order.place` — the `afterCommit` row: ids and codes only
 * (`specs/conventions/audit-state.md` list 1), no amounts and nothing about
 * the buyer. `organizationId` is also the row's routing: its handler runs in a
 * context pinned to that Organization.
 *
 * `promotionIds` and `couponIds` are **index-aligned**: of equal length, in
 * application order, `couponIds[i]` the coupon that applied `promotionIds[i]`
 * (`null` for an automatic promotion). An order with no promotion carries two
 * empty arrays.
 */
export type OrderPlaceOutbox = {
  readonly origin: OrderPlaceOrigin;
  readonly orderId: string;
  readonly organizationId: string;
  readonly salesChannelId: string;
  readonly promotionIds: readonly string[];
  readonly couponIds: readonly (string | null)[];
};

/**
 * The ref a hook author registers against (`ctx.commandHooks([{ on: ORDER_HOOKABLE_ACTIONS.place, … }])`)
 * and the `orders` manifest lists. Both phases: a deployment may refuse a
 * placement (`beforeCommit`) or start its own work after one committed
 * (`afterCommit`, through the transactional outbox).
 */
export const ORDER_HOOKABLE_ACTIONS = {
  place: hookableAction<OrderPlaceHookData, OrderPlaceOutbox>('order.place', 'order', ['beforeCommit', 'afterCommit']),
} as const;
