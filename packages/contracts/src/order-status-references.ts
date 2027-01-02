/**
 * The order statuses a payment or delivery method names, checked on save
 * (issue #3976). The rules are published here because `payment_methods` and
 * `delivery_methods` apply the same ones to their own methods; each module turns
 * the refusal this answers into its `HttpError`, with its own bundle for the
 * sentence.
 *
 * Against the shop's own statuses, as `orders` answers them
 * (`OrderReadPort.listStatusDefinitions`, read past `orders`' per-process cache)
 * — never a seeded enum, which accepted no status the shop added and every
 * seeded status the shop deleted.
 *
 * **Only what the save changes is checked**: a value the caller **sent that
 * differs** from the stored one, and on a new method every value it will be
 * created with, **the defaults included**. A stored status the shop has since
 * deleted does not block an unrelated change — a rename, a deactivation — and
 * keeps its warning in the list and the form instead; refusing it would leave a
 * method nobody can save until someone picks a status they did not come to
 * change.
 *
 * - A status the shop does not have is a `422 VALIDATION_FAILED` naming the
 *   field, so the form can say which picker to change; a default the caller
 *   did not send is named as the default.
 * - A **terminal** status as the pending one (`mustNotBeTerminal`) is refused on
 *   the same terms: an order placed straight into a terminal status skips the
 *   steps that lead to it. A stored one gets a warning only.
 * - While `orders` cannot answer (`known` is `null`), a save that changes no
 *   status passes — an operator may still rename or deactivate a method — and a
 *   save that sends a changed one is refused `503 ORDER_STATUSES_UNAVAILABLE`:
 *   nothing can say whether the new status exists. A new method's defaults are
 *   not the caller's change and pass, as they did before the check.
 *
 * `references` are the statuses the save would store: `value` is what the row
 * will hold, `stored` what it holds now (`null` for a new row), `sent` whether
 * the caller named it.
 */
export interface OrderStatusReference {
  readonly field: string;
  readonly value: string;
  readonly stored: string | null;
  readonly sent: boolean;
  /** The pending status: a terminal one is refused when newly set. */
  readonly mustNotBeTerminal?: boolean;
}

/** The shop's statuses by code, as far as a save needs them. */
export type KnownOrderStatuses = ReadonlyMap<string, { readonly isTerminal: boolean }>;

/**
 * Why a save is refused. `unavailable` is raised as `503
 * ORDER_STATUSES_UNAVAILABLE` with `details.code` `change_status` and the field;
 * its sentence is the error code's own. `rejected` is a `422 VALIDATION_FAILED`
 * with `details`, whose sentence is `messageKey` (with `params`) in the raising
 * module's bundle, for the module to mark its error localizable with.
 */
export type OrderStatusReferenceRefusal =
  | { readonly kind: 'unavailable'; readonly field: string; readonly message: string }
  | {
      readonly kind: 'rejected';
      readonly message: string;
      readonly details: Array<{ path: string; issue: string }>;
      readonly messageKey: `orderStatusRefusals.${OrderStatusProblem | 'several'}`;
      readonly params?: { readonly code: string };
    };

type OrderStatusProblem = 'unknown' | 'unknownDefault' | 'terminalPending';
type Problem = { reference: OrderStatusReference; kind: OrderStatusProblem };

/** The refusal of a save that stores `references`, or `null` when it may go ahead. */
export function orderStatusReferenceRefusal(
  references: readonly OrderStatusReference[],
  known: KnownOrderStatuses | null,
): OrderStatusReferenceRefusal | null {
  if (known === null) {
    const changed = references.find((r) => r.sent && r.value !== r.stored);
    if (!changed) return null;
    return {
      kind: 'unavailable',
      field: changed.field,
      message:
        'The order statuses cannot be read right now, so an order status of this method cannot be changed. ' +
        'Save it with its order statuses as they are, or try again later.',
    };
  }
  const problems: Problem[] = [];
  for (const reference of references) {
    const changes = reference.stored === null || (reference.sent && reference.value !== reference.stored);
    if (!changes) continue;
    const status = known.get(reference.value);
    if (status === undefined) {
      problems.push({ reference, kind: reference.sent ? 'unknown' : 'unknownDefault' });
    } else if (reference.mustNotBeTerminal && status.isTerminal) {
      problems.push({ reference, kind: 'terminalPending' });
    }
  }
  if (problems.length === 0) return null;
  const details = problems.map(({ reference, kind }) => ({ path: reference.field, issue: issueOf(kind, reference) }));
  if (problems.length > 1) {
    return {
      kind: 'rejected',
      message: 'Some of the order statuses cannot be saved. Choose other statuses.',
      details,
      messageKey: 'orderStatusRefusals.several',
    };
  }
  const [{ reference, kind }] = problems as [Problem];
  return {
    kind: 'rejected',
    message: sentenceOf(kind, reference),
    details,
    messageKey: `orderStatusRefusals.${kind}`,
    params: { code: reference.value },
  };
}

function sentenceOf(kind: OrderStatusProblem, reference: OrderStatusReference): string {
  switch (kind) {
    case 'unknown':
      return `The order status "${reference.value}" does not exist. Choose another status.`;
    case 'unknownDefault':
      return `The order status "${reference.value}" a new method gets by default does not exist. Choose a status for it.`;
    case 'terminalPending':
      return `The order status "${reference.value}" is a final status, so an order cannot be placed in it. Choose another status for a pending payment.`;
  }
}

function issueOf(kind: OrderStatusProblem, reference: OrderStatusReference): string {
  switch (kind) {
    case 'unknown':
      return `Unknown order status "${reference.value}".`;
    case 'unknownDefault':
      return `Unknown default order status "${reference.value}".`;
    case 'terminalPending':
      return `Terminal order status "${reference.value}" cannot be the pending one.`;
  }
}
