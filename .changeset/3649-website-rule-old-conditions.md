---
'@endora-commerce/mod-product-visibility-rules': patch
---

A website rule's check that began before the rule changed no longer adds products to a sales channel, or removes them, by the former conditions. The same holds for the evaluation after a product changes, which now runs again under the new conditions, and for the snapshot of a change that another change followed. Until now the next hourly check put such products right.
