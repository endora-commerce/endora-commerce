import type { ProductSelectionRule } from './product-feeds.js';
import type { PromotionRule } from './promotions.js';

/**
 * How many values an operator of a rule condition takes (issue #3808).
 *
 * The rule trees store `values` as a list whatever the operator, and the engines read the first
 * value, or the first two, and ignore the rest. A **write** whose condition holds more than its
 * operator reads is refused, because it says something else than it does. A stored rule is not
 * held to this: it loads and works as before, so the check is not part of the rule schemas.
 */
export const RULE_VALUE_PROBLEM_CODES = ['too_many_values', 'two_values_needed', 'not_a_number'] as const;
export type RuleValueProblemCode = (typeof RULE_VALUE_PROBLEM_CODES)[number];

export interface RuleValueProblem {
  code: RuleValueProblemCode;
  /** The built-in field, attribute or custom field the condition is about. */
  field: string;
  op: string;
}

interface ConditionLike {
  field: { kind: string; key?: string; attributeKey?: string; fieldKey?: string };
  op: string;
  values: ReadonlyArray<string | number | boolean>;
}

/** The operators that compare with one value, whatever the field. */
const ONE_VALUE_OPS: ReadonlySet<string> = new Set(['gt', 'gte', 'lt', 'lte']);
const EQUALITY_OPS: ReadonlySet<string> = new Set(['eq', 'neq']);
const NUMBER = /^-?\d+(\.\d+)?$/;

function isNumber(value: string | number | boolean): boolean {
  return typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' && NUMBER.test(value.trim());
}

function conditionProblem(
  condition: ConditionLike,
  numericField: string,
  oneValueOnly: (condition: ConditionLike, numeric: boolean) => boolean,
): RuleValueProblem | null {
  const { field, op, values } = condition;
  const numeric = field.kind === 'builtin' && field.key === numericField;
  const problem = (code: RuleValueProblemCode): RuleValueProblem => ({
    code,
    field: field.key ?? field.attributeKey ?? field.fieldKey ?? '',
    op,
  });
  if (op === 'between' && values.length !== 2) return problem('two_values_needed');
  if (values.length > 1 && (ONE_VALUE_OPS.has(op) || oneValueOnly(condition, numeric))) return problem('too_many_values');
  if (numeric && !values.every(isNumber)) return problem('not_a_number');
  return null;
}

type RuleLike = { kind: 'all' } | ({ kind: 'condition' } & ConditionLike) | { kind: 'group'; children: RuleLike[] };

function firstProblem(rule: RuleLike, check: (condition: ConditionLike) => RuleValueProblem | null): RuleValueProblem | null {
  if (rule.kind === 'condition') return check(rule);
  if (rule.kind !== 'group') return null;
  for (const child of rule.children) {
    const found = firstProblem(child, check);
    if (found) return found;
  }
  return null;
}

/**
 * The first condition of a promotion rule whose values do not fit its operator, or `null`.
 *
 * *Is* and *is not* on a list field (payment method, customer group, …) or on text take several
 * values and mean "one of them": the engine reads them all. On the cart total they take one.
 */
export function promotionRuleValueProblem(rule: PromotionRule): RuleValueProblem | null {
  return firstProblem(rule, (condition) =>
    conditionProblem(condition, 'cartTotal', ({ op }, numeric) => numeric && EQUALITY_OPS.has(op)),
  );
}

/**
 * The first condition of a feed's selection rule whose values do not fit its operator, or `null`.
 * A feed reads only the first value of *is*, *is not*, *contains* and *starts with*; a category
 * condition reads them all.
 */
export function productSelectionRuleValueProblem(rule: ProductSelectionRule): RuleValueProblem | null {
  return firstProblem(rule, (condition) =>
    conditionProblem(
      condition,
      'price',
      ({ field, op }) =>
        field.key !== 'category' && (EQUALITY_OPS.has(op) || op === 'contains' || op === 'startsWith'),
    ),
  );
}
