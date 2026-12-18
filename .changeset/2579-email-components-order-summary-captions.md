---
"@endora-commerce/email-components": patch
"@endora-commerce/mod-i18n": patch
---

The order summary block on the e-mail builder canvas draws its column captions and its totals caption in the language being edited. It reads them from the `core` messages the editor supplies through `EmailPreviewMessagesProvider`: the column keys the sent e-mail already uses (`emailComponents.orderSummary.column.sku`, `.item`, `.qty`, `.price`) and a new `emailComponents.previewHint.orderSummaryTotals` key, which the `core` bundle ships in English and Polish. A key the editor does not supply keeps the built-in English caption. An editor that supplies no messages draws the block as before.
