import type {
  FulfilmentLayer,
  InventoryOrderabilityPort,
  OrderableLineInput,
  OrderableLineShortage,
  OrganizationDetailsPort,
} from '@endora-commerce/contracts';

export interface CartLineStockDeps {
  /** Whether `inventory` is on; asked per call. Off, an order is placed without a stock check. */
  isPresent: () => boolean;
  orderability: InventoryOrderabilityPort;
  organizations: Pick<OrganizationDetailsPort, 'findById'>;
}

/**
 * Which lines of a basket an order would be refused for, by `key`: `inventory`'s answer, asked with
 * the buyer's organization as the placement asks. Every way into the basket goes through it (the
 * basket and checkout, quick order, a saved list, ordering again), so they cannot disagree.
 */
export class CartLineStock {
  constructor(private readonly deps: CartLineStockDeps) {}

  async shortagesFor(
    basket: { salesChannelId: string | null | undefined; organizationId: string | null | undefined },
    lines: readonly OrderableLineInput[],
  ): Promise<Map<string, OrderableLineShortage>> {
    if (lines.length === 0 || !basket.salesChannelId || !this.deps.isPresent()) return new Map();
    const organization = basket.organizationId ? await this.deps.organizations.findById(basket.organizationId) : null;
    const layer: FulfilmentLayer = {
      strategy: organization?.fulfilmentStrategy ?? null,
      warehouseOrder: organization?.fulfilmentStrategyWarehouseOrder ?? null,
    };
    return this.deps.orderability.shortagesFor({
      salesChannelId: basket.salesChannelId,
      organizationId: basket.organizationId ?? null,
      organization: layer,
      lines,
    });
  }
}
