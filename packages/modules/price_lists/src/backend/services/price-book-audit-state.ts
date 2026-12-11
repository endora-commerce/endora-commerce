import type { PriceBookView } from './price-book-service.js';

/**
 * What a `price_list.*` audit entry may say, and where the rest goes (issue
 * #470 stage 5, D-288, owner ruling O-3; `specs/conventions/audit-state.md`).
 *
 * A price book and its rows are `@RuleScoped`, and the platform audit log is
 * one global table read under `audit_log:read` without Organization reach. So
 * an entry carries **names and structure**: the book's id, its type, status,
 * currency and audience kind (codes), its dates, `isSystem` and
 * `everActivated`, its sales-channel ids (platform-global records), counts,
 * `version`, the ids of the products and variants a row write touched, and
 * the sorted names of what changed. The book's name, its priority, its
 * audience members, a duplicate's multiplier and every row's price and
 * quantity window go to the book's own price-change history instead
 * (`price_list_value_changes` and its lines, `price-book-value-changes.ts`),
 * written in the same Command, and the entry carries that row's id as
 * `valueChangeId` (`valueChangeIds` by currency for a base-price write).
 * The price-history reads (`price-book-history.ts`) serve the values from
 * there, under the book's scope.
 *
 * The setting `price_list.show_list_price_set` writes is platform-global
 * (§5) and is outside this list.
 */

/**
 * Every top-level key a `price_lists` Command may put in an audit state.
 * Anything else is a value until somebody classifies it on purpose —
 * `price-book-audit-state.test.ts` holds the snapshot to this list, and the
 * sentinel walk (`backend/test/integration/price_lists/price-book-audit-sentinels.test.ts`)
 * holds every Command's recorded state to it.
 */
export const PRICE_LISTS_AUDIT_KEYS: ReadonlySet<string> = new Set([
  // The book: its id, codes, dates, booleans and its channels (global ids).
  'id',
  'type',
  'status',
  'currencyCode',
  'audienceKind',
  'memberCount',
  'startsAt',
  'endsAt',
  'isSystem',
  'everActivated',
  'channelIds',
  'version',
  // A copy's source, and how many rows a book holds.
  'sourceBookId',
  'rowCount',
  // A row write: what it touched, by id, and how many rows moved.
  'productId',
  'variantIds',
  'addedCount',
  'changedCount',
  'removedCount',
  // A base-price write: the counts per currency code, and the books it created, by currency.
  'byCurrency',
  'createdBaseBooks',
  'variantRowsKept',
  // What changed, by name, and where the values are.
  'changedFields',
  'valueChangeId',
  'valueChangeIds',
  // The organization merge batch (`price_list.merge_reassign`): ids and a count.
  'mergeId',
  'loserId',
  'moved',
  'ids',
]);

/**
 * A book's audit snapshot: names and structure only. The audience is its kind
 * and how many members it has; the member ids, the name and the priority are
 * the history's.
 */
export function bookAuditSnapshot(book: PriceBookView): Record<string, unknown> {
  return {
    id: book.id,
    type: book.type,
    status: book.status,
    currencyCode: book.currencyCode,
    audienceKind: book.audience.kind,
    memberCount: book.audience.memberIds.length,
    startsAt: book.startsAt,
    endsAt: book.endsAt,
    isSystem: book.isSystem,
  };
}

/** How many rows a write added, changed and removed. */
export function rowCountsAuditState(plan: {
  readonly added: readonly unknown[];
  readonly changed: readonly unknown[];
  readonly removed: readonly unknown[];
}): { addedCount: number; changedCount: number; removedCount: number } {
  return { addedCount: plan.added.length, changedCount: plan.changed.length, removedCount: plan.removed.length };
}

/** `['rows']` when a write moved a row, else nothing. */
export function rowsChanged(counts: { addedCount: number; changedCount: number; removedCount: number }): string[] {
  return counts.addedCount + counts.changedCount + counts.removedCount > 0 ? ['rows'] : [];
}
