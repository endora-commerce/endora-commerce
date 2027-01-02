import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  ERROR_CODES,
  isProductVisibleTo,
  scopeLanguageOf,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type CustomerAccountReadPort,
  type EmailMailerPort,
  type ProductAudience,
  isUuidShape,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { VisibilityPredicate } from '@endora-commerce/contracts';
import { NO_PRODUCT_PREDICATE, productClause } from './admin-product-visibility.js';
import { currentSalesChannel } from '@endora-commerce/platform/kernel';
import { AvailabilityNotification } from '../entities/availability-notification.entity.js';
import { StockLevel } from '../entities/stock-level.entity.js';
import type { InventoryTemplateEmailPort } from './low-stock-alert-service.js';
import { restockDisposition } from './restock-product-state.js';
import { backInStockNames } from './back-in-stock-names.js';
import { sendBackInStockEmail } from './back-in-stock-email.js';
import { orderableStock, productStockMode, type OrderWarehouses } from './stock-scope.js';

/** The (channel, scope language) a subscription is asked and stamped in (issue #696). */
interface SubscriptionScope {
  channelId: string;
  languageCode: string;
}

export interface SubscribeInput {
  productId: string;
  variantId?: string | null;
  email: string;
  customerAccountId?: string | null;
  /**
   * Who is asking (issue #227). Defaulted to the anonymous audience so a
   * composition that has not been taught to resolve its caller refuses a
   * restricted product rather than queueing a subscription for it — the
   * fail-closed end, and the same default `ComparisonService.addProduct` takes
   * for the same reason. Both storefront routes pass the real one.
   */
  audience?: ProductAudience;
  /**
   * Feature 163 — the request's language tag, resolved against the request
   * channel's languages to the scope language L the availability question is
   * asked in. Absent: the channel's default language. The storefront routes pass
   * the channel language the whole `Accept-Language` asks for
   * (`requestScopeLanguage`, issue #1011), which resolves to itself here.
   */
  languageTag?: string | undefined;
}

export interface AdminListFilter {
  /** One id, or the rows of any of several. */
  productId?: string | string[];
  /** One status, or any of several. One no row has finds nothing. */
  status?: string | string[];
  page?: number;
  pageSize?: number;
  /** Spec 202 (T052, FR-083) — the caller's product predicate over `"n"."product_id"`. */
  visible?: VisibilityPredicate;
}

export interface AdminListRow {
  id: string;
  productId: string;
  productName: string;
  productSku: string;
  customerAccountId: string | null;
  email: string;
  status: 'queued' | 'notified' | 'cancelled';
  queuedAt: string;
  notifiedAt: string | null;
}

/**
 * The owner identity an `availability_notifications` row can be written from —
 * feature 087 Group B, D-187.
 *
 * The customer arm carries the organisation because
 * `availability_notifications_organization_attribution_chk` requires it, and it
 * is a type of its own rather than a second optional field on
 * {@link SubscribeInput} because the caller's identity genuinely does not
 * include it: both storefront routes read the account off the session, and the
 * organisation is a fact about that account which this service resolves through
 * `customer_accounts`' read port.
 *
 * Keeping the two apart is what makes "an owned subscription with no
 * organisation" an unrepresentable argument to {@link ownerColumns} rather than
 * a line somebody has to remember. `SubscribeInput.customerAccountId` is
 * optional and nullable and comes from a `catch` in the storefront route, so
 * the shape a forgotten stamp needs is exactly the shape the caller hands in;
 * this type is where it stops.
 */
type ResolvedNotificationOwner =
  | { kind: 'customer'; customerAccountId: string; organizationId: string }
  | { kind: 'anonymous' };

/**
 * The two attribution columns, written together from one resolved owner.
 *
 * This module has a single write — there is no association path that adopts an
 * anonymous subscription into an account later, which is what makes one
 * function enough here where `pwa` needs both directions of an upsert to go
 * through it.
 */
function ownerColumns(owner: ResolvedNotificationOwner): {
  customerAccountId: string | null;
  organizationId: string | null;
} {
  return owner.kind === 'customer'
    ? { customerAccountId: owner.customerAccountId, organizationId: owner.organizationId }
    : {
        customerAccountId: null,
        // FR-011 — an anonymous subscription belongs to no organisation, and
        // the constraint says nothing about it. `an_recipient_check` is what
        // keeps such a row addressable: its `email` is the recipient. Who it
        // *should* belong to is R-6's open question and is not answered here.
        organizationId: null,
      };
}

/**
 * AvailabilityNotificationService — feature 010 / US6 surface.
 *
 * The original foundation 001 service had a single `subscribe(customerId,
 * productId, variantId?)` entry point. Feature 010 extends it for the
 * three customer paths spelled out in spec.md US6:
 *
 *   - storefront customer signed-in → email pre-filled from the account
 *   - storefront anonymous → caller supplies the email
 *   - admin browses + cancels any queued row
 *
 * The restock fan-out lives on `AvailabilityWorker.tellWhoCanOrder`.
 */
export class AvailabilityNotificationService {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** `catalogProductReadPort`, owned by `catalog` (feature 075, Phase C). */
    private readonly catalogProducts: CatalogProductReadPort,
    /**
     * `customerAccountReadPort`, owned by `customer_accounts` (feature 075).
     *
     * Feature 087 / D-187 gives it a second reader: the organisation an owned
     * subscription carries. It was already **required** here before that
     * ruling and stays so — this module has exactly one construction site
     * (`plugin.ts`) and it holds the gated port, so a composition that cannot
     * answer "which organisation owns this account" cannot build the service
     * at all. Nothing had to be argued for; it is recorded because `pwa` had
     * to widen its constructor for the same read and the two modules now sit
     * in the same state.
     *
     * Resolved through `lazyPort`, so a switched-off `customer_accounts`
     * refuses at the call with the 503 `MODULE_DISABLED` envelope rather than
     * at composition time.
     */
    private readonly customerAccounts: CustomerAccountReadPort,
    /**
     * `catalogProductAvailabilityPort`, owned by `catalog` (feature 163) —
     * through which {@link subscribe} asks whether the product is available at
     * the request's (channel, language) to the caller now. Membership of the
     * request channel (Constitution XII) is part of that answer.
     *
     * Required rather than optional, and placed before the two optional
     * transports so a construction site cannot leave it off by accident: an
     * optional gate is a composition that silently answers without one.
     * `catalog` is a declared dependency of this module already.
     */
    private readonly catalogAvailability: CatalogProductAvailabilityPort,
    /** The warehouses the product page counts, for a channel and an organization. */
    private readonly orderWarehouses: OrderWarehouses,
    private readonly mailer?: EmailMailerPort,
    private readonly templateEmail?: InventoryTemplateEmailPort,
  ) {}

  /**
   * The organisation that owns a subscription belonging to this account —
   * feature 087 Group B, D-187.
   *
   * Total, and refuses rather than returning `null`:
   * `customer_accounts.organization_id` is `NOT NULL` (D-178), so an account
   * that resolves always has one, and an account that does not resolve is a
   * caller naming a row that is not there. Either way there is no organisation
   * to stamp, and a subscription written without one is a buyer hidden from
   * the representative who serves them — which is the whole defect this column
   * exists to close. So the write stops here, where the message can name the
   * account, instead of at the constraint.
   */
  async #organizationOf(customerAccountId: string): Promise<string> {
    const account = await this.customerAccounts.findById(customerAccountId);
    if (!account) {
      throw new Error(
        `AvailabilityNotificationService: customer account ${customerAccountId} does not resolve, ` +
          'so the availability notification it would own has no organisation to carry.',
      );
    }
    return account.organizationId;
  }

  /** The caller's owner input, with the organisation a customer owner implies. */
  async #resolveOwner(
    customerAccountId: string | null | undefined,
  ): Promise<ResolvedNotificationOwner> {
    if (customerAccountId === null || customerAccountId === undefined) return { kind: 'anonymous' };
    return {
      kind: 'customer',
      customerAccountId,
      organizationId: await this.#organizationOf(customerAccountId),
    };
  }

  /**
   * May this caller acquire this product at all — the question every product
   * acquisition seam owes (issue #227, issue #259, feature 163).
   *
   * Inside a request it is `catalog`'s availability answer at the request's
   * (channel, language) for this audience now: status, publication window,
   * channel-effective audience and membership of the request channel, read off
   * the request scope and never re-resolved here. Outside a request (a worker, a
   * CLI, a fixture calling the service directly) there is no channel to ask
   * about, and the global audience rule is the whole of it, as before.
   *
   * The caller gets **one** answer for "no", and the reason is the whole point:
   * the states this can refuse — the row is not there, the operator restricted
   * it, another channel sells it, it is switched off or outside its window —
   * must be one response, or an unauthenticated caller can sort product ids by
   * reading which refusal came back. The later gates (`PRODUCT_UNMANAGED_STOCK`,
   * `PRODUCT_IN_STOCK`) do discriminate, deliberately and harmlessly: they are
   * reached only for a product this caller may already see in the catalogue,
   * whose existence and stock band that catalogue answers anyway.
   */
  async #mayAcquire(
    product: Pick<CatalogProductRecord, 'id' | 'visibility' | 'allowedOrganizationIds'>,
    audience: ProductAudience | undefined,
    scope: SubscriptionScope | null,
  ): Promise<boolean> {
    const who = audience ?? ANONYMOUS_PRODUCT_AUDIENCE;
    if (scope === null) return isProductVisibleTo(product, who);
    const available = await this.catalogAvailability.filterAvailable([product.id], {
      channelId: scope.channelId,
      languageCode: scope.languageCode,
      audience: who,
    });
    return available.has(product.id);
  }

  /**
   * The request's (channel, scope language), or `null` outside a request — read off the
   * resolved request channel (Constitution XII), never re-resolved. The one answer both the
   * availability gate above and the stamped subscription (issue #696) take, so the e-mail names
   * the product in exactly the scope its availability was judged in.
   */
  #requestScope(languageTag: string | undefined): SubscriptionScope | null {
    const channel = currentSalesChannel();
    if (channel === null) return null;
    return { channelId: channel.id, languageCode: scopeLanguageOf(channel, languageTag) };
  }

  /**
   * Subscribe a customer / anonymous email to a product's restock signal.
   *
   * Refuses with 404 PRODUCT_NOT_FOUND for every product this caller may not
   * acquire — see {@link #mayAcquire}; with 422 PRODUCT_IN_STOCK when
   * an order could take it now; with 409 PRODUCT_UNMANAGED_STOCK when the product
   * opted out of stock tracking; and idempotently returns the existing row,
   * unchanged, on a re-subscribe. That row may be another caller's: a route
   * answers from its input, never from the returned row.
   */
  async subscribe(input: SubscribeInput): Promise<AvailabilityNotification> {
    // command-coverage-ignore: customer back-in-stock notification opt-in — a
    // self-service subscription record, not an audited domain-state mutation.
    const em = this.emFactory();
    const product = await this.catalogProducts.findById(input.productId, { liveOnly: true });
    const scope = this.#requestScope(input.languageTag);
    // Asking to be told when a product returns is an **acquisition**: the
    // caller names a product id they chose, the platform stores a row against
    // it, and answers later with an e-mail naming it. So the two gates every
    // other acquisition seam applies are applied here, and all three states —
    // absent, restricted, sold on another channel — leave through the one
    // refusal below.
    if (!product || !(await this.#mayAcquire(product, input.audience, scope))) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }
    if (!product.manageStock) {
      throw new HttpError(
        409,
        'PRODUCT_UNMANAGED_STOCK',
        'Product does not track stock; subscribe is unnecessary.',
      );
    }

    // What an order can still take in the warehouses the product page counts for this caller, so
    // every product whose page offers the message accepts a request (issue #377). Outside a
    // request there is no channel, and every warehouse counts. A variant with its own stock is
    // asked about alone: another variant in stock does not make this one available (issue #3558).
    const ownVariantId =
      input.variantId && (await productStockMode(em, input.productId)) === 'per_variant' ? input.variantId : null;
    const warehouses = scope ? await this.orderWarehouses(scope.channelId, input.audience?.organizationId ?? null) : undefined;
    const orderable = await orderableStock(em, input.productId, warehouses?.map(({ warehouseId }) => warehouseId));
    if ((ownVariantId ? (orderable.ofVariant.get(ownVariantId) ?? 0) : orderable.total) > 0) {
      throw new HttpError(
        422,
        ERROR_CODES.PRODUCT_IN_STOCK,
        'Product is currently in stock — no notification needed.',
      );
    }

    const existing = await em.findOne(AvailabilityNotification, {
      productId: input.productId,
      variantId: input.variantId ?? null,
      email: input.email,
      notifiedAt: null,
      status: 'queued',
    });
    if (existing) return existing;

    // D-187 — resolved **before** the first managed entity is touched. `em.create`
    // registers the row with the unit of work, so a refusal raised after it
    // would leave an owned, unattributed subscription there for whatever
    // flushes this request next.
    const owner = await this.#resolveOwner(input.customerAccountId);

    const subscription = em.create(AvailabilityNotification, {
      productId: input.productId,
      ...(input.variantId !== undefined && input.variantId !== null
        ? { variantId: input.variantId }
        : {}),
      // D-187 — the only place a subscription is inserted, and the organisation
      // goes in with the account. `ownerColumns` takes a *resolved* owner, so
      // the customer branch has no shape in which the organisation could be
      // omitted; the anonymous branch has none to carry (FR-011).
      ...ownerColumns(owner),
      email: input.email,
      status: 'queued',
      // Issue #696 — the scope the buyer subscribed in, so the back-in-stock e-mail names the
      // product as they saw it. Outside a request there is none, and the e-mail says the Global
      // name.
      salesChannelId: scope?.channelId ?? null,
      languageCode: scope?.languageCode ?? null,
    });
    await em.persist(subscription).flush();
    return subscription;
  }

  async cancel(id: string): Promise<void> {
    // command-coverage-ignore: customer notification opt-out — flips a
    // self-service subscription to cancelled, not an audited domain mutation.
    const em = this.emFactory();
    if (!isUuidShape(id)) {
      throw new HttpError(
        404,
        'AVAILABILITY_NOTIFICATION_NOT_FOUND',
        'Subscription not found.',
      );
    }
    const row = await em.findOne(AvailabilityNotification, { id });
    if (!row) {
      throw new HttpError(
        404,
        'AVAILABILITY_NOTIFICATION_NOT_FOUND',
        'Subscription not found.',
      );
    }
    row.status = 'cancelled';
    await em.flush();
  }

  async listForAdmin(filter: AdminListFilter = {}): Promise<{
    items: AdminListRow[];
    page: number;
    pageSize: number;
    total: number;
  }> {
    const em = this.emFactory();
    const page = Math.max(0, filter.page ?? 0);
    const pageSize = Math.min(Math.max(1, filter.pageSize ?? 50), 200);
    const where: Record<string, unknown> = {};
    if (filter.productId) where['productId'] = filter.productId;
    if (filter.status) where['status'] = filter.status;

    // Spec 202 (T052, FR-083) — the caller's product predicate over `"n"."product_id"`: the
    // queue, its total and its pages are of the products it lets through.
    const visible = productClause(filter.visible ?? NO_PRODUCT_PREDICATE);
    if (visible === false) return { items: [], page, pageSize, total: 0 };
    const narrowed = async (clause: { sql: string; params: unknown[] }) => {
      const qb = em
        .createQueryBuilder(AvailabilityNotification, 'n')
        .where(where)
        .andWhere(clause.sql, clause.params)
        .orderBy({ requestedAt: 'desc', id: 'desc' })
        .offset(page * pageSize)
        .limit(pageSize);
      // A QueryBuilder does not take the entity filters by itself: the same tenant
      // predicate `findAndCount` gets, applied here.
      await qb.applyFilters();
      return qb.getResultAndCount();
    };
    const [rows, total] = visible
      ? await narrowed(visible)
      : await em.findAndCount(AvailabilityNotification, where, {
          orderBy: { requestedAt: 'desc', id: 'desc' },
          offset: page * pageSize,
          limit: pageSize,
        });
    if (rows.length === 0) return { items: [], page, pageSize, total };

    const productIds = Array.from(new Set(rows.map((r) => r.productId)));
    const products = await this.catalogProducts.findByIds(productIds);
    const productById = new Map(products.map((p) => [p.id, p]));

    const customerIds = Array.from(
      new Set(rows.map((r) => r.customerAccountId).filter((id): id is string => typeof id === 'string')),
    );
    const customers = customerIds.length
      ? await this.customerAccounts.findByIds(customerIds)
      : [];
    const customerById = new Map(customers.map((c) => [c.id, c]));

    return {
      items: rows.map((r) => {
        const p = productById.get(r.productId);
        const productName = p
          ? p.name || p.sku /* the operator list: Global (FR-031) */
          : '—';
        const email =
          r.email ??
          (r.customerAccountId ? customerById.get(r.customerAccountId)?.email ?? '' : '');
        return {
          id: r.id,
          productId: r.productId,
          productName: String(productName),
          productSku: p?.sku ?? '',
          customerAccountId: r.customerAccountId ?? null,
          email,
          status: r.status,
          queuedAt: r.requestedAt.toISOString(),
          notifiedAt: r.notifiedAt ? r.notifiedAt.toISOString() : null,
        };
      }),
      page,
      pageSize,
      total,
    };
  }

  /**
   * Restock fan-out — invoked by AvailabilityWorker when cumulative on-hand
   * crosses from 0 to > 0 for a (product, variant) pair. Emits one mail
   * per queued row and flips status → 'notified'.
   */
  async processRestockedFanOut(input: {
    productId: string;
    variantId?: string | null;
  }): Promise<{ notified: number }> {
    // command-coverage-ignore: background notification delivery — flips queued
    // subscriptions to 'notified' after send, delivery bookkeeping (not domain).
    if (!this.mailer && !this.templateEmail) return { notified: 0 };
    const em = this.emFactory();
    const where: Record<string, unknown> = {
      productId: input.productId,
      status: 'queued',
      notifiedAt: null,
    };
    if (input.variantId === undefined || input.variantId === null) {
      where['variantId'] = null;
    } else {
      where['variantId'] = input.variantId;
    }
    const rows = await em.find(AvailabilityNotification, where);
    if (rows.length === 0) return { notified: 0 };

    // The wider read (no `liveOnly`), so a deleted product resolves and is told apart from an
    // archived or switched-off one.
    const product = await this.catalogProducts.findById(input.productId);
    const now = new Date();
    // Issue #468 — asked once, before any subscriber is mailed.
    const disposition = restockDisposition(product, now);
    if (disposition === 'hold') return { notified: 0 };
    if (disposition === 'cancel') {
      // The same treatment as a subscriber with no e-mail address below.
      for (const row of rows) {
        row.status = 'cancelled';
        row.notifiedAt = now;
      }
      await em.flush();
      return { notified: 0 };
    }
    // Issue #696 — each subscriber is told the product's effective name at the scope they
    // subscribed in; a subscription with none (written before #696) keeps the Global name.
    const productNames = product
      ? await backInStockNames(rows, product, this.catalogAvailability)
      : new Map<string, string>();
    const customerIds = Array.from(
      new Set(rows.map((r) => r.customerAccountId).filter((id): id is string => typeof id === 'string')),
    );
    const customers = customerIds.length
      ? await this.customerAccounts.findByIds(customerIds)
      : [];
    const emailById = new Map(customers.map((c) => [c.id, c.email]));

    let notified = 0;
    for (const row of rows) {
      const to = row.email ?? (row.customerAccountId ? emailById.get(row.customerAccountId) : null);
      if (!to) {
        row.status = 'cancelled';
        row.notifiedAt = now;
        continue;
      }
      // Issue #1256 — the template, in the subscription's channel and language.
      await sendBackInStockEmail(
        { templateEmail: this.templateEmail, mailer: this.mailer },
        {
          notificationId: row.id,
          to,
          productName: productNames.get(row.id) ?? 'product',
          salesChannelId: row.salesChannelId ?? null,
          languageCode: row.languageCode ?? null,
          meta: {
            productId: input.productId,
            variantId: input.variantId ?? null,
            notificationId: row.id,
          },
        },
      );
      row.status = 'notified';
      row.notifiedAt = now;
      notified += 1;
    }
    await em.flush();
    return { notified };
  }

  /** Stand-in helper used to keep the unused entity import alive. */
  static getStockLevelEntity(): typeof StockLevel {
    return StockLevel;
  }
}
