import { describe, expect, it } from 'vitest';
import type { ProductSelectionRule } from './product-feeds.js';
import type { PromotionRule } from './promotions.js';
import { productSelectionRuleValueProblem, promotionRuleValueProblem } from './rule-values.js';

type Condition = Extract<PromotionRule, { kind: 'condition' }>;
type FeedCondition = Extract<ProductSelectionRule, { kind: 'condition' }>;
const cart = (op: Condition['op'], values: Condition['values']): PromotionRule => ({
  kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op, values,
});
const feed = (field: FeedCondition['field'], op: FeedCondition['op'], values: FeedCondition['values']): ProductSelectionRule => ({
  kind: 'condition', field, op, values,
});

describe('promotionRuleValueProblem', () => {
  it.each(['gt', 'gte', 'lt', 'lte', 'eq', 'neq'] as const)('refuses two values for %s on the cart total', (op) => {
    expect(promotionRuleValueProblem(cart(op, [500, 50]))).toEqual({ code: 'too_many_values', field: 'cartTotal', op });
    expect(promotionRuleValueProblem(cart(op, [500.5]))).toBeNull();
  });

  it.each([[[]], [[1]], [[1, 2, 3]]])('refuses %j for between', (values) => {
    expect(promotionRuleValueProblem(cart('between', values))?.code).toBe('two_values_needed');
  });

  it('refuses text that is no number, and takes a number sent as text', () => {
    expect(promotionRuleValueProblem(cart('gte', ['500,50']))?.code).toBe('not_a_number');
    expect(promotionRuleValueProblem(cart('between', ['', 5]))?.code).toBe('not_a_number');
    expect(promotionRuleValueProblem(cart('gte', ['500.50']))).toBeNull();
  });

  it('leaves "is" with several choices of a list field alone', () => {
    const rule: PromotionRule = { kind: 'condition', field: { kind: 'builtin', key: 'paymentMethod' }, op: 'eq', values: ['card', 'transfer'] };
    expect(promotionRuleValueProblem(rule)).toBeNull();
  });

  it('finds a condition inside groups', () => {
    const rule: PromotionRule = { kind: 'group', op: 'AND', children: [{ kind: 'all' }, { kind: 'group', op: 'OR', children: [cart('gte', [1]), cart('lt', [1, 2])] }] };
    expect(promotionRuleValueProblem(rule)).toMatchObject({ op: 'lt' });
  });
});

describe('productSelectionRuleValueProblem', () => {
  it('refuses several values wherever a feed reads only the first', () => {
    expect(productSelectionRuleValueProblem(feed({ kind: 'builtin', key: 'price' }, 'gte', [10, 5]))?.code).toBe('too_many_values');
    expect(productSelectionRuleValueProblem(feed({ kind: 'builtin', key: 'status' }, 'eq', ['active', 'inactive']))?.code).toBe('too_many_values');
    expect(productSelectionRuleValueProblem(feed({ kind: 'attribute', attributeKey: 'colour' }, 'contains', ['a', 'b']))).toEqual({ code: 'too_many_values', field: 'colour', op: 'contains' });
    expect(productSelectionRuleValueProblem(feed({ kind: 'builtin', key: 'createdAt' }, 'between', ['2026-01-01']))?.code).toBe('two_values_needed');
  });

  it('leaves lists, categories and value-less operators alone', () => {
    expect(productSelectionRuleValueProblem(feed({ kind: 'builtin', key: 'status' }, 'in', ['active', 'inactive']))).toBeNull();
    expect(productSelectionRuleValueProblem(feed({ kind: 'builtin', key: 'category' }, 'eq', ['a', 'b']))).toBeNull();
    expect(productSelectionRuleValueProblem(feed({ kind: 'builtin', key: 'brand' }, 'isSet', []))).toBeNull();
    expect(productSelectionRuleValueProblem({ kind: 'all' })).toBeNull();
  });
});
