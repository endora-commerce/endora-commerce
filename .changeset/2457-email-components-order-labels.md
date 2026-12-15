---
"@endora-commerce/email-components": minor
---

The order labels can follow any enabled language. Every addition is optional, so existing calls render as before.

- `ORDER_LABEL_KEYS` maps each field of `OrderSummaryColumnLabels` (`summaryColumns`) and `OrderTotalsLabels` (`totals`) to its key in the `core` bundle (`emailComponents.orderSummary.column.*`, `emailComponents.orderTotals.*`).
- `renderEmailHtml` and `renderEmailText` accept `orderLabels: { summaryColumns?: Partial<OrderSummaryColumnLabels> }` (type `EmailOrderLabelOverrides`). A supplied column header is drawn in place of the built-in one, one field at a time. `renderEmailText` hands the labels on to the HTML it draws a contributed block's slots with.
- `orderTotalsLabels(language, overrides?)` merges the supplied fields over the built-in labels. `sampleOrderSummaryText(language, labels?)` and `sampleOrderDiscountsText(language, labels?)` build the preview samples from them.
- The `orders.EmailOrderTotals` entry of `EMAIL_ORDER_LABELED_FIELDS` gains `previewHintKey` (`emailComponents.previewHint.orderTotals`). New `EmailPreviewMessagesProvider` and `useEmailPreviewMessages` let an editor supply the `core` bundle of the language being edited. An order block's canvas hint shows the bundle's entry for its `previewHintKey`, and `previewHint` when the bundle has no entry.

The built-in English and Polish labels stay as the last fallback, and they equal the `core` bundle's English and Polish.
