import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  ORDER_STATUS_CANCELLED,
  type OrderStatusActor,
  type OrderTransitionOutcome,
  type PaymentMethodReadPort,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { Order } from '../entities/order.entity.js';
import { isBuyerCancellable } from '../domain/customer-cancellation.js';
import {
  currentStatusAuthors,
  type StatusAuthor,
  type StatusTransitionRecord,
} from '../domain/status-authorship.js';
import { ORDER_STATUS_TRANSITION_ACTION } from './order-transition-service.js';
import type { OrderStatusGraphService } from './order-status-graph-service.js';

/**
 * The audit read this service needs, narrowed to the one call (issue #284).
 *
 * `audit_log_entries` is a kernel table and a module may relate into the
 * kernel, so this is the kernel's own `AuditPort` seen through the single
 * method that is used — structural, so nothing here depends on the writer half
 * and a unit test can hand over a list of rows without an EntityManager.
 */
export interface OrderTransitionHistoryReader {
  findByObjectIds(input: {
    action: string;
    objectType: string;
    objectIds: readonly string[];
  }): Promise<
    ReadonlyArray<{
      objectId: string;
      actedAt: Date;
      stateAfter?: Record<string, unknown> | null;
      actorAdminUserId?: string | null;
      impersonatedCustomerAccountId?: string | null;
      actorCustomerAccountId?: string | null;
      /** The caller's code, its own column since 0.116.0 (issue #2672). */
      callerSource?: string | null;
    }>
  >;
}

/**
 * The lifecycle write the buyer's cancellation runs, answered as an outcome:
 * `applyStatusAsOutcome` (`order-status-outcome.ts`) over this module's own
 * transition engine — the `order.status_transition` Command every status
 * change runs. Not `orderCommandPort`: a customer-session route never resolves
 * the aggregate port (`specs/186-aggregate-ports/` R-7, R-17.5).
 */
export interface CustomerCancellationTransitions {
  applyStatus(input: {
    orderId: string;
    to: string;
    actor: OrderStatusActor;
    reason: string | null;
  }): Promise<OrderTransitionOutcome>;
}

export interface CustomerOrderCancellationDeps {
  emFactory: () => EntityManager;
  /**
   * The lifecycle write. Cancelling through the transition engine is the whole
   * point: the transition records the stock and credit releases it owes, and
   * the audit entry is written co-transactionally with the status. A
   * cancellation that assigned `order.status` would do none of that — which is
   * the defect feature 085 Phase D removed from the settlement path, and this
   * is its first customer-facing caller.
   */
  transitions: CustomerCancellationTransitions;
  /** The configured graph, for the initial status the predicate compares to. */
  graphService: OrderStatusGraphService;
  /**
   * The payment-method catalogue, for the method's configured
   * `statusOnFailure`. An accessor because `payment_methods` is deactivatable
   * and this module declares the edge `degrades-without`: `null` means the
   * failure status cannot be read, and the predicate then rests on the initial
   * status alone (see `shopHasNotStarted`).
   */
  paymentMethodRead: () => PaymentMethodReadPort | null;
  /**
   * The order's transition history, for who wrote the status it is at now
   * (issue #284). `null` when no audit writer is wired — every composition root
   * wires one, and a composition that does not gets the same answer as an order
   * with no history: refused rather than guessed.
   */
  transitionHistory: OrderTransitionHistoryReader | null;
}

/**
 * A buyer cancelling an order they placed (feature 085 Phase F, User Story 3).
 *
 * The owner ruled that a customer may cancel only an unpaid order — *"beyond
 * that the order is being processed and only a platform administrator may
 * cancel it"* — and that the customer **cancels**: there is no approval step,
 * no pending-cancellation state and no staff queue.
 *
 * Ownership is a **scoped find**, mirroring `ReturnCaseService.cancelByCustomer`:
 * a foreign order id answers 404 rather than 403, so the route does not
 * disclose that somebody else's order exists (FR-016). It is scoped to the
 * placing account and not to the Organization — an Organization Admin may
 * *read* a colleague's order and may not cancel it — which follows the two
 * customer-facing surfaces that already scope this way, the return withdrawal
 * and the payment retry. That narrowing is one predicate term if it is ever
 * widened, and is recorded in the spec's Assumptions so it is visible rather
 * than accidental.
 */
export class CustomerOrderCancellationService {
  constructor(private readonly deps: CustomerOrderCancellationDeps) {}

  /**
   * Cancel `orderId` on behalf of the account that placed it.
   *
   * @throws 404 when there is no such order **for this buyer**.
   * @throws 409 `ORDER_NOT_CANCELLABLE` when the platform would not accept the
   *         cancellation — the money is not the buyer's to owe any more, or the
   *         shop has started.
   * @throws 409 `INVALID_TRANSITION` when the rules admit the cancellation and
   *         the configured graph refuses the move anyway. A different
   *         condition, so a different code: nothing about the *order* forbids
   *         cancelling it, an edge or a guard does.
   */
  async cancelByCustomer(orderId: string, customerAccountId: string): Promise<Order> {
    const em = this.deps.emFactory();
    if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    const order = await em.findOne(Order, { id: orderId, placedByCustomerAccountId: customerAccountId });
    if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');

    // Cancelling an order the buyer already cancelled changes nothing and says
    // nothing about a failure (US3 scenario 6). Checked before the predicate,
    // which refuses a cancelled order — correctly, since `cancelled` is neither
    // the initial status nor a failure status — and would otherwise turn the
    // buyer's second click into an error about their own first one.
    if (order.status === ORDER_STATUS_CANCELLED) return order;

    if (!(await this.isCancellableByCustomer(order, customerAccountId))) {
      // One refusal, one code. Whichever of the predicate's two terms failed —
      // the money is not the buyer's to owe any more, or the shop has started
      // — the answer to the buyer is the same sentence, and the contract
      // (`specs/001-b2b-platform-foundation/contracts/orders.contract.md`) has
      // always specified `409 ORDER_NOT_CANCELLABLE` for this route.
      //
      // It answered `VALIDATION_FAILED`, which is worse than an untidy code:
      // that is the one code `localizeErrorEnvelope` returns *before*
      // translating (`@endora-commerce/platform/http`), because the code is
      // overloaded and several services carry machine-readable tokens in its
      // message. So a refused buyer read the English written here whatever
      // language they asked for, while `errors.ORDER_NOT_CANCELLABLE` sat
      // written and translated in this module's own bundle, unreachable.
      //
      // The message is now the raise-site fallback the envelope substitutes,
      // reached only when no bundle answers.
      throw new HttpError(
        409,
        ERROR_CODES.ORDER_NOT_CANCELLABLE,
        'This order can no longer be cancelled.',
      );
    }

    const outcome = await this.deps.transitions.applyStatus({
      orderId: order.id,
      to: ORDER_STATUS_CANCELLED,
      actor: { kind: 'customer', customerAccountId },
      reason: 'Cancelled by the customer.',
    });
    if (!outcome.applied && outcome.reason !== 'already_there') {
      // The predicate passed and the graph refused anyway: a configured edge
      // was removed, or a guard another module registered vetoed this order.
      // Reported rather than swallowed — the buyer is told the shop has to do
      // it, which is true.
      throw new HttpError(
        409,
        ERROR_CODES.INVALID_TRANSITION,
        'This order could not be cancelled. Please contact us and we will help.',
      );
    }

    // The seam holds its own EntityManager, so the instance read above is stale
    // by exactly the column the call moved.
    return this.deps.emFactory().findOneOrFail(Order, { id: order.id }, { refresh: true });
  }

  /**
   * Whether `customerAccountId` may cancel `order` — the capability the buyer's
   * surface renders its control from (FR-018).
   *
   * The ownership term is part of the answer, not a precondition of asking: a
   * colleague reading a peer's order must be told `false` rather than shown a
   * control the server will 404.
   */
  async isCancellableByCustomer(order: Order, customerAccountId: string): Promise<boolean> {
    return (await this.cancellableOrderIds([order], customerAccountId)).has(order.id);
  }

  /**
   * The same answer for a page of orders, with one read of each thing the page
   * needs. The graph is cached in-process; the method rows are fetched by id in
   * one call rather than per row; and since issue #284 the transition history
   * is one more such read, made **above** the loop.
   *
   * That placement is the requirement, not an optimisation. The buyer's order
   * *list* renders a control per order, so a history read inside the loop is an
   * N+1 across the page — the class of defect MR !822 spent a day pinning out
   * of the catalogue listing, and re-opening it here for a per-order audit
   * lookup would be worse, not better. The per-order decision is therefore
   * handed a boolean and stays synchronous: `isBuyerCancellable` holds no
   * EntityManager, so it *cannot* issue a query.
   */
  async cancellableOrderIds(orders: Order[], customerAccountId: string): Promise<Set<string>> {
    const own = orders.filter((o) => o.placedByCustomerAccountId === customerAccountId);
    if (own.length === 0) return new Set();

    const graph = await this.deps.graphService.loadGraph();
    const initialStatusCode = graph.initialCode();

    const methodRead = this.deps.paymentMethodRead();
    const failureStatusById = new Map<string, string>();
    if (methodRead) {
      const methods = await methodRead.findByIds([...new Set(own.map((o) => o.paymentMethodId))]);
      for (const m of methods) failureStatusById.set(m.id, m.statusOnFailure);
    }

    const failureStatusOf = (order: Order): string | null =>
      failureStatusById.get(order.paymentMethodId) ?? null;
    const authors = await this.statusAuthorsForPage(own, initialStatusCode, failureStatusOf);

    const cancellable = new Set<string>();
    for (const order of own) {
      const permitted = isBuyerCancellable({
        paymentStatus: order.paymentStatus,
        total: order.total,
        status: order.status,
        initialStatusCode,
        statusOnFailure: failureStatusOf(order),
        currentStatusWrittenBySystem: authors.get(order.id) === 'system',
      });
      // The graph has the last word on whether the move is possible at all, so
      // the control is never offered for an order the seam would refuse. The
      // universal `→ cancelled` edges make this true for every non-terminal
      // status in the shipped graph; an operator who removes one gets a
      // consistent answer rather than a control that errors.
      if (permitted && graph.canTransition(order.status, ORDER_STATUS_CANCELLED)) {
        cancellable.add(order.id);
      }
    }
    return cancellable;
  }

  /**
   * Who wrote the current status of each order on the page — **one** statement
   * for all of them, or none at all (issue #284).
   *
   * Only the orders the answer can change are asked about: an order at the
   * graph's initial status satisfies the lifecycle term outright, and an order
   * whose status is not its method's configured failure status fails it
   * outright. So the ordinary page — every order freshly placed and unpaid —
   * costs no read at all, and a page full of held orders costs one. Neither
   * count moves with the number of orders, which is the property the guard in
   * `test/integration/orders/cancellability-batching.test.ts` measures.
   *
   * A missing reader answers `unknown` for everything, which the predicate
   * refuses. That is the same answer an order with no history gets, and it is
   * the right direction: the two ways of being wrong are not symmetric, and
   * guessing "a decline held it" releases stock the shop may have committed.
   */
  private async statusAuthorsForPage(
    orders: Order[],
    initialStatusCode: string,
    failureStatusOf: (order: Order) => string | null,
  ): Promise<Map<string, StatusAuthor>> {
    const currentStatusByOrder = new Map<string, string>();
    for (const order of orders) {
      if (order.status === initialStatusCode) continue;
      if (failureStatusOf(order) !== order.status) continue;
      currentStatusByOrder.set(order.id, order.status);
    }
    if (currentStatusByOrder.size === 0) return new Map();

    const history = this.deps.transitionHistory;
    if (!history) return currentStatusAuthors([], currentStatusByOrder);

    const entries = await history.findByObjectIds({
      action: ORDER_STATUS_TRANSITION_ACTION,
      objectType: 'order',
      objectIds: [...currentStatusByOrder.keys()],
    });
    const records: StatusTransitionRecord[] = entries.map((entry) => ({
      orderId: entry.objectId,
      actedAt: entry.actedAt,
      statusAfter: readStatus(entry.stateAfter),
      actorAdminUserId: entry.actorAdminUserId ?? null,
      impersonatedCustomerAccountId: entry.impersonatedCustomerAccountId ?? null,
      actorCustomerAccountId: entry.actorCustomerAccountId ?? null,
      callerSource: entry.callerSource ?? null,
      source: readSource(entry.stateAfter),
    }));
    return currentStatusAuthors(records, currentStatusByOrder);
  }
}

/** `stateAfter.status` when the entry carries a readable one, else `null`. */
function readStatus(state: Record<string, unknown> | null | undefined): string | null {
  const status = state?.['status'];
  return typeof status === 'string' ? status : null;
}

/**
 * `stateAfter.source` when the entry carries a code, else `null`: the caller's
 * code on an entry recorded before 0.116.0 (issue #2672). An
 * `order.status_transition` state has no `source` of its own.
 */
function readSource(state: Record<string, unknown> | null | undefined): string | null {
  const source = state?.['source'];
  return typeof source === 'string' ? source : null;
}
