---
"@endora-commerce/page-builder-admin": patch
---

The e-mail builder's preview draws the order labels in the language being edited: the order summary column headers, the sample totals, the "no discounts" sample and the order-totals canvas hint. It reads them from that language's `core` bundle, with the wording set for all channels. A wording set for one sales channel is not shown in the preview. While the bundle loads, or when it cannot be fetched, the preview shows the built-in English or Polish labels.
