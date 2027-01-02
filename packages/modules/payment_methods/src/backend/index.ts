import type { FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ChannelMemberEntityType } from '@endora-commerce/contracts';
import { ERROR_CODES, type CurrencyReadPort, type OrderReadPort, type OrderStatusDefinitionRecord, type OrderStatusReferenceRegistryPort, type PaymentMethodReadPort, type PaymentReadPort, type RelatedPayerPolicyPort } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { getResolvedChannel } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { lazyPort, type ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type {
  RequireAdminAnyFactory,
  RequireAdminFactory,
} from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import {
  registerPaymentMethodsAdminRoutes,
  registerPaymentMethodsPublicRoutes,
} from './routes.js';
import { PaymentMethodEligibilityService } from './services/payment-method-eligibility.js';
import { PaymentMethodReadService } from './services/payment-method-read-port.js';
import { paymentAdapterRegistry } from './services/registry-singleton.js';
import { paymentMethodOrderStatusReferences } from './services/order-status-reference-source.js';
import { PaymentMethod } from './entities/payment-method.entity.js';

/**
 * `payment_methods` — the module `orders` was mounting (feature 072, wave 1,
 * T097).
 *
 * `orders/plugin.ts` imported both route files, seeded the built-in adapters,
 * built the order-status registry and mounted the lot inside `commerceModule`.
 * The same shape `audit_logs` had, with the same consequence: the payment-method
 * surface could not exist without the orders module being composed, and the
 * eligibility service that feature 034 wrote for it went unwired for two
 * releases because the wiring lived in somebody else's file.
 *
 * **The adapter registry stays the process singleton, on purpose.** `stripe`,
 * `autopay`, `tpay` and `payu` all `import { paymentAdapterRegistry }` and
 * register into it, so building a second one here and registering *that* under
 * the container name would give the platform two registries — precisely the
 * multi-instance defect this wave has already fixed twice (`currencies`,
 * `addresses`). Registering the existing instance as the container's value
 * keeps exactly one and makes the container the single place that decides what
 * it is, which is what turns the eventual replacement into a one-line change.
 *
 * (The singleton's own comment justifies itself with "the install-hook context
 * cannot carry services". That is stale: all four providers register from their
 * `plugin.ts`, at composition time, where the container is available. The
 * replacement belongs to the wave that converts them.)
 */

export interface PaymentMethodsCradle {
  /**
   * Feature 120 (FR-015) — the platform's channel-bridge registry, resolved by
   * **container name** rather than imported. The shape is the narrow one this
   * module needs, which is what `ctx.cradle<C>()` asks an author to declare;
   * the registry itself is the kernel's and is published on no barrel.
   */
  readonly salesChannelBridgeRegistry: {
    register(bridge: {
      entityType: ChannelMemberEntityType;
      table: string;
      entityIdColumn: string;
      emptyMeansEveryChannel?: boolean;
    }): void;
  };
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  /**
   * The any-of form of the same `auth` guard, for the one admin route gated on
   * two editors' read codes (`GET /admin/order-statuses`); `routes.ts` says why.
   */
  readonly requireAdminAny: RequireAdminAnyFactory;
  readonly commandBus: CommandBus;
  /** The platform's name for the acting administrator on an audit record. */
  readonly adminAuditActorResolver: (request: FastifyRequest) => {
    actorAdminUserId: string | null;
  };
  /**
   * The two halves the allow-list is composed from (T138). This used to be one
   * `organizationPaymentMethodAllowList` contribution point that a root filled
   * with a closure fusing an actor read and an `organizations` table read.
   * `organizations` could not fill it once converted — a module may not write a
   * name another module owns — and the fusion was the defect anyway: one half
   * is a deployment input, the other is a port.
   */
  readonly customerOrganizationIdResolver: (req: FastifyRequest) => string | null;
  /** The signed-in buyer, root-supplied; throws 401 for a caller who is not one. */
  readonly customerContextResolver: (req: FastifyRequest) => { customerAccountId: string; organizationId: string };
  readonly organizationRestrictionPort: {
    allowedIdsFor(
      organizationId: string,
      kind: 'paymentMethodIds' | 'deliveryMethodIds' | 'warehouseIds',
    ): Promise<string[] | null>;
  };
  readonly paymentAdapterRegistry: typeof paymentAdapterRegistry;
  readonly paymentMethodEligibility: PaymentMethodEligibilityService;
}

export function registerModule(ctx: ModuleContext): void {
  /**
   * Feature 120 (FR-015) — the sales-channel membership bridge this module owns.
   *
   * The platform used to hold a map **total** over
   * `ChannelMemberEntityTypeSchema`, naming this module's bridge table from
   * inside the kernel. That is D-52/D-53's prohibition expressed in a contract
   * instead of an import, and it meant a membership call for 'payment-method' on an
   * instance that never installed this module executed SQL against a relation
   * that is not there (D-226). The module whose migration creates the table is
   * the one that says where it is; a member nothing registers now refuses at
   * the call instead.
   *
   * A **contribution** hook and deliberately **unprobed** (D-62/D-68): a
   * registration is an inert statement about the schema rather than a
   * capability, the rows outlive an operator switching this module off, and
   * probing would make a runtime activation flip require a restart. It is
   * declared first in this module so any later hook of its own that binds a
   * membership finds the bridge already there.
   */
  ctx.onBoot(() => {
    const { salesChannelBridgeRegistry } = ctx.cradle<PaymentMethodsCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  /**
   * Issue #3976 — this module's answer to `orders`' *"who moves orders to this
   * status?"*, so a status a payment method names is not deleted from under it.
   * A **contribution** hook: it pushes one inert source into `orders`' ungated
   * `orderStatusReferenceRegistry` and carries no presence probe; the registry
   * asks only contributors that are effectively present (D-39's skip, stated at
   * the class), and a composition without `orders` drops the push.
   */
  ctx.onBoot(() => {
    lazyPort<OrderStatusReferenceRegistryPort>(ctx, 'orderStatusReferenceRegistry').register(
      paymentMethodOrderStatusReferences(() => ctx.cradle<PaymentMethodsCradle>().emFactory()),
      'payment_methods',
    );
  });

  ctx.di.register({
    // The built-in adapters are **not** seeded here: they live in `payments`
    // (`payments/adapters/built-in-adapters.ts`), so seeding them from this
    // module would be a reach into another module's internals to populate a
    // registry this one merely holds. `payments` pushes them from its own boot
    // hook (T143a), exactly as each gateway module registers its own — this
    // module holds the table and never decides what is in it.
    //
    // And it stays a plain `di.register`. `PaymentAdapterRegistryPort` is
    // published over this name, which makes it look like the odd one out beside
    // the ports below; it is not. Five modules push into it from `ctx.onBoot`,
    // where a `providePort` gate would throw `MODULE_DISABLED` during
    // composition, and converting it would move every edge into it from
    // `contributes` to `fails-closed` in the deactivation-consequence ledger —
    // changing the sentence the operator's confirmation dialog renders
    // (issue #192; port-publication.md §1.4). Presence is answered at
    // enumeration instead, keyed on the module recorded with each entry.
    paymentAdapterRegistry: ctx.asFunction(() => paymentAdapterRegistry).singleton(),

    paymentMethodEligibility: ctx
      .asFunction(
        (cradle: PaymentMethodsCradle) =>
          new PaymentMethodEligibilityService(cradle.paymentAdapterRegistry),
      )
      .singleton(),

  });

  /**
   * Feature 075, Phase P — the row-level read model.
   *
   * A **port**, unlike the registrations above. The distinction is the one
   * the deactivation-consequence ledger draws: the adapter registry is a
   * contribution seam whose absent-owner policy lives inside it and whose
   * edges classify as `contributes`, so a gate over the registration would
   * withdraw the table rather than one contributor's entry. A read of this
   * module's own table is nothing of the kind — with `payment_methods` off, a
   * caller asking which methods exist should be told the module is off.
   */
  ctx.di.providePort<PaymentMethodReadPort>(
    'paymentMethodReadPort',
    ctx
      .asFunction(
        ({ emFactory }: PaymentMethodsCradle) =>
          new PaymentMethodReadService(emFactory, {
            // Resolved **per call** with `lazyPort`, never captured by this
            // singleton's factory (`module-composition.md` §3): a port is a
            // transient gate, and a captured one keeps answering after its
            // owner is switched off.
            filterEntityIdsAvailableInChannel: (...args) =>
              lazyPort<SalesChannelMembershipPort>(
                ctx,
                'salesChannelMembershipPort',
              ).filterEntityIdsAvailableInChannel(...args),
          }),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    const {
      emFactory,
      requireAdmin,
      requireAdminAny,
      paymentAdapterRegistry: registry,
      paymentMethodEligibility,
    } = ctx.cradle<PaymentMethodsCradle>();
    // `lazyPort`, by its literal name, as `catalog` reads the same port
    // (`module-composition.md` §3). The routes hold the proxy, not the port.
    const membership = lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort');

    /**
     * Composed here from the two halves, and deliberately without a `catch`.
     * The root closure this replaces wrapped the read in one, so a
     * `ModuleDisabledError` from the port would have read as "no restriction" —
     * fail-open on the one path whose whole job is to restrict. The single
     * degrade that belongs here ("this caller has no Organization") is the
     * resolver's own `null`, and the other ("the Organization is gone") is in
     * `allowedIdsFor`'s return type.
     */
    const resolveAllowList = async (req: FastifyRequest): Promise<string[] | null> => {
      const cradle = ctx.cradle<PaymentMethodsCradle>();
      const payer = (req.query as { payerOrganizationId?: unknown } | undefined)?.payerOrganizationId;
      if (payer !== undefined) {
        // `specs/182-related-payers/` (FR-066, RP-9) — the methods a related payer allows,
        // which the buyer's own list does not narrow. The payer is vouched for by
        // `related_payers` (`refuses-without`: 503 while it is off) before its allow-list
        // is read — under a system scope with the payer's id from the validated link,
        // because the allow-list rows are tenant-scoped and, read under the buyer's
        // context, an empty answer would mean "unrestricted".
        if (typeof payer !== 'string' || payer.length === 0) {
          throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'payerOrganizationId must be an organization id.');
        }
        const customer = cradle.customerContextResolver(req);
        const usable = await lazyPort<RelatedPayerPolicyPort>(ctx, 'relatedPayerPolicyPort').assertUsable(
          {
            buyerOrganizationId: customer.organizationId,
            customerAccountId: customer.customerAccountId,
            salesChannelId: getResolvedChannel(req).id,
          },
          payer,
        );
        return withSystemScope('payment_methods: payment methods of a related payer', () =>
          cradle.organizationRestrictionPort.allowedIdsFor(usable.payerOrganizationId, 'paymentMethodIds'),
        );
      }
      const organizationId = cradle.customerOrganizationIdResolver(req);
      if (organizationId === null) return null;
      return cradle.organizationRestrictionPort.allowedIdsFor(organizationId, 'paymentMethodIds');
    };

    await registerPaymentMethodsPublicRoutes(app, {
      emFactory,
      salesChannelMembership: membership,
      registry,
      eligibility: paymentMethodEligibility,
      resolveOrganizationPaymentMethodAllowList: resolveAllowList,
    });

    /**
     * The delete-guard's one question for `payments`: how many attempts point
     * at the method an operator is deleting (FR-003).
     *
     * Resolved per call and never captured — `payments` is deactivatable, so a
     * port taken once at registration would go on answering after an operator
     * switched it off. `null` while it is absent, which the Command turns into
     * a 409 that says so; the alternative, deleting a method whose references
     * nobody could count, is the orphan the guard exists to prevent. Declared
     * in this module's manifest as `degrades-without` rather than in
     * `dependencies`, because `payments` already declares this module and the
     * reverse would close a cycle — and acknowledging it would keep the bind
     * and make `payments.enabled` unusable.
     */
    /**
     * Issue #3976 — the order statuses a method may name, asked of `orders` per
     * call. `null` while `orders` is not effectively present, which the routes
     * answer with `503 ORDER_STATUSES_UNAVAILABLE` for the list and a degrade
     * for a save (a save changing no status passes). `orders` declares
     * itself non-deactivatable, so that state is a composition that never
     * installed it — the manifest's `degrades-without` says what happens then.
     */
    const orderStatuses = async (): Promise<OrderStatusDefinitionRecord[] | null> =>
      effectiveState.isPresent('orders')
        ? lazyPort<OrderReadPort>(ctx, 'orderReadPort').listStatusDefinitions()
        : null;

    const paymentRead = (): PaymentReadPort | null =>
      effectiveState.isPresent('payments')
        ? lazyPort<PaymentReadPort>(ctx, 'paymentReadPort')
        : null;

    await registerPaymentMethodsAdminRoutes(app, {
      listCurrencyOptions: async () => (await lazyPort<CurrencyReadPort>(ctx, 'currencyReadPort').listActive())
        .map(({ code }) => ({ code })),
      currencyExists: async (code) =>
        (await lazyPort<CurrencyReadPort>(ctx, 'currencyReadPort').findByCode(code)) !== null,
      emFactory,
      requireAdmin,
      requireAdminAny,
      commandBus: ctx.cradle<PaymentMethodsCradle>().commandBus,
      registry,
      orderStatuses,
      paymentRead,
      salesChannelMembership: membership,
      resolveAuditActor: (request) =>
        ctx.cradle<PaymentMethodsCradle>().adminAuditActorResolver(request),
    });
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  PaymentMethod,
];

/**
 * The sales-channel membership bridge this module owns (feature 120, FR-015).
 *
 * Exported as well as registered because the owning module is the only honest
 * source for it: a caller that composes no platform — the bare-database test
 * harness, which constructs the kernel's membership service directly — declares
 * these from here rather than from a list of nine it keeps itself, which is
 * exactly the total map this feature deleted.
 */
export const salesChannelBridges: ReadonlyArray<{
  readonly entityType: ChannelMemberEntityType;
  readonly table: string;
  readonly entityIdColumn: string;
  readonly emptyMeansEveryChannel?: boolean;
}> = [
  {
    entityType: 'payment-method',
    table: 'sales_channel_payment_methods',
    entityIdColumn: 'payment_method_id',
    // A payment method bound to no channel is offered in every channel — the
    // rule and the reasons are in `./services/channel-availability.ts`.
    emptyMeansEveryChannel: true,
  },
];
