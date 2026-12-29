---
"@endora-commerce/contracts": minor
---

A quote request holds up to 1,000 lines (issue #943). New: `QUOTE_REQUEST_LINE_ITEMS_MAX` (`1000`). `createQuoteRequestSchema`, `patchQuoteRequestSchema`, `adminCreateQuoteRequestSchema` and `adminPatchQuoteRequestSchema` now accept up to that many `items`; one more is refused as before. `REQUEST_LINE_ITEMS_MAX` stays `200`, and so do the basket, the order intakes, returns and every other line array that uses it.

New for quick order: `QUICK_ORDER_QUOTE_REQUEST_BUILD_MAX_ITEMS` (`1000`), the most items a build to a quote request accepts, and `quickOrderBuildMaxItems(target)`, which answers the bound of a build target. `QUICK_ORDER_BUILD_MAX_ITEMS` stays `200` and is now the bound of a build to the cart only.

New: `QUOTE_REQUEST_NOTE_MAX` (`2000`) and `QUOTE_PACKAGING_UNIT_NAME_MAX` (`160`), the caps the quote request schemas already applied to a note and a packaging unit name, now named.

New error code: `QUOTE_REQUEST_TOO_LARGE` (`413`), a quote request write that carries lines past its body limit.
