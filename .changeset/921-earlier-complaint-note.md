---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

The settlement form of a return names, under the product, each earlier complaint that paid money back on the same order line, with the amount and a link, so the operator can lower the amount when the same unit comes back (issue #921). `settlementPrefillSchema` adds the optional `items[].earlierComplaints`. No amount changes by itself.
