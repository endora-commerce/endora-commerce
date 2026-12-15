import { testChannelBridges } from './channel-bridges.js';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import type {
  AddressReadPort,
  CartWritePort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  DeliveryMethodReadPort,
  InventoryFulfilmentPlanningPort,
  InventoryStockReadPort,
  OrganizationDetailsPort,
  PaymentMethodReadPort,
} from '@endora-commerce/contracts';
import { resolveAllocations, resolveEffectiveFulfilmentStrategy } from '@endora-commerce/contracts';
// **`dist`, not `src`** (feature 146; the `Invoice` precedent below, D-160.6.1).
// This specifier value-imports `customer_accounts`' `CustomerAccount` entity, and
// `QuoteRequestAccountPolicy` is `@TransitivelyScoped('CustomerAccount', …)`, so a
// second, source-evaluated `CustomerAccount` class beside the one the ORM
// registered out of `dist` is an ambiguity `assertTransitiveParentsResolve`
// refuses at ORM init.
import { CustomerAccountReadService } from '../../../packages/modules/customer_accounts/dist/backend/services/customer-account-ports.js';
import { twoFactorEnrolmentsFor } from './two-factor-enrolments.js';
import { OrganizationDetailsService } from '../../../packages/modules/organizations/src/backend/services/organization-details-port.js';
import { OrganizationRestrictionService } from '../../../packages/modules/organizations/src/backend/services/organization-restriction-service.js';
import { CatalogProductReadService } from '../../../packages/modules/catalog/dist/backend/services/catalog-product-read.service.js';
import { ProductAvailabilityService } from '../../../packages/modules/catalog/dist/backend/services/product-availability.service.js';
import { AddressReadService } from '../../../packages/modules/addresses/src/backend/services/address-ports.js';
import { DeliveryMethodReadService } from '../../../packages/modules/delivery_methods/src/backend/services/delivery-method-read-port.js';
import { PaymentMethodReadService } from '../../../packages/modules/payment_methods/src/backend/services/payment-method-read-port.js';
import { InventoryStockReadService } from '../../../packages/modules/inventory/src/backend/services/inventory-read-port.js';
import { InventoryReservationApplyService } from '../../../packages/modules/inventory/src/backend/services/inventory-reservation-apply-port.js';
// **`dist`, not `src`** (issue #2501; the `Invoice` precedent below,
// D-160.6.1). This specifier value-imports `carts`' `Cart` entity, and `CartAuditEntry` is
// `@TransitivelyScoped('Cart', …)`, so a second, source-evaluated `Cart` class
// beside the one the ORM registered out of `dist` is an ambiguity
// `assertTransitiveParentsResolve` refuses at ORM init.
import { CartPlacementApplyService } from '../../../packages/modules/carts/dist/backend/services/cart-placement-apply-port.js';
// **`dist`** — the instance is handed to the `dist` `CartPlacementApplyService`
// above, whose constructor type is the `dist` class (it has private members).
import { CartLinePricing } from '../../../packages/modules/carts/dist/backend/services/cart-line-pricing.js';
import { PricingService } from '../../../packages/modules/price_lists/src/backend/services/pricing-service.js';
import { PriceListService } from '../../../packages/modules/price_lists/src/backend/services/price-list-service.js';
import { neighbourReadPorts } from './price-list-neighbour-ports.js';
// **`dist`, not `src`** — the `Cart` reason above (issue #2501).
import { CartReadService } from '../../../packages/modules/carts/dist/backend/services/cart-read-port.js';
// **`dist`, not `src`** (feature 080, T040b, batch four; D-160.6.1). This
// specifier's target value-imports `invoices`' `Invoice` entity, so importing it
// from the package's source evaluates that decorated class a second time, beside
// the copy the ORM registered out of `dist`. `KsefSubmission` is
// `@TransitivelyScoped('Invoice', …)` and the platform resolves a chain by class
// **name**, so two `Invoice` classes are an ambiguity `assertTransitiveParentsResolve`
// refuses at ORM init — `UnresolvableTenantParentError` inside `setupBackendServer`,
// which takes every test file in the process with it. `dist` is the same module
// instance the composed platform holds, so there is one class and the assertions
// below are about the entity the ORM knows.
import { InvoicePlacementApplyService } from '../../../packages/modules/invoices/dist/backend/services/invoice-placement-apply-port.js';
import { PaymentPlacementApplyService } from '../../../packages/modules/payments/src/backend/services/payment-placement-apply-port.js';
import type { OrderServiceNeighbourPorts } from '../../../packages/modules/orders/src/backend/services/order-service.js';
import type { BackendServerHandle } from './test-server.js';
import { EventBus } from '@endora-commerce/platform/events';
import { SalesChannelMembershipService } from '../../src/kernel/sales-channels/sales-channel-membership.service.js';
import { SalesChannel, type ResolvedChannel } from '@endora-commerce/platform/kernel';

/**
 * The neighbouring modules' ports an `orders` service needs when a test builds
 * it by hand (feature 075, Phase C).
 *
 * Modelled on `price-list-neighbour-ports.ts` and `customer-account-ports.ts`:
 * the **real** implementations rather than stubs, because they are the classes
 * the container registers, so a hand-built service exercises the same read path
 * the composed one does. What the container adds on top is the effective-state
 * gate, and a test that wants the 503 flips module state against the shared
 * harness instead of substituting a fake here.
 */
export function ordersNeighbourPorts(emFactory: () => EntityManager): {
  customerAccountRead: CustomerAccountReadPort;
  organizationDetails: OrganizationDetailsPort;
  catalogProductRead: CatalogProductReadPort;
} {
  return {
    customerAccountRead: new CustomerAccountReadService(
      emFactory,
      twoFactorEnrolmentsFor(emFactory, 'customer'),
    ),
    organizationDetails: new OrganizationDetailsService(emFactory),
    catalogProductRead: new CatalogProductReadService(emFactory),
  };
}

/**
 * `carts`' write surface, taken off the booted container rather than rebuilt.
 *
 * Unlike the three above, this one is not a thin wrapper over an
 * `EntityManager`: `cartWritePort` delegates to the composed `CartService`,
 * which carries the pricing engine, the Redis recompute cache and the
 * sales-channel resolution. Reconstructing that in a test rig would be a
 * second composition, and it would drift.
 */
export function cartWritePortOf(h: BackendServerHandle): CartWritePort {
  return (h.container.cradle as unknown as { cartWritePort: CartWritePort }).cartWritePort;
}

/**
 * The whole group `OrderService` requires (feature 075).
 *
 * The two method catalogues are accessors on the port side because their
 * owners are deactivatable; a rig that is not testing an off state hands back
 * a live one, and a rig that *is* flips module state against the shared
 * harness, which makes the accessor answer for itself.
 */
export function orderServiceNeighbours(
  emFactory: () => EntityManager,
): OrderServiceNeighbourPorts {
  const base = ordersNeighbourPorts(emFactory);
  // The two method catalogues answer `isAvailableInChannel` from the bridge, so
  // they are given the kernel's own membership service over this rig's
  // `EntityManager` — the reads only; nothing here mutates a membership, which
  // is why a throwaway bus and no audit sink are enough. Every caller of this
  // helper has booted a server or run `setupTestDb()`, either of which has
  // declared the bridges the service resolves.
  const channelMembership = new SalesChannelMembershipService(emFactory, new EventBus());
  const deliveryMethodRead: DeliveryMethodReadPort = new DeliveryMethodReadService(
    emFactory,
    channelMembership,
  );
  const paymentMethodRead: PaymentMethodReadPort = new PaymentMethodReadService(
    emFactory,
    channelMembership,
  );
  const addressRead: AddressReadPort = new AddressReadService(emFactory);
  return {
    organizationDetails: base.organizationDetails,
    customerAccountRead: base.customerAccountRead,
    catalogProductRead: base.catalogProductRead,
    // Feature 163 — the real availability service over this rig's
    // `EntityManager`, so a hand-built placement refuses an unavailable line as
    // the composed one does. The channel record is read off the same manager.
    catalogProductAvailability: new ProductAvailabilityService(emFactory, channelMembership, {
      getById: async (id: string) => {
        const channel = await emFactory().findOne(SalesChannel, { id });
        return channel
          ? ({ ...channel, languages: [...channel.languages] } as unknown as ResolvedChannel)
          : null;
      },
    }),
    addressRead,
    deliveryMethodRead: () => deliveryMethodRead,
    paymentMethodRead: () => paymentMethodRead,
    // The Organization's method allow-lists placement refuses against. The
    // real service, so a hand-built `OrderService` reads the same link rows
    // the composed one does.
    organizationRestriction: new OrganizationRestrictionService(emFactory),
    // Feature 080, T048 — the three seams placement used to spell with another
    // module's entity class. The real implementations, like every other port
    // here: they are the classes the container registers, so a hand-built
    // service takes the same statements the composed one does. What the
    // container adds is the effective-state gate, and a rig that wants the
    // 503 flips module state against the shared harness.
    // Its price check runs the engine the composed `carts` resolves, over this
    // rig's `EntityManager`, so a hand-built placement refuses a stale line
    // price exactly as the composed one does.
    cartPlacementApply: new CartPlacementApplyService(
      emFactory,
      new CartLinePricing(
        // D-287 P0 — the engine reads the basket customer's own group, so the
        // rig hands it `customer_accounts`' read port as the composition does.
        // Feature 160 — the price-book engine, as the composition runs it.
        new PricingService(
          emFactory,
          undefined,
          neighbourReadPorts(emFactory),
          new CustomerAccountReadService(emFactory, twoFactorEnrolmentsFor(emFactory, 'customer')),
          { channelBridge: priceListChannelBridge() },
        ),
        {
          resolveDisplayMode: (input) =>
            new PriceListService(emFactory, undefined, neighbourReadPorts(emFactory)).resolveDisplayMode(input),
        },
        base.organizationDetails,
      ),
      base.catalogProductRead,
      // Issue #648 — the read the cart-approval gate is judged from: the
      // owner's `carts.order_without_approval` (`specs/170-organization-roles/`
      // R-25). A hand-built rig has no role cache to judge it with, and its
      // buyers hold the *Member* default, so it answers as that default does;
      // the refusal itself is driven over the composed server
      // (`test/integration/orders/place-order-cart-approval.test.ts`).
      { permissions: { can: async (_subject, code) => code === 'carts.order_without_approval' } },
    ),
    cartRead: new CartReadService(emFactory),
    // An accessor, because `invoices` is switchable. A rig that wants the
    // degrade returns `null` from it — the same shape `inventory` has below,
    // and the same reason.
    invoicePlacementApply: () => new InvoicePlacementApplyService(),
    // An accessor, because `quote_requests` is switchable. `null` is the
    // degrade and the default here: these rigs place orders from baskets no
    // quote filled, so there is no claim to vouch for.
    quoteRequestRead: () => null,
    // Feature 162 — asked only for a vouched quote source, which these rigs
    // never have; it answers the target bag unchanged.
    customFieldCarry: () => ({
      plan: async ({ targetValues }) => ({ values: { ...targetValues }, carried: [], skipped: [] }),
    }),
    // A value and not an accessor, because `payments` has no degrade even though
    // it is switchable (D-179): there is no order without a record of what is
    // owed. A rig that wants the absent owner hands in a double that throws
    // `ModuleDisabledError`, which is what the gated registration does.
    paymentPlacementApply: new PaymentPlacementApplyService(),
    // D-94.4 — the two `inventory` ports the reservation runs on, live. A rig
    // that wants the module *off* returns `null` from this accessor (or flips
    // module state against the shared harness), which is what makes the
    // `degrades-without` declaration testable at all: before the port existed,
    // placement reached `inventory` through dynamic imports and there was
    // nothing for a test to withhold.
    inventory: () => ({
      stockRead: new InventoryStockReadService(emFactory) satisfies InventoryStockReadPort,
      planning: {
        resolveEffectiveStrategy: resolveEffectiveFulfilmentStrategy,
        planAllocations: resolveAllocations,
      } satisfies InventoryFulfilmentPlanningPort,
      // Feature 080, T048 — the reservation itself, which `orders` performed
      // with that module's two entity classes until the conversion. The real
      // implementation, under the same accessor and the same presence answer as
      // the two above.
      reservationApply: new InventoryReservationApplyService(),
    }),
  };
}

/**
 * Feature 160 — the `price-list` bridge's sanctioned subquery for a hand-built
 * engine, from the process registry the composed server filled (the table name
 * is the owner's registration, not a copy here).
 */
export function priceListChannelBridge(): {
  entityIdsInChannelSubquery(channelId: string, entityType: 'price-list'): { sql: string; params: string[] };
} {
  return {
    entityIdsInChannelSubquery(channelId) {
      const bridge = testChannelBridges().require('price-list');
      return {
        sql: `select "${bridge.entityIdColumn}" from "${bridge.table}" where "sales_channel_id" = ?`,
        params: [channelId],
      };
    },
  };
}

/**
 * The composed Command Bus, for a suite that builds its own `OrderService`
 * (issue #1887). A placement is the `order.place` Command since then, and
 * `CommandBus.run` refuses without an ambient TenantContext — fail-closed,
 * Principle XI. Production places from a request, which has one; these suites
 * place from a bare test body, so such a call runs as the system, under a named
 * reason, while a call that already has a context keeps its own actor.
 */
export function orderPlacementCommandBus(h: {
  readonly container: { resolve<T>(name: string): T };
}): Pick<CommandBus, 'run'> {
  const bus = h.container.resolve<CommandBus>('commandBus');
  return {
    run: (command) =>
      getTenantContext()
        ? bus.run(command)
        : withSystemScope('test: an orders suite placing through its own OrderService', () => bus.run(command)),
  };
}

