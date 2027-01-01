---
'@endora-commerce/mod-product-feeds': minor
---

A feed item with nothing left that can still be ordered is `backorder` when the template has a field named `availability_date` or `g:availability_date` that gives a date ahead, at most one year away (issue #3884). Without such a date it stays `out_of_stock`. In such a template the date is left out of every other item. A template for Meta never writes `backorder`.
