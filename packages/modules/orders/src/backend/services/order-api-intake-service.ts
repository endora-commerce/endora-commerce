import { createHash } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import {
  ANONYMOUS_PRODUCT_AUDIENCE,
  ERROR_CODES,
  type AddressServicePort,
  type ApiPlaceOrderRequest,
  type CartWritePort,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type SkuLine,
  type LinePricePort,
  type LinePricesPort,
  type OrganizationDetailsPort,
  type OrganizationRecord,
  type ProductAudience,
  findLinesBySku,
  isUuidShape,
  requestLanguageNamed,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Order } from '../entities/order.entity.js';
import { OrderPlacementIntent } from '../entities/order-placement-intent.entity.js';
import type { OrderService } from './order-service.js';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { assertWithinAdminOrderItemBound } from './request-minimums.js';
import { assertChannelAllowedForOrganization } from './organization-channel-gate.js';

/**
 * OrderApiIntakeService — feature 062 (research §R8, contracts/orders-api-key-intake.md §1).
 *
 * Order intake for BOUND api keys: line items by SKU + quantity, durable
 * idempotency, and the org capability envelope inherited BY CONSTRUCTION —
 * the service writes a working basket of the designated service account's via the injected
 * `CartService` and delegates to `OrderService.placeOrder` (the
 * `OrderCreationAdminService` pattern), so every guard the org's own buyer is
 * subject to runs unchanged: transact-status, address ownership, method
 * activity + usability, org restriction allow-lists, stock reservation,
 * credit-limit reservation, minimum-order-value gate, promotions recompute.
 * No bypass parameter exists on this surface (FR-021).
 */

export interface ApiKeyOrderBinding {
  apiKeyId: string;
  organizationId: string;
  salesChannelId: string;
  customerAccountId: string;
}

export interface OrderApiIntakeDeps {
  emFactory: () => EntityManager;
  cartService: CartWritePort;
  orderService: OrderService;
  addressService: AddressServicePort;
  /** `catalog`'s product read model — the SKU → product or variant resolution below. */
  catalogProductRead: CatalogProductReadPort;
  /** `organizations`' row, for the pricing context of the price probe. */
  organizationDetails: OrganizationDetailsPort;
  /**
   * Sanctioned bridge accessor (feature 052 pattern) — the bound channel's
   * published assortment gate, and the bound Organization's channel
   * assignment (issue #699). Absent (legacy rigs) ⇒ fail closed: the channel
   * gate refuses with `500 INTERNAL` before any line is resolved.
   */
  salesChannelMembership?: SalesChannelMembershipPort | undefined;
  /**
   * Feature 163 (owner decision W5 = A) — `catalog`'s availability answer at
   * the key's channel (its default language) for the caller: effective status,
   * publication window and the channel's audience rule. Required: an absent
   * gate would be an intake that answers without one.
   */
  catalogAvailability: Pick<CatalogProductAvailabilityPort, 'filterAvailable'>;
  /**
   * The SAME resolver cart pricing uses.
   *
   * Required since issue #124. "Absent" used to select the `defaultPrice`
   * fallback below, so the distributor API accepted orders priced from a
   * catalogue attribute whenever the pricing engine was not wired — including
   * with `price_lists` switched off, which is exactly when nobody was watching.
   */
  pricingService: LinePricePort & LinePricesPort;
  /** Per-key intake lock (research §R8 step 2). Absent ⇒ no serialization. */
  redis?: Redis | undefined;
}

export interface IntakeResult {
  order: Order;
  /** True when this response replays an already-succeeded intent (HTTP 200). */
  replayed: boolean;
}

const LOCK_TTL_MS = 30_000;

export class OrderApiIntakeService {
  constructor(private readonly deps: OrderApiIntakeDeps) {}

  /**
   * `options.language` names a product refused for its minimum (the request's
   * `Accept-Language`); absent, the product record's own fallback chain.
   */
  async place(
    binding: ApiKeyOrderBinding,
    idempotencyKey: string | undefined,
    body: ApiPlaceOrderRequest,
    options: {
      language?: string | undefined;
      /**
       * Issue #3346 — the request's `Accept-Language` header. A language it names that the
       * key's channel offers is the one the order is placed in; it judges no line. Absent, or
       * naming none: the account's own, else the channel's default.
       */
      acceptLanguage?: string | undefined;
      /**
       * Feature 163 (W5) — the caller's audience, from the request's resolved
       * actor (`productAudienceOf`). Absent: the anonymous audience, the
       * fail-closed end.
       */
      audience?: ProductAudience | undefined;
    } = {},
  ): Promise<IntakeResult> {
    // Feature 155 (FR-038, owner ruling 2026-10-16) — first, before the
    // idempotency record, the lock or any line is resolved: a request no basket
    // could hold is refused whole, and leaves no intent behind.
    assertWithinAdminOrderItemBound(body.lines.length);
    // command-coverage-ignore: the domain write is delegated to
    // OrderService.placeOrder, whose `order.place_via_api_key` Command records
    // it (issue #1887); local mutations are the intent bookkeeping rows and
    // the Redis lock, which stay outside that Command.
    const key = idempotencyKey?.trim() ?? '';
    if (key.length === 0 || key.length > 128) {
      throw new HttpError(
        422,
        ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
        'The Idempotency-Key header is required (1..128 characters).',
      );
    }

    const fingerprint = payloadFingerprint(body);
    const lockKey = `b2b:orders:api-intake:${binding.apiKeyId}`;
    const lockToken = await this.#acquireLock(lockKey);
    try {
      // Durable idempotency (FR-012) — one row per (api_key_id, idempotency_key).
      const em = this.deps.emFactory();
      let intent = await em.findOne(OrderPlacementIntent, {
        apiKeyId: binding.apiKeyId,
        idempotencyKey: key,
      });
      if (intent && intent.payloadFingerprint !== fingerprint) {
        throw new HttpError(
          409,
          ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
          'This Idempotency-Key was already used with a different payload.',
        );
      }
      if (intent && intent.status === 'succeeded') {
        const order = intent.orderId ? await em.findOne(Order, { id: intent.orderId }) : null;
        if (order) return { order, replayed: true };
        // The original order vanished (deleted out-of-band) — fall through and
        // re-attempt under the same intent.
      }
      if (!intent) {
        intent = em.create(OrderPlacementIntent, {
          apiKeyId: binding.apiKeyId,
          organizationId: binding.organizationId,
          idempotencyKey: key,
          payloadFingerprint: fingerprint,
          status: 'pending',
        });
        await em.persist(intent).flush();
      } else {
        intent.status = 'pending';
        intent.lastError = null;
        await em.flush();
      }

      try {
        const order = await this.#placeGuarded(binding, body, options);
        await this.#settleIntent(intent.id, { status: 'succeeded', orderId: order.id });
        return { order, replayed: false };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.#settleIntent(intent.id, { status: 'failed', lastError: message });
        throw err;
      }
    } finally {
      await this.#releaseLock(lockKey, lockToken);
    }
  }

  /**
   * Line resolution + cart seed + delegation to `placeOrder` — the
   * OrderCreationAdminService pattern, including inline-address create/cleanup.
   */
  async #placeGuarded(
    binding: ApiKeyOrderBinding,
    body: ApiPlaceOrderRequest,
    {
      language,
      acceptLanguage,
      audience,
    }: {
      language?: string | undefined;
      acceptLanguage?: string | undefined;
      audience?: ProductAudience | undefined;
    },
  ): Promise<Order> {
    // Issue #699 — the key's channel must be one of the bound Organization's
    // active assigned channels: the rule the admin order create (#515) and the
    // quote request follow, with the same refusal. Asked at placement, since
    // the assignment can change after the key is issued, and first, because
    // the service account's basket is replaced below.
    await assertChannelAllowedForOrganization(
      this.deps.salesChannelMembership,
      binding.organizationId,
      binding.salesChannelId,
    );

    const em = this.deps.emFactory();
    const channel = await em.findOne(SalesChannel, { id: binding.salesChannelId });
    const askedLanguage = channel ? requestLanguageNamed(channel, acceptLanguage) : undefined;
    const organization = await this.deps.organizationDetails.findById(binding.organizationId);

    // FR-021 — the bound Organization's method allow-lists (feature 026 US4).
    // The rule and its refusal are `OrderService`'s, the same ones `placeOrder`
    // applies to every surface; it is asked here as well because this method
    // replaces the service account's basket before it places, and a refusal
    // that waited for `placeOrder` would leave that basket replaced.
    await this.deps.orderService.assertMethodsAllowedForOrganization({
      organizationId: binding.organizationId,
      deliveryMethodId: body.deliveryMethodId,
      paymentMethodId: body.paymentMethodId,
    });

    // The methods must be offered on the key's bound channel — asked here,
    // with the other refusals, because the service account's basket is cleared
    // and reseeded below and `placeOrder`'s own gate would refuse only after
    // that.
    await this.deps.orderService.assertMethodsOfferedInChannel({
      salesChannelId: binding.salesChannelId,
      deliveryMethodId: body.deliveryMethodId,
      paymentMethodId: body.paymentMethodId,
    });

    // Step 4 — SKU → product + bound-channel assortment + resolvable price.
    // Refusals are whole-order 422 with per-line issues; nothing persists.
    // Feature 163 — the SKU read applies no status of its own: the effective
    // status at the channel is the availability rule's (step 4b).
    // Issue #3558 — a SKU names a product or one of its variants; the assortment and the
    // availability are the product's, the price is the variant's.
    const lineBySku = await findLinesBySku(this.deps.catalogProductRead, body.lines.map((l) => l.sku));
    const inChannel = new Set<string>();
    for (const productId of new Set([...lineBySku.values()].map(({ product }) => product.id))) {
      const channels = this.deps.salesChannelMembership
        ? await this.deps.salesChannelMembership.listChannelsForEntity('product', productId)
        : [];
      if (channels.some((c) => c.id === binding.salesChannelId)) inChannel.add(productId);
    }

    const issues: Array<{ path: string; issue: string; sku: string }> = [];
    const resolvedLines: Array<{ productId: string; variantId?: string; quantity: number }> = [];
    // Feature 160 — the "no resolvable org price" probe of every line in one
    // batched resolution (it was one `resolveLinePrice` per line), with no
    // `defaultPrice` fallback (FR-018): a line the buyer's own cart would refuse
    // as unpriced is refused here too.
    const assorted = new Map<number, SkuLine>();
    for (const [index, line] of body.lines.entries()) {
      const named = lineBySku.get(line.sku);
      if (named && inChannel.has(named.product.id)) assorted.set(index, named);
    }
    const priced = await this.#resolvablePrices(
      [...assorted].map(([index, named]) => ({ key: String(index), ...named, quantity: body.lines[index]!.quantity })),
      organization,
      channel,
    );
    for (const [index, line] of body.lines.entries()) {
      const named = assorted.get(index);
      if (!named) {
        // Unknown / unpublished are indistinguishable — no leak.
        issues.push({
          path: `lines.${index}.sku`,
          issue: ERROR_CODES.SKU_NOT_IN_ASSORTMENT,
          sku: line.sku,
        });
        continue;
      }
      // Several variants to choose from have no one price: the basket below answers that line
      // with `PRODUCT_VARIANT_REQUIRED`.
      const unchosen = named.product.type === 'configurable' && named.variantId === null;
      if (!unchosen && !priced.has(String(index))) {
        issues.push({
          path: `lines.${index}.sku`,
          issue: ERROR_CODES.PRICE_UNAVAILABLE,
          sku: line.sku,
        });
        continue;
      }
      resolvedLines.push({
        productId: named.product.id,
        ...(named.variantId ? { variantId: named.variantId } : {}),
        quantity: line.quantity,
      });
    }
    if (issues.length > 0) {
      // Its own code since issue #627. `details` stays the per-line array an
      // integration reads; an array fills no placeholder, so the sentence
      // names no count.
      throw new HttpError(422, ERROR_CODES.ORDER_INTAKE_LINES_REFUSED, 'One or more order lines were refused.', issues);
    }

    // Step 4b — feature 163 (owner decision W5 = A): every resolved line's
    // product must be available at the key's channel (its default language —
    // an API order carries no storefront language) to the caller, now. A
    // product that is not — switched off there, outside its window or outside
    // the channel's audience — answers exactly what a product hidden from the
    // bound Organization always answered here (feature 155, F1 / US4 #16): the
    // basket's `404 PRODUCT_NOT_FOUND`, no name, no minimum, nothing placed.
    // It is asked after the per-line 422 so that answer keeps its precedence.
    const available = await this.deps.catalogAvailability.filterAvailable(
      [...new Set(resolvedLines.map((line) => line.productId))],
      {
        channelId: binding.salesChannelId,
        languageCode: null,
        audience: audience ?? ANONYMOUS_PRODUCT_AUDIENCE,
      },
    );
    if (resolvedLines.some((line) => !available.has(line.productId))) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.');
    }

    const customerCtx = {
      customerAccountId: binding.customerAccountId,
      organizationId: binding.organizationId,
    };
    // The basket of the channel the key is bound to, which is the channel the
    // order is placed on (`specs/154-sales-channel-access/`).
    const basketCtx = { ...customerCtx, salesChannelId: binding.salesChannelId };

    // Address sides — an existing org address id OR an inline address created
    // in the org book (so placeOrder can snapshot it); one-time addresses are
    // soft-deleted again after placement (admin-create pattern).
    const transientAddressIds: string[] = [];
    const resolveAddress = async (
      kind: 'delivery' | 'billing',
      id: string | undefined,
      inline: ApiPlaceOrderRequest['deliveryAddress'],
    ): Promise<string> => {
      if (id) return id;
      if (!inline) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `Missing ${kind} address.`);
      }
      const created = await this.deps.addressService.createAddress(binding.organizationId, {
        kind,
        recipientName: inline.recipientName,
        street: inline.street,
        city: inline.city,
        postalCode: inline.postalCode,
        country: inline.country,
        ...(inline.phone ? { phone: inline.phone } : {}),
        isDefault: false,
      });
      if (!inline.saveToAddressBook) transientAddressIds.push(created.id);
      return created.id;
    };
    const cleanupTransient = async (): Promise<void> => {
      for (const addressId of transientAddressIds) {
        try {
          await this.deps.addressService.deleteAddress(binding.organizationId, addressId);
        } catch (error) {
          // `addresses` being absent is not a cleanup failure — it is the port's
          // fail-closed answer, and it travels on (issue #197).
          rethrowIfModuleDisabled(error);
          // best-effort cleanup; a leftover soft-deletable row is harmless.
        }
      }
    };

    let order: Order;
    try {
      const deliveryAddressId = await resolveAddress(
        'delivery',
        body.deliveryAddressId,
        body.deliveryAddress,
      );
      const billingAddressId = await resolveAddress(
        'billing',
        body.billingAddressId,
        body.billingAddress,
      );

      // Write the lines into a working basket of the service account's, with
      // real org pricing, then run the FULL placement pipeline from it. The
      // account's own active basket — the one a buyer signed in as it shops
      // into — is not touched (issue #169).
      //
      // Feature 155 (FR-009, R8): one batch, so a product's minimum is judged
      // on its total across the request's lines (D1). A line the Organization
      // may not see is thrown before anything is written, as `addItem` threw
      // it (FR-035); any line below a minimum refuses the whole request, keyed
      // by its index in `lines`. Both refusals come before the working basket
      // exists. Placement checks the basket again (FR-037).
      const working = await this.deps.cartService.addItems({ customer: basketCtx }, resolvedLines, {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        workingBasket: true,
        ...(language ? { language } : {}),
      });

      order = await this.deps.orderService.placeOrder(
        customerCtx,
        {
          deliveryAddressId,
          billingAddressId,
          deliveryMethodId: body.deliveryMethodId,
          paymentMethodId: body.paymentMethodId,
          salesChannelId: binding.salesChannelId,
          ...(body.customerReference ? { customerNote: body.customerReference } : {}),
        },
        // Issue #1887 — the key the order is placed with: the placement's
        // Command records `order.place_via_api_key` in the placement's own
        // transaction, as the ambient API-key principal.
        {
          ...(language ? { language } : {}),
          ...(askedLanguage ? { askedLanguage } : {}),
          workingBasketId: working.cart.id,
          apiKeyId: binding.apiKeyId,
        },
      );
    } catch (err) {
      await cleanupTransient();
      throw err;
    }
    await cleanupTransient();
    return order;
  }

  /**
   * "No resolvable org price" probe (contract §4 `PRICE_UNAVAILABLE`): the
   * keys of the lines the price books price at their quantities, in one
   * batched resolution. No `catch` (issue #84): an unreachable engine must not
   * read as "unpriced" or as "priced".
   */
  async #resolvablePrices(
    lines: ReadonlyArray<SkuLine & { key: string; quantity: number }>,
    organization: OrganizationRecord | null,
    channel: SalesChannel | null,
  ): Promise<Set<string>> {
    const out = new Set<string>();
    if (!channel || lines.length === 0) return out;
    const resolved = await this.deps.pricingService.resolveLinePrices({
      lines: lines.map((l) => ({ key: l.key, product: l.product, variantId: l.variantId, quantity: l.quantity })),
      context: {
        organization,
        salesChannel: { id: channel.id, defaultCurrency: channel.defaultCurrency },
      },
    });
    for (const [key, price] of resolved) if (price) out.add(key);
    return out;
  }

  /** Settle the intent on a FRESH em — the placement error may have aborted the caller's. */
  async #settleIntent(
    intentId: string,
    patch: { status: 'succeeded'; orderId: string } | { status: 'failed'; lastError: string },
  ): Promise<void> {
    // command-coverage-ignore: idempotency bookkeeping row (queue-state class),
    // not domain state; the order write itself is audited in placeOrder.
    const em = this.deps.emFactory();
    if (!isUuidShape(intentId)) return;
    const intent = await em.findOne(OrderPlacementIntent, { id: intentId });
    if (!intent) return;
    intent.status = patch.status;
    if (patch.status === 'succeeded') {
      intent.orderId = patch.orderId;
      intent.lastError = null;
    } else {
      intent.lastError = patch.lastError.slice(0, 2000);
    }
    await em.flush();
  }

  async #acquireLock(lockKey: string): Promise<string | null> {
    if (!this.deps.redis) return null;
    const token = createHash('sha256')
      .update(`${lockKey}:${Date.now()}:${Math.random()}`)
      .digest('hex');
    const ok = await this.deps.redis.set(lockKey, token, 'PX', LOCK_TTL_MS, 'NX');
    if (ok !== 'OK') {
      // One code, one reason: the `intake_busy` token is gone (issue #627).
      throw new HttpError(
        409,
        ERROR_CODES.ORDER_INTAKE_BUSY,
        'Another order intake for this API key is in progress; retry with the same Idempotency-Key.',
      );
    }
    return token;
  }

  async #releaseLock(lockKey: string, token: string | null): Promise<void> {
    if (!this.deps.redis || token === null) return;
    try {
      // Compare-and-delete so an expired lock taken over by another intake is
      // never released by the original holder.
      await this.deps.redis.eval(
        `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`,
        1,
        lockKey,
        token,
      );
    } catch {
      // TTL guards a failed release.
    }
  }
}

/** SHA-256 hex over a stable (recursively key-sorted) JSON canonicalization. */
export function payloadFingerprint(body: unknown): string {
  return createHash('sha256').update(canonicalize(body), 'utf8').digest('hex');
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalize(v)}`);
  return `{${entries.join(',')}}`;
}
