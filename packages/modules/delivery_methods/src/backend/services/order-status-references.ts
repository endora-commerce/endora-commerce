import {
  ERROR_CODES,
  orderStatusReferenceRefusal,
  type KnownOrderStatuses,
  type OrderStatusReference,
} from '@endora-commerce/contracts';
import { HttpError, localizableError } from '@endora-commerce/platform/http';

export type { KnownOrderStatuses, OrderStatusReference };

const MODULE_ID = 'delivery_methods';

/**
 * The order statuses a delivery method names, checked on save (issue #3976).
 *
 * The rules are `orderStatusReferenceRefusal`'s in `@endora-commerce/contracts`,
 * shared with the other method module; this raises what it answers. The `503`
 * is translated by its code (`errors.ORDER_STATUSES_UNAVAILABLE.change_status`,
 * in the platform's bundle); each `422` is marked `localizableError`, so the
 * envelope answers it in the reader's language from this module's
 * `orderStatusRefusals.*`.
 */
export function assertOrderStatusReferences(
  references: readonly OrderStatusReference[],
  known: KnownOrderStatuses | null,
): void {
  const refusal = orderStatusReferenceRefusal(references, known);
  if (refusal === null) return;
  if (refusal.kind === 'unavailable') {
    throw new HttpError(503, ERROR_CODES.ORDER_STATUSES_UNAVAILABLE, refusal.message, {
      code: 'change_status',
      field: refusal.field,
    });
  }
  throw localizableError(new HttpError(422, ERROR_CODES.VALIDATION_FAILED, refusal.message, refusal.details), {
    moduleId: MODULE_ID,
    key: refusal.messageKey,
    ...(refusal.params ? { params: refusal.params } : {}),
  });
}
