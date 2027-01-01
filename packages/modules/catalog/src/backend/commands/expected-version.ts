import { ERROR_CODES, type AggregateCommandOptions } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * The shape every `catalog` aggregate port asks of `expectedVersion`
 * (issue #1999): absent, or a non-negative safe integer. Anything else is
 * refused `422 VALIDATION_FAILED` before the method reads or writes anything.
 * The Product port then uses the value as the product's version token; the
 * Category port ignores it, since a category has no version (research R-5),
 * but refuses the same malformed values, so the sibling ports answer alike.
 */
export function assertExpectedVersionShape(options: AggregateCommandOptions): void {
  const { expectedVersion } = options;
  if (expectedVersion === undefined) return;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
    throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'expectedVersion must be a non-negative integer.', [
      { path: 'expectedVersion', issue: 'invalid_type' },
    ]);
  }
}
