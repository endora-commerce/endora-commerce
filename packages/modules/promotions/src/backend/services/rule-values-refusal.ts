import { isDeepStrictEqual } from 'node:util';
import { ERROR_CODES, promotionRuleValueProblem, type PromotionRule } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Refuses a rule whose condition holds values its operator does not read (issue #3808), with
 * `400 PROMOTION_RULE_VALUES_INVALID`. The rule already stored, sent back unchanged, is not
 * refused: a client that renames a promotion is not writing a rule.
 */
export function assertRuleValues(rule: PromotionRule | null | undefined, stored?: PromotionRule | null): void {
  if (!rule || isDeepStrictEqual(rule, stored)) return;
  const problem = promotionRuleValueProblem(rule);
  if (problem === null) return;
  throw new HttpError(
    400,
    ERROR_CODES.PROMOTION_RULE_VALUES_INVALID,
    `The values of the condition on ${problem.field} do not fit its operator ${problem.op}.`,
    { code: problem.code, ruleField: problem.field, op: problem.op },
  );
}
