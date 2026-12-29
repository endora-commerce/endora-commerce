---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-inventory': patch
'@endora-commerce/mod-quote-requests': patch
---

What a full stock synchronisation leaves out counts as nothing, for a variant as for a product. A variant left out while others of its product are named is set to 0 in that warehouse and reported. A product that goes on sharing its stock although the run named variants of it has the sum of those variants, or the quantity sent under its own SKU. The e-mail about variants is sent again when there is a SKU the run before did not report.

The history of a quote names a variant as the lines do, `Colour: Red · Size: M`, where it read `colour=red, size=m`.

Issue #3558.
