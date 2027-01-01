import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';

/**
 * The order statuses a delivery method names, checked on save (issue #3976).
 *
 * Against the shop's own statuses, as `orders` answers them
 * (`OrderReadPort.listStatusDefinitions`) — never the seeded enum this module
 * used to carry a copy of, which accepted no status the shop added and every
 * seeded status the shop deleted.
 *
 * - A status the shop does not have is a `422 VALIDATION_FAILED` naming the
 *   field, so the form can say which picker to change.
 * - While `orders` cannot answer (`known` is `null`), a save that keeps every
 *   stored status passes — an operator may still rename or deactivate a method —
 *   and a save that changes one is refused `503 ORDER_STATUSES_UNAVAILABLE`:
 *   nothing can say whether the new status exists.
 *
 * `references` are the statuses the save would store: `value` is what the row
 * will hold, `stored` what it holds now (`null` for a new row), `sent` whether
 * the caller named it (a new row's default is not a change the caller asked for).
 */
export interface OrderStatusReference {
  readonly field: string;
  readonly value: string;
  readonly stored: string | null;
  readonly sent: boolean;
}

export function assertOrderStatusReferences(
  references: readonly OrderStatusReference[],
  known: ReadonlySet<string> | null,
): void {
  if (known === null) {
    const changed = references.find((r) => r.sent && r.value !== r.stored);
    if (changed) {
      throw new HttpError(
        503,
        ERROR_CODES.ORDER_STATUSES_UNAVAILABLE,
        'The order statuses cannot be read right now, so an order status of this method cannot be changed. ' +
          'Save it with its order statuses as they are, or try again later.',
        { code: 'change_status', field: changed.field },
      );
    }
    return;
  }
  const unknown = references.filter((r) => !known.has(r.value));
  if (unknown.length === 0) return;
  throw new HttpError(
    422,
    ERROR_CODES.VALIDATION_FAILED,
    unknown.length === 1
      ? `The order status "${unknown[0]!.value}" does not exist. Choose another status.`
      : 'Some of the order statuses do not exist. Choose other statuses.',
    unknown.map((r) => ({ path: r.field, issue: `Unknown order status "${r.value}".` })),
  );
}
