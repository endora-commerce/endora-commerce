import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ORDER_HOOKABLE_ACTIONS,
  type OrderPlaceAppliedPromotion,
  type OrderPlaceHookData,
  type OrderPlaceOrigin,
  type OrderPlaceOutbox,
} from '@endora-commerce/contracts';
import type { AuditState, Command } from '@endora-commerce/platform/commands';
import type { TenantContext } from '@endora-commerce/platform/tenancy';
import type { Order } from '../entities/order.entity.js';

/** The hook key every placement runs under, whichever audit action it records. */
export const ORDER_PLACE_HOOK_ACTION = ORDER_HOOKABLE_ACTIONS.place.action;

/**
 * The audit action a placement records, by origin (issue #1887). Three
 * actions, one hookable action (`order.place`): the audit log keeps telling a
 * buyer's own order from an administrator's and an API key's. An
 * `integration` placement records `order.place`; its entry's actor (`system`,
 * or the administrator a worker acts for) tells it from a buyer's.
 */
export const ORDER_PLACE_AUDIT_ACTIONS: Readonly<Record<OrderPlaceOrigin, string>> = Object.freeze({
  storefront: 'order.place',
  on_behalf: 'order.place_on_behalf',
  api_key: 'order.place_via_api_key',
  integration: 'order.place',
});

/**
 * Which origin a placement has (issue #1887) — decided by who is acting,
 * never by the entry point or a `source` a caller names:
 *
 *  1. the API key the placement was made with, or an `api_key` actor → `api_key`;
 *  2. else an administrator impersonating the buyer → `on_behalf` — named by
 *     the order context or, when a caller built a bare one (one-click), by the
 *     ambient TenantContext's impersonation;
 *  3. else a `customer` actor in the ambient TenantContext → `storefront`;
 *  4. else → `integration`: a `system` actor, an `admin` actor without an
 *     impersonation (`withSystemScopeActingFor`), or no ambient actor at all.
 *
 * An `admin` actor that creates an order for a customer reaches rule 2: the
 * admin create hands the administrator on as the impersonator.
 */
export function orderPlaceOrigin(input: {
  readonly apiKeyId?: string | null | undefined;
  readonly impersonatorAdminUserId?: string | null | undefined;
  readonly actor: TenantContext['actor'] | undefined;
  readonly impersonation?: TenantContext['impersonation'] | undefined;
}): OrderPlaceOrigin {
  if (input.apiKeyId || input.actor?.kind === 'api_key') return 'api_key';
  if (input.impersonatorAdminUserId || input.impersonation?.realAdminUserId) return 'on_behalf';
  if (input.actor?.kind === 'customer') return 'storefront';
  return 'integration';
}

/** What the placement's write answers: the order, and the ids its hook data and outbox row carry. */
export interface OrderPlaceResult {
  readonly order: Order;
  readonly origin: OrderPlaceOrigin;
  readonly organizationId: string;
  readonly salesChannelId: string;
  readonly currency: string;
  /** In application order — the order of the usage rows the placement wrote. */
  readonly appliedPromotions: readonly OrderPlaceAppliedPromotion[];
}

/** The placement body, run on the Command's transaction: the result and the entry's after-state. */
export type OrderPlaceWrite = (em: EntityManager) => Promise<{
  readonly placed: Omit<OrderPlaceResult, 'origin'>;
  readonly after: AuditState;
}>;

/**
 * The placement as one Command (issue #1887; `specs/186-aggregate-ports/`
 * T099): `OrderService.placeOrder` runs it through the Command Bus for every
 * origin, so the order, its lines, the stock allocation, the credit
 * reservation, the promotion usage rows, the payment row, the proforma, the
 * cart's completion, the audit entry and the outbox rows commit in **one**
 * transaction — the bus's — or not at all.
 *
 * The actor is the bus's, from the ambient TenantContext: the buyer, the
 * administrator (impersonating or creating), or the API-key principal.
 *
 * `beforeCommit` hooks on `order.place` run after `write` returned, so they
 * see every row above, the usage rows among them, and a refusal rolls all of
 * it back. The caller does what follows the commit — the announce queue
 * (`order.created.v1`, `promotion.used.v1`) and the confirmation e-mail — once
 * `CommandBus.run` returned.
 *
 * `orderId` is decided before the write: the bus names the entry, the hook
 * data and the outbox row by it, and the write creates the order with it.
 */
export function makeOrderPlaceCommand(input: {
  readonly origin: OrderPlaceOrigin;
  readonly orderId: string;
  readonly write: OrderPlaceWrite;
}): Command<OrderPlaceResult> {
  const { origin, orderId, write } = input;
  return {
    action: ORDER_PLACE_AUDIT_ACTIONS[origin],
    hookAction: ORDER_PLACE_HOOK_ACTION,
    objectType: ORDER_HOOKABLE_ACTIONS.place.objectType,
    objectId: orderId,
    run: async ({ em }) => {
      const { placed, after } = await write(em);
      if (placed.order.id !== orderId) {
        throw new Error(
          `order.place: the write created order ${placed.order.id}, and the Command was made for ${orderId}.`,
        );
      }
      return { result: { ...placed, origin }, before: null, after };
    },
    hookData: (placed): OrderPlaceHookData => ({
      origin: placed.origin,
      orderId: placed.order.id,
      organizationId: placed.organizationId,
      salesChannelId: placed.salesChannelId,
      currency: placed.currency,
      appliedPromotions: placed.appliedPromotions.map(({ promotionId, couponId }) => ({ promotionId, couponId })),
    }),
    outboxData: (placed): OrderPlaceOutbox => ({
      origin: placed.origin,
      orderId: placed.order.id,
      organizationId: placed.organizationId,
      salesChannelId: placed.salesChannelId,
      promotionIds: placed.appliedPromotions.map((applied) => applied.promotionId),
      couponIds: placed.appliedPromotions.map((applied) => applied.couponId),
    }),
  };
}
