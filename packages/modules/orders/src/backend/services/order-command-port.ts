import type { EntityManager } from '@mikro-orm/postgresql';
import { z, type ZodType } from 'zod';
import {
  adminAddOrderCommentRequestSchema,
  adminOrderPaymentStatusTransitionSchema,
  adminOrderStatusTransitionSchema,
  ERROR_CODES,
  placeOrderRequestSchema,
  type AggregateCommandOptions,
  type CartWithItems,
  type CustomFieldMerge,
  type OrderComment,
  type OrderCommandPort,
  type OrderCommentInput,
  type OrderCustomerContext,
  type OrderExternalReference,
  type OrderExternalReferenceWrite,
  type OrderPaymentStatusTransitionInput,
  type OrderPlaceOptions,
  type OrderRecord,
  type PlacedOrderRecord,
  type PlaceOrderRequest,
  type OrderStatusTransitionInput,
  type OrderTotalPreview,
  type OrderTotalPreviewRequest,
  type OrderTransitionOutcome,
} from '@endora-commerce/contracts';
import { assertCallerSource, withCallerOptions, type CallerOptions, type CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { serializeComment } from '../order-response.js';
import { makeSetOrderCustomFieldValuesCommand } from './order-audit-state.js';
import type { OrderCommentService } from './order-comment-service.js';
import { setOrderExternalReference } from './order-external-reference-service.js';
import { toOrderRecord } from './order-read-port.js';
import type { OrderService } from './order-service.js';
import type { OrderStatusGraphService } from './order-status-graph-service.js';
import { ambientOrderStatusActor, applyStatusAsOutcome } from './order-status-outcome.js';
import type { OrderTransitionService } from './order-transition-service.js';

/**
 * `orderCommandPort` (`specs/186-aggregate-ports/` US4, issue #1823) — the
 * Order aggregate's write port. The contract, the refusals and the options
 * are `OrderCommandPort` in `@endora-commerce/contracts`.
 *
 * **It checks no permission.** The caller is the gate. Each method validates
 * `source` before it reads anything (issue #1922), parses its input with the
 * admin route's schema (a refusal is `422 VALIDATION_FAILED`, except the
 * external reference's published `400`), and runs the Command the route runs
 * through the route's own runner — `OrderTransitionService.apply`,
 * `OrderService.transitionPaymentStatus`, `OrderCommentService.addByAdmin`,
 * the custom-field factory the route's patch is a merge over, and
 * `OrderService.placeOrder` — the `order.place` Command the buyer checkout
 * runs (US11). The caller's
 * `source` and `extensions` are added to that Command by `withCallerOptions`,
 * never by a second factory.
 *
 * The services are built in the plugin body, so they are resolved per call:
 * a call before route registration answers 503, as every `orders` port does.
 */
export interface OrderCommandServiceDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly transitions: () => Pick<OrderTransitionService, 'apply'>;
  readonly graph: () => Pick<OrderStatusGraphService, 'loadGraph' | 'reloadGraph'>;
  readonly orders: () => Pick<
    OrderService,
    'transitionPaymentStatus' | 'placeOrder' | 'previewTotal' | 'discardRefusedWorkingBasket'
  >;
  readonly comments: () => Pick<OrderCommentService, 'addByAdmin'>;
  /** Issue #3976 — where a refused automatic move's note that could not be written is reported. */
  readonly log?: { warn(details: object, message: string): void };
}

/**
 * Not the admin route's `orderStatusCodeSchema` for `to`: a server-side caller
 * forwards a code it was configured with — a payment or delivery method's
 * `statusOnSuccess` / `statusOnFailure`, which their own schemas accept as any
 * 1–64 characters — and a code no status has must be the `unknown_status`
 * outcome the graph answers, never a thrown 422 a provider callback would turn
 * into a retry loop (refusals are values). Only a missing or empty `to` is
 * refused before the graph is asked.
 */
const statusInputSchema = z.object({
  to: z.string().min(1),
  reason: adminOrderStatusTransitionSchema.shape.reason.nullable(),
});
const paymentStatusInputSchema = adminOrderPaymentStatusTransitionSchema.pick({ to: true });

/** Parses a port input with the admin route's schema; a refusal is `422 VALIDATION_FAILED`. */
function parseOrRefuse<T>(schema: ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    'The Order write is invalid.',
    parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), issue: issue.message })),
  );
}

export class OrderCommandService implements OrderCommandPort {
  constructor(private readonly deps: OrderCommandServiceDeps) {}

  async applyStatus(
    id: string,
    input: OrderStatusTransitionInput,
    options: AggregateCommandOptions = {},
  ): Promise<OrderTransitionOutcome> {
    const caller = callerOf(options);
    const { to, reason } = parseOrRefuse(statusInputSchema, { reason: null, ...input });
    return applyStatusAsOutcome(
      {
        emFactory: this.deps.emFactory,
        transitions: this.deps.transitions,
        graph: this.deps.graph,
        ...(this.deps.log ? { log: this.deps.log } : {}),
      },
      { orderId: id, to, reason: reason ?? null, actor: ambientOrderStatusActor(caller.source), caller },
    );
  }

  async applyPaymentStatus(
    id: string,
    input: OrderPaymentStatusTransitionInput,
    options: AggregateCommandOptions = {},
  ): Promise<OrderRecord> {
    const caller = callerOf(options);
    const { to } = parseOrRefuse(paymentStatusInputSchema, input);
    return toOrderRecord(await this.deps.orders().transitionPaymentStatus(id, to, caller));
  }

  async setCustomFieldValues(
    id: string,
    merge: CustomFieldMerge,
    options: AggregateCommandOptions = {},
  ): Promise<OrderRecord> {
    const caller = callerOf(options);
    const order = await this.deps.commandBus.run(
      withCallerOptions(makeSetOrderCustomFieldValuesCommand({ orderId: id, merge }), caller),
    );
    return toOrderRecord(order);
  }

  async addComment(id: string, input: OrderCommentInput, options: AggregateCommandOptions = {}): Promise<OrderComment> {
    const caller = callerOf(options);
    const body = parseOrRefuse(adminAddOrderCommentRequestSchema, input);
    const comment = await this.deps.comments().addByAdmin(id, ambientAdminUserId(), body, caller);
    return serializeComment(comment);
  }

  async setExternalReference(
    id: string,
    system: string,
    value: OrderExternalReferenceWrite,
    options: AggregateCommandOptions = {},
  ): Promise<OrderExternalReference> {
    const caller = callerOf(options);
    return setOrderExternalReference(this.deps.commandBus, { orderId: id, system, value }, caller);
  }

  /**
   * The buyer checkout's placement (`POST /api/v1/orders`), with the caller's
   * `source` and `extensions` added to its `order.place` Command — not a
   * second placement path. The request is parsed with the checkout's schema,
   * so a payer together with a billing override is refused as there; the
   * payer itself is vouched for by `related_payers` inside the placement.
   *
   * The audit action and the hook data's `origin` follow who is acting, as
   * `placeOrder` decides them (`orderPlaceOrigin`, issue #1887), never this
   * entry point or `source`: `order.place_on_behalf` / `on_behalf` when
   * `ctx.impersonatorAdminUserId` names an administrator, else `order.place`
   * with `storefront` under a `customer` actor and `integration` under any
   * other.
   * `order.place_via_api_key` is the external intake's alone.
   *
   * An administrator who is not impersonating a customer is refused first
   * (`assertMayPlace`, issue #2389).
   *
   * A request refused before the placement — that caller, a malformed
   * `source`, a body outside the schema — removes the working basket
   * `options.workingBasketId` named, as a refused placement does.
   */
  async place(
    ctx: OrderCustomerContext,
    request: PlaceOrderRequest,
    options: OrderPlaceOptions = {},
  ): Promise<PlacedOrderRecord> {
    let caller: CallerOptions;
    let req: PlaceOrderRequest;
    try {
      assertMayPlace();
      caller = callerOf(options);
      req = parseOrRefuse(placeOrderRequestSchema, request);
    } catch (error) {
      // A request refused before the placement is a refused placement: the
      // working basket it named goes, as on any other refusal (issue #169).
      if (options.workingBasketId) {
        await this.deps.orders().discardRefusedWorkingBasket(ctx, options.workingBasketId);
      }
      throw error;
    }
    const order = await this.deps.orders().placeOrder(ctx, req, {
      ...(options.language ? { language: options.language } : {}),
      ...(options.languageTag ? { languageTag: options.languageTag } : {}),
      ...(options.workingBasketId ? { workingBasketId: options.workingBasketId } : {}),
      caller,
    });
    // `nextAction` is a virtual column, so `toOrderRecord` — which maps a
    // stored order — does not carry it; it is the one thing a caller routes
    // the buyer by after a placement (feature 075).
    return { ...toOrderRecord(order), nextAction: order.nextAction ?? null };
  }

  async previewTotal(
    ctx: OrderCustomerContext,
    basket: CartWithItems,
    request: OrderTotalPreviewRequest,
    options: Pick<OrderPlaceOptions, 'language' | 'languageTag'> = {},
  ): Promise<OrderTotalPreview> {
    assertMayPlace();
    const { subtotalGross, discountTotal, deliveryTotal, paymentSurcharge, total, currency } = await this.deps
      .orders()
      .previewTotal(ctx, request, { ...options, basket });
    return { subtotalGross, discountTotal, deliveryTotal, paymentSurcharge, total, currency };
  }
}

/**
 * Issue #2389 — who may place through the port, decided from the ambient
 * actor before anything is read. An administrator acting as themselves is
 * refused, a job finishing their work (`withSystemScopeActingFor`) included:
 * the port places whatever the basket holds and checks no line against the
 * administrator's product visibility (`specs/202-product-visibility-rules/`
 * D18, TM-20). `ctx.impersonatorAdminUserId` is the caller's word and does not
 * lift it; an impersonation session does. It is the port's own authorisation,
 * so it holds whatever the state of `product_visibility_rules`.
 */
function assertMayPlace(): void {
  const ctx = getTenantContext();
  if (ctx?.actor.kind !== 'admin' || ctx.impersonation) return;
  throw new HttpError(
    403,
    ERROR_CODES.FORBIDDEN,
    'An administrator cannot place an order through orderCommandPort.place. Use POST /api/v1/admin/orders, or impersonate the customer.',
  );
}

/**
 * The caller's options as the Commands take them. `source` is refused here,
 * first, so nothing is read or written for a malformed one (issue #1922).
 * `expectedVersion` is ignored: an order has no `version` column.
 */
function callerOf(options: AggregateCommandOptions): CallerOptions {
  assertCallerSource(options);
  return { source: options.source, extensions: options.extensions };
}

/**
 * The comment's author: the administrator the ambient context names — the
 * route's `resolveAdminUserId` for a request, the queuing administrator under
 * `withSystemScopeActingFor` — else none (the system actor wrote it).
 */
function ambientAdminUserId(): string | null {
  const ctx = getTenantContext();
  if (ctx?.impersonation) return ctx.impersonation.realAdminUserId;
  return ctx?.actor.kind === 'admin' ? (ctx.actor.id ?? null) : null;
}
