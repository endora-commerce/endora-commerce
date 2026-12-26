import {
  CRON_EXPRESSION_PROBLEM_MESSAGES,
  ERROR_CODES,
  type CronExpressionProblem,
  type CronExpressionProblemCode,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * Issue #3271 — `400 PRODUCT_FEED_SCHEDULE_INVALID`, a feed schedule that can
 * never run.
 *
 * `details.code` is the problem, which the envelope reads as the refusal token
 * and answers with `errors.PRODUCT_FEED_SCHEDULE_INVALID.<code>` from this
 * module's bundle, in the reader's language — "The hour must be between 0 and
 * 23." rather than one sentence for every way a schedule can be wrong.
 * `details.field` stays, so the form places the sentence under the schedule.
 */
export function scheduleInvalidError(problem: CronExpressionProblem, field = 'schedule.cron'): HttpError {
  return new HttpError(400, ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID, CRON_EXPRESSION_PROBLEM_MESSAGES[problem.code], {
    field,
    code: problem.code,
    ...(problem.field !== null ? { cronField: problem.field } : {}),
  });
}

/**
 * The problem a write schema's refusal carries in its `params` (see
 * `cronExpressionWriteSchema`), or `null` for any other issue.
 */
export function scheduleProblemOfIssue(issue: unknown): CronExpressionProblem | null {
  const params = (issue as { params?: { code?: unknown; token?: unknown; cronField?: unknown } } | undefined)?.params;
  if (params?.code !== ERROR_CODES.PRODUCT_FEED_SCHEDULE_INVALID) return null;
  if (typeof params.token !== 'string' || !(params.token in CRON_EXPRESSION_PROBLEM_MESSAGES)) return null;
  return {
    code: params.token as CronExpressionProblemCode,
    field: typeof params.cronField === 'string' ? (params.cronField as CronExpressionProblem['field']) : null,
  };
}
