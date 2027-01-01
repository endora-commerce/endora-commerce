import { isDeepStrictEqual } from 'node:util';
import { ERROR_CODES, productSelectionRuleValueProblem, type ProductSelectionRule } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Refuses a selection rule whose condition holds values its operator does not read (issue #3808),
 * with `400 PRODUCT_FEED_RULE_VALUES_INVALID`. The rule the feed already has, sent back unchanged,
 * is not refused, as with its schedule.
 */
export function assertSelectionRuleValues(rule: ProductSelectionRule, stored?: ProductSelectionRule): void {
  if (isDeepStrictEqual(rule, stored)) return;
  const problem = productSelectionRuleValueProblem(rule);
  if (problem === null) return;
  throw new HttpError(
    400,
    ERROR_CODES.PRODUCT_FEED_RULE_VALUES_INVALID,
    `The values of the condition on ${problem.field} do not fit its operator ${problem.op}.`,
    { field: 'selectionRule', code: problem.code, ruleField: problem.field, op: problem.op },
  );
}
