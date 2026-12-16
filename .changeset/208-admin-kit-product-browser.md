---
"@endora-commerce/admin-kit": minor
---

`ProductBrowserDialog` gains opt-in capabilities for the quote screens (`specs/208-quote-line-editing/`). A screen that passes none of them — order create and the price lists today — gets the dialog exactly as before.

- `quantities: true` — every selected row carries a whole-number quantity field (default 1), kept across pages, tabs and filter changes. The footer toggle becomes *Selected (n)* and opens a selection view listing every pick, with its quantity and a remove button. The confirm button reads *Add n products* and stays at the bottom, and below `sm` the drawer takes the whole screen. `onConfirm` receives `ProductBrowserPick[]` (`ProductBrowserItem & { quantity: number }`, `noFixedPrice` carried unchanged) in pick order. A quantity that is not a whole number from 1 to `LINE_QUANTITY_MAX` refuses the confirm, names the products, and keeps the selection. The props with quantities are typed `ProductBrowserQuantityDialogProps`; `ProductBrowserDialogProps` gains `quantities?: false`.
- `alreadyAddedSelectable` — a row in `alreadyAddedIds` keeps a marker ("Already added — picking it again adds another line") but stays selectable, so confirming it adds a further line. `productSelectability` takes the matching `alreadyAddedSelectable` in its context and answers `{ selectable: true, alreadyAdded: true }` for such a row; without the option its answer is unchanged.
- `showNoFixedPriceMarker` also shows the marker in the new selection view.
