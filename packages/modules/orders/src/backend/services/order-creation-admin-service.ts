import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type AddressServicePort,
  type CartWritePort,
  type CatalogProductReadPort,
  type CustomerAccountReadPort,
  type CustomFieldValuePort,
  type OriginReference,
  isCustomFieldValidationFailure,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Order } from '../entities/order.entity.js';
import { OrderComment } from '../entities/order-comment.entity.js';
import type { OrderService } from './order-service.js';
import type { EmailMailerPort, TransactionalEmailSender } from '@endora-commerce/contracts';
import { buildAdminCreatedOrderEmail } from '../email-templates/admin-created-order.js';
import {
  orderEmailNotSent,
  sendOrderTransactionalEmail,
} from './transactional-email-helper.js';
import { orderEmailLanguage } from './order-email-language.js';
import { rethrowIfModuleDisabled, type PlatformLogger } from '@endora-commerce/platform/kernel';
import {
  assertChannelAllowedForOrganization,
  type OrganizationChannelsRead,
} from './organization-channel-gate.js';
import { assertWithinAdminOrderItemBound } from './request-minimums.js';
import { planAdminLineGrouping } from '../domain/quote-line-groups.js';
import { assertOrderLinesInCategory, orderLineRefs, type OrderLineVisibility } from './admin-product-visibility.js';

/** A new address typed on the create form (vs. an existing org address id). */
export interface AdminCreateOrderInlineAddress {
  recipientName: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  phone?: string | undefined;
  saveToAddressBook: boolean;
}

export interface AdminCreateOrderInput {
  customerAccountId: string;
  salesChannelId: string;
  /**
   * In display order: each group's lines, then the ungrouped ones. `groupKey`
   * names one of `groups` (feature 159; the route's schema has checked it).
   */
  items: Array<{
    productId: string;
    variantId?: string | undefined;
    quantity: number;
    groupKey?: string | null | undefined;
  }>;
  /** Feature 159 — the new order's groups, in display order; a group no line names is not created. */
  groups?: Array<{ key: string; name: string }> | undefined;
  deliveryMethodId: string;
  paymentMethodId: string;
  /** Per side, supply EITHER an existing org address id OR an inline address. */
  deliveryAddressId?: string | undefined;
  billingAddressId?: string | undefined;
  deliveryAddress?: AdminCreateOrderInlineAddress | undefined;
  billingAddress?: AdminCreateOrderInlineAddress | undefined;
  customerNote?: string | undefined;
  comment?: { body: string; isCustomerVisible: boolean; notifyCustomer: boolean } | undefined;
  /** Where the order is created from — opaque here; handed on to `order.created.v1`. */
  origin?: OriginReference | undefined;
  /**
   * Feature 175 (FR-017) — the order's custom-field values, validated with the
   * administrator's rules before anything is written and stored by the
   * placement on the new order.
   */
  customFieldValues?: Record<string, unknown> | undefined;
}

/**
 * OrderCreationAdminService — feature 038 (US3).
 *
 * A sales rep / admin builds an order for a customer (own item selection,
 * customer, payment + delivery method, billing + delivery address). We seed the
 * customer's working basket from the chosen items, then run the existing on-behalf
 * `placeOrder` (real pricing, stock reservation, min-value gate, payment
 * next-action), and notify the customer that an order awaits their payment.
 */
export class OrderCreationAdminService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly cartService: CartWritePort,
    private readonly orderService: OrderService,
    private readonly addressService: AddressServicePort,
    private readonly customerAccountRead: CustomerAccountReadPort,
    /**
     * Issue #515 — the customer's Organization's channels, which the order's
     * channel must be one of. Required, though it may be `undefined` where the
     * module is composed without the port: `create` then fails closed.
     */
    private readonly salesChannelMembership: OrganizationChannelsRead | undefined,
    /** Issue #829 — reads the lines' products, to refuse an archived one before anything is written. */
    private readonly catalogProductRead: Pick<CatalogProductReadPort, 'findByIds'>,
    private readonly mailer?: EmailMailerPort,
    private readonly getTransactionalEmailSender?: () => TransactionalEmailSender | undefined,
    /**
     * Feature 175 (FR-015, FR-017) — `custom_fields`' value port. Without it the
     * order is created with no values, as before.
     */
    private readonly customFieldValues?: Pick<CustomFieldValuePort, 'validateAndMerge'>,
    /**
     * Spec 202 (T081, FR-037) — `product_visibility_rules`' line check, behind its presence probe.
     * Absent here, an administrator's lines are refused rather than placed unchecked.
     */
    private readonly productVisibility?: OrderLineVisibility,
    /**
     * Issue #1949 — where a failed inline-address cleanup is reported. Without
     * it the failure is still tolerated, and not reported.
     */
    private readonly log?: PlatformLogger,
    /** The order's page in the shop it was placed in. Absent, the e-mail has no link to it (issue #3838). */
    private readonly orderPageUrl?: (orderId: string, channelId: string | null, language: string) => Promise<string | null>,
  ) {}

  /** The order's page, in the language of the e-mail; `''` when it cannot be read — the order stands. */
  async #orderAddress(em: EntityManager, order: Order, buyerLanguage: string | null | undefined): Promise<string> {
    try {
      const language = await orderEmailLanguage(em, order, buyerLanguage);
      return (await this.orderPageUrl?.(order.id, order.salesChannelId, language)) ?? '';
    } catch (error) {
      this.log?.warn({ err: error, orderId: order.id }, 'the address of the order page could not be read');
      return '';
    }
  }

  /**
   * The new order's bag: the values sent, validated as a merge onto an empty
   * record — so a `required` definition with no value is refused here, at
   * creation, even when the request sends none (FR-015). The refusal is the
   * 422 every admin custom-field write answers.
   */
  async #validatedCustomFieldValues(values: Record<string, unknown> | undefined): Promise<Record<string, unknown>> {
    if (!this.customFieldValues) return {};
    try {
      return await this.customFieldValues.validateAndMerge('order', {}, values ?? {});
    } catch (err) {
      // Structural, as on the values patch; anything else is re-thrown.
      if (isCustomFieldValidationFailure(err)) {
        throw new HttpError(
          422,
          ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
          'One or more custom fields are invalid.',
          err.errors.map((e) => ({ path: e.field, issue: e.message })),
        );
      }
      throw err;
    }
  }

  /**
   * `options.language` names a product refused for its minimum (the request's
   * `Accept-Language`); absent, the product record's own fallback chain.
   */
  async create(
    /**
     * The administrator creating it — required (spec 202, security review 3a): the lines are
     * checked against their visibility category, and no id is never read as the system scope.
     */
    adminUserId: string,
    input: AdminCreateOrderInput,
    options: { language?: string | undefined } = {},
  ): Promise<Order> {
    // Feature 155 (FR-038) — first, before anything is read or written.
    assertWithinAdminOrderItemBound(input.items.length);
    // Feature 159 (FR-061) — the request's grouping, every line kept.
    const lineGrouping =
      input.groups === undefined ? undefined : planAdminLineGrouping(input.groups, input.items);
    // command-coverage-ignore: the order write is delegated to
    // OrderService.placeOrder (audited there); the only local mutation here is
    // the optional append-only OrderComment, not audited domain-state.
    const em = this.emFactory();
    const customer = await this.customerAccountRead.findById(input.customerAccountId);
    if (!customer) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
    if (!customer.organizationId) {
      throw new HttpError(
        422,
        ERROR_CODES.VALIDATION_FAILED,
        'Customer has no organization; cannot create an order on their behalf.',
      );
    }
    const organizationId = customer.organizationId;
    const customerCtx = { customerAccountId: input.customerAccountId, organizationId };

    // The operator names the order's channel, and it has to be one of the
    // customer's Organization's active assigned channels (issue #515) — the
    // channels its members may shop on, and the rule the on-behalf quote
    // request follows. An unassigned, inactive or nonexistent channel is
    // refused alike with `422 ORDER_SALES_CHANNEL_NOT_ALLOWED`, never replaced
    // by another: placement falls back to the system default for a channel it
    // cannot find, which is right for a storefront request that named none and
    // wrong here. Refused before anything is written — the working basket and
    // the inline addresses included.
    await assertChannelAllowedForOrganization(
      this.salesChannelMembership,
      organizationId,
      input.salesChannelId,
    );

    // The customer's Organization allow-lists bind the operator too. Asked
    // here as well as inside `placeOrder`, because this method writes a working
    // basket and inline addresses before it places: nothing is written yet.
    await this.orderService.assertMethodsAllowedForOrganization({
      organizationId,
      deliveryMethodId: input.deliveryMethodId,
      paymentMethodId: input.paymentMethodId,
    });

    // Before anything is written. `placeOrder`'s own channel gate would refuse
    // only after the working basket and the inline addresses exist.
    await this.orderService.assertMethodsOfferedInChannel({
      salesChannelId: input.salesChannelId,
      deliveryMethodId: input.deliveryMethodId,
      paymentMethodId: input.paymentMethodId,
    });

    // Spec 202 (FR-037, FR-088, research R-23 decision 3) — a line outside the administrator's
    // visibility category is refused with its `items.<i>`, before the custom fields, the inline
    // addresses and the working basket are written — and before the archived check below, whose
    // 409 names its products, so an archived product the administrator may not see answers as a
    // hidden one does (the preview asks in the same place).
    await assertOrderLinesInCategory(this.productVisibility, { kind: 'admin', adminUserId }, orderLineRefs(input.items));

    // Issue #829 — an archived product (feature 163, FR-019) is refused with
    // its own reason, before anything is written. See `assertNoArchivedProducts`.
    await assertNoArchivedProducts(
      this.catalogProductRead,
      input.items.map((it) => it.productId),
    );

    // Feature 175 (FR-017, FR-021) — the order's custom-field values, refused
    // here, before the working basket and the inline addresses are written, so
    // a refused value creates nothing. The placement stores the validated bag
    // on the order in its own transaction and its audit row carries it.
    const customFieldValues = await this.#validatedCustomFieldValues(input.customFieldValues);

    // Resolve each address side to an org address id. An inline address is
    // created in the org book (so placeOrder can look it up and snapshot it);
    // a non-saved inline address is soft-deleted again after placement — the
    // order keeps its standalone JSONB snapshot, so the book stays clean. A
    // refused order removes every inline address it wrote, a saved one
    // included: nothing was ordered, so nothing is kept for reuse.
    const transientAddressIds: string[] = [];
    const inlineAddressIds: string[] = [];
    const resolveAddress = async (
      kind: 'delivery' | 'billing',
      id: string | undefined,
      inline: AdminCreateOrderInlineAddress | undefined,
    ): Promise<string> => {
      if (id) return id;
      if (!inline) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `Missing ${kind} address.`);
      }
      const created = await this.addressService.createAddress(organizationId, {
        kind,
        recipientName: inline.recipientName,
        street: inline.street,
        city: inline.city,
        postalCode: inline.postalCode,
        country: inline.country,
        ...(inline.phone ? { phone: inline.phone } : {}),
        // Never demote the org's real default for an order-form address.
        isDefault: false,
      });
      inlineAddressIds.push(created.id);
      if (!inline.saveToAddressBook) transientAddressIds.push(created.id);
      return created.id;
    };

    const removeAddresses = async (
      addressIds: readonly string[],
      reason: 'order_refused' | 'one_time_address',
    ): Promise<void> => {
      for (const addressId of addressIds) {
        try {
          await this.addressService.deleteAddress(organizationId, addressId);
        } catch (error) {
          // `addresses` being absent is not a cleanup failure — it is the port's
          // fail-closed answer, and it travels on (issue #197).
          rethrowIfModuleDisabled(error);
          // Best-effort cleanup: the order's outcome stands either way. A
          // leftover row is still visible in the Organization's book, so the
          // failure is reported rather than absorbed (issue #1949).
          this.log?.warn(
            {
              organizationId,
              addressId,
              reason,
              error: error instanceof Error ? error.message : String(error),
            },
            '[orders] an inline address of an admin-created order could not be removed from the address book',
          );
        }
      }
    };

    let order: Order;
    try {
      const deliveryAddressId = await resolveAddress(
        'delivery',
        input.deliveryAddressId,
        input.deliveryAddress,
      );
      const billingAddressId = await resolveAddress(
        'billing',
        input.billingAddressId,
        input.billingAddress,
      );

      // Write the admin-entered items into a working basket of the customer's
      // (current pricing via CartService) and place the order from it. The
      // customer's own active basket — a quote-seeded one included — is not
      // touched (issue #169): the working basket stands beside it and ends
      // completed against this order, or is removed when placement refuses. The
      // assortment is judged on the order's channel, not on the admin request's.
      //
      // Feature 155 (FR-009, R8): one batch, so a product's minimum is judged
      // on its total across the request's lines (D1). A line the customer may
      // not see, or that the channel does not sell, is thrown before anything
      // is written, with the unknown id's answer (FR-035); any line below a
      // minimum refuses the whole request, keyed by its index. Placement checks
      // the basket again (FR-037) — this is the earlier, request-shaped answer,
      // not the only one.
      //
      // The basket is one of the order's channel, the channel the operator
      // named (`specs/154-sales-channel-access/`, contracts/basket-attribution.md
      // §1), so placement below reads the basket this writes.
      const basketCtx = { ...customerCtx, salesChannelId: input.salesChannelId };
      const lines = input.items.map((it) => ({
        productId: it.productId,
        ...(it.variantId ? { variantId: it.variantId } : {}),
        quantity: it.quantity,
        salesChannelId: input.salesChannelId,
      }));
      //
      // Feature 159 (research N-31) — every request line stays a line of its
      // own (`keepRepeatedLines`): one product may sit on lines of several
      // groups, each priced at its own quantity, and the basket reads back in
      // request order, which is what placement lays the groups out by.
      const working = await this.cartService.addItems({ customer: basketCtx }, lines, {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        workingBasket: true,
        keepRepeatedLines: true,
        ...(options.language ? { language: options.language } : {}),
        // Spec 202 FR-091 (Q3 a) — a product only the channel's website rule leaves out is
        // accepted, judged as if it were on the channel; window, audience and status still apply.
        admitRuleExcluded: true,
      });

      order = await this.orderService.placeOrder(
        { customerAccountId: input.customerAccountId, organizationId, impersonatorAdminUserId: adminUserId },
        {
          deliveryAddressId,
          billingAddressId,
          deliveryMethodId: input.deliveryMethodId,
          paymentMethodId: input.paymentMethodId,
          salesChannelId: input.salesChannelId,
          ...(input.customerNote ? { customerNote: input.customerNote } : {}),
        },
        {
          ...(input.origin ? { origin: input.origin } : {}),
          ...(options.language ? { language: options.language } : {}),
          // Issue #1320 — judged at the channel's default language, as the
          // basket add above judged the lines (N2): an operator names the
          // channel, and the language they read messages in does not choose
          // the assortment. It used to follow `language`, so a product on at
          // the default and off in `pl-PL` was admitted by the add and refused
          // here for a Polish-speaking operator.
          atChannelDefaultLanguage: true,
          // Spec 202 FR-091 (Q3 a) — placement keeps what the working basket accepted above: every
          // line of an admin create, not only quote-bound ones. Internal to `placeOrder`.
          admitRuleExcluded: true,
          ...(lineGrouping ? { lineGrouping } : {}),
          ...(Object.keys(customFieldValues).length > 0 ? { customFieldValues } : {}),
          workingBasketId: working.cart.id,
        },
      );
    } catch (err) {
      await removeAddresses(inlineAddressIds, 'order_refused');
      throw err;
    }
    // Placement succeeded and snapshotted the addresses onto the order; drop any
    // one-time addresses from the reusable org address book.
    await removeAddresses(transientAddressIds, 'one_time_address');

    // Optional initial comment captured on the create form.
    if (input.comment) {
      em.persist(
        em.create(OrderComment, {
          orderId: order.id,
          authorAdminUserId: adminUserId,
          authorCustomerAccountId: null,
          body: input.comment.body,
          isCustomerVisible: input.comment.isCustomerVisible,
          notifyCustomer: input.comment.notifyCustomer,
        }),
      );
      await em.flush();
    }

    // Notify the customer that an order was created for them (FR-011).
    // Best-effort, and reported: the order is committed, so a message that does
    // not go out is named in the log rather than silently absorbed (issue #78).
    const emailContext = { orderId: order.id, code: 'admin_created_order' };
    if (!customer.email) {
      orderEmailNotSent(undefined, emailContext, 'no_recipient');
    } else {
      const sender = this.getTransactionalEmailSender?.();
      const url = await this.#orderAddress(em, order, customer.preferredLanguage);
      if (sender) {
        await sendOrderTransactionalEmail(em, sender, order, {
          orderId: order.id,
          code: 'admin_created_order',
          to: customer.email,
          buyerLanguage: customer.preferredLanguage,
          messageId: `order_created_for_you:${order.id}`,
          variables: { order: { businessId: order.businessId, id: order.id, url } },
          meta: { orderId: order.id, kind: 'order_created_for_you' },
        });
      } else if (!this.mailer) {
        orderEmailNotSent(undefined, emailContext, 'no_transport');
      } else {
        try {
          const outcome = await this.mailer.send(
            buildAdminCreatedOrderEmail({ to: customer.email, businessId: order.businessId, orderId: order.id, url }),
          );
          if (outcome.status !== 'sent') {
            orderEmailNotSent(undefined, emailContext, outcome.status);
          }
        } catch (error) {
          // A switched-off module is not a delivery failure, so it travels on.
          rethrowIfModuleDisabled(error);
          orderEmailNotSent(undefined, emailContext, 'failed', error);
        }
      }
    }

    return order;
  }
}

/**
 * Issue #829 — an operator's order line naming an **archived** product
 * (feature 163, FR-019) answers `409 PRODUCT_ARCHIVED`, catalog's code and
 * sentence, naming the archived products in `details.productIds`: the answer an
 * operator's quote request gives (FR-115, P-3b), and the code the admin order
 * preview reports for the same line. The operator is told why; a buyer's paths
 * keep the absent product's `404`.
 *
 * Only archiving is decided here. An id naming no product, or a soft-deleted
 * one (`liveOnly` drops it), is left to the working basket, which answers `404
 * PRODUCT_NOT_FOUND` as before; every other reason a line is unavailable stays
 * the basket's too.
 */
async function assertNoArchivedProducts(
  catalogProductRead: Pick<CatalogProductReadPort, 'findByIds'>,
  productIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(productIds)];
  if (uniqueIds.length === 0) return;
  const products = await catalogProductRead.findByIds(uniqueIds, { liveOnly: true });
  const archivedIds = products.filter((p) => p.archivedAt).map((p) => p.id);
  if (archivedIds.length > 0) {
    throw new HttpError(409, ERROR_CODES.PRODUCT_ARCHIVED, 'Product is archived.', {
      productIds: [...new Set(archivedIds)],
    });
  }
}
