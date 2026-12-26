import type { ReactNode } from 'react';

/**
 * The frame round the `TableScroll` of a document's lines whose middle columns take no room while
 * the table is narrow (issues #3286 and #3339): four or five columns hid the amounts behind a
 * sideways scroll. A line under the product says them instead ({@link SHOWN_WHEN_FOLDED}). The cells stay in the table, so a screen
 * reader finds the same columns at every width, and the rows that span columns keep their place.
 *
 * The width that counts is the table's own and not the screen's: beside the account menu a tablet
 * leaves the table as little room as a phone does.
 */
export function FoldingTable({ children }: { children: ReactNode }): ReactNode {
  return <div className="@container">{children}</div>;
}

/** A cell of a middle column. */
export const FOLDED_WHEN_NARROW = '@max-[600px]:w-0 @max-[600px]:p-0 @max-[600px]:text-[0px]';

/** The line under the product; give it `aria-hidden`, as it repeats the folded cells. */
export const SHOWN_WHEN_FOLDED = 'mt-1 block text-fg-soft @min-[600px]:hidden';
