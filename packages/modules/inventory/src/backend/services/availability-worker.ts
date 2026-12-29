import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  EmailMailerPort,
} from '@endora-commerce/contracts';
import { AvailabilityNotification } from '../entities/availability-notification.entity.js';
import { restockDisposition } from './restock-product-state.js';
import { backInStockNames } from './back-in-stock-names.js';
import { sendBackInStockEmail } from './back-in-stock-email.js';
import type { InventoryTemplateEmailPort } from './low-stock-alert-service.js';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { OrderWarehouses } from './order-warehouses.js';
import { orderableStock, productStockMode, type OrderableStock } from './stock-scope.js';
import { cancelRequestsOfDeletedVariants } from './retired-variants.js';

export interface AdjustedPayload {
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
  /** The product's total before, on the write that made it count stock per variant (issue #3558). */
  cumulativeBefore?: number;
  /** The stock file or the synchronisation that made the change, when one did (issue #3589). */
  importId?: string;
  syncId?: string;
}

/**
 * Availability worker (T136 / FR-061).
 *
 * Call `tellWhoCanOrder(productId)` after anything that may let an order take more of a product: a
 * raised quantity, a released reservation, another way of counting. The worker:
 *
 *   1. Loads the AvailabilityNotifications of the product that wait, and keeps those whose stock can
 *      be ordered now (issue #377): on hand less reserved, in the warehouses of the request's channel,
 *      by the rule of the product page. A request is accepted only while that is 0, so whoever waits
 *      and could order now is told of a rise, and nobody is told while every piece is reserved.
 *   2. For each subscriber, sends the `availability_back_in_stock`
 *      template in the subscription's channel and language (issue #1256),
 *      through `transactional_emails`' `templateEmailPort`.
 *   3. Marks the notification consumed (`status = 'notified'`, `notifiedAt = now`)
 *      right after its message, so a worker crash mid-batch doesn't double-send (the
 *      next run re-loads only un-notified rows). A subscriber with no address
 *      left is closed as `cancelled` instead — what
 *      `AvailabilityNotificationService.processRestockedFanOut` writes too
 *      (issue #1291).
 *
 * A request for a variant the product no longer has is cancelled, without a message (issue
 * #3793). Each request is read again right before its message and sent only while it is still
 * queued, so a request the clean-up of a deleted variant cancelled before that is never sent. No
 * transaction is open while the mail server answers; a request cancelled during the send is then
 * recorded notified, because its message did go out. Two workers telling the same product at once
 * may still both send, as before.
 *
 * Production composition can swap synchronous dispatch for a BullMQ job
 * by binding a queue producer to the same method signature.
 */
export class AvailabilityWorker {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly mailer: EmailMailerPort,
    /** `catalogProductReadPort`, owned by `catalog` (feature 075, Phase C). */
    private readonly catalogProducts: CatalogProductReadPort,
    /** `customerAccountReadPort`, owned by `customer_accounts` (feature 075). */
    private readonly customerAccounts: CustomerAccountReadPort,
    /**
     * `catalogProductAvailabilityPort`, owned by `catalog` — the effective product name at each
     * subscription's (channel, language) (issue #696). Required: `catalog` is non-deactivatable
     * and a declared dependency, and an optional reader is a composition that silently falls
     * back to the Global name.
     */
    private readonly catalogTexts: Pick<CatalogProductAvailabilityPort, 'effectiveTexts'>,
    /**
     * `templateEmailPort`, owned by `transactional_emails` — the operator-editable
     * back-in-stock template, rendered in each subscription's channel and language (issue
     * #1256). Required for the reason `catalogTexts` is: the owner is non-deactivatable and a
     * declared dependency, and an optional sender is a composition that silently sends the
     * fixed English text. {@link mailer} carries that text only when the template path answers
     * that no definition exists.
     */
    private readonly templateEmail: InventoryTemplateEmailPort,
    /** The warehouses the product page counts, for the channel and organization of a request. */
    private readonly orderWarehouses: OrderWarehouses,
  ) {}

  async tellWhoCanOrder(productId: string): Promise<{ notified: number }> {
    // command-coverage-ignore: background restock fan-out — flips subscriptions to
    // 'notified' as it sends, delivery bookkeeping (not an audited domain write).
    // Feature 050 — triggered off a stock-increase event; may run detached, so
    // scope the AvailabilityNotification reads under a system context.
    return withSystemScope('availability stock-increase', async () => {
    const em = this.emFactory();
    // Most changes of stock concern nobody who waits.
    if ((await em.count(AvailabilityNotification, { productId, status: 'queued', notifiedAt: null })) === 0) return { notified: 0 };
    // The wider read (no `liveOnly`), so a deleted product resolves and is told apart from an
    // archived or switched-off one.
    const product = await this.catalogProducts.findById(productId);
    const now = new Date();
    // Issue #468 — asked once, before any subscriber is mailed. `hold` leaves every row as it
    // is, for a later restock to send once the product is for sale again.
    const disposition = restockDisposition(product, now);
    if (disposition === 'hold') return { notified: 0 };

    // A row the customer or an admin cancelled keeps `notifiedAt` null, so the status is what
    // keeps it from being mailed (issue #468).
    const subscriptions = await em.find(AvailabilityNotification, { productId, status: 'queued', notifiedAt: null });
    if (subscriptions.length === 0) return { notified: 0 };

    if (disposition === 'cancel' || product === null) {
      // A deleted or missing product is not coming back: close the subscriptions, the same
      // treatment `AvailabilityNotificationService.processRestockedFanOut` gives them.
      for (const sub of subscriptions) {
        sub.status = 'cancelled';
        sub.notifiedAt = now;
      }
      await em.flush();
      return { notified: 0 };
    }

    // Issue #3793 — whoever waits for a variant the product no longer has is not told; the request
    // is closed. `catalog` lists a variant deleted with its product too, but that product is
    // answered above.
    let waiting = subscriptions;
    if (subscriptions.some((sub) => sub.variantId)) {
      const live = new Set((await this.catalogProducts.listVariantsByProductIds([productId])).map((variant) => variant.id));
      const gone = [...new Set(subscriptions.flatMap((sub) => (sub.variantId && !live.has(sub.variantId) ? [sub.variantId] : [])))];
      if (gone.length > 0) {
        await cancelRequestsOfDeletedVariants(em, [productId], gone);
        waiting = subscriptions.filter((sub) => !sub.variantId || live.has(sub.variantId));
      }
    }
    // A product whose stock is not tracked can always be ordered.
    if (product.manageStock) waiting = await this.#orderable(em, productId, waiting);
    if (waiting.length === 0) return { notified: 0 };

    const customerIds = Array.from(
      new Set(
        waiting
          .map((s) => s.customerAccountId)
          .filter((id): id is string => typeof id === 'string'),
      ),
    );
    const customers =
      customerIds.length > 0 ? await this.customerAccounts.findByIds(customerIds) : [];
    const emailById = new Map(customers.map((c) => [c.id, c.email]));

    // Issue #696 — each subscriber is told the product's effective name at the scope they
    // subscribed in; a subscription with none (written before #696) keeps the Global name.
    const productNames = await backInStockNames(waiting, product, this.catalogTexts);

    const failures: unknown[] = [];
    let notified = 0;
    for (const sub of waiting) {
      const productName = productNames.get(sub.id) ?? (product.name || product.sku);
      // Feature 010: subscriptions can carry an `email` directly
      // (anonymous path). Prefer that; otherwise fall back to the
      // customer-account email.
      const to = sub.email ?? (sub.customerAccountId ? emailById.get(sub.customerAccountId) : null);
      // Issue #3793 — read again right before the send: a request cancelled meanwhile is passed over.
      const stillQueued = await em.count(AvailabilityNotification, { id: sub.id, status: 'queued', notifiedAt: null });
      if (stillQueued === 0) continue;
      if (!to) {
        // Customer was deleted; close it so we stop retrying, as the fan-out does (#1291).
        await em.nativeUpdate(
          AvailabilityNotification,
          { id: sub.id, status: 'queued', notifiedAt: null },
          { status: 'cancelled', notifiedAt: now },
        );
        continue;
      }
      // Sent with no transaction open: nothing waits for the mail server.
      try {
        await sendBackInStockEmail(
          { templateEmail: this.templateEmail, mailer: this.mailer },
          {
            notificationId: sub.id,
            to,
            productName,
            salesChannelId: sub.salesChannelId ?? null,
            languageCode: sub.languageCode ?? null,
            meta: {
              productId: productId,
              variantId: sub.variantId ?? null,
              notificationId: sub.id,
            },
          },
        );
      } catch (err) {
        failures.push(err);
        continue;
      }
      // Issue #1291 — consumed is `notified`, whether a mail left or the operator switched the
      // e-mail off (`sendBackInStockEmail` returns either way); `notifiedAt` alone left the row
      // reading `queued` in the admin list and its status filter. Issue #3589 — stored at once, in
      // one statement: whoever comes later may fail, and another try tells only them. Issue #3793 —
      // also over a cancellation made during the send, because the message did go out.
      await em.nativeUpdate(AvailabilityNotification, { id: sub.id }, { status: 'notified', notifiedAt: now });
      notified += 1;
    }
    if (failures.length > 0) throw failures[0];
    return { notified };
    });
  }

  /** The requests whose product or variant an order can take now, each in the warehouses of its own channel. */
  async #orderable(em: EntityManager, productId: string, waiting: AvailabilityNotification[]): Promise<AvailabilityNotification[]> {
    const perVariant = (await productStockMode(em, productId)) === 'per_variant';
    const stocks = new Map<string, OrderableStock>();
    const orderable: AvailabilityNotification[] = [];
    for (const sub of waiting) {
      const scope = `${sub.salesChannelId ?? ''}|${sub.organizationId ?? ''}`;
      let stock = stocks.get(scope);
      if (!stock) {
        // A request made before its channel was recorded waits for any warehouse.
        const warehouses = sub.salesChannelId ? await this.orderWarehouses(sub.salesChannelId, sub.organizationId ?? null) : undefined;
        stock = await orderableStock(em, productId, warehouses);
        stocks.set(scope, stock);
      }
      const pieces = perVariant && sub.variantId ? (stock.ofVariant.get(sub.variantId) ?? 0) : stock.total;
      if (pieces > 0) orderable.push(sub);
    }
    return orderable;
  }

  /**
   * `inventory.adjusted.v1`. The subscription lives in this module's `backend.ts` and goes through
   * `ctx.subscribe`, so a switched-off `inventory` sends no back-in-stock mail (issue #107). It used
   * to be a bare `eventBus.on` here.
   */
  async handleAdjusted(payload: AdjustedPayload): Promise<void> {
    // A stock file and a synchronisation tell all their products at once, from a queue (issue #3589).
    if (payload.importId || payload.syncId) return;
    // A quantity that fell lets nobody order more; one that made the product count per variant may.
    if (payload.after <= payload.before && payload.cumulativeBefore === undefined) return;
    await this.tellWhoCanOrder(payload.productId);
  }
}
