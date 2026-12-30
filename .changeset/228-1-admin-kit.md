---
"@endora-commerce/admin-kit": minor
---

Row selection for list screens, exported from `@endora-commerce/admin-kit/components`:

- `useRowSelection({ rowIds, resetKey, max })` holds the ticked rows of the page on screen. `selectedIds` lists them in page order; a change of `resetKey` (pass whatever names the filter, sort and page) clears the selection, and a row that leaves `rowIds` is dropped. A row left out of `rowIds` gets no box. With `max`, no more rows can be ticked and the remaining boxes are disabled. A `clear()` or `toggle()` kept from an earlier `resetKey`, say after a slow request, is ignored.
- `selectionColumn({ selection, rowId, rowLabel })` is the column of boxes: a box per row named after `rowLabel`, and the page's box in the header, mixed while some rows are ticked, adding to the ticks up to `max` and clearing them when nothing more can be ticked, disabled when no row may be ticked. A click anywhere in a box's cell ticks it and never opens the row; a box keeps Enter and Space to itself and lets every other key, such as an app-wide shortcut, through. Put it first in the `columns` of `ResponsiveTable` and keep it out of any column list a user can hide, reorder or save; `SELECTION_COLUMN_ID` names it.
- `SelectionBar` shows the count, your actions as children and a Clear button. It announces the count, and the limit when `max` is reached, politely from a live region that is always mounted and takes no space while the bar shows nothing. Where the table draws no header box (cards, below the desktop tier) it holds the page's box with a short visible label as soon as the page has selectable rows, and keeps Clear on the count's line with the actions below. On Clear focus goes to `focusAfterClear`, else to the header's box, else to the bar's own box.
- `ResponsiveColumn` gains `structural`: such a column is drawn first in a phone card's headline, without its header, keeps its size while the rest of the headline wraps beside it, and is never used as the headline itself. A click in its table cell or header cell never opens the row and presses the cell's control. Cards of lists without one render as before.

The texts are in the core bundle (`common.rowSelection.*`) in English and Polish.
