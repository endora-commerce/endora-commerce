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
import { countedRows, productStockMode } from './stock-scope.js';
import { cancelRequestsOfDeletedVariants } from './retired-variants.js';

export interface AdjustedPayload {
  productId: string;
  warehouseId: string;
  variantId: string | null;
  before: number;
  after: number;
  /** The product's total before, on the write that made it count stock per variant (issue #3558). */
  cumulativeBefore?: number;
  /** The stock file that made the change, when one did (issue #3589). */
  importId?: string;
}

/**
 * Availability worker (T136 / FR-061).
 *
 * Call `dispatchForStockIncrease({ productId, variantId? })` after any
 * stock-mutation path that raises a (product, variant) row's onHand. The
 * worker:
 *
 *   1. Loads every AvailabilityNotification for that (productId, variantId)
 *      that hasn't yet been notified.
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
  ) {}

  async dispatchForStockIncrease(input: {
    productId: string;
    variantId?: string | null;
    /** Everybody waiting for the product, whichever variant they named (issue #3558). */
    everyVariant?: boolean;
  }): Promise<{ notified: number }> {
    // command-coverage-ignore: background restock fan-out — flips subscriptions to
    // 'notified' as it sends, delivery bookkeeping (not an audited domain write).
    // Feature 050 — triggered off a stock-increase event; may run detached, so
    // scope the AvailabilityNotification reads under a system context.
    return withSystemScope('availability stock-increase', async () => {
    const em = this.emFactory();
    // The wider read (no `liveOnly`), so a deleted product resolves and is told apart from an
    // archived or switched-off one.
    const product = await this.catalogProducts.findById(input.productId);
    const now = new Date();
    // Issue #468 — asked once, before any subscriber is mailed. `hold` leaves every row as it
    // is, for a later restock to send once the product is for sale again.
    const disposition = restockDisposition(product, now);
    if (disposition === 'hold') return { notified: 0 };

    const where: Record<string, unknown> = {
      productId: input.productId,
      // A row the customer or an admin cancelled keeps `notifiedAt` null, so the status is what
      // keeps it from being mailed (issue #468).
      status: 'queued',
      notifiedAt: null,
    };
    if (input.everyVariant) {
      // No condition on the variant.
    } else if (input.variantId === undefined || input.variantId === null) {
      where['variantId'] = null;
    } else {
      where['variantId'] = input.variantId;
    }
    const subscriptions = await em.find(AvailabilityNotification, where);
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
      const live = new Set((await this.catalogProducts.listVariantsByProductIds([input.productId])).map((variant) => variant.id));
      const gone = [...new Set(subscriptions.flatMap((sub) => (sub.variantId && !live.has(sub.variantId) ? [sub.variantId] : [])))];
      if (gone.length > 0) {
        await cancelRequestsOfDeletedVariants(em, [input.productId], gone);
        waiting = subscriptions.filter((sub) => !sub.variantId || live.has(sub.variantId));
      }
    }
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
              productId: input.productId,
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

  /**
   * `inventory.adjusted.v1` — fan out only when cumulative on-hand across all
   * warehouses crossed from 0 to > 0 for the stock the variant uses, its own or
   * the product's, not on every `stock_levels` row tweak.
   *
   * The subscription lives in this module's `backend.ts` and goes through
   * `ctx.subscribe`, so a switched-off `inventory` sends no back-in-stock mail
   * (issue #107). It used to be a bare `eventBus.on` here.
   */
  async handleAdjusted(payload: AdjustedPayload): Promise<void> {
    // The customers a stock file brings something back for are told from its queue (issue #3589).
    if (payload.importId || payload.after <= 0) return;
    const em = this.emFactory();
    // `em.execute`, not `em.getKnex()`: a knex handle takes its own pooled
    // connection, so a caller that raised this event from inside a transaction
    // would have the sum answered from outside it (issue #207).
    const perVariant = (await productStockMode(em, payload.productId)) === 'per_variant';
    // Issue #3558 — a quantity that does not count puts nothing back in stock.
    if (perVariant !== (payload.variantId !== null)) return;
    const crossed = async (variantId: string | null): Promise<boolean> => {
      const sumRows = (await em.execute(
        `select sum(on_hand) as on_hand from stock_levels sl
          where product_id = ? and ${countedRows('sl')}${variantId ? ' and variant_id = ?' : ''}`,
        [payload.productId, ...(variantId ? [variantId] : [])],
      )) as Array<{ on_hand: string | null }>;
      const cumulativeAfter = Number(sumRows[0]?.on_hand ?? 0);
      if (variantId === null && payload.cumulativeBefore !== undefined) return cumulativeAfter > 0 && payload.cumulativeBefore <= 0;
      return cumulativeAfter > 0 && cumulativeAfter - (payload.after - payload.before) <= 0;
    };
    if (!perVariant) {
      // The variants share this stock: whoever waits for any of them can have it now.
      if (await crossed(null)) await this.dispatchForStockIncrease({ productId: payload.productId, everyVariant: true });
      return;
    }
    if (await crossed(payload.variantId)) {
      await this.dispatchForStockIncrease({ productId: payload.productId, variantId: payload.variantId });
    }
    // Who asked about the product and named no variant waits for the first variant to come back.
    if (await crossed(null)) await this.dispatchForStockIncrease({ productId: payload.productId, variantId: null });
  }

  /** Stock that a file brought back (issue #3589), told by a job: whoever waits, unless it is gone again. */
  async handleRestocked(stock: { productId: string; variantId: string | null; everyVariant?: true }): Promise<void> {
    const rows = (await this.emFactory().execute(
      `select sum(on_hand) as on_hand from stock_levels sl
        where product_id = ? and ${countedRows('sl')}${stock.variantId ? ' and variant_id = ?' : ''}`,
      [stock.productId, ...(stock.variantId ? [stock.variantId] : [])],
    )) as Array<{ on_hand: string | null }>;
    if (Number(rows[0]?.on_hand ?? 0) > 0) await this.dispatchForStockIncrease(stock);
  }

  /** `inventory.product_stock_split.v1` — each variant has its own stock now: whoever waits for one that has some is told. */
  async handleProductStockSplit({ productId }: { productId: string }): Promise<void> {
    const rows = (await this.emFactory().execute(
      `select variant_id from stock_levels sl where product_id = ? and ${countedRows('sl')} group by variant_id having sum(on_hand) > 0 order by variant_id`,
      [productId],
    )) as Array<{ variant_id: string }>;
    for (const { variant_id: variantId } of rows) await this.dispatchForStockIncrease({ productId, variantId });
    if (rows.length > 0) await this.dispatchForStockIncrease({ productId, variantId: null });
  }

  /** `inventory.product_stock_shared.v1` — the product's own stock serves its variants again. */
  async handleProductStockShared(payload: { productId: string }): Promise<void> {
    const rows = (await this.emFactory().execute(
      `select sum(on_hand) as on_hand from stock_levels sl where product_id = ? and ${countedRows('sl')}`,
      [payload.productId],
    )) as Array<{ on_hand: string | null }>;
    if (Number(rows[0]?.on_hand ?? 0) <= 0) return;
    await this.dispatchForStockIncrease({ productId: payload.productId, everyVariant: true });
  }
}
