import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, type OrderReadPort, type OrderRecord } from '@endora-commerce/contracts';
import { QuoteRequest } from '../entities/quote-request.entity.js';
import type { RfqEventService } from './rfq-event-service.js';
import { lockUnchangedRow } from './transition-lock.js';

export interface OrderCompletionReactorDeps {
  emFactory: () => EntityManager;
  /**
   * Feature 075, Phase C — the order row the event names, read over `orders`'
   * published port instead of `em.findOne(Order, …)` against its table.
   * Deactivation drops no tables, so the reactor kept completing quote requests
   * from a module an operator had switched off; over the port the read fails
   * closed, and `orders` is a binding dependency of this manifest.
   */
  orders: OrderReadPort;
  eventService: RfqEventService;
  /**
   * Runs `work` off the bus's dispatch chain, in a scope of its own, and never
   * rejects: a `work` that throws is **logged** by it. Supplied by the
   * composition; see {@link COMMIT_WAIT_PAUSES}.
   */
  defer: (work: () => Promise<void>) => Promise<void>;
  /** Whether this module is still present — asked before every deferred read. */
  stillPresent: () => boolean;
  /**
   * `specs/213-quote-base-document/` (FR-057) — where a refused completion is said. The
   * composition's logger; without one, the console.
   */
  log?: { warn(context: Record<string, unknown>, message: string): void };
  /** Injected so a test does not wait; `setTimeout` in the composed module. */
  sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * How long the reactor looks for an order its event has announced: the pauses
 * between reads, in milliseconds — a little over two seconds in all.
 *
 * `orders` announces `order.created.v1` once the transaction that places the
 * order has committed (issue #171), so the first read below finds it and this
 * wait is not normally entered. It is kept as a second line: until that fix
 * the event was emitted from **inside** the transaction, a read on a
 * connection of its own raced the commit
 * (`specs/143-crm-sales-opportunities/research.md`, N-E7 and N-QS3), and an
 * order read once and not found would leave its request `Approved` —
 * convertible a second time — for ever. A caller that places an order inside a
 * transaction of its own would bring that race back, and this is what absorbs
 * it.
 *
 * The same pauses `crm` uses for the same event, and for the same reason not
 * awaited on the bus: `EventBus.dispatch` runs subscribers one after another,
 * so a handler that slept here would hold every later subscriber for as long.
 *
 * An order still missing after the last pause is not expected at all, which
 * is why the give-up is said out loud rather than returned from: a commit
 * that took longer than the wait leaves an Order that names its
 * request and a request that still reads `Approved`, and nothing comes back
 * for it. The deferred work throws, `defer` logs, and an operator can find the
 * order. (`orders` refuses to write a second Order onto such a request by
 * itself, so what is lost is the request's status, not
 * the one-request-one-Order rule.)
 */
const COMMIT_WAIT_PAUSES = [10, 25, 75, 150, 250, 500, 1000] as const;

const consoleWarn = {
  warn: (context: Record<string, unknown>, message: string): void => console.warn(message, context),
};

/**
 * US5 — when an order is created carrying `sourceQuoteRequestId`, flip the
 * originating RFQ to Completed (FR-007 + FR-028). Nobody is notified: the
 * order confirmation covers it, and the notification matrix has no row for a
 * completed request (`specs/179-rfq-and-customer-notifications/`, owner
 * ruling Q1).
 *
 * The order-creation flow lives in `orders`, so this observes `order.created.v1`
 * rather than coupling the two modules. The **subscription** lives in this
 * module's `backend.ts` and goes through `ctx.subscribe` (issue #107): it was a
 * bare `eventBus.on` in the plugin body, which meant a switched-off
 * `quote_requests` still completed quote requests and appended an event row.
 */
export function createOrderCompletionReactor(deps: OrderCompletionReactorDeps): {
  onOrderCreated: (payload: unknown) => Promise<void>;
  /** Resolves once no deferred look is still running — for a test, or a shutdown, to wait on. */
  idle: () => Promise<void>;
} {
  const deferred = new Set<Promise<void>>();
  const sleep =
    deps.sleep ?? ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

  const complete = async (order: OrderRecord): Promise<void> => {
    // command-coverage-ignore: **this marker is new; the write is not.** It
    // appears only because issue #107 lifted this handler out of a plugin-body
    // closure, where `check-command-coverage` could not see it — the same
    // completion has been written on every quote-to-order conversion since
    // US5. Read it as a write becoming visible, not as a new unaudited one.
    //
    // The disposition: a system reaction to an already-committed order, not an
    // operator-initiated write. The placement that emits the event runs
    // through the Command Bus, and the completion is appended to the RFQ's own
    // event timeline below with `actor: System`, which is this module's audit
    // trail — the same reasoning as its four sibling markers
    // (`rfq-expiry-worker`, `rfq-event-service`, `rfq-revision-service`,
    // `rfq-notification-service`).
    if (!order.sourceQuoteRequestId) return;
    const sourceQuoteRequestId = order.sourceQuoteRequestId;
    // The status and its `completed` history entry commit together
    // (`specs/179-rfq-and-customer-notifications/` research R-6): a completion
    // whose entry failed is not left `Completed` without one.
    //
    // `specs/213-quote-base-document/` (research R-06) — under the row lock, as every other write
    // of the status: the row is read, locked and compared (`lockUnchangedRow`), so the status judged
    // below is the one stored when the lock was taken. A row that changed between the read and the
    // lock is read again, a bounded number of times.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await completeOnce(order, sourceQuoteRequestId);
        return;
      } catch (error) {
        const conflict = (error as { code?: string }).code === ERROR_CODES.VERSION_CONFLICT;
        if (!conflict || attempt >= 3) throw error;
      }
    }
  };

  const completeOnce = async (order: OrderRecord, sourceQuoteRequestId: string): Promise<void> => {
    await deps.emFactory().transactional(async (em) => {
      const rfq = await em.findOne(QuoteRequest, { id: sourceQuoteRequestId });
      if (!rfq || rfq.status === 'Completed') return;
      // Constitution XI. `orders` vouches for the source before it stamps it, and
      // this is the same question asked by the module that owns the answer: an
      // order of one Organization never completes a request of another, whoever
      // wrote the column.
      if (rfq.organizationId !== order.organizationId) return;
      await lockUnchangedRow(em, rfq);
      // `specs/213-quote-base-document/` (FR-056, FR-057) — a *Superseded* quote is final. The
      // share that closes a quote takes the order's lock first and leaves a quote an order names
      // open, so this is unreachable while those locks hold; if it is ever reached, the quote stays
      // as it is and both records are named for an operator.
      if (rfq.status === 'Superseded') {
        (deps.log ?? consoleWarn).warn(
          { quoteRequestId: rfq.id, orderId: order.id, organizationId: order.organizationId, status: rfq.status },
          'quote_requests: an order names a superseded quote; the quote was left superseded',
        );
        return;
      }
      rfq.status = 'Completed';
      rfq.completedAt = new Date();
      rfq.convertedOrderId = order.id;
      rfq.version += 1;
      await em.flush();
      await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: 'completed',
          actor: { roleLabel: 'System' },
          payload: { type: 'completed', orderId: order.id },
        },
        em,
      );
    });
  };

  return {
    async onOrderCreated(payload: unknown): Promise<void> {
      const orderId = (payload as { orderId: string }).orderId;
      const order = await deps.orders.findById(orderId);
      if (order) {
        await complete(order);
        return;
      }
      // Not readable yet: its commit may still be in flight. Look again off
      // the dispatch chain, and answer the bus now.
      const looking = deps.defer(async () => {
        for (const pause of COMMIT_WAIT_PAUSES) {
          await sleep(pause);
          // Off behaves as if never installed: nothing is read, nothing completed.
          if (!deps.stillPresent()) return;
          const found = await deps.orders.findById(orderId);
          if (found) {
            await complete(found);
            return;
          }
        }
        const waited = COMMIT_WAIT_PAUSES.reduce((total, pause) => total + pause, 0);
        throw new Error(
          `order ${orderId} was announced and is still not readable after ${waited} ms; ` +
            'if it names a quote request, that request was not completed',
        );
      });
      deferred.add(looking);
      void looking.then(() => deferred.delete(looking));
    },
    async idle(): Promise<void> {
      while (deferred.size > 0) await Promise.all([...deferred]);
    },
  };
}
