import type {
  OrderStatusInUseReference,
  OrderStatusReferenceRegistryPort,
  OrderStatusReferenceSource,
} from '@endora-commerce/contracts';

/** Answers whether a module is effectively present (both axes, Principle XVII). */
export type ModulePresenceProbe = (moduleId: string) => boolean;

/** What `OrderStatusGraphService` asks before it deletes a status. */
export interface OrderStatusReferenceFinder {
  findReferences(statusCode: string): Promise<OrderStatusInUseReference[]>;
}

/**
 * `orderStatusReferenceRegistry` (issue #3976) — who still names an order
 * status as the one an order is moved to. `payment_methods` and
 * `delivery_methods` push a source each from a contribution-only boot hook;
 * `OrderStatusGraphService.deleteStatus` walks it and refuses the delete while
 * any source answers a hit. This module imports neither contributor.
 *
 * **Enumeration policy: skipped while the contributing module is absent**
 * (D-39's default, and the reference registries' exception does not apply).
 * Those honour an absent contributor because deleting the referenced row
 * underneath it loses data on reactivation: a broken image, a dangling
 * currency. Here nothing is lost. A method that comes back naming a deleted
 * status is answered by what issue #3976's first part built: the method list
 * shows the status as deleted, the method cannot be saved until another is
 * chosen, and an automatic move to it is not made, with an internal order note
 * saying why. Counting it instead would let a switched-off module hold a
 * status the operator can no longer see the holder of — Constitution XVII's
 * "off behaves as if never installed".
 *
 * The probe defaults to always-present so a unit test that builds its own
 * registry answers about the sources it registered; the composition wires it
 * to the kernel's `effectiveState`.
 */
export class OrderStatusReferenceRegistry implements OrderStatusReferenceRegistryPort, OrderStatusReferenceFinder {
  readonly #entries: Array<{ source: OrderStatusReferenceSource; contributorModuleId: string }> = [];

  constructor(private readonly isPresent: ModulePresenceProbe = () => true) {}

  register(source: OrderStatusReferenceSource, contributorModuleId: string): void {
    if (this.#entries.some((entry) => entry.source === source)) return;
    this.#entries.push({ source, contributorModuleId });
  }

  /** The contributing module of every registered source, in registration order. */
  owners(): readonly string[] {
    return this.#entries.map((entry) => entry.contributorModuleId);
  }

  /**
   * Every present contributor's hits for `statusCode`, ordered by contributing
   * module: the order the modules boot in is not one an operator reads.
   */
  async findReferences(statusCode: string): Promise<OrderStatusInUseReference[]> {
    const present = this.#entries
      .filter((entry) => this.isPresent(entry.contributorModuleId))
      .sort((a, b) => a.contributorModuleId.localeCompare(b.contributorModuleId));
    const answers = await Promise.all(
      present.map(async ({ source, contributorModuleId }) =>
        (await source.findReferences(statusCode)).map((hit) => ({ moduleId: contributorModuleId, ...hit })),
      ),
    );
    return answers.flat();
  }
}
