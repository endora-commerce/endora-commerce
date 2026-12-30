---
"@endora-commerce/admin-kit": minor
---

Row selection for list screens, exported from `@endora-commerce/admin-kit/components`:

- `useRowSelection({ rowIds, resetKey, max })` holds the ticked rows of the page on screen. `selectedIds` lists them in page order; a change of `resetKey` (pass whatever names the filter, sort and page) clears the selection, and a row that leaves `rowIds` is dropped. With `max`, no more rows can be ticked and the remaining boxes are disabled.
- `selectionColumn({ selection, rowId, rowLabel })` is the column of boxes: a box per row named after `rowLabel`, and the page's box in the header, mixed while some rows are ticked. Pressing a box never opens its row. Put it first in the `columns` of `ResponsiveTable` and keep it out of any column list a user can hide, reorder or save; `SELECTION_COLUMN_ID` names it.
- `SelectionBar` shows the count, your actions as children and a Clear button. It announces the count politely, says why when `max` is reached, holds the page's box on a phone, and on Clear returns focus to the header's box or to itself.
- `ResponsiveColumn` gains `structural`: such a column is drawn first in a phone card's headline, without its header, and is never used as the headline itself.

The texts are in the core bundle (`common.rowSelection.*`) in English and Polish.
