import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  findLineVariantProblems,
  lineVariantRefusal,
  type CatalogProductReadPort,
  type CloneOrderToQuoteResponse,
  type CreateQuoteRequest,
  type OrganizationPermissionPort,
  type RfqCustomerPort,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { Order } from '../entities/order.entity.js';
import type { OrderItem } from '../entities/order-item.entity.js';
import { OrderAccessService, type OrderScopeContext } from './order-access-service.js';
import { loadArrangedOrderLines } from './order-line-order.js';
import { assertOrderLinesFor, orderLineRefs, type OrderLineCheck, type OrderLineVisibility } from './admin-product-visibility.js';

/**
 * Feature 155 (FR-012, FR-030; `contracts/quote-requests-api.md` §3) — who is
 * cloning. `actor: 'operator'` is set only by the admin route, as a literal
 * (threat F10): never read from a request body or query. The request is then
 * created with the minimums flagged on the admin read rather than refused.
 * Absent = the buyer, whose clone is refused below a minimum (US4 #5a).
 */
export interface CloneOptions {
  actor?: 'operator';
  /**
   * Spec 202 (FR-039, review 3a) — whom the order's lines are checked against a visibility
   * category for, before the request is created: the administrator the admin route names, or
   * `{ kind: 'buyer' }` for the buyer's clone. Required; `actor` decides the minimums only, and
   * `actor: 'operator'` with the buyer's line check is refused.
   */
  lineCheck: OrderLineCheck;
  /**
   * Feature 163 — the buyer's request: the language a refusal names a product in,
   * its language tag and its channel, which the lines are judged at
   * (`CreateForCustomerOptions`). Never set for the operator.
   */
  language?: string;
  languageTag?: string;
  salesChannelId?: string;
}

/**
 * OrderCloneToQuoteService — feature 038 (US7).
 *
 * Builds a new Quote Request from an existing order's line items by delegating
 * to the Quote Requests module (RfqService.createForCustomer). Honors module
 * isolation: orders only maps line items and calls the port.
 */
export class OrderCloneToQuoteService {
  readonly #access: OrderAccessService;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly getRfqService: () => RfqCustomerPort | null,
    organizationPermissions: OrganizationPermissionPort,
    private readonly catalogProductRead: Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>,
    /** Spec 202 (T082, FR-039) — the operator's line check; absent, an operator's clone is refused. */
    private readonly productVisibility?: OrderLineVisibility,
  ) {
    this.#access = new OrderAccessService(organizationPermissions);
  }

  /**
   * `ctx` is whoever the request is created for: the buyer on the storefront
   * route, the order's placer on the operator route.
   *
   * Issue #3558 — a line whose variant is missing or was deleted is copied for the operator, who sets
   * it on the quote. For the buyer it is left out and named in `unavailableItems`, as on a reorder;
   * an order with nothing else is refused.
   */
  async clone(
    orderId: string,
    ctx: OrderScopeContext,
    options: CloneOptions,
  ): Promise<CloneOrderToQuoteResponse> {
    const rfq = this.getRfqService();
    if (!rfq) {
      // Issue #86 — the platform's refusal for a module that is off, naming it,
      // rather than `VALIDATION_FAILED` under a 503.
      throw new ModuleDisabledError('quote_requests');
    }
    const em = this.emFactory();
    // Issue #665 — the order is resolved through the rule the read applies
    // (`OrderAccessService`): a member reaches only the orders they placed, a
    // holder of `orders.view_organization` (the *Administrator* implicitly)
    // every order of the Organization (`specs/170-organization-roles/`
    // FR-049). Anything else is answered as an order that does not exist, as
    // `GET /orders/:id` answers it. The operator route passes the order's placer, who is always
    // in scope, so its behaviour is unchanged.
    if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    const order = await em.findOne(Order, await this.#access.scopedWhere(ctx, { id: orderId }));
    if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');

    // Feature 159 — the lines in the order's display order.
    const items = (await loadArrangedOrderLines(em, orderId)).lines;
    if (items.length === 0) {
      throw new HttpError(
        409,
        ERROR_CODES.ORDER_CLONE_NO_LINES,
        'Order has no line items to clone.',
        { orderId },
      );
    }

    // Spec 202 (FR-039, C1; research R-23 decision 3) — refused for a line outside the operator's
    // visibility category, `items.<i>` by this display order, before the request is created. This
    // path does not reach `quote_request.create_on_behalf`, which checks its own lines.
    if (options.actor === 'operator' && options.lineCheck.kind === 'buyer') {
      throw new Error("orders: an operator's clone to a quote request named the buyer's line check instead of its administrator, so its lines cannot be checked.");
    }
    await assertOrderLinesFor(this.productVisibility, options.lineCheck, orderLineRefs(items));

    const unavailableItems = options.actor === 'operator' ? [] : await this.#withoutVariant(items);
    const input: CreateQuoteRequest = {
      items: items.filter((item) => !unavailableItems.some((left) => left.itemId === item.id)).map((it) => ({
        productId: it.productId,
        ...(it.variantId ? { variantId: it.variantId } : {}),
        quantity: it.quantity,
      })),
    };

    const created = await rfq.createForCustomer(
      {
        customerAccountId: ctx.customerAccountId,
        organizationId: ctx.organizationId,
      },
      input,
      options.actor === 'operator'
        ? // Spec 202 FR-091 (T093c) — the operator's clone accepts a product the website rule
          // alone leaves out of the channel; explicit, never read from `minimums`.
          { minimums: 'warn', admitRuleExcluded: true, variantsLater: true }
        : {
            ...(options.language ? { language: options.language } : {}),
            ...(options.languageTag ? { languageTag: options.languageTag } : {}),
            ...(options.salesChannelId ? { salesChannelId: options.salesChannelId } : {}),
          },
    );
    return {
      quoteRequestId: created.id,
      unavailableItems: unavailableItems.map(({ productId, variantId, reason }) => ({ productId, variantId, reason })),
    };
  }

  /** The lines the buyer has to choose a variant for; refuses when the order has no other. */
  async #withoutVariant(items: readonly OrderItem[]) {
    const products = await this.catalogProductRead.findByIds([...new Set(items.map((item) => item.productId))], { liveOnly: true });
    const productById = new Map(products.map((product) => [product.id, product]));
    const judged = items.flatMap((item) => {
      const product = productById.get(item.productId);
      return product ? [{ item, product, variantId: item.variantId }] : [];
    });
    const problems = await findLineVariantProblems(this.catalogProductRead, judged);
    if (problems.length === items.length) {
      const refusal = lineVariantRefusal(problems)!;
      throw new HttpError(refusal.status, refusal.code, refusal.message, refusal.details);
    }
    return problems.map(({ index, productId, code }) => {
      const { item } = judged[index]!;
      return {
        itemId: item.id,
        productId,
        variantId: item.variantId ?? null,
        reason: code === 'PRODUCT_VARIANT_REQUIRED' ? ('variant_required' as const) : ('variant_unavailable' as const),
      };
    });
  }
}
