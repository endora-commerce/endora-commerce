import type { EntityManager } from '@mikro-orm/postgresql';
import { permissionsNotHeld, promotionTimeZoneResponseSchema, SALES_CHANNEL_TIME_ZONE_SETTING, salesChannelTimeZoneFor } from '@endora-commerce/contracts';
import type { ChannelMemberEntityType } from '@endora-commerce/contracts';
import type {
  CatalogCategoryReadPort,
  CatalogProductReadPort,
  CatalogPromoAttributePort,
  CustomerAccountReadPort,
  CustomerGroupReadPort,
  DeliveryMethodReadPort,
  OrganizationDetailsPort,
  PaymentMethodReadPort,
  PermissionReadPort,
  PromotionApplyPort,
  PromotionCodePort,
  DictionaryValidator,
  DictionaryReferenceRegistryPort,
} from '@endora-commerce/contracts';
import type {
  ModuleContext,
  OrganizationReadPort,
  RequireAdminFactory,
  SalesChannelMembershipPort,
  SalesChannelResolutionPort,
  SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { effectiveState, lazyPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { PromotionUsageFinalizer } from '../ports/index.js';
import { PromotionService } from './services/promotion-service.js';
import { Promotion } from './entities/promotion.entity.js';
import { PromotionRuleEntity } from './entities/promotion-rule.entity.js';
import { PromotionCoupon } from './entities/promotion-coupon.entity.js';
import { CouponBatch } from './entities/coupon-batch.entity.js';
import { PromotionUsage } from './entities/promotion-usage.entity.js';
import { PromotionUsageCounter } from './entities/promotion-usage-counter.entity.js';
import { PromotionCodeService } from './services/promotion-code-port.js';
import { CouponService } from './services/coupon-service.js';
import { PromotionRuleStore } from './services/promotion-rule-store.js';
import { PromotionStatsService } from './services/promotion-stats-service.js';
import { nameStatsBreakdown } from './services/stats-names.js';
import { registerPromotionRoutes } from './routes.js';
import type { PromotionRuleTargetPorts } from './routes.js';
import { createRuleTargets } from './services/rule-targets.js';
import { registerPromotionCurrencyReferences } from './services/promotion-currency-reference.js';
import {
  PROMOTIONS_MERGE_PARTICIPATION_KEY,
  PromotionOrganizationMergeParticipant,
} from './merge/organization-merge-participant.js';

/**
 * `promotions` — six optional arguments, four of which were gates (feature 072,
 * wave 2, T115; closed by issue #251).
 *
 * The one worth naming was `resolveOrganizationStatus`, documented as
 * *"Defaults to 'skip' the gate when omitted (legacy composition)"*. Feature 026
 * US5 exists so an org-targeted promotion only fires for an **active**
 * Organization — a blocked or moderated customer should not keep receiving
 * negotiated discounts. Omitting the resolver skipped that check entirely, so
 * the promotion applied to every organization regardless of status.
 *
 * `salesChannelMembership`, `dictionaryValidator` and `auditLog` were the same
 * story in quieter registers: without the first a new promotion bound to no
 * channel and `applyToCart` did no channel filtering at all, without the second
 * an unknown currency code was stored, without the third the write was
 * unrecorded.
 *
 * All four are required arguments now. Both roots always passed them, so
 * nothing was live — but `test/helpers/promotion-service.ts` passed none of
 * them, so ten suites asserted against a service four gates quieter than the
 * composed one. That is what an optional dependency production always supplies
 * costs: the absent branch is untested by construction and only tests ever run
 * it.
 *
 * `ruleTargets` was a bundle of the root's, which read four other modules'
 * tables, so an installation whose root contributes nothing had empty pickers
 * in the Rule Builder. Since issue #3112 this module fills it itself, from the
 * owners' read ports (`services/rule-targets.ts`).
 *
 * `catalogQueryPort` used to come from the root too, and this comment used to say the
 * honest end state was for the two methods this module reached on
 * `CatalogQueryService` to move behind a narrower port. Feature 075's Phase P
 * did exactly that: `catalogPromoAttributePort` is those two questions, and
 * `catalogProductReadPort` is the per-line attribute hydration that used to be
 * an `em.find(Product, …)`. Both are resolved by contract type here.
 */

export interface PromotionsCradle {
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
    }): void;
  };
  readonly emFactory: () => EntityManager;
  /**
   * Issue #1844 — the promotion and coupon creates and the promotion edit are
   * Commands; issue #2474 — so are the promotion delete, the named-rule writes
   * and the bulk coupon (de)activation.
   */
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly salesChannelMembershipPort: SalesChannelMembershipPort;
  readonly dictionaryValidator: DictionaryValidator;
  /** Owned by `catalog`: the two promo-attribute questions the Rule Builder asks. */
  readonly catalogPromoAttributePort: CatalogPromoAttributePort;
  /** Owned by `catalog`: the product rows a cart line's attribute values come from. */
  readonly catalogProductReadPort: CatalogProductReadPort;
  /**
   * The tenancy read port — the gate that keeps a suspended org out (T138).
   * Was `organizationStatusResolver`, a raw `select "status" from
   * "organizations"` each root spelled by hand against another module's table.
   */
  readonly organizationReadPort: OrganizationReadPort;
  /** The Rule Builder's picker sources; a composition may contribute its own. */
  readonly promotionRuleTargets: PromotionRuleTargetPorts;
  /** The time zone of the default sales channel, which promotion dates are written in (issue #3990). */
  readonly settingsReadPort: SettingsReadPort;
  readonly promotionService: PromotionService;
  readonly promotionCouponService: CouponService;
  readonly promotionRuleStore: PromotionRuleStore;
  readonly promotionStatsService: PromotionStatsService;
}

export function registerModule(ctx: ModuleContext): void {
  /**
   * Feature 120 (FR-015) — the sales-channel membership bridge this module owns.
   *
   * The platform used to hold a map **total** over
   * `ChannelMemberEntityTypeSchema`, naming this module's bridge table from
   * inside the kernel. That is D-52/D-53's prohibition expressed in a contract
   * instead of an import, and it meant a membership call for 'promotion' on an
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
    const { salesChannelBridgeRegistry } = ctx.cradle<PromotionsCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  ctx.di.register({
    // The owners' read ports, asked at every request. A composition that
    // contributes its own sources replaces these (issue #3112).
    promotionRuleTargets: ctx
      .asFunction(
        (): PromotionRuleTargetPorts =>
          createRuleTargets({
            salesChannels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
            customerGroups: lazyPort<CustomerGroupReadPort>(ctx, 'customerGroupReadPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            products: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            paymentMethods: () =>
              effectiveState.isPresent('payment_methods')
                ? lazyPort<PaymentMethodReadPort>(ctx, 'paymentMethodReadPort')
                : null,
            deliveryMethods: () =>
              effectiveState.isPresent('delivery_methods')
                ? lazyPort<DeliveryMethodReadPort>(ctx, 'deliveryMethodReadPort')
                : null,
          }),
      )
      .singleton(),

    promotionCouponService: ctx
      .asFunction(
        ({ emFactory, commandBus }: PromotionsCradle) => new CouponService(emFactory, commandBus),
      )
      .singleton(),

    promotionRuleStore: ctx
      .asFunction(
        ({ emFactory, commandBus }: PromotionsCradle) => new PromotionRuleStore(emFactory, commandBus),
      )
      .singleton(),

    promotionStatsService: ctx
      .asFunction(({ emFactory }: PromotionsCradle) => new PromotionStatsService(emFactory))
      .singleton(),
  });

  /**
   * Feature 075, Phase P — the coupon-resolution port.
   *
   * `carts` reaches both promotion entities for one question: is this code
   * live, and which promotion is it? The three-step lookup behind it — the
   * legacy inline code, then the coupon table, then the promotion behind the
   * coupon, each filtered on `isActive` — is this module's, and reproducing it
   * in `carts` meant reproducing it correctly.
   */
  ctx.di.providePort<PromotionCodePort>(
    'promotionCodePort',
    ctx
      .asFunction(
        ({ emFactory }: PromotionsCradle) =>
          new PromotionCodeService(emFactory, lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort')),
      )
      .singleton(),
  );

  /**
   * D-94.5 — the co-transactional half of the promotion seam, as its own
   * gated port.
   *
   * `orders` used to reach `finalizeUsage` through `promotionService`, typed
   * by an interface `orders` wrote itself: `lazyPort<T>` is an unchecked cast,
   * so with `T` on the consumer's side nothing verified that this module still
   * satisfied it. The interface is `PromotionUsageFinalizer` and it is this
   * module's to declare — `../ports/index.ts`, published on the type-only
   * `./ports` subpath (R8), because the signature carries the caller's
   * `EntityManager` and FR-034 keeps a MikroORM type out of
   * `@endora-commerce/contracts`.
   *
   * It was declared beside the implementation until this module became a
   * package, and `orders` reached it by a relative path — a `permanent: true`
   * cross-module ledger entry naming `promotion_usages_order_fk`. D-171 retires
   * that entry rather than the seam: a subpath the owner declared is contract
   * surface, so the import is a package dependency and not a reach into
   * internals. The foreign key, the transaction and the `EntityManager`
   * parameter are all exactly where they were.
   */
  ctx.di.providePort<PromotionUsageFinalizer>(
    'promotionUsageFinalizer',
    ctx
      .asFunction((): PromotionUsageFinalizer => {
        // Lazily, even though this module owns the name: `providePort` gates
        // on the effective state, and a singleton that captured its own gate
        // would answer after an operator switched this module off.
        const service = lazyPort<PromotionService>(ctx, 'promotionService');
        return {
          finalizeUsage: (em, input) => service.finalizeUsage(em, input),
        };
      })
      .singleton(),
  );

  ctx.di.providePort<PromotionApplyPort>(
    'promotionService',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: PromotionsCradle) =>
          new PromotionService(
            emFactory,
            // Every argument up to and including `commandBus` is required
            // (issues #164, #251, #1844 and #2474): each is resolved for every
            // composition, so the type no longer says otherwise. `auditLogger` and
            // `actionRegistry` follow, and are the only two with a default —
            // both are genuine defaults (a console sink, the built-in action
            // catalogue), not gates an omission opens.
            lazyPort<CatalogPromoAttributePort>(ctx, 'catalogPromoAttributePort'),
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            lazyPort<DictionaryValidator>(ctx, 'dictionaryValidator'),
            async (orgId: string) =>
              (
                await ctx
                  .cradle<PromotionsCradle>()
                  .organizationReadPort.loadEffectiveOrganization(orgId)
              )?.status ?? null,
            commandBus,
          ),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    const {
      promotionCouponService,
      promotionRuleStore,
      promotionStatsService,
      requireAdmin,
      promotionRuleTargets,
    } = ctx.cradle<PromotionsCradle>();
    await registerPromotionRoutes(app, {
      // Lazily, even though the module owns this port: route *registration* runs
      // inside `buildServer` whatever the module's effective state is, so
      // destructuring the gate here would stop the next start instead of
      // stopping the routes (D-40).
      promotionService: lazyPort<PromotionService>(ctx, 'promotionService'),
      couponService: promotionCouponService,
      ruleStore: promotionRuleStore,
      statsService: promotionStatsService,
      requireAdmin,
      catalogPromoAttributes: lazyPort<CatalogPromoAttributePort>(
        ctx,
        'catalogPromoAttributePort',
      ),
      ruleTargets: promotionRuleTargets,
      nameStats: (stats, adminUserId) =>
        nameStatsBreakdown(
          stats,
          {
            targets: promotionRuleTargets,
            customers: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            mayReadCustomers: async (reader) =>
              permissionsNotHeld(
                ['customers:read'],
                await lazyPort<PermissionReadPort>(ctx, 'permissionService').listPermissions(reader),
              ).length === 0,
          },
          adminUserId,
        ),
      timeZone: async () =>
        salesChannelTimeZoneFor(
          (id) =>
            ctx
              .cradle<PromotionsCradle>()
              .settingsReadPort.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, promotionTimeZoneResponseSchema.shape.data.shape.timeZone),
          (await lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getSystemDefault()).id,
        ),
    });
  });

  /**
   * This module's rows carry a currency code, so it answers "who still points at
   * this currency?" about its own tables (feature 077, D-87), where the owner used
   * to count them with SQL naming this module's tables.
   *
   * A **contribution** hook: it pushes an inert descriptor into `currencyReferenceRegistry`,
   * an ungated registry, and carries no presence probe (D-62/D-68). Probing
   * would be wrong in the dangerous direction — a switched-off module still owns
   * the rows, so its currency must still refuse the delete, which is the
   * enumeration policy the registry states.
   */
  ctx.onBoot(() => {
    registerPromotionCurrencyReferences(
      lazyPort<DictionaryReferenceRegistryPort>(ctx, 'currencyReferenceRegistry'),
      ctx.cradle<PromotionsCradle>().emFactory,
    );
  });
  /**
   * `specs/192-organization-merge/` T049 — this module's part of an
   * Organization merge: the loser's promotions and usages move to the survivor
   * and its per-Organization usage counters are summed into the survivor's, in
   * the `records` phase, through `promotion.merge_reassign`. Registration only;
   * the platform's runner calls it.
   */
  ctx.merge.participate(
    'organization',
    PROMOTIONS_MERGE_PARTICIPATION_KEY,
    new PromotionOrganizationMergeParticipant({
      emFactory: () => ctx.cradle<PromotionsCradle>().emFactory(),
      commandBus: () => ctx.cradle<PromotionsCradle>().commandBus,
    }),
  );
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
 *
 * Six classes, and `promotion_usages` is the one that had to be shown to keep a
 * foreign key without a named export (D-169): `promotion_usages_order_fk` runs
 * into `orders.id`, and a constraint is between two column names — it needs the
 * **table**, never the class. Nothing another module can legitimately do with
 * `PromotionUsage` is lost. D-32 forbids an ORM relation into it; what `orders`
 * actually needs is the *method* placement calls, which leaves this package as
 * `PromotionUsageFinalizer` on the type-only `./ports` subpath.
 */
export const entities = [
  Promotion,
  PromotionRuleEntity,
  PromotionCoupon,
  CouponBatch,
  PromotionUsage,
  PromotionUsageCounter,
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
}> = [
  { entityType: 'promotion', table: 'sales_channel_promotions', entityIdColumn: 'promotion_id' },
];
