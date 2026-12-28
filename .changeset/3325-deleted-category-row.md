---
'@endora-commerce/mod-price-lists': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/contracts': patch
---

The price list editor no longer calls the line of a deleted category inactive. Such a price still applies to the products assigned to the category, so the line now says that and how to remove it. The dialog that deletes a category says it too. No price changes. In the API, `inactiveReason` of such a row is now `null`, while `targetDeleted` stays `true`.
