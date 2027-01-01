import { describe, expect, it } from 'vitest';
import { returnShippingCost, type ReturnCostFacts } from './return-cost.js';

/**
 * Issue #3896 — who pays for sending the goods back: what the customer is told, and what the case
 * records, from one rule, so the two never disagree.
 */
describe('returnShippingCost', () => {
  const facts = (over: Partial<ReturnCostFacts>): ReturnCostFacts => ({
    kind: 'return',
    consumerWithdrawal: false,
    freeReturnEligible: false,
    setting: 'unstated',
    ...over,
  });

  describe("a consumer's withdrawal: the setting decides", () => {
    it.each([
      ['unstated', false, null, 'customer'],
      ['unstated', true, null, 'shop'],
      ['customer', false, 'customer', 'customer'],
      ['customer', true, 'customer', 'customer'],
      ['shop', false, 'shop', 'shop'],
      ['shop', true, 'shop', 'shop'],
    ] as const)('setting %s, free window %s: states %s, records %s', (setting, free, stated, recorded) => {
      expect(returnShippingCost(facts({ consumerWithdrawal: true, freeReturnEligible: free, setting }))).toEqual({
        stated,
        recorded,
      });
    });
  });

  describe("the shop's own return: the free window gives the shop, otherwise the setting; nothing is said while the setting is unstated", () => {
    it.each([
      ['unstated', false, null, 'customer'],
      ['unstated', true, null, 'shop'],
      ['customer', false, 'customer', 'customer'],
      ['customer', true, 'shop', 'shop'],
      ['shop', false, 'shop', 'shop'],
      ['shop', true, 'shop', 'shop'],
    ] as const)('setting %s, free window %s: states %s, records %s', (setting, free, stated, recorded) => {
      expect(returnShippingCost(facts({ freeReturnEligible: free, setting }))).toEqual({ stated, recorded });
    });
  });

  describe('a complaint: never stated', () => {
    it.each([
      ['unstated', false, 'customer'],
      ['customer', false, 'customer'],
      ['shop', false, 'shop'],
      ['unstated', true, 'shop'],
      ['customer', true, 'shop'],
    ] as const)('setting %s, free window %s: records %s', (setting, free, recorded) => {
      for (const consumerWithdrawal of [false, true]) {
        expect(
          returnShippingCost(facts({ kind: 'complaint', consumerWithdrawal, freeReturnEligible: free, setting })),
        ).toEqual({ stated: null, recorded });
      }
    });
  });

  it('never records a bearer that contradicts what it states', () => {
    for (const kind of ['return', 'complaint'] as const) {
      for (const consumerWithdrawal of [false, true]) {
        for (const freeReturnEligible of [false, true]) {
          for (const setting of ['unstated', 'customer', 'shop'] as const) {
            const { stated, recorded } = returnShippingCost({ kind, consumerWithdrawal, freeReturnEligible, setting });
            if (stated !== null) expect(recorded).toBe(stated);
          }
        }
      }
    }
  });
});
