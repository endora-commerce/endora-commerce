import type { OrderTransitionEffectKind } from '@endora-commerce/contracts';

/**
 * Issue #3841 — which of an order's outstanding follow-ups the admin order screen warns about.
 *
 * Every sending records a `stock.consume`. While `inventory` is off it waits for the module, with
 * no failed attempt, and runs when the module is back. That is not work outstanding: a module that
 * is off behaves as if never installed (Principle XVII), and the warning would otherwise sit on
 * every order sent meanwhile. So such a row is left out of what is shown; the row itself stays.
 *
 * Shown as before: a release, which master showed too; a consume queued while `inventory` is
 * present; and a consume that has failed, whatever the module's state.
 */
export function shownPendingEffects<T extends { effect: OrderTransitionEffectKind; attempts: number }>(
  rows: readonly T[],
  context: { readonly inventoryPresent: boolean },
): T[] {
  return rows.filter((row) => !(row.effect === 'stock.consume' && !context.inventoryPresent && row.attempts === 0));
}
