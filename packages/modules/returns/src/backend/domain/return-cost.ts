import type { ReturnCostBearer, ReturnShippingCostSetting } from '@endora-commerce/contracts';

/** What decides who pays for sending a case's goods back (issue #3896). */
export interface ReturnCostFacts {
  readonly kind: 'return' | 'complaint';
  /** A consumer's withdrawal from a distance contract (issue #905). */
  readonly consumerWithdrawal: boolean;
  /** Filed inside the shop's free-return window. */
  readonly freeReturnEligible: boolean;
  /** `returns.return_shipping_cost_bearer` of the case's channel. */
  readonly setting: ReturnShippingCostSetting;
}

/** What the customer is told (`null` = nothing), and what the case records as `returnCostBearer`. */
export interface ReturnCost {
  readonly stated: ReturnCostBearer | null;
  readonly recorded: ReturnCostBearer;
}

/**
 * Who pays for sending the goods back (issue #3896): **one rule for what the customer is told and
 * for what the case records**, so that a case never records a bearer that contradicts what its
 * customer read.
 *
 * - A **consumer's withdrawal**: the setting decides. `unstated` tells the consumer nothing, and the
 *   case records what it recorded before the setting existed: the shop within the free-return
 *   window, the customer outside it.
 * - The shop's own **ordinary return**: the free-return window keeps its meaning, so a return filed
 *   inside it is the shop's to pay, said only once the setting is filled in; outside it, the setting decides as above.
 * - A **complaint** never says it — what a complaint costs the customer is not the shop's to
 *   promise in a sentence — and records the ordinary return's rule.
 */
export function returnShippingCost(facts: ReturnCostFacts): ReturnCost {
  const byWindow: ReturnCostBearer = facts.freeReturnEligible ? 'shop' : 'customer';
  const bySetting: ReturnCostBearer | null = facts.setting === 'unstated' ? null : facts.setting;
  if (facts.kind === 'return' && facts.consumerWithdrawal) {
    return { stated: bySetting, recorded: bySetting ?? byWindow };
  }
  // Nothing is said while the setting is `unstated`, even inside the free window: without the
  // setting the customer reads what they read before it existed (coordinator ruling, issue #3896).
  const ordinary: ReturnCost = facts.freeReturnEligible
    ? { stated: bySetting === null ? null : 'shop', recorded: 'shop' }
    : { stated: bySetting, recorded: bySetting ?? 'customer' };
  return facts.kind === 'complaint' ? { stated: null, recorded: ordinary.recorded } : ordinary;
}
