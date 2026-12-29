import { raw, type FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  EntityExtensionReadOptions,
  OrderCustomerContext,
  OrganizationPermissionPort,
  OrderItemRecord,
  OrderProductPurchase,
  OrderReadPort,
  OrderRecord,
  OrderSentQuantities,
  OrderSentQuantityEntry,
  OrderStatusDefinitionRecord,
  WithEntityExtensions,
} from '@endora-commerce/contracts';
import { ORDER_STATUS_CANCELLED, escapeLikePattern } from '@endora-commerce/contracts';
import { lazyEntityExtensionReads, type EntityExtensionReads } from '@endora-commerce/platform/kernel';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { Order } from '../entities/order.entity.js';
import { OrderStatus } from '../entities/order-status.entity.js';
import { OrderItem } from '../entities/order-item.entity.js';
import { OrderAccessService } from './order-access-service.js';
import { loadArrangedLinesForOrders, loadArrangedOrderLines } from './order-line-order.js';
import type { OrderStatusGraphService } from './order-status-graph-service.js';
import { sentStatusCodes } from '../domain/sent-statuses.js';
import { isUuidShape } from '@endora-commerce/contracts';

/**
 * The row-level read model `orders` publishes (feature 075, Phase P).
 *
 * Thirty-three of this module's 42 inbound import sites are the same lookup —
 * `em.findOne(Order, { id })` — written out once each in four payment
 * gateways, `invoices`, `shipments`, `quote_requests`, `autopay` and the
 * export adapter. The port is that lookup, plus the two shapes around it.
 *
 * The money columns stay strings across the boundary. They are
 * `decimal(14,2)`, the entity carries them as strings because a `number`
 * cannot round-trip a monetary value, and four of the consumers forward the
 * figure straight to a payment provider.
 *
 * `findById`, `findByIdForCustomer`, `findByIds` and `listAll` take
 * `options.include` (`specs/187-side-table-extensions/` FR-058): the orders
 * found under the caller's scope — the tenant filter, and for
 * `findByIdForCustomer` the own-orders rule too — are handed, on the entity
 * manager that found them, to the platform's `entityExtensionReads`. Without
 * `include` nothing is resolved.
 */
const HOST = 'orders.Order';

/** The bound {@link OrderReadService.listPurchasesOfProductForCustomer} publishes on `limit`. */
const PURCHASES_LIMIT_MAX = 20;

/**
 * The payment statuses a purchase counts with (`specs/215-product-reviews/` ruling S2): paid, or
 * placed on deferred payment terms. `awaiting_payment`, `failed` and `refunded` (the whole order,
 * terminal) do not, unless the caller asks for the refunded ones, marked as such.
 */
const PURCHASE_PAYMENT_STATUSES: ReadonlyArray<Order['paymentStatus']> = ['paid', 'deferred'];
/** The one more a caller may ask for: money given back says nothing about who kept the goods. */
const REFUNDED: Order['paymentStatus'] = 'refunded';

/** Lines read per statement by {@link OrderReadService.sumSentQuantities}, as `listItemsSyncedBy` reads them. */
const SENT_ITEMS_CHUNK = 1000;

export class OrderReadService implements OrderReadPort {
  readonly #access: OrderAccessService;

  /**
   * `organizationPermissions` is what {@link findByIdForCustomer} asks whether
   * the caller holds `orders.view_organization`; it is handed to the same
   * `OrderAccessService` that `OrderService` scopes its reads with, so there
   * is one rule, not two.
   */
  constructor(
    private readonly emFactory: () => EntityManager,
    organizationPermissions: OrganizationPermissionPort,
    /**
     * The configured lifecycle, for {@link isTerminal} — resolved per call,
     * because the graph service is built in the plugin body and is cached and
     * invalidated by the instance that writes it.
     */
    private readonly graph: () => Pick<OrderStatusGraphService, 'loadGraph'>,
    /** The kernel's `entityExtensionReads`; absent in a hand-built service, which has no loader to offer. */
    private readonly extensionReads: EntityExtensionReads = lazyEntityExtensionReads(() => undefined),
  ) {
    this.#access = new OrderAccessService(organizationPermissions);
  }

  /**
   * `specs/186-aggregate-ports/` — moved here from the removed
   * `orderTransitionPort`. Asked of the graph, never of a status code this
   * file recognises: the set is operator-configurable and a deployment may add
   * terminal statuses of its own.
   */
  async isTerminal(orderId: string): Promise<boolean | null> {
    if (!isUuidShape(orderId)) return null;
    const order = await this.emFactory().findOne(Order, { id: orderId });
    if (!order) return null;
    return (await this.graph().loadGraph()).isTerminal(order.status);
  }

  async findById(id: string, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OrderRecord> | null> {
    if (!isUuidShape(id)) return null;
    const em = this.emFactory();
    const order = await em.findOne(Order, { id });
    return order ? this.#attachOne(toOrderRecord(order), options, em) : null;
  }

  /**
   * The customer-scoped lookup (issue #669). The `where` comes from
   * `OrderAccessService` — the one home of the own-orders /
   * `orders.view_organization` rule that `OrderService.getById` uses — so a
   * consumer serving an order-scoped resource and `GET /api/v1/orders/:id`
   * cannot disagree.
   */
  async findByIdForCustomer(
    id: string,
    customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OrderRecord> | null> {
    if (!isUuidShape(id)) return null;
    const where = await this.#access.scopedWhere(customer, { id });
    const em = this.emFactory();
    const order = await em.findOne(Order, where);
    return order ? this.#attachOne(toOrderRecord(order), options, em) : null;
  }

  /**
   * `specs/215-product-reviews/` §1 (research R-5) — the candidate orders of a verified purchase.
   *
   * Two reads. The orders: `findByIdForCustomer`'s `where` from {@link OrderAccessService}, the
   * cut-off, `orders`' own cancelled status and the two counting payment statuses, and a line of
   * the product as an `id in (select order_id from order_items where product_id = ?)` semi-join —
   * driven by the scope's `organization_id` / `placed_by_customer_account_id` index and probing
   * `order_items_order_id_index`, newest first, at most `limit`. Then that page's lines of the
   * product, by `order_id`. A variant line carries its parent product's id in `product_id`, so
   * "the product or any of its variants" is that one column.
   *
   * The rule leaves a holder's Organization to the ambient tenant filter, which is what lets a
   * roll-up login reach its subtree. Under any other ambient scope — a system scope, an admin's —
   * that filter reaches further than the customer may, so the read is pinned to the customer's own
   * Organization: never wider than the customer's own request would be.
   */
  async listPurchasesOfProductForCustomer(
    customer: Pick<OrderCustomerContext, 'customerAccountId' | 'organizationId'>,
    productId: string,
    options: { placedAtOrBefore: Date; limit: number; includeRefunded?: boolean; orderId?: string },
  ): Promise<OrderProductPurchase[]> {
    const { placedAtOrBefore, limit } = options;
    if (!Number.isInteger(limit) || limit < 1 || limit > PURCHASES_LIMIT_MAX) {
      throw new RangeError(`listPurchasesOfProductForCustomer: limit must be an integer from 1 to ${PURCHASES_LIMIT_MAX}, got ${limit}.`);
    }
    if (!(placedAtOrBefore instanceof Date) || Number.isNaN(placedAtOrBefore.getTime())) {
      throw new RangeError('listPurchasesOfProductForCustomer: placedAtOrBefore must be a valid Date.');
    }
    if (!isUuidShape(productId) || (options.orderId !== undefined && !isUuidShape(options.orderId))) return [];

    const ambient = getTenantContext();
    const ownScope = ambient?.actor.kind === 'customer' && ambient.customerAccountId === customer.customerAccountId;
    const where = await this.#access.scopedWhere(customer, {
      ...(ownScope ? {} : { organizationId: customer.organizationId }),
      placedAt: { $lte: placedAtOrBefore },
      status: { $ne: ORDER_STATUS_CANCELLED },
      paymentStatus: { $in: [...PURCHASE_PAYMENT_STATUSES, ...(options.includeRefunded ? [REFUNDED] : [])] },
      id: {
        $in: raw('(select "order_id" from "order_items" where "product_id" = ?)', [productId]),
        ...(options.orderId === undefined ? {} : { $eq: options.orderId }),
      },
    });
    const em = this.emFactory();
    const orders = await em.find(Order, where as FilterQuery<Order>, {
      fields: ['id', 'placedAt', 'paymentStatus'],
      orderBy: { placedAt: 'desc', id: 'desc' },
      limit,
    });
    if (orders.length === 0) return [];

    // Lines are `@TransitivelyScoped`: read by the ids of orders the scoped read above returned.
    const items = await em.find(
      OrderItem,
      { orderId: { $in: orders.map((order) => order.id) }, productId },
      { fields: ['id', 'orderId', 'quantity'], orderBy: { createdAt: 'asc', id: 'asc' } },
    );
    const linesByOrder = new Map<string, Array<{ orderItemId: string; quantity: number }>>();
    for (const item of items) {
      const list = linesByOrder.get(item.orderId) ?? [];
      list.push({ orderItemId: item.id, quantity: item.quantity });
      linesByOrder.set(item.orderId, list);
    }
    return orders.flatMap((order) => {
      const lines = linesByOrder.get(order.id);
      return lines ? [{ orderId: order.id, placedAt: order.placedAt, refunded: order.paymentStatus === REFUNDED, lines }] : [];
    });
  }

  /**
   * Issue #3841 — two set-based reads per thousand lines, both under the caller's tenant filter:
   * the lines, then which of their orders are in a sent status. `OrderItem` is transitively scoped
   * through its order, so a raw join of the two tables would read past the `Order` filter.
   */
  async sumSentQuantities(entries: readonly OrderSentQuantityEntry[]): Promise<OrderSentQuantities> {
    const counted = entries.filter((entry) => isUuidShape(entry.orderItemId) && Number.isInteger(entry.quantity) && entry.quantity > 0);
    const ids = [...new Set(counted.map((entry) => entry.orderItemId.toLowerCase()))];
    const byKey = new Map<string, number>();
    const byLine = new Map<string, { productId: string; variantId: string | null; warehouseId: string; quantity: number }>();
    if (ids.length === 0) return { byKey: [], byLine: [] };
    const em = this.emFactory();
    const statuses = [...sentStatusCodes()];
    const sentLines = new Map<string, { productId: string; variantId: string | null }>();
    for (let start = 0; start < ids.length; start += SENT_ITEMS_CHUNK) {
      const items = await em.find(
        OrderItem,
        { id: { $in: ids.slice(start, start + SENT_ITEMS_CHUNK) } },
        { fields: ['id', 'orderId', 'productId', 'variantId'] },
      );
      if (items.length === 0) continue;
      const sent = await em.find(
        Order,
        { id: { $in: [...new Set(items.map((item) => item.orderId))] }, status: { $in: statuses } },
        { fields: ['id'] },
      );
      const sentOrderIds = new Set(sent.map((order) => order.id));
      for (const item of items) {
        if (sentOrderIds.has(item.orderId)) sentLines.set(item.id, { productId: item.productId, variantId: item.variantId ?? null });
      }
    }
    for (const entry of counted) {
      const line = sentLines.get(entry.orderItemId.toLowerCase());
      if (!line) continue;
      if (entry.key !== null) {
        byKey.set(entry.key, (byKey.get(entry.key) ?? 0) + entry.quantity);
        continue;
      }
      const at = `${line.productId}|${line.variantId ?? ''}|${entry.warehouseId}`;
      const sum = byLine.get(at) ?? { ...line, warehouseId: entry.warehouseId, quantity: 0 };
      sum.quantity += entry.quantity;
      byLine.set(at, sum);
    }
    return { byKey: [...byKey].map(([key, quantity]) => ({ key, quantity })), byLine: [...byLine.values()] };
  }

  async findByIds(
    ids: readonly string[],
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<OrderRecord>[]> {
    if (ids.length === 0) return [];
    const em = this.emFactory();
    const orders = await em.find(Order, { id: { $in: [...ids] } });
    return [...(await this.extensionReads.attach(HOST, orders.map(toOrderRecord), options, em))];
  }

  async listAll(options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<OrderRecord>[]> {
    const em = this.emFactory();
    const orders = await em.find(Order, {}, { orderBy: { placedAt: 'desc' } });
    return [...(await this.extensionReads.attach(HOST, orders.map(toOrderRecord), options, em))];
  }

  async #attachOne(
    record: OrderRecord,
    options: EntityExtensionReadOptions | undefined,
    em: EntityManager,
  ): Promise<WithEntityExtensions<OrderRecord>> {
    const [attached] = await this.extensionReads.attach(HOST, [record], options, em);
    return attached ?? record;
  }

  async findIdsByBusinessIdLike(fragment: string, limit: number): Promise<string[]> {
    const trimmed = fragment.trim();
    if (!trimmed) return [];
    const orders = await this.emFactory().find(
      Order,
      { businessId: { $ilike: `%${escapeLikePattern(trimmed)}%` } },
      { fields: ['id'], orderBy: { placedAt: 'desc' }, limit },
    );
    return orders.map((order) => order.id);
  }

  async findIdsByBusinessId(businessId: string): Promise<string[]> {
    const trimmed = businessId.trim();
    if (!trimmed) return [];
    const orders = await this.emFactory().find(
      Order,
      { businessId: { $ilike: escapeLikePattern(trimmed) } },
      { fields: ['id'], orderBy: { placedAt: 'desc' } },
    );
    return orders.map((order) => order.id);
  }

  async salesChannelIdsForCustomer(customerAccountId: string): Promise<string[]> {
    const orders = await this.emFactory().find(
      Order,
      { placedByCustomerAccountId: customerAccountId },
      { fields: ['salesChannelId'], orderBy: { placedAt: 'desc' } },
    );
    // Distinct, newest first: the first row a channel appears in is that
    // customer's latest order on it, so first-appearance order *is* the
    // ordering the contract promises. `customers` used to take the raw rows
    // and dedupe them itself, which left the order undefined.
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const order of orders) {
      if (seen.has(order.salesChannelId)) continue;
      seen.add(order.salesChannelId);
      ids.push(order.salesChannelId);
    }
    return ids;
  }

  /**
   * `order_statuses` is global configuration, so this is one unique-index
   * lookup by code (`specs/149-pwa-order-status-push/`).
   */
  async findStatusDefinition(code: string): Promise<OrderStatusDefinitionRecord | null> {
    const status = await this.emFactory().findOne(OrderStatus, { code });
    if (!status) return null;
    return { code: status.code, name: { ...status.name }, defaultName: status.defaultName };
  }

  async listItems(orderId: string): Promise<OrderItemRecord[]> {
    // Issue #3258 — the order page's order: an issued document numbers its lines from it.
    const { lines } = await loadArrangedOrderLines(this.emFactory(), orderId);
    return lines.map(toOrderItemRecord);
  }

  async listItemsForOrders(orderIds: readonly string[]): Promise<OrderItemRecord[]> {
    if (orderIds.length === 0) return [];
    return (await loadArrangedLinesForOrders(this.emFactory(), orderIds)).map(toOrderItemRecord);
  }
}

export function toOrderRecord(order: Order): OrderRecord {
  return {
    id: order.id,
    businessId: order.businessId,
    organizationId: order.organizationId,
    payerOrganizationId: order.payerOrganizationId ?? null,
    placedByCustomerAccountId: order.placedByCustomerAccountId,
    placedOnBehalfByAdminUserId: order.placedOnBehalfByAdminUserId ?? null,
    salesChannelId: order.salesChannelId,
    language: order.language ?? null,
    status: order.status,
    paymentStatus: order.paymentStatus,
    deliveryAddress: order.deliveryAddress,
    billingAddress: order.billingAddress,
    deliveryPointSnapshot: order.deliveryPointSnapshot ?? null,
    shippingAdapterData: order.shippingAdapterData ?? null,
    deliveryMethodId: order.deliveryMethodId,
    deliveryMethodSnapshot: order.deliveryMethodSnapshot,
    paymentMethodId: order.paymentMethodId,
    paymentMethodSnapshot: order.paymentMethodSnapshot,
    sourceQuoteRequestId: order.sourceQuoteRequestId ?? null,
    subtotal: order.subtotal,
    taxTotal: order.taxTotal,
    discountTotal: order.discountTotal,
    deliveryTotal: order.deliveryTotal,
    chargeLines: order.chargeLines ?? null,
    vatMethod: order.vatMethod ?? null,
    total: order.total,
    currency: order.currency,
    promotionCode: order.promotionCode ?? null,
    customerNote: order.customerNote ?? null,
    placedAt: order.placedAt,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    customFieldValues: order.customFieldValues ?? {},
    // `specs/186-aggregate-ports/` (R-8) — the payer as the order stores it
    // (`specs/182-related-payers/`), in the admin detail's shape.
    payer:
      order.payerOrganizationId && order.payerSnapshot
        ? {
            organizationId: order.payerOrganizationId,
            name: order.payerSnapshot.name,
            taxId: order.payerSnapshot.taxId,
            terms: order.payerTerms ?? 'buyer',
          }
        : null,
  };
}

export function toOrderItemRecord(item: OrderItem): OrderItemRecord {
  return {
    id: item.id,
    orderId: item.orderId,
    productId: item.productId,
    productSnapshot: item.productSnapshot,
    productNames: item.productNames ?? null,
    variantId: item.variantId ?? null,
    variantSnapshot: item.variantSnapshot ?? null,
    packagingUnitSnapshot: item.packagingUnitSnapshot ?? null,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    taxRate: item.taxRate,
    lineTotal: item.lineTotal,
    discountAmount: item.discountAmount,
    discountNet: item.discountNet,
    createdAt: item.createdAt,
  };
}
